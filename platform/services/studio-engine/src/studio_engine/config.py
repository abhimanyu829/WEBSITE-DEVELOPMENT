from functools import lru_cache
from pathlib import Path
from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

DEFAULT_DEV_JWT_SECRET = "dev-studio-engine-jwt-secret-change-me"
MIN_PROD_JWT_SECRET_LEN = 32


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="STUDIO_ENGINE_", extra="ignore")

    environment: str = "development"
    host: str = "127.0.0.1"
    port: int = 8100
    database_url: str = "sqlite+aiosqlite:///./.data/studio-engine.db"
    auto_create_tables: bool = True
    storage_dir: str = "./.data/studio-engine-storage"
    jwt_secret: str = DEFAULT_DEV_JWT_SECRET
    jwt_ttl_seconds: int = 300
    allow_insecure_local: bool = False

    litellm_enabled: bool = True
    default_chat_profile: str = "chat"
    default_coding_profile: str = "coding"
    default_reasoning_profile: str = "reasoning"
    default_fast_profile: str = "fast"
    default_classifier_profile: str = "classifier"
    default_embedding_profile: str = "embedding"
    default_rerank_profile: str = "rerank"

    embedding_dimensions: int = 1536
    embedding_provider: str = "local-hash"
    embedding_api_base: str = ""
    embedding_api_key_env: str = "STUDIO_ENGINE_EMBEDDING_API_KEY"
    embedding_model: str = "text-embedding-3-small"

    classifier_llm_enabled: bool = False
    classifier_confidence_threshold: float = 0.7

    sandbox_provider: str = "local"
    sandbox_ttl_seconds: int = 1800
    sandbox_active_ttl_seconds: int = 7200
    sandbox_timeout_ms: int = 15000
    sandbox_recovery_enabled: bool = True
    sandbox_max_per_org: int = 10
    sandbox_memory_limit_mb: int = 4096
    sandbox_cpu_limit: float = 2.0
    sandbox_disk_limit_mb: int = 10240
    sandbox_process_limit: int = 100

    max_upload_compressed_bytes: int = 500 * 1024 * 1024
    max_upload_uncompressed_bytes: int = 2 * 1024 * 1024 * 1024
    max_zip_ratio: int = 100
    max_zip_entries: int = 50000
    max_zip_depth: int = 20
    max_task_steps: int = 20
    max_repair_retries: int = 2
    task_timeout_seconds: int = 300
    command_timeout_seconds: int = 60
    context_budget_tokens: int = 32000

    allow_playwright: bool = False
    log_level: str = "INFO"
    cors_origins: str = "http://localhost:3000"

    @model_validator(mode="after")
    def _enforce_prod_secrets(self) -> "Settings":
        if self.environment.strip().lower() == "production":
            secret = self.jwt_secret.strip()
            if not secret or secret == DEFAULT_DEV_JWT_SECRET or len(secret) < MIN_PROD_JWT_SECRET_LEN:
                raise ValueError(
                    "STUDIO_ENGINE_JWT_SECRET must be a non-default secret of at least 32 characters in production."
                )
        return self

    @property
    def storage_path(self) -> Path:
        path = Path(self.storage_dir).expanduser().resolve()
        path.mkdir(parents=True, exist_ok=True)
        return path


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()


def reset_settings_cache() -> None:
    get_settings.cache_clear()
