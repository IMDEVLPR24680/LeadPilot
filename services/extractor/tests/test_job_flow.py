"""End-to-end extraction against the fixture sites and a fake API.

The crawl runs in a subprocess exactly as the Celery worker starts it, so
Scrapy, robots.txt handling and the backoff middleware are all exercised.
"""

from __future__ import annotations

import os
import subprocess
import sys
import uuid
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest

from extractor.fixtures.server import serve
from tests.fakes import FakeApi

TOKEN = "test-service-token-0123456789abcdef0123"  # noqa: S105 (test-only value)
SRC = Path(__file__).resolve().parents[1] / "src"


@pytest.fixture(scope="module")
def sites_port() -> Iterator[int]:
    server = serve(0)
    yield int(server.server_address[1])
    server.shutdown()


def make_job(connector: str, config: dict[str, Any] | None = None) -> dict[str, Any]:
    return {
        "id": str(uuid.uuid4()),
        "status": "queued",
        "query": {"text": "textile companies", "city": "Karachi", "country": "PK", "maxResults": 20},
        "cursor": None,
        "stats": {},
        "source": {
            "id": str(uuid.uuid4()),
            "name": "test",
            "connector": connector,
            "config": config or {},
            "status": "active",
        },
    }


def run_runner(job_id: str, api_port: int, sites_port: int) -> subprocess.CompletedProcess[str]:
    env = {
        **os.environ,
        "PYTHONPATH": str(SRC),
        "API_INTERNAL_URL": f"http://127.0.0.1:{api_port}",
        "AGENTS_URL": f"http://127.0.0.1:{api_port}",
        "INTERNAL_SERVICE_TOKEN": TOKEN,
        "PLACES_MODE": "fixture",
        "FIXTURE_SITES_PORT": str(sites_port),
        "FIXTURE_RESOLVE_IP": "127.0.0.1",
        "CRAWL_DELAY_SECONDS": "0",
        "EMAIL_MX_CHECK": "false",
        "LOG_LEVEL": "warning",
    }
    return subprocess.run(  # noqa: S603
        [sys.executable, "-m", "extractor.runner", job_id],
        env=env,
        capture_output=True,
        text=True,
        timeout=180,
        check=False,
    )


def test_places_job_end_to_end(sites_port: int) -> None:
    job = make_job("places_discovery")
    api = FakeApi(job, TOKEN)
    api.known_places = {"ChIJfixture-crescent-yarn"}  # seen recently: skipped
    port = api.start()
    try:
        proc = run_runner(job["id"], port, sites_port)
    finally:
        api.stop()
    assert proc.returncode == 0, proc.stderr[-3000:]
    assert job["status"] == "succeeded", api.patches[-1]

    by_name = {item["name"]: item for item in api.ingested}
    assert set(by_name) == {
        "Alpha Textiles",
        "Indus Weaving Mills",
        "Sindh Medical Supplies",
        "Harbour Trading Co.",
    }

    alpha = by_name["Alpha Textiles"]
    assert alpha["emails"] == ["sales@alpha-textiles.test"]
    assert alpha["phones"] == ["+922134567890"]
    assert alpha["placeId"] == "ChIJfixture-alpha-textiles"
    assert alpha["industrySlug"] == "textile" and alpha["industryConfidence"] >= 0.7
    assert alpha["categoryMethod"] == "rule"
    assert alpha["city"] == "Karachi" and alpha["country"] == "PK"
    assert alpha["website"].startswith("http://alpha-textiles.test")

    indus = by_name["Indus Weaving Mills"]
    assert indus["emails"] == ["contact@indus-weaving.test"]  # found on the about-us page
    assert indus["phones"] == ["+922135123456"]  # local format, parsed with the job's country

    assert by_name["Sindh Medical Supplies"]["industrySlug"] == "medical"

    harbour = by_name["Harbour Trading Co."]
    assert harbour["industryConfidence"] < 0.7  # weak evidence: the LLM fallback was asked
    assert [c["name"] for c in api.classify_calls] == ["Harbour Trading Co."]

    stats = api.patches[-1]["stats"]
    assert stats["discovered"] == 10
    assert stats["skippedKnown"] == 1
    assert stats["noWebsite"] == 2  # no website, and a Facebook page
    assert stats["duplicates"] == 1  # second place pointing at alpha-textiles
    assert stats["robotsDisallowed"] == 1
    assert stats["captcha"] == 1
    assert stats["crawled"] == 4
    assert stats["created"] == 4
    assert stats["llmCalls"] == 1
    assert api.patches[-1]["cursor"] is None
    assert not api.blocked  # a CAPTCHA on one company's site doesn't block the source


def test_directory_job_follows_listings(sites_port: int) -> None:
    config = {
        "startUrls": [f"http://directory.test:{sites_port}/"],
        "itemSelector": ".listing",
        "nameSelector": ".listing-name",
        "websiteSelector": "a.listing-website",
        "phoneSelector": ".listing-phone",
        "nextPageSelector": "a.next",
        "maxPages": 2,
    }
    job = make_job("directory_crawler", config)
    api = FakeApi(job, TOKEN)
    port = api.start()
    try:
        proc = run_runner(job["id"], port, sites_port)
    finally:
        api.stop()
    assert proc.returncode == 0, proc.stderr[-3000:]
    assert job["status"] == "succeeded", api.patches[-1]
    by_name = {item["name"]: item for item in api.ingested}
    assert set(by_name) == {"Alpha Textiles", "Lyari Garment Stitching", "Saddar Fabric House"}
    assert by_name["Alpha Textiles"]["emails"] == ["sales@alpha-textiles.test"]  # from its own site
    assert by_name["Lyari Garment Stitching"]["phones"] == ["+923212345678"]
    assert "website" not in by_name["Saddar Fabric House"]


def test_captcha_on_directory_blocks_the_source(sites_port: int) -> None:
    config = {
        "startUrls": [f"http://captcha-wall.test:{sites_port}/"],
        "itemSelector": ".x",
        "nameSelector": ".y",
        "maxPages": 1,
    }
    job = make_job("directory_crawler", config)
    api = FakeApi(job, TOKEN)
    port = api.start()
    try:
        proc = run_runner(job["id"], port, sites_port)
    finally:
        api.stop()
    assert proc.returncode == 0, proc.stderr[-3000:]
    assert job["status"] == "failed"
    assert api.blocked and "CAPTCHA" in api.blocked[0]["reason"]
    assert not api.ingested


def test_cancelled_job_does_nothing(sites_port: int) -> None:
    job = make_job("places_discovery")
    job["status"] = "cancelled"
    api = FakeApi(job, TOKEN)
    port = api.start()
    try:
        proc = run_runner(job["id"], port, sites_port)
    finally:
        api.stop()
    assert proc.returncode == 0
    assert not api.ingested and not api.patches
