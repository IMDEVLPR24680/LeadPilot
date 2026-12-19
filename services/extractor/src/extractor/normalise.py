"""Normalisation: phones to E.164, emails lowercased and validated, URLs to domains.

The API normalises again before computing the dedupe hash; doing it here too
means bad values are dropped before they leave the extractor.
"""

from __future__ import annotations

from functools import lru_cache
from urllib.parse import urlsplit

import phonenumbers
import tldextract
from email_validator import EmailNotValidError, validate_email

# Bundled public-suffix snapshot only: no network fetch at runtime.
_tld = tldextract.TLDExtract(suffix_list_urls=(), cache_dir=None)

# Addresses that show up in page source but aren't the company's.
_IGNORED_EMAIL_DOMAINS = {
    "example.com",
    "example.org",
    "sentry.io",
    "wixpress.com",
    "sentry-next.wixpress.com",
    "domain.com",
    "email.com",
}
_IMAGE_SUFFIXES = (".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg")


def hostname(url: str) -> str | None:
    try:
        host = urlsplit(url if "://" in url else f"http://{url}").hostname
    except ValueError:
        return None
    return host.rstrip(".").lower() if host else None


def normalise_domain(url: str | None) -> str | None:
    """Registrable domain (`www.shop.example.co.uk` → `example.co.uk`).

    Hosts on suffixes outside the public list (`.test`, `.local`) keep their
    host name without `www.`.
    """
    if not url:
        return None
    host = hostname(url)
    if not host or "." not in host:
        return None
    parts = _tld(host)
    if parts.suffix and parts.domain:
        return f"{parts.domain}.{parts.suffix}"
    return host.removeprefix("www.")


def normalise_phone(raw: str | None, region: str | None) -> str | None:
    if not raw:
        return None
    try:
        parsed = phonenumbers.parse(raw.strip(), (region or "").upper() or None)
    except phonenumbers.NumberParseException:
        return None
    if not phonenumbers.is_valid_number(parsed):
        return None
    return phonenumbers.format_number(parsed, phonenumbers.PhoneNumberFormat.E164)


@lru_cache(maxsize=4096)
def _validate_email(raw: str, check_mx: bool, allow_test_domains: bool) -> str | None:
    try:
        result = validate_email(raw, check_deliverability=check_mx, test_environment=allow_test_domains)
    except EmailNotValidError:
        return None
    return result.normalized.lower()


def normalise_email(raw: str | None, *, check_mx: bool, allow_test_domains: bool = False) -> str | None:
    """Lowercased, syntax-checked and (optionally) MX-checked address, or None."""
    if not raw:
        return None
    email = raw.strip().lower().removeprefix("mailto:").split("?")[0]
    if not email or email.endswith(_IMAGE_SUFFIXES) or len(email) > 254:
        return None
    domain = email.rsplit("@", 1)[-1]
    if domain in _IGNORED_EMAIL_DOMAINS:
        return None
    return _validate_email(email, check_mx, allow_test_domains)
