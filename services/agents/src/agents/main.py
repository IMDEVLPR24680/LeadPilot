import hmac
import logging
from typing import Annotated, Literal

from fastapi import FastAPI, Header, HTTPException, status
from pydantic import BaseModel

from agents import __version__
from agents.categorise import (
    CategoriseRequest,
    CategoriseResult,
    ProviderNotConfiguredError,
    build_categoriser,
)
from agents.settings import get_settings

log = logging.getLogger(__name__)


class Health(BaseModel):
    status: Literal["ok"]
    service: str
    version: str
    dry_run: bool
    llm_provider: str


app = FastAPI(title="LeadPilot Agents", version=__version__, docs_url="/docs", redoc_url=None)


@app.get("/health", response_model=Health)
def health() -> Health:
    s = get_settings()
    return Health(
        status="ok", service="agents", version=__version__, dry_run=s.dry_run, llm_provider=s.llm_provider
    )


def _check_token(given: str | None) -> None:
    token = get_settings().internal_service_token
    expected = token.get_secret_value() if token else ""
    if not expected or not given or not hmac.compare_digest(given.encode(), expected.encode()):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Service token missing or wrong")


@app.post("/classify", response_model=CategoriseResult)
def classify(
    req: CategoriseRequest, x_service_token: Annotated[str | None, Header()] = None
) -> CategoriseResult:
    """Extractor -> agents: industry for a lead the keyword rule couldn't place (Appendix B prompt)."""
    _check_token(x_service_token)
    try:
        categoriser = build_categoriser(get_settings())
    except ProviderNotConfiguredError as err:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, str(err)) from err
    try:
        return categoriser.categorise(req)
    except Exception as err:
        log.exception("Categorisation failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Categorisation failed") from err
