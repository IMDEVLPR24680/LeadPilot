from fastapi.testclient import TestClient

from extractor.main import app
from extractor.observability import scrub


def test_metrics_endpoint_reports_request_times_by_route() -> None:
    client = TestClient(app)
    assert client.get("/health").status_code == 200
    body = client.get("/metrics").text
    assert (
        'lp_http_request_duration_seconds_count{method="GET",route="/health",service="extractor",status="200"}'
        in body
    )


def test_error_reports_carry_no_request_or_user_data() -> None:
    event = {
        "message": "boom",
        "request": {"data": "a@b.example"},
        "user": {"email": "a@b.example"},
        "extra": {"x": 1},
    }
    assert scrub(event, {}) == {"message": "boom"}
