from fastapi.testclient import TestClient

from extractor.connectors import RawListing
from extractor.main import app


def test_health() -> None:
    res = TestClient(app).get("/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok"
    assert body["service"] == "extractor"


def test_raw_listing_records_collection_time() -> None:
    listing = RawListing(name="Acme", source_url="https://acme.example", source_type="crawler")
    assert listing.collected_at.tzinfo is not None
