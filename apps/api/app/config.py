import logging
from functools import lru_cache
from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

EMBEDDING_DIM = 1024  # fixed by the vector(1024) columns in migrations/0001_init.sql
DEV_API_TOKEN = "dev-token-change-me"

log = logging.getLogger(__name__)


def _known_timezone(name: str) -> bool:
    try:
        ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError):
        return False
    return True


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    environment: Literal["development", "production"] = "development"

    database_url: str = "postgresql+asyncpg://localhost/knowledge"

    # Single user: one bearer token protects every endpoint (the assistant link and scripts use it).
    api_token: str = DEV_API_TOKEN

    # The app signs in with Supabase Auth (Apple, Google, email code). Its sign-ins are accepted
    # only for these addresses (comma separated). Either left empty: only API_TOKEN works.
    supabase_url: str = ""
    owner_emails: str = ""
    # Once the owner has signed in: their Supabase user id(s). Then only that account gets in, even
    # if someone else ever ends up with a session carrying the same email.
    owner_user_ids: str = ""

    # Left empty, the SDKs fall back to their own lookup (ANTHROPIC_API_KEY / VOYAGE_API_KEY env).
    anthropic_api_key: str = ""
    voyage_api_key: str = ""

    # Three roles, three models:
    #   map        draws and updates every line, shown the part of the map relevant to each entry
    #   extraction files each entry: things, facts, tags
    #   ask        answers questions over the map (M3)
    map_model: str = "claude-fable-5-2"
    extraction_model: str = "claude-opus-5-5"
    ask_model: str = "claude-sonnet-5-5"
    # The agent in the box: files notes, answers, and changes the map on my say-so.
    agent_model: str = "claude-sonnet-5-5"
    # Reads photos, scanned PDFs and web pages into text before filing.
    reader_model: str = "claude-sonnet-5-5"
    embedding_model: str = "voyage-4"
    # Short, simple notes ("met Zed at lunch") are filed and mapped by this cheaper model
    # instead. Empty turns it off.
    light_model: str = "claude-sonnet-5-5"
    light_note_chars: int = 400
    light_note_things: int = 4

    # Voice notes: any OpenAI-compatible transcription endpoint. Off until the key is set.
    transcribe_api_key: str = ""
    transcribe_url: str = "https://api.openai.com/v1/audio/transcriptions"
    transcribe_model: str = "gpt-4o-mini-transcribe"

    # Original files (photos, audio, PDFs). Hosted: a private Supabase Storage bucket.
    # Without these, development uses the local folder below and production refuses files.
    storage_url: str = ""
    storage_key: str = ""
    storage_bucket: str = "entries"
    storage_dir: str = "./files"
    max_upload_mb: int = 25

    # What my own page is called. "I", "me" and "my" in entries point to it.
    owner_name: str = "Me"
    # What the agent's own page is called. Its opinions hang off it.
    agent_name: str = "Agent"

    # IANA name, e.g. "Europe/London". Decides what "today" means for an entry.
    # Empty = the machine's local timezone.
    timezone: str = ""

    # The server retries waiting and failed entries by itself: how often, and how many tries each.
    retry_minutes: int = 5
    max_attempts: int = 5

    # How often the server looks across the map for new suggestions by itself. 0 = never.
    suggest_every_hours: int = 24

    # How many existing things are shown to the model for matching.
    candidate_limit: int = 25

    # How many things the map model is shown per entry (the relevant part of the map).
    map_limit: int = 60

    @property
    def ai_configured(self) -> bool:
        """Both AI keys are present. Without them entries wait instead of failing."""
        return bool(self.anthropic_api_key and self.voyage_api_key)

    @property
    def owners(self) -> frozenset[str]:
        return frozenset(e.strip().lower() for e in self.owner_emails.split(",") if e.strip())

    @property
    def owner_ids(self) -> frozenset[str]:
        return frozenset(i.strip().lower() for i in self.owner_user_ids.split(",") if i.strip())

    @property
    def is_production(self) -> bool:
        return self.environment == "production"

    @model_validator(mode="after")
    def _check_timezone(self) -> "Settings":
        """A misspelt TIMEZONE would make every entry fail to file."""
        if self.timezone and not _known_timezone(self.timezone):
            if self.is_production:
                raise ValueError(
                    f"TIMEZONE {self.timezone!r} is not a timezone name; use one like Europe/London, "
                    "or leave it empty for the server's own"
                )
            log.warning("TIMEZONE %r is not a timezone name; using the local timezone", self.timezone)
            self.timezone = ""
        return self

    @model_validator(mode="after")
    def _refuse_unsafe_production(self) -> "Settings":
        if not self.is_production:
            return self
        problems = []
        if self.api_token == DEV_API_TOKEN or len(self.api_token) < 32:
            problems.append("API_TOKEN must be a long random secret (32+ characters)")
        if "localhost" in self.database_url:
            problems.append("DATABASE_URL still points at the local default")
        if problems:
            raise ValueError("Unsafe production config: " + "; ".join(problems))
        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()
