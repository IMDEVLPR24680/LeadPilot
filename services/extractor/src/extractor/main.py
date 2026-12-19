from typing import Literal

from fastapi import FastAPI
from pydantic import BaseModel

from extractor import __version__
from extractor.settings import get_settings


class Health(BaseModel):
    status: Literal["ok"]
    service: str
    version: str
    dry_run: bool


app = FastAPI(title="LeadPilot Extractor", version=__version__, docs_url="/docs", redoc_url=None)


@app.get("/health", response_model=Health)
def health() -> Health:
    return Health(status="ok", service="extractor", version=__version__, dry_run=get_settings().dry_run)
