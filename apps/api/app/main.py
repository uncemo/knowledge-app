import asyncio
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware

from app.auth import require_auth
from app.config import get_settings
from app.db import SessionLocal
from app.guard import Guard
from app.routers import ask, entries, suggestions, tags, things, usage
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

# Turn away strangers and oversized bodies before anything reads the body (see app/guard.py).
# Added first, so it sits inside CORS: browsers' preflight checks still get their answer.
app.add_middleware(Guard)

# Only for the app's web build while developing on this computer. The phone app does not need it,
# and every call still needs the token.
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"http://(localhost|127\.0\.0\.1)(:\d+)?",
    allow_methods=["GET", "POST"],
    allow_headers=["Authorization", "Content-Type"],
)

# Answers bigger than 1 KB go compressed when the app asks for it (the phone always does): the
# map's /graph is mostly repeated ids and shrinks about tenfold.
app.add_middleware(GZipMiddleware, minimum_size=1024, compresslevel=5)

app.include_router(entries.router, dependencies=[Depends(require_auth)])
app.include_router(things.router, dependencies=[Depends(require_auth)])
app.include_router(ask.router, dependencies=[Depends(require_auth)])
app.include_router(suggestions.router, dependencies=[Depends(require_auth)])
app.include_router(tags.router, dependencies=[Depends(require_auth)])
app.include_router(usage.router, dependencies=[Depends(require_auth)])


@app.get("/health")
async def health() -> dict[str, str | bool]:
    """For the host's uptime check and the app. Public, and says nothing about the data.

    `ai` tells the app whether notes can be filed, so it can say so instead of "filing soon".
    """
    return {"status": "ok", "ai": get_settings().ai_configured}
