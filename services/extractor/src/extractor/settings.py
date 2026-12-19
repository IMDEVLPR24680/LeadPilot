from functools import lru_cache
from typing import Literal

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

from extractor import __version__


class Settings(BaseSettings):
    """Read from environment variables (and a local .env, if present)."""

    model_config = SettingsConfigDict(env_file=(".env", "../../.env"), extra="ignore")

    app_name: str = "LeadPilot"
    node_env: str = "development"
    dry_run: bool = True
    extractor_port: int = 8001
    log_level: str = "info"

    # Service-to-service
    api_internal_url: str = "http://localhost:4000"
    agents_url: str = "http://localhost:8002"
    internal_service_token: SecretStr = SecretStr("")
    redis_url: str = "redis://localhost:6379"

    # Discovery: Google Places API (New). Only place IDs are stored (Google's terms).
    google_places_api_key: SecretStr = SecretStr("")
    places_mode: Literal["live", "fixture"] = "fixture"
    # Places seen more recently than this are skipped (incremental runs).
    known_place_max_age_days: int = 30

    # Crawling etiquette. The crawler names itself and links to a page about it.
    crawler_contact_url: str = "https://leadpilot.example/bot"
    crawl_delay_seconds: float = 5.0
    max_pages_per_site: int = 5
    email_mx_check: bool = True

    # Fixture mode only: test sites on *.test hosts. In Docker these are network
    # aliases of the fixture-sites container; in pytest they resolve to a local server.
    fixture_sites_port: int | None = None
    fixture_resolve_ip: str | None = None

    @property
    def user_agent(self) -> str:
        return f"LeadPilotBot/{__version__} (+{self.crawler_contact_url})"

    @property
    def fixture_mode(self) -> bool:
        return self.places_mode == "fixture"


@lru_cache
def get_settings() -> Settings:
    return Settings()
