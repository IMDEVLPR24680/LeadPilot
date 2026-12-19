"""Polite Scrapy crawl of company websites (and, for directory sources, listing pages).

Etiquette, enforced here for every request:
- robots.txt is obeyed (ROBOTSTXT_OBEY); disallowed sites are skipped and counted
- one request at a time per domain, with a delay, plus AutoThrottle
- a clear User-Agent that links to a page about the bot
- 429/403 back off (Retry-After honoured), at most 3 tries, then the site is skipped
- a CAPTCHA or bot challenge is never solved or bypassed: a company site is
  skipped and counted; a directory source is marked blocked and an admin alerted
- no cookies, no proxies, no fingerprint changes
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator, Iterator
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any
from urllib.parse import urljoin

import scrapy
from scrapy.crawler import CrawlerProcess
from scrapy.exceptions import CloseSpider, IgnoreRequest
from scrapy.http import Request, Response, TextResponse
from scrapy.resolver import CachingThreadedResolver
from scrapy.spidermiddlewares.httperror import HttpError
from twisted.internet import defer, threads
from twisted.python.failure import Failure

from extractor.extract import PageData, extract_page, is_captcha
from extractor.normalise import normalise_domain, normalise_phone
from extractor.settings import Settings, get_settings

if TYPE_CHECKING:
    from extractor.job import JobContext

log = logging.getLogger(__name__)

INGEST_BATCH = 10


@dataclass(slots=True)
class SiteResult:
    """Everything gathered for one company. status: ok | captcha | robots | failed | directory."""

    key: str
    status: str
    url: str | None = None
    place_id: str | None = None
    pages: list[PageData] = field(default_factory=list)
    name_hint: str | None = None
    phone_hint: str | None = None
    source_url: str | None = None


@dataclass(slots=True)
class _Site:
    result: SiteResult
    pending: int = 1
    finished: bool = False


def _headers(response: Response) -> dict[str, str]:
    return {k.decode().lower(): v[0].decode(errors="replace") for k, v in response.headers.items() if v}


def _error_response(failure: Failure) -> Response | None:
    """The HTTP response behind a failed request, when there was one."""
    return failure.value.response if isinstance(failure.value, HttpError) else None


def _is_ignored(failure: Failure) -> bool:
    """robots.txt (and other downloader middlewares) refused the request."""
    return isinstance(failure.value, IgnoreRequest) and not isinstance(failure.value, HttpError)


def _body(response: Response) -> str:
    return response.text if isinstance(response, TextResponse) else ""


class LeadSpider(scrapy.Spider):
    name = "leadpilot"

    def __init__(self, ctx: JobContext, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self.ctx = ctx
        self.sites: dict[str, _Site] = {}

    # ── start ────────────────────────────────────────────────────────────────
    async def start(self) -> AsyncIterator[Request]:
        directory = self.ctx.directory
        if directory:
            for url in directory.get("startUrls", []):
                yield Request(
                    url,
                    callback=self.parse_directory,
                    errback=self.directory_error,
                    meta={"dir_page": 1},
                    dont_filter=True,
                )
        for target in self.ctx.targets:
            if target.website:
                yield self._home_request(target.key, target.website, place_id=target.place_id)

    def _home_request(
        self,
        key: str,
        url: str,
        *,
        place_id: str | None = None,
        name_hint: str | None = None,
        phone_hint: str | None = None,
        source_url: str | None = None,
    ) -> Request:
        self.sites[key] = _Site(
            SiteResult(
                key=key,
                status="ok",
                place_id=place_id,
                name_hint=name_hint,
                phone_hint=phone_hint,
                source_url=source_url,
            )
        )
        return Request(
            url, callback=self.parse_home, errback=self.home_error, meta={"site": key}, dont_filter=True
        )

    def _check_cancelled(self) -> None:
        if self.ctx.cancelled:
            raise CloseSpider("cancelled")

    # ── company sites ────────────────────────────────────────────────────────
    def parse_home(self, response: Response) -> Iterator[Any]:
        self._check_cancelled()
        site = self.sites[response.meta["site"]]
        site.pending -= 1
        body = _body(response)
        site.result.url = response.url
        if is_captcha(body, _headers(response)):
            site.result.status = "captcha"
            log.info("CAPTCHA on %s: skipped (no bypass attempted)", response.url)
        elif not body:
            site.result.status = "failed"
        else:
            page = extract_page(body, response.url, self.ctx.query.country)
            site.result.pages.append(page)
            for link in page.contact_links[: max(0, self.ctx.settings.max_pages_per_site - 1)]:
                site.pending += 1
                yield Request(
                    link,
                    callback=self.parse_page,
                    errback=self.page_error,
                    meta={"site": site.result.key},
                    dont_filter=True,
                )
        yield from self._maybe_finish(site)

    def parse_page(self, response: Response) -> Iterator[Any]:
        self._check_cancelled()
        site = self.sites[response.meta["site"]]
        site.pending -= 1
        body = _body(response)
        if body and not is_captcha(body, _headers(response)):
            site.result.pages.append(extract_page(body, response.url, self.ctx.query.country))
        yield from self._maybe_finish(site)

    def page_error(self, failure: Failure) -> Iterator[Any]:
        request: Request = failure.request  # type: ignore[attr-defined]
        site = self.sites[request.meta["site"]]
        site.pending -= 1
        yield from self._maybe_finish(site)

    def home_error(self, failure: Failure) -> Iterator[Any]:
        request: Request = failure.request  # type: ignore[attr-defined]
        site = self.sites[request.meta["site"]]
        site.pending -= 1
        site.result.url = request.url
        if _is_ignored(failure):
            site.result.status = "robots"
            log.info("robots.txt disallows %s: skipped", request.url)
        elif (err_res := _error_response(failure)) is not None and is_captcha(
            _body(err_res), _headers(err_res)
        ):
            site.result.status = "captcha"
        else:
            site.result.status = "failed"
            log.info("Could not fetch %s: %s", request.url, failure.getErrorMessage())
        yield from self._maybe_finish(site)

    def _maybe_finish(self, site: _Site) -> Iterator[SiteResult]:
        if site.pending <= 0 and not site.finished:
            site.finished = True
            yield site.result

    # ── directory sources ────────────────────────────────────────────────────
    def parse_directory(self, response: Response) -> Iterator[Any]:
        self._check_cancelled()
        cfg = self.ctx.directory or {}
        body = _body(response)
        if is_captcha(body, _headers(response)):
            self.ctx.blocked_by("The directory showed a CAPTCHA", response.url)
            raise CloseSpider("blocked")
        assert isinstance(response, TextResponse)
        dir_domain = normalise_domain(response.url)
        for item in response.css(cfg["itemSelector"]):
            name = " ".join(
                t.strip() for t in item.css(f"{cfg['nameSelector']} ::text").getall() if t.strip()
            )
            if not name:
                continue
            website = None
            if cfg.get("websiteSelector"):
                href = item.css(f"{cfg['websiteSelector']}::attr(href)").get()
                website = urljoin(response.url, href) if href else None
            phone = None
            if cfg.get("phoneSelector"):
                raw = " ".join(item.css(f"{cfg['phoneSelector']} ::text").getall())
                phone = normalise_phone(raw, self.ctx.query.country)
            own_site = website if website and normalise_domain(website) not in (None, dir_domain) else None
            key = f"site:{normalise_domain(own_site)}" if own_site else f"dir:{name.lower()}"
            if key in self.ctx.done or key in self.sites:
                continue
            self.ctx.bump("discovered")
            if own_site:
                yield self._home_request(
                    key, own_site, name_hint=name, phone_hint=phone, source_url=response.url
                )
            else:
                self.sites[key] = _Site(
                    SiteResult(
                        key=key, status="directory", name_hint=name, phone_hint=phone, source_url=response.url
                    ),
                    pending=0,
                    finished=True,
                )
                yield self.sites[key].result
        page = int(response.meta.get("dir_page", 1))
        next_sel = cfg.get("nextPageSelector")
        if next_sel and page < int(cfg.get("maxPages", 5)):
            href = response.css(f"{next_sel}::attr(href)").get()
            if href:
                yield response.follow(
                    href,
                    callback=self.parse_directory,
                    errback=self.directory_error,
                    meta={"dir_page": page + 1},
                )

    def directory_error(self, failure: Failure) -> None:
        request: Request = failure.request  # type: ignore[attr-defined]
        response = _error_response(failure)
        if response is not None:
            if is_captcha(_body(response), _headers(response)):
                self.ctx.blocked_by("The directory showed a CAPTCHA", request.url)
            else:
                self.ctx.blocked_by(
                    f"The directory keeps refusing requests (HTTP {response.status})", request.url
                )
        elif _is_ignored(failure):
            self.ctx.blocked_by("robots.txt does not allow crawling this directory", request.url)
        else:
            log.warning("Directory page failed: %s (%s)", request.url, failure.getErrorMessage())
            return
        raise CloseSpider("blocked")


class PoliteBackoffMiddleware:
    """On 429/403: wait (Retry-After, or exponential) and try again, at most 3 times.

    CAPTCHAs are not retried.
    """

    MAX_TRIES = 3

    def __init__(self, base_seconds: float) -> None:
        self.base = base_seconds

    @classmethod
    def from_crawler(cls, crawler: Any) -> PoliteBackoffMiddleware:
        return cls(crawler.settings.getfloat("LEADPILOT_BACKOFF_BASE", 10.0))

    async def process_response(
        self, request: Request, response: Response, spider: Any = None
    ) -> Request | Response:
        if response.status not in (429, 403):
            return response
        if is_captcha(_body(response), _headers(response)):
            return response
        tries = int(request.meta.get("backoff_tries", 0))
        if tries >= self.MAX_TRIES:
            return response
        retry_after = (response.headers.get(b"Retry-After") or b"").decode(errors="ignore").strip()
        delay = float(retry_after) if retry_after.isdigit() else self.base * 2**tries
        delay = min(delay, 300.0)
        log.info(
            "HTTP %s from %s: backing off %.0fs (try %d of %d)",
            response.status,
            request.url,
            delay,
            tries + 1,
            self.MAX_TRIES,
        )
        await asyncio.sleep(delay)
        return request.replace(dont_filter=True, meta={**request.meta, "backoff_tries": tries + 1})


class FixtureResolver(CachingThreadedResolver):
    """Fixture mode in tests: *.test hosts resolve to the local fixture server."""

    def getHostByName(self, name: str, timeout: Any = ()) -> defer.Deferred[str]:  # noqa: N802 (Twisted API)
        ip = get_settings().fixture_resolve_ip
        if ip and name.endswith(".test"):
            return defer.succeed(ip)
        return super().getHostByName(name, timeout)


class IngestPipeline:
    """Classifies finished sites and sends them to the API in batches, off the reactor thread."""

    def __init__(self) -> None:
        self.buffer: list[SiteResult] = []
        self.ctx: JobContext | None = None

    def open_spider(self, spider: LeadSpider) -> None:
        self.ctx = spider.ctx

    def process_item(self, item: SiteResult, spider: LeadSpider) -> Any:
        self.buffer.append(item)
        if len(self.buffer) < INGEST_BATCH:
            return item
        batch, self.buffer = self.buffer, []
        d = threads.deferToThread(self._flush, batch)
        d.addCallback(lambda _: item)
        return d

    def close_spider(self, spider: LeadSpider) -> Any:
        batch, self.buffer = self.buffer, []
        if batch:
            return threads.deferToThread(self._flush, batch)
        return None

    def _flush(self, batch: list[SiteResult]) -> None:
        assert self.ctx is not None
        self.ctx.flush(batch)


def scrapy_settings(settings: Settings) -> dict[str, Any]:
    delay = settings.crawl_delay_seconds
    out: dict[str, Any] = {
        "BOT_NAME": "LeadPilotBot",
        "USER_AGENT": settings.user_agent,
        "ROBOTSTXT_OBEY": True,
        "ROBOTSTXT_USER_AGENT": "LeadPilotBot",
        "DOWNLOAD_DELAY": delay,
        "RANDOMIZE_DOWNLOAD_DELAY": False,
        "CONCURRENT_REQUESTS": 8,
        "CONCURRENT_REQUESTS_PER_DOMAIN": 1,
        "AUTOTHROTTLE_ENABLED": delay > 0,
        "AUTOTHROTTLE_START_DELAY": max(delay, 1.0),
        "AUTOTHROTTLE_TARGET_CONCURRENCY": 1.0,
        "COOKIES_ENABLED": False,
        "TELNETCONSOLE_ENABLED": False,
        "DOWNLOAD_TIMEOUT": 20,
        "DOWNLOAD_MAXSIZE": 3 * 1024 * 1024,
        "RETRY_TIMES": 2,
        # 429 and 403 are handled by the backoff middleware instead.
        "RETRY_HTTP_CODES": [408, 500, 502, 503, 504, 522, 524],
        "LEADPILOT_BACKOFF_BASE": max(delay * 2, 0.1) if settings.fixture_mode else 10.0,
        "DOWNLOADER_MIDDLEWARES": {"extractor.crawl.PoliteBackoffMiddleware": 560},
        "ITEM_PIPELINES": {"extractor.crawl.IngestPipeline": 300},
        "LOG_LEVEL": settings.log_level.upper(),
    }
    if settings.fixture_resolve_ip:
        out["DNS_RESOLVER"] = "extractor.crawl.FixtureResolver"
    return out


def run_crawl(ctx: JobContext) -> None:
    """Runs the crawl to completion. Call once per process (Twisted's reactor can't restart)."""
    process = CrawlerProcess(scrapy_settings(ctx.settings), install_root_handler=False)
    process.crawl(LeadSpider, ctx=ctx)
    process.start()
