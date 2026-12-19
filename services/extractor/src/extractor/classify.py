"""Rule-based industry categorisation (the first pass; the LLM is the fallback).

Keywords are matched as whole words. Matches in the company name count 3x,
in the page title and description 2x, and in the body text 1x (capped per
keyword so a keyword-stuffed page can't dominate).

confidence = 0.5 * (top / (top + runner-up)) + 0.5 * min(1, top / 6)

so a lead needs both a clear winner and enough evidence to score high.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

LLM_THRESHOLD = 0.7
REVIEW_THRESHOLD = 0.5
BODY_CAP_PER_KEYWORD = 5
FULL_EVIDENCE = 6.0


@dataclass(frozen=True, slots=True)
class Industry:
    slug: str
    name: str
    keywords: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class Classification:
    slug: str | None
    confidence: float
    method: str  # rule | llm
    reason: str


def _count(pattern: re.Pattern[str], text: str) -> int:
    return len(pattern.findall(text)) if text else 0


def classify_by_keywords(industries: list[Industry], name: str, title_meta: str, body: str) -> Classification:
    scores: dict[str, float] = {}
    hits: dict[str, list[str]] = {}
    for ind in industries:
        score = 0.0
        matched: list[str] = []
        for kw in {k.strip().lower() for k in (*ind.keywords, ind.name) if k.strip()}:
            pat = re.compile(rf"(?<![\w]){re.escape(kw)}s?(?![\w])", re.IGNORECASE)
            s = (
                3 * _count(pat, name)
                + 2 * _count(pat, title_meta)
                + min(BODY_CAP_PER_KEYWORD, _count(pat, body))
            )
            if s:
                score += s
                matched.append(kw)
        scores[ind.slug] = score
        hits[ind.slug] = sorted(matched)

    ranked = sorted(scores.items(), key=lambda kv: kv[1], reverse=True)
    if not ranked or ranked[0][1] == 0:
        return Classification(None, 0.0, "rule", "No industry keywords found")
    top_slug, top = ranked[0]
    second = ranked[1][1] if len(ranked) > 1 else 0.0
    confidence = 0.5 * (top / (top + second)) + 0.5 * min(1.0, top / FULL_EVIDENCE)
    return Classification(
        top_slug, round(confidence, 3), "rule", f"Keywords: {', '.join(hits[top_slug][:5])}"
    )
