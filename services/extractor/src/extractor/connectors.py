"""Connector interface for lead sources.

Phase 2 ships a Google Places API connector and a polite crawler template.
Every connector must honour robots.txt and the site's Terms of Service, rate
limit per domain, identify itself with a clear User-Agent, back off on
429/403, and raise SourceBlockedError on a CAPTCHA so the admin can switch
that source to a licensed provider. No CAPTCHA solving or block evasion.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Literal, Protocol

SourceType = Literal["provider_api", "crawler"]


@dataclass(frozen=True, slots=True)
class RawListing:
    name: str
    source_url: str
    source_type: SourceType
    website: str | None = None
    email: str | None = None
    phone: str | None = None
    city: str | None = None
    country: str | None = None
    raw_category: str | None = None
    snippet: str | None = None
    collected_at: datetime = field(default_factory=lambda: datetime.now(UTC))


class SourceBlockedError(Exception):
    """The source showed a CAPTCHA or blocked us. Mark it `blocked` and alert an admin."""


class Connector(Protocol):
    name: str
    source_type: SourceType

    async def fetch(self, query: str, industry: str | None, location: str | None) -> list[RawListing]: ...
