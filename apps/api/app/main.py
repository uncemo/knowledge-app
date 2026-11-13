import asyncio
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI

from app.auth import require_auth
from app.config import get_settings
from app.db import SessionLocal
from app.routers import ask, entries, suggestions, tags, things
from app.worker import run_forever

_settings = get_settings()

@asynccontextmanager
async def lifespan(_: FastAPI):
    """Keep filing waiting entries for as long as the server is up."""
    worker = asyncio.create_task(run_forever(SessionLocal))
    yield
    worker.cancel()


# Every endpoint that touches data requires the token. Interactive docs are off in production.
app = FastAPI(
    title="Knowledge API",
    lifespan=lifespan,
    docs_url=None if _settings.is_production else "/docs",
    redoc_url=None,
    openapi_url=None if _settings.is_production else "/openapi.json",
)

app.include_router(entries.router, dependencies=[Depends(require_auth)])
app.include_router(things.router, dependencies=[Depends(require_auth)])
app.include_router(ask.router, dependencies=[Depends(require_auth)])
app.include_router(suggestions.router, dependencies=[Depends(require_auth)])
app.include_router(tags.router, dependencies=[Depends(require_auth)])


@app.get("/health")
async def health() -> dict[str, str]:
    """For the host's uptime check. Public, and says nothing about the data."""
    return {"status": "ok"}
