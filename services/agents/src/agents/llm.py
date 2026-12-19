"""Provider-abstracted LLM client.

Phase 1 defines the interface and a deterministic mock used in dev and tests.
Phase 4 adds the Anthropic, OpenAI and Ollama adapters behind the same
interface, selected per tenant through LLM_PROVIDER / LLM_MODEL.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Literal, Protocol

from agents.settings import Settings

Role = Literal["system", "user", "assistant"]


@dataclass(frozen=True, slots=True)
class ChatMessage:
    role: Role
    content: str


@dataclass(frozen=True, slots=True)
class Completion:
    text: str
    input_tokens: int
    output_tokens: int
    model: str


class LLMClient(Protocol):
    provider: str

    async def complete(
        self, messages: list[ChatMessage], *, max_tokens: int = 800, temperature: float = 0.2
    ) -> Completion: ...


class MockLLM:
    """Returns a fixed, schema-valid CRO response. Never calls the network."""

    provider = "mock"

    async def complete(
        self, messages: list[ChatMessage], *, max_tokens: int = 800, temperature: float = 0.2
    ) -> Completion:
        body = {
            "reply_text": "Thanks for your message. A team member will confirm the details shortly.",
            "qualification": {
                "score": 0,
                "interest_level": "none",
                "industry_fit": "fair",
                "intent": "unknown",
                "budget_signal": "unknown",
                "timeline_signal": "unknown",
                "decision_maker": "unknown",
                "rationale": "Mock provider: no real assessment.",
            },
            "action": "escalate",
            "handover_summary": "",
        }
        prompt_chars = sum(len(m.content) for m in messages)
        return Completion(
            text=json.dumps(body), input_tokens=prompt_chars // 4, output_tokens=60, model="mock"
        )


class ProviderNotConfiguredError(RuntimeError):
    pass


def build_llm(settings: Settings) -> LLMClient:
    if settings.llm_provider == "mock":
        return MockLLM()
    raise ProviderNotConfiguredError(
        f"LLM provider '{settings.llm_provider}' arrives in Phase 4. Use LLM_PROVIDER=mock until then."
    )
