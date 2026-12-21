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
from agents.cro import CroRequest, CroResponse, InvalidAgentOutputError, build_cro_agent
from agents.observability import setup as setup_observability
from agents.personalise import PersonaliseRequest, PersonaliseResult, build_personaliser
from agents.settings import get_settings

log = logging.getLogger(__name__)


class Health(BaseModel):
    status: Literal["ok"]
    service: str
    version: str
    dry_run: bool
    llm_provider: str


app = FastAPI(title="LeadPilot Agents", version=__version__, docs_url="/docs", redoc_url=None)
setup_observability(app, "agents")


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


@app.post("/personalise", response_model=PersonaliseResult)
def personalise(
    req: PersonaliseRequest, x_service_token: Annotated[str | None, Header()] = None
) -> PersonaliseResult:
    """API -> agents: the optional one-sentence opener for an outreach email (brief 6.2).

    A null line is a normal answer: the email is sent without it.
    """
    _check_token(x_service_token)
    try:
        personaliser = build_personaliser(get_settings())
    except ProviderNotConfiguredError as err:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, str(err)) from err
    try:
        return personaliser.personalise(req)
    except Exception as err:
        log.exception("Personalisation failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Personalisation failed") from err


@app.post("/cro/respond", response_model=CroResponse)
def cro_respond(req: CroRequest, x_service_token: Annotated[str | None, Header()] = None) -> CroResponse:
    """API -> agents: the CRO agent's next turn (brief 6.4). 422 means the model's answer
    didn't validate: the API retries once, then escalates to a person."""
    _check_token(x_service_token)
    try:
        agent = build_cro_agent(get_settings())
    except ProviderNotConfiguredError as err:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, str(err)) from err
    try:
        return agent.respond(req)
    except InvalidAgentOutputError as err:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(err)) from err
    except Exception as err:
        log.exception("CRO agent failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "CRO agent failed") from err
