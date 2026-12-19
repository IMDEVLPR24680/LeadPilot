"""HTTP clients: the LeadPilot API's internal endpoints and the agents service."""

from __future__ import annotations

from typing import Any

import httpx

from extractor.classify import Classification, Industry
from extractor.settings import Settings

SERVICE_TOKEN_HEADER = "X-Service-Token"  # noqa: S105 (a header name, not a secret)


class JobCancelledError(Exception):
    """The admin cancelled the job; stop at the next safe point."""


class ApiClient:
    """Internal endpoints (outside /api/v1). The API is the only database writer."""

    def __init__(self, settings: Settings, client: httpx.Client | None = None) -> None:
        self._http = client or httpx.Client(
            base_url=settings.api_internal_url.rstrip("/") + "/internal",
            headers={SERVICE_TOKEN_HEADER: settings.internal_service_token.get_secret_value()},
            timeout=30,
        )

    def close(self) -> None:
        self._http.close()

    def _json(self, res: httpx.Response) -> Any:
        if res.status_code == 409 and "JOB_CANCELLED" in res.text:
            raise JobCancelledError
        res.raise_for_status()
        return res.json() if res.content else None

    def get_job(self, job_id: str) -> dict[str, Any]:
        result: dict[str, Any] = self._json(self._http.get(f"/jobs/{job_id}"))
        return result

    def update_job(self, job_id: str, **fields: Any) -> str:
        """PATCH status/stats/cursor/error. Returns the job's status after the update."""
        body = self._json(self._http.patch(f"/jobs/{job_id}", json=fields))
        return str(body["status"])

    def ingest(self, job_id: str, listings: list[dict[str, Any]]) -> dict[str, Any]:
        result: dict[str, Any] = self._json(
            self._http.post("/ingest", json={"jobId": job_id, "listings": listings})
        )
        return result

    def known_places(self, place_ids: list[str], max_age_days: int) -> set[str]:
        if not place_ids:
            return set()
        body = self._json(
            self._http.post("/places/known", json={"placeIds": place_ids, "maxAgeDays": max_age_days})
        )
        return set(body["known"])

    def industries(self) -> list[Industry]:
        rows = self._json(self._http.get("/industries"))
        return [Industry(slug=r["slug"], name=r["name"], keywords=tuple(r["keywords"])) for r in rows]

    def source_blocked(self, source_id: str, reason: str, url: str | None) -> None:
        self._json(self._http.post(f"/sources/{source_id}/blocked", json={"reason": reason, "url": url}))


class AgentsClient:
    """LLM categorisation fallback (Appendix B prompt lives in the agents service)."""

    def __init__(self, settings: Settings, client: httpx.Client | None = None) -> None:
        self._http = client or httpx.Client(
            base_url=settings.agents_url.rstrip("/"),
            headers={SERVICE_TOKEN_HEADER: settings.internal_service_token.get_secret_value()},
            timeout=60,
        )

    def close(self) -> None:
        self._http.close()

    def classify(
        self, industries: list[Industry], *, name: str, domain: str | None, raw_category: str, snippet: str
    ) -> Classification:
        res = self._http.post(
            "/classify",
            json={
                "categories": [i.name for i in industries],
                "name": name,
                "domain": domain or "",
                "raw_category": raw_category[:300],
                "snippet": snippet[:1500],
            },
        )
        res.raise_for_status()
        body = res.json()
        by_name = {i.name.lower(): i.slug for i in industries}
        slug = by_name.get(str(body.get("category", "")).strip().lower())
        confidence = float(body.get("confidence", 0.0)) if slug else 0.0
        return Classification(
            slug, round(max(0.0, min(1.0, confidence)), 3), "llm", str(body.get("reason", ""))[:300]
        )
