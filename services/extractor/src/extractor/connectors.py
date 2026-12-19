"""Discovery connectors: find companies to look at.

Places discovery (Google Places API, Text Search New) returns only place IDs
and website addresses. Google's terms let us keep the place ID; the website
address is used only to visit the company's own site, and what we store comes
from that site. Places without a website are counted and skipped.

Every connector honours robots.txt and Terms of Service, identifies itself,
rate-limits and backs off. A CAPTCHA is never solved or bypassed: the source is
marked blocked and an admin is alerted, so they can switch to a licensed API.
"""

from __future__ import annotations

import json
import time
from dataclasses import dataclass
from importlib import resources
from typing import Any, Protocol

import httpx

from extractor.settings import Settings

PLACES_URL = "https://places.googleapis.com/v1/places:searchText"
PLACES_FIELD_MASK = "places.id,places.websiteUri,nextPageToken"
PLACES_PAGE_SIZE = 20


class SourceBlockedError(Exception):
    """The source showed a CAPTCHA or keeps refusing us. Mark it `blocked` and alert an admin."""

    def __init__(self, reason: str, url: str | None = None) -> None:
        super().__init__(reason)
        self.reason = reason
        self.url = url


@dataclass(frozen=True, slots=True)
class Target:
    """A company website to visit. `key` identifies it in the job cursor."""

    key: str
    website: str | None
    place_id: str | None = None


@dataclass(frozen=True, slots=True)
class JobQuery:
    text: str
    city: str | None
    country: str | None
    max_results: int

    @classmethod
    def from_api(cls, q: dict[str, Any]) -> JobQuery:
        return cls(
            text=str(q["text"]),
            city=q.get("city") or None,
            country=(q.get("country") or None),
            max_results=int(q.get("maxResults", 20)),
        )

    def search_text(self) -> str:
        return " in ".join(p for p in (self.text, self.city) if p)


class Discovery(Protocol):
    def discover(self, query: JobQuery) -> list[Target]: ...


class PlacesDiscovery:
    """Google Places API (New) Text Search with a minimal field mask."""

    def __init__(self, settings: Settings, client: httpx.Client | None = None) -> None:
        key = settings.google_places_api_key.get_secret_value()
        if not key:
            raise RuntimeError(
                "GOOGLE_PLACES_API_KEY is not set. Add it to .env, or use PLACES_MODE=fixture."
            )
        self._http = client or httpx.Client(timeout=30)
        self._headers = {
            "X-Goog-Api-Key": key,
            "X-Goog-FieldMask": PLACES_FIELD_MASK,
            "User-Agent": settings.user_agent,
        }

    def discover(self, query: JobQuery) -> list[Target]:
        targets: list[Target] = []
        page_token: str | None = None
        while len(targets) < query.max_results:
            body: dict[str, Any] = {
                "textQuery": query.search_text(),
                "pageSize": min(PLACES_PAGE_SIZE, query.max_results - len(targets)),
            }
            if query.country:
                body["regionCode"] = query.country
            if page_token:
                body["pageToken"] = page_token
            data = self._post(body)
            for place in data.get("places", []):
                targets.append(Target(key=place["id"], website=place.get("websiteUri"), place_id=place["id"]))
            page_token = data.get("nextPageToken")
            if not page_token:
                break
        return targets[: query.max_results]

    def _post(self, body: dict[str, Any]) -> dict[str, Any]:
        for attempt in range(4):
            res = self._http.post(PLACES_URL, json=body, headers=self._headers)
            if res.status_code in (429, 503) and attempt < 3:
                time.sleep(_retry_after(res, attempt))
                continue
            if res.status_code in (401, 403):
                # Usually a wrong key or the API not enabled on the Google Cloud project.
                raise RuntimeError(f"Google Places refused the request ({res.status_code}): {res.text[:300]}")
            res.raise_for_status()
            result: dict[str, Any] = res.json()
            return result
        raise RuntimeError("Google Places kept rate-limiting the request")


class FixturePlacesDiscovery:
    """Recorded discovery results for dev and CI. No API key, no Google call."""

    def __init__(self, settings: Settings) -> None:
        self._port = settings.fixture_sites_port

    def discover(self, query: JobQuery) -> list[Target]:
        raw = resources.files("extractor.fixtures").joinpath("places.json").read_text(encoding="utf-8")
        port = f":{self._port}" if self._port else ""
        places = json.loads(raw.replace("{port}", port))["places"]
        return [
            Target(key=p["id"], website=p.get("websiteUri"), place_id=p["id"])
            for p in places[: query.max_results]
        ]


def _retry_after(res: httpx.Response, attempt: int) -> float:
    header = str(res.headers.get("Retry-After") or "")
    if header.isdigit():
        return min(300.0, float(header))
    return min(300.0, 5.0 * 2.0**attempt)
