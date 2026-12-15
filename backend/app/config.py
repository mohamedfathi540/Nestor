import logging
import secrets
from functools import lru_cache
from pathlib import Path
from typing import Optional

from pydantic_settings import BaseSettings, SettingsConfigDict

logger = logging.getLogger("nestor.config")

_ROOT_ENV = Path(__file__).resolve().parent.parent.parent / ".env"
_EPHEMERAL_JWT_SECRET: Optional[str] = None


class Settings(BaseSettings):
    APP_ENV: str = "development"
    DB_PATH: str = "/app/data/patternnest.db"
    CORS_ORIGINS: str = (
        "http://localhost:8085,http://localhost:5185,"
        "http://127.0.0.1:8085,http://127.0.0.1:5185"
    )

    # JWT Authentication
    JWT_SECRET: Optional[str] = None
    JWT_EXPIRE_MINUTES: int = 60

    # Brevo Transactional Email
    BREVO_API_KEY: Optional[str] = None
    SENDER_EMAIL: Optional[str] = None
    SENDER_NAME: Optional[str] = "Nestor"
    FRONTEND_URL: Optional[str] = "http://localhost:8085"

    # Sparrow (jagua-rs) continuous-geometry nesting engine
    SPARROW_BIN: str = "/usr/local/bin/sparrow"
    SPARROW_DEFAULT_TIME_SEC: int = 15
    SPARROW_MAX_TIME_SEC: int = 120

    model_config = SettingsConfigDict(
        env_file=str(_ROOT_ENV),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    def get_jwt_secret(self) -> str:
        global _EPHEMERAL_JWT_SECRET
        if self.JWT_SECRET and self.JWT_SECRET.strip():
            return self.JWT_SECRET.strip()
        if self.APP_ENV.lower() == "production":
            raise RuntimeError(
                "JWT_SECRET must be configured in environment variables when APP_ENV=production"
            )
        if _EPHEMERAL_JWT_SECRET is None:
            logger.warning(
                "JWT_SECRET is not set; generating an ephemeral development secret. "
                "Set JWT_SECRET in .env to persist sessions across restarts."
            )
            _EPHEMERAL_JWT_SECRET = secrets.token_hex(32)
        return _EPHEMERAL_JWT_SECRET

    def get_cors_origins(self) -> list[str]:
        return [o.strip() for o in self.CORS_ORIGINS.split(",") if o.strip()]


@lru_cache()
def get_settings() -> Settings:
    return Settings()
