import pytest

from extractor.classify import Industry, classify_by_keywords
from extractor.extract import company_name, contact_links, extract_page, is_captcha
from extractor.normalise import normalise_domain, normalise_email, normalise_phone

INDUSTRIES = [
    Industry(
        "textile",
        "Textile",
        ("textile", "fabric", "garment", "apparel", "yarn", "denim", "knitwear", "weaving"),
    ),
    Industry("medical", "Medical", ("hospital", "clinic", "pharma", "medical", "diagnostic", "surgical")),
    Industry("it", "IT", ("software", "it services", "cloud", "saas")),
    Industry("retail", "Retail", ("retail", "store", "shop", "mart")),
]


@pytest.mark.parametrize(
    ("url", "expected"),
    [
        ("https://www.example.com/contact", "example.com"),
        ("shop.example.co.uk", "example.co.uk"),
        ("http://WWW.Alpha-Textiles.COM.PK", "alpha-textiles.com.pk"),
        ("http://www.alpha-textiles.test:8080/", "alpha-textiles.test"),
        ("localhost", None),
        (None, None),
    ],
)
def test_normalise_domain(url: str | None, expected: str | None) -> None:
    assert normalise_domain(url) == expected


def test_normalise_phone() -> None:
    assert normalise_phone("021 3456 7890", "PK") == "+922134567890"
    assert normalise_phone("+92 300 1234567", None) == "+923001234567"
    assert normalise_phone("12345", "PK") is None
    assert normalise_phone("call us", "PK") is None


def test_normalise_email() -> None:
    assert normalise_email(" Sales@Alpha.COM ", check_mx=False) == "sales@alpha.com"
    assert normalise_email("mailto:info@alpha.com?subject=hi", check_mx=False) == "info@alpha.com"
    assert normalise_email("logo@2x.png", check_mx=False) is None
    assert normalise_email("someone@example.com", check_mx=False) is None
    assert normalise_email("not-an-email", check_mx=False) is None
    # .test is a reserved domain: allowed only for fixtures
    assert normalise_email("a@b.test", check_mx=False) is None
    assert normalise_email("a@b.test", check_mx=False, allow_test_domains=True) == "a@b.test"


HOME = """<html><head><title>Home | Alpha Textiles</title>
<meta name="description" content="Denim fabric mill">
<link rel="canonical" href="/"></head>
<body><a href="/contact">Contact us</a> <a href="https://elsewhere.com/contact">Partner</a>
<a href="mailto:Sales@alpha.com">mail</a> <a href="tel:+922134567890">call</a>
<p>Office: 021 3512 3456. Write to info@alpha.com</p>
<script>var x="hidden@alpha.com"</script></body></html>"""


def test_extract_page() -> None:
    page = extract_page(HOME, "https://www.alpha.com/", "PK")
    assert page.title == "Home | Alpha Textiles"
    assert page.description == "Denim fabric mill"
    assert page.canonical == "https://www.alpha.com/"
    assert page.emails == ["sales@alpha.com", "info@alpha.com"]
    assert page.phones == ["+922134567890", "+922135123456"]
    assert page.contact_links == ["https://www.alpha.com/contact"]
    assert "hidden@alpha.com" not in page.text


def test_company_name() -> None:
    page = extract_page(HOME, "https://www.alpha.com/", "PK")
    assert company_name(page, "https://www.alpha.com/") == "Alpha Textiles"
    bare = extract_page("<html><title>Home</title></html>", "https://crescent-yarn.com/", None)
    assert company_name(bare, "https://crescent-yarn.com/") == "Crescent Yarn"


def test_contact_links_stay_on_site() -> None:
    from parsel import Selector

    html = '<a href="/about">About</a><a href="mailto:x@y.com">Contact</a><a href="https://other.com/contact">c</a>'
    assert contact_links(Selector(text=html), "https://a.com/") == ["https://a.com/about"]


def test_captcha_detection() -> None:
    assert is_captcha('<div class="g-recaptcha"></div>')
    assert is_captcha("", {"cf-mitigated": "challenge"})
    assert not is_captcha("<p>Contact our sales team</p>")


def test_classify_clear_winner() -> None:
    result = classify_by_keywords(
        INDUSTRIES, "Alpha Textiles", "Denim fabric mill", "yarn weaving garment fabric"
    )
    assert result.slug == "textile"
    assert result.confidence >= 0.7
    assert "denim" in result.reason


def test_classify_weak_evidence_is_low_confidence() -> None:
    result = classify_by_keywords(INDUSTRIES, "Harbour Trading", "", "we ship many goods including fabric")
    assert result.slug == "textile"
    assert result.confidence < 0.7


def test_classify_mixed_evidence_lowers_confidence() -> None:
    mixed = classify_by_keywords(INDUSTRIES, "Acme", "", "fabric fabric medical medical")
    assert mixed.confidence < 0.7


def test_classify_nothing() -> None:
    result = classify_by_keywords(INDUSTRIES, "Acme", "", "nothing relevant here")
    assert result.slug is None
    assert result.confidence == 0.0


def test_keywords_match_whole_words_only() -> None:
    result = classify_by_keywords(INDUSTRIES, "Shopify Partners", "", "")
    assert result.slug is None  # "shop" must not match inside "Shopify"
