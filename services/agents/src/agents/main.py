from typing import Literal

from fastapi import FastAPI
from pydantic import BaseModel

from agents import __version__
from agents.settings import get_settings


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
