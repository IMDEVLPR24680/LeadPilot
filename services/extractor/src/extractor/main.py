import hmac
import uuid
from typing import Annotated, Literal

from fastapi import FastAPI, Header, HTTPException, status
from pydantic import BaseModel

from extractor import __version__
from extractor.observability import setup as setup_observability
from extractor.settings import get_settings


class Health(BaseModel):
    status: Literal["ok"]
    service: str
    version: str
    dry_run: bool
    places_mode: str


class Accepted(BaseModel):
    job_id: str
    queued: bool


app = FastAPI(title="LeadPilot Extractor", version=__version__, docs_url="/docs", redoc_url=None)
setup_observability(app, "extractor")


@app.get("/health", response_model=Health)
def health() -> Health:
    s = get_settings()
    return Health(
        status="ok", service="extractor", version=__version__, dry_run=s.dry_run, places_mode=s.places_mode
    )


def _check_token(given: str | None) -> None:
    expected = get_settings().internal_service_token.get_secret_value()
    if not expected or not given or not hmac.compare_digest(given.encode(), expected.encode()):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Service token missing or wrong")


@app.post("/jobs/{job_id}/run", response_model=Accepted, status_code=status.HTTP_202_ACCEPTED)
def run(job_id: uuid.UUID, x_service_token: Annotated[str | None, Header()] = None) -> Accepted:
    """API → extractor: queue a job on the Celery worker. The worker reads the job from the API."""
    _check_token(x_service_token)
    from extractor.worker import run_job  # imported lazily: the web process doesn't need Celery at import

    try:
        run_job.delay(str(job_id))
    except Exception as err:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, f"Job queue unavailable: {err}") from err
    return Accepted(job_id=str(job_id), queued=True)
