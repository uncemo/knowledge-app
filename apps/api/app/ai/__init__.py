"""AI clients. Everything else depends on small protocols only, so tests swap in fakes and
never call a real model."""

import asyncio
from dataclasses import dataclass
from functools import lru_cache
from typing import Literal, Protocol

import voyageai
from anthropic import AsyncAnthropic

from app.ai.agent import Brain, ClaudeBrain
from app.ai.ask import Asker, ClaudeAsker
from app.ai.convert import ClaudeConverter, Converter
from app.ai.extraction import ClaudeExtractor, Extractor
from app.ai.mapping import ClaudeMapper, Mapper
from app.ai.suggest import ClaudeSuggester, Suggester
from app.config import EMBEDDING_DIM, get_settings
from app.storage import LocalStorage, Storage, SupabaseStorage

InputType = Literal["document", "query"]

# Seconds to wait after each rate-limit reply from the embeddings service.
RATE_LIMIT_WAITS = (21, 21, 30)


class Embedder(Protocol):
    async def embed(self, texts: list[str], input_type: InputType) -> list[list[float]]: ...


class VoyageEmbedder:
    def __init__(self, client: voyageai.AsyncClient, model: str):
        self._client = client
        self._model = model
        # One request at a time: several entries arriving together would otherwise all hit
        # the rate limit at once and all fail.
        self._turn = asyncio.Lock()

    async def embed(self, texts: list[str], input_type: InputType) -> list[list[float]]:
        if not texts:
            return []
        # Voyage allows very few requests a minute on some accounts. Wait and try again
        # rather than failing the entry.
        async with self._turn:
            for wait in (*RATE_LIMIT_WAITS, None):
                try:
                    result = await self._client.embed(
                        texts,
                        model=self._model,
                        input_type=input_type,
                        output_dimension=EMBEDDING_DIM,
                    )
                    return result.embeddings
                except voyageai.error.RateLimitError:
                    if wait is None:
                        raise
                    await asyncio.sleep(wait)
        raise AssertionError("unreachable")


@lru_cache
def get_embedder() -> Embedder:
    settings = get_settings()
    client = voyageai.AsyncClient(api_key=settings.voyage_api_key or None, max_retries=2)
    return VoyageEmbedder(client, settings.embedding_model)


@lru_cache
def get_extractor() -> Extractor:
    settings = get_settings()
    client = AsyncAnthropic(api_key=settings.anthropic_api_key or None)
    return ClaudeExtractor(client, settings.extraction_model)


@lru_cache
def get_mapper() -> Mapper:
    settings = get_settings()
    # The whole map goes into one request, and the map model can think for a while.
    client = AsyncAnthropic(api_key=settings.anthropic_api_key or None, timeout=900.0)
    return ClaudeMapper(client, settings.map_model)


@lru_cache
def get_converter() -> Converter:
    settings = get_settings()
    client = AsyncAnthropic(api_key=settings.anthropic_api_key or None)
    return ClaudeConverter(
        client,
        settings.reader_model,
        transcribe_url=settings.transcribe_url,
        transcribe_model=settings.transcribe_model,
        transcribe_key=settings.transcribe_api_key,
    )


@lru_cache
def get_storage() -> Storage | None:
    """Hosted storage when configured, a local folder in development, nothing in production."""
    settings = get_settings()
    if settings.storage_url and settings.storage_key:
        return SupabaseStorage(settings.storage_url, settings.storage_key, settings.storage_bucket)
    if settings.is_production:
        return None  # a hosted server's own disk is wiped on every deploy
    return LocalStorage(settings.storage_dir)


@dataclass
class Services:
    """Everything the pipeline needs from outside the database."""

    embedder: Embedder
    extractor: Extractor
    mapper: Mapper
    converter: Converter | None = None
    storage: Storage | None = None
    asker: Asker | None = None
    suggester: Suggester | None = None
    brain: Brain | None = None


@lru_cache
def get_services() -> Services:
    settings = get_settings()
    key = settings.anthropic_api_key or None
    return Services(
        get_embedder(),
        get_extractor(),
        get_mapper(),
        get_converter(),
        get_storage(),
        ClaudeAsker(AsyncAnthropic(api_key=key), settings.ask_model),
        # Suggestions look across the map, so they use the same model that draws the lines.
        ClaudeSuggester(AsyncAnthropic(api_key=key, timeout=900.0), settings.map_model),
        ClaudeBrain(AsyncAnthropic(api_key=key), settings.agent_model),
    )
