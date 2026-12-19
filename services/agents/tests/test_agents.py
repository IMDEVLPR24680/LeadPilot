import json

import pytest
from fastapi.testclient import TestClient

from agents.llm import ChatMessage, MockLLM, ProviderNotConfiguredError, build_llm
from agents.main import app
from agents.settings import Settings


def test_health() -> None:
    res = TestClient(app).get("/health")
    assert res.status_code == 200
    assert res.json()["service"] == "agents"


async def test_mock_llm_returns_schema_shaped_json() -> None:
    out = await MockLLM().complete([ChatMessage(role="user", content="hello")])
    body = json.loads(out.text)
    assert set(body) == {"reply_text", "qualification", "action", "handover_summary"}
    assert body["action"] == "escalate"


def test_build_llm_defaults_to_mock() -> None:
    assert build_llm(Settings(llm_provider="mock")).provider == "mock"


def test_real_providers_not_wired_yet() -> None:
    with pytest.raises(ProviderNotConfiguredError):
        build_llm(Settings(llm_provider="anthropic"))
