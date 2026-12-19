"""Pulls lead fields out of a company's own web pages. Pure functions; no I/O."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from urllib.parse import urljoin, urlsplit

import phonenumbers
from parsel import Selector

from extractor.normalise import hostname, normalise_domain, normalise_phone

EMAIL_RE = re.compile(r"[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+", re.IGNORECASE)
CONTACT_LINK_RE = re.compile(
    r"contact|about|impressum|reach[-_ ]?us|get[-_ ]?in[-_ ]?touch|company", re.IGNORECASE
)
TITLE_SPLIT_RE = re.compile(r"\s+[|\-\u2013\u2014:\u00b7\u2022]\s+")  # | - en/em dash : middle dot bullet
GENERIC_TITLES = {
    "home",
    "homepage",
    "home page",
    "welcome",
    "index",
    "official website",
    "contact",
    "contact us",
}

# Signs that a page is a CAPTCHA or bot challenge. We never try to get past one:
# the site is skipped (or the source marked blocked) and an admin is told.
CAPTCHA_MARKERS = (
    "g-recaptcha",
    "recaptcha/api.js",
    "h-captcha",
    "hcaptcha.com",
    "cf-challenge",
    "challenge-platform",
    "cf-turnstile",
    "captcha-delivery.com",
    "are you a robot",
    "verify you are human",
)


def is_captcha(body: str, headers: dict[str, str] | None = None) -> bool:
    if headers and headers.get("cf-mitigated", "").lower() == "challenge":
        return True
    lowered = body[:200_000].lower()
    return any(m in lowered for m in CAPTCHA_MARKERS)


@dataclass(slots=True)
class PageData:
    url: str
    title: str = ""
    description: str = ""
    site_name: str = ""
    canonical: str | None = None
    text: str = ""
    emails: list[str] = field(default_factory=list)
    phones: list[str] = field(default_factory=list)
    contact_links: list[str] = field(default_factory=list)


def _clean(s: str | None) -> str:
    return re.sub(r"\s+", " ", s or "").strip()


def visible_text(sel: Selector, limit: int = 20_000) -> str:
    parts = sel.xpath(
        "//body//text()[not(ancestor::script) and not(ancestor::style) and not(ancestor::noscript)]"
    ).getall()
    return _clean(" ".join(parts))[:limit]


def extract_page(html: str, url: str, region: str | None) -> PageData:
    sel = Selector(text=html)
    page = PageData(url=url)
    page.title = _clean(sel.xpath("//title/text()").get())[:300]
    page.description = _clean(
        sel.xpath("//meta[@name='description']/@content").get()
        or sel.xpath("//meta[@property='og:description']/@content").get()
    )[:500]
    page.site_name = _clean(
        sel.xpath("//meta[@property='og:site_name']/@content").get()
        or sel.xpath("//meta[@name='application-name']/@content").get()
    )[:200]
    canonical = sel.xpath("//link[@rel='canonical']/@href").get()
    page.canonical = urljoin(url, canonical) if canonical else None
    page.text = visible_text(sel)

    emails: list[str] = []
    for href in sel.xpath("//a[starts-with(translate(@href,'MAILTO','mailto'),'mailto:')]/@href").getall():
        emails.append(href.split(":", 1)[1].split("?")[0])
    emails.extend(EMAIL_RE.findall(page.text))
    page.emails = list(dict.fromkeys(e.strip().lower() for e in emails if e))

    phones: list[str] = []
    for href in sel.xpath("//a[starts-with(@href,'tel:')]/@href").getall():
        e164 = normalise_phone(href[4:], region)
        if e164:
            phones.append(e164)
    if region:
        for match in phonenumbers.PhoneNumberMatcher(
            page.text, region.upper(), leniency=phonenumbers.Leniency.VALID
        ):
            phones.append(phonenumbers.format_number(match.number, phonenumbers.PhoneNumberFormat.E164))
    page.phones = list(dict.fromkeys(phones))

    page.contact_links = contact_links(sel, url)
    return page


def contact_links(sel: Selector, base_url: str, limit: int = 4) -> list[str]:
    """Same-site links that look like contact or about pages."""
    base_domain = normalise_domain(base_url)
    found: list[str] = []
    for a in sel.xpath("//a[@href]"):
        href = a.xpath("@href").get() or ""
        text = _clean(" ".join(a.xpath(".//text()").getall()))
        if not (CONTACT_LINK_RE.search(href) or CONTACT_LINK_RE.search(text)):
            continue
        absolute = urljoin(base_url, href).split("#")[0]
        if urlsplit(absolute).scheme not in ("http", "https"):
            continue
        if normalise_domain(absolute) != base_domain or absolute.rstrip("/") == base_url.rstrip("/"):
            continue
        if absolute not in found:
            found.append(absolute)
        if len(found) >= limit:
            break
    return found


def company_name(home: PageData, url: str) -> str:
    """The name the site gives itself: og:site_name, else the most specific title part, else the domain."""
    if home.site_name:
        return home.site_name
    host = hostname(url) or url
    label = (normalise_domain(url) or host).split(".")[0]
    domain_words = {w for w in re.split(r"[-_]+", label.lower()) if w}
    parts = [
        p.strip()
        for p in TITLE_SPLIT_RE.split(home.title)
        if p.strip() and p.strip().lower() not in GENERIC_TITLES and len(p.strip()) <= 120
    ]
    if parts:
        # "Name | tagline" or "tagline | Name": the part sharing most words with the domain wins.
        def overlap(part: str) -> int:
            return len(domain_words & {w for w in re.split(r"[^a-z0-9]+", part.lower()) if w})

        return max(parts, key=lambda p: (overlap(p), -parts.index(p)))
    return " ".join(w.capitalize() for w in domain_words_in_order(label)) or host


def domain_words_in_order(label: str) -> list[str]:
    return [w for w in re.split(r"[-_]+", label) if w]
