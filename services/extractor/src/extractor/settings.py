from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Read from environment variables (and a local .env, if present)."""

    model_config = SettingsConfigDict(env_file=(".env", "../../.env"), extra="ignore")

    app_name: str = "LeadPilot"
    node_env: str = "development"
    dry_run: bool = True
    extractor_port: int = 8001
    log_level: str = "info"
    # Identifies the crawler honestly to every site it visits (Phase 2).
    crawler_user_agent: str = "LeadPilotBot/0.1 (+https://example.com/bot)"


@lru_cache
def get_settings() -> Settings:
    return Settings()
