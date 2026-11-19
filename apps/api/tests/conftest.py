import asyncio
import os

# Before anything from app/ is imported: never let tests read apps/api/.env, which points at the
# real hosted database and holds the real AI keys. Settings then come only from these values.
TEST_DATABASE_URL = os.environ.get(
    "TEST_DATABASE_URL", "postgresql+asyncpg://localhost/knowledge_test"
)
os.environ["DATABASE_URL"] = TEST_DATABASE_URL
os.environ["ENVIRONMENT"] = "development"
for _key in (
    "ANTHROPIC_API_KEY", "VOYAGE_API_KEY", "TRANSCRIBE_API_KEY", "STORAGE_URL", "STORAGE_KEY",
    "API_TOKEN", "SUPABASE_URL", "OWNER_EMAILS", "OWNER_USER_IDS", "OWNER_NAME", "TIMEZONE",
):
    os.environ.pop(_key, None)  # back to the built-in defaults
from app import config as _config  # noqa: E402

_config.Settings.model_config["env_file"] = None

import pytest  # noqa: E402
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker
from sqlalchemy.pool import NullPool

from app.config import get_settings
from app.db import get_db, make_engine
from app.main import app
from app.migrate import apply_migrations, ensure_database
from app.models import Entry
from app.routers.entries import get_entry_runner
from app.services.entries import entry_detail
from app.services.pipeline import process_entry
from app.ai import Services, get_converter, get_storage
from app.storage import LocalStorage
from app.routers.ask import ai_services, maybe_ai_services
from tests.fakes import FakeAsker, FakeConverter, FakeEmbedder, ScriptedMapper, ScriptedSuggester

# Tests need a real Postgres with pgvector (matching is done in SQL). They use their own database.


@pytest.fixture(scope="session")
def _schema():
    async def setup():
        await ensure_database(TEST_DATABASE_URL)
        await apply_migrations(TEST_DATABASE_URL)

    asyncio.run(setup())


@pytest.fixture
async def session_factory(_schema):
    engine = make_engine(TEST_DATABASE_URL, poolclass=NullPool)
    async with engine.begin() as conn:
        await conn.execute(
            text("TRUNCATE entries, things, links, facts, tags, suggestions, agent_log, ai_usage, ai_batches, worker_runs CASCADE")
        )
    yield async_sessionmaker(engine, expire_on_commit=False)
    await engine.dispose()


@pytest.fixture
async def db(session_factory):
    async with session_factory() as session:
        yield session


@pytest.fixture
def embedder():
    return FakeEmbedder()


@pytest.fixture
def converter():
    return FakeConverter()


@pytest.fixture
def storage(tmp_path):
    return LocalStorage(tmp_path / "files")


@pytest.fixture
def asker():
    return FakeAsker()


@pytest.fixture
def suggester():
    return ScriptedSuggester()


@pytest.fixture
def brain():
    from tests.fakes import ScriptedBrain

    return ScriptedBrain()


@pytest.fixture
def services(embedder, converter, storage, asker, suggester, brain):
    """Build the pipeline's services around a given extractor and mapper."""

    def _services(extractor, mapper=None):
        return Services(
            embedder, extractor, mapper or ScriptedMapper(), converter, storage, asker, suggester,
            brain,
        )

    return _services


@pytest.fixture
def add(db, services):
    """Capture one entry and file it with the given extractor. Returns what was filed."""

    async def _add(entry_text, extractor, mapper=None):
        entry = Entry(kind="text", raw_text=entry_text)
        db.add(entry)
        await db.commit()
        entry = await process_entry(db, entry.id, services(extractor, mapper))
        return await entry_detail(db, entry)

    return _add


@pytest.fixture
async def client(session_factory, services, converter, storage):
    """API client with a valid token. Set client.extractor before capturing."""

    async def override_db():
        async with session_factory() as session:
            yield session

    holder = {}

    def override_runner():
        async def run(entry_id):
            async with session_factory() as session:
                await process_entry(session, entry_id, services(holder["extractor"]))

        return run

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_entry_runner] = override_runner
    app.dependency_overrides[get_converter] = lambda: converter
    app.dependency_overrides[get_storage] = lambda: storage
    app.dependency_overrides[ai_services] = lambda: services(holder.get("extractor"))
    app.dependency_overrides[maybe_ai_services] = lambda: services(holder.get("extractor"))
    transport = ASGITransport(app=app)
    headers = {"Authorization": f"Bearer {get_settings().api_token}"}
    async with AsyncClient(transport=transport, base_url="http://test", headers=headers) as c:
        c.set_extractor = lambda extractor: holder.__setitem__("extractor", extractor)
        yield c
    app.dependency_overrides.clear()
