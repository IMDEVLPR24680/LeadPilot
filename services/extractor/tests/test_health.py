from fastapi.testclient import TestClient

from extractor.main import app
from extractor.settings import get_settings

client = TestClient(app)


def test_health() -> None:
    res = client.get("/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok"
    assert body["service"] == "extractor"


def test_run_requires_service_token() -> None:
    job = "6f1c2b9e-1d2a-4b9e-9a51-6c0f2d3b4a5e"
    assert client.post(f"/jobs/{job}/run").status_code == 401
    assert client.post(f"/jobs/{job}/run", headers={"X-Service-Token": "wrong"}).status_code == 401


def test_run_rejects_non_uuid_job_ids() -> None:
    token = get_settings().internal_service_token.get_secret_value() or "x"
    assert client.post("/jobs/not-a-uuid/run", headers={"X-Service-Token": token}).status_code == 422


def test_user_agent_names_the_bot() -> None:
    ua = get_settings().user_agent
    assert ua.startswith("LeadPilotBot/") and "(+http" in ua
