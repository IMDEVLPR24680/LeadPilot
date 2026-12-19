from functools import lru_cache
from typing import Literal

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=(".env", "../../.env"), extra="ignore")

    app_name: str = "LeadPilot"
    dry_run: bool = True
    agents_port: int = 8002
    llm_provider: Literal["anthropic", "openai", "ollama", "mock"] = "mock"
    llm_model: str = ""
    anthropic_api_key: SecretStr | None = None
    openai_api_key: SecretStr | None = None
    ollama_base_url: str = "http://localhost:11434"
    # Shared secret for service-to-service calls.
    internal_service_token: SecretStr | None = None


@lru_cache
def get_settings() -> Settings:
    return Settings()
