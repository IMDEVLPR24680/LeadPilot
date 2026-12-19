"""One extraction job: shared state, categorisation and hand-off to the API."""

from __future__ import annotations

import hashlib
import json
import logging
import threading
from collections import Counter
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any
from urllib.parse import urlsplit

from extractor.classify import LLM_THRESHOLD, Classification, Industry, classify_by_keywords
from extractor.clients import AgentsClient, ApiClient, JobCancelledError
from extractor.connectors import JobQuery, Target
from extractor.extract import company_name
from extractor.normalise import normalise_domain, normalise_email
from extractor.settings import Settings

if TYPE_CHECKING:
    from extractor.crawl import SiteResult

log = logging.getLogger(__name__)

STATUS_STAT = {"captcha": "captcha", "robots": "robotsDisallowed", "failed": "failed"}


@dataclass
class JobContext:
    job_id: str
    source_id: str
    query: JobQuery
    settings: Settings
    api: ApiClient
    agents: AgentsClient | None
    industries: list[Industry] = field(default_factory=list)
    targets: list[Target] = field(default_factory=list)
    directory: dict[str, Any] | None = None
    done: set[str] = field(default_factory=set)
    stats: Counter[str] = field(default_factory=Counter)
    cancelled: bool = False
    blocked: tuple[str, str | None] | None = None
    _lock: threading.Lock = field(default_factory=threading.Lock)

    # ── state shared by the reactor thread and the ingest thread ─────────────
    def bump(self, key: str, n: int = 1) -> None:
        with self._lock:
            self.stats[key] += n

    def blocked_by(self, reason: str, url: str | None) -> None:
        if not self.blocked:
            self.blocked = (reason, url)

    def stats_dict(self) -> dict[str, int]:
        with self._lock:
            return {k: int(v) for k, v in self.stats.items()}

    def cursor(self) -> dict[str, Any]:
        with self._lock:
            return {"done": sorted(self.done)}

    # ── ingest ───────────────────────────────────────────────────────────────
    def flush(self, batch: list[SiteResult]) -> None:
        """Classify, send to the API, save progress. Runs off the reactor thread."""
        if self.cancelled:
            return
        listings: list[dict[str, Any]] = []
        for res in batch:
            if res.status in STATUS_STAT:
                self.bump(STATUS_STAT[res.status])
                continue
            if res.status == "ok":
                self.bump("crawled")
            try:
                listing = self.build_listing(res)
            except Exception:
                log.exception("Could not build a listing for %s", res.url or res.key)
                self.bump("failed")
                continue
            if listing:
                listings.append(listing)
        try:
            if listings:
                result = self.api.ingest(self.job_id, listings)
                for k in ("created", "updated", "unchanged", "review"):
                    self.bump(k, int(result.get(k, 0)))
                self.bump("rejected", len(result.get("rejected", [])))
            with self._lock:
                self.done.update(r.key for r in batch)
            status = self.api.update_job(self.job_id, stats=self.stats_dict(), cursor=self.cursor())
            if status == "cancelled":
                self.cancelled = True
        except JobCancelledError:
            self.cancelled = True

    def build_listing(self, res: SiteResult) -> dict[str, Any] | None:
        pages = res.pages
        home = pages[0] if pages else None
        allow_test = self.settings.fixture_mode
        website: str | None = None
        if res.url and home:
            canonical = (
                home.canonical
                if home.canonical and normalise_domain(home.canonical) == normalise_domain(res.url)
                else None
            )
            parts = urlsplit(canonical or res.url)
            website = f"{parts.scheme}://{parts.netloc}/"
        domain = normalise_domain(website)

        name = (res.name_hint or (company_name(home, res.url or "") if home else "")).strip()
        if not name:
            return None

        emails: list[str] = []
        for page in pages:
            for raw in page.emails:
                email = normalise_email(
                    raw, check_mx=self.settings.email_mx_check, allow_test_domains=allow_test
                )
                if email and email not in emails:
                    emails.append(email)
        if domain:  # the company's own addresses first
            emails.sort(key=lambda e: not (e.endswith("@" + domain) or e.endswith("." + domain)))
        phones: list[str] = [res.phone_hint] if res.phone_hint else []
        for page in pages:
            phones.extend(p for p in page.phones if p not in phones)

        title_meta = " ".join(f"{p.title} {p.description}" for p in pages[:1])
        body = " ".join(p.text for p in pages)[:50_000]
        cls = self.categorise(name, domain, title_meta, body)

        fingerprint = json.dumps(
            {
                "name": name,
                "website": website,
                "emails": sorted(emails[:10]),
                "phones": sorted(phones[:10]),
                "title": title_meta,
                "industry": cls.slug,
                "confidence": cls.confidence,
            },
            sort_keys=True,
        )
        listing: dict[str, Any] = {
            "name": name[:300],
            "emails": emails[:10],
            "phones": phones[:10],
            "sourceUrl": res.url or res.source_url,
            "contentHash": hashlib.sha256(fingerprint.encode()).hexdigest(),
            "industrySlug": cls.slug,
            "industryConfidence": cls.confidence,
            "categoryMethod": cls.method,
            "categoryReason": cls.reason[:300],
        }
        if website:
            listing["website"] = website
        if self.query.city:
            listing["city"] = self.query.city
        if self.query.country:
            listing["country"] = self.query.country
        if res.place_id:
            listing["placeId"] = res.place_id
        return listing

    def categorise(self, name: str, domain: str | None, title_meta: str, body: str) -> Classification:
        """Keyword rule first; below 0.7, ask the LLM and keep whichever is more confident."""
        rule = classify_by_keywords(self.industries, name, title_meta, body)
        if rule.confidence >= LLM_THRESHOLD or self.agents is None:
            return rule
        try:
            self.bump("llmCalls")
            llm = self.agents.classify(
                self.industries, name=name, domain=domain, raw_category=title_meta, snippet=body[:1500]
            )
        except Exception as err:
            log.warning("LLM categorisation failed, keeping the keyword result: %s", err)
            return rule
        return llm if llm.confidence > rule.confidence else rule
