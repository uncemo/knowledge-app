"""Apply the SQL files in migrations/ in order, once each."""

from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

import asyncpg

MIGRATIONS_DIR = Path(__file__).resolve().parent.parent / "migrations"


def _dsn(database_url: str, database: str | None = None) -> str:
    """The SQLAlchemy URL as asyncpg wants it, optionally pointed at another database."""
    parts = urlsplit(database_url.replace("postgresql+asyncpg://", "postgresql://", 1))
    query = parts.query.replace("ssl=", "sslmode=") if parts.query.startswith("ssl=") else parts.query
    path = f"/{database}" if database else parts.path
    return urlunsplit((parts.scheme, parts.netloc, path, query, ""))


async def ensure_database(database_url: str) -> bool:
    """Create the database if it does not exist. Returns True if it was created."""
    name = urlsplit(database_url).path.lstrip("/")
    try:
        conn = await asyncpg.connect(_dsn(database_url))
    except asyncpg.InvalidCatalogNameError:
        pass  # it does not exist yet
    else:
        await conn.close()
        return False
    conn = await asyncpg.connect(_dsn(database_url, "postgres"))
    try:
        await conn.execute(f'CREATE DATABASE "{name}"')
        return True
    finally:
        await conn.close()


async def apply_migrations(database_url: str) -> list[str]:
    """Run every migration not yet applied. Returns the names that were run."""
    conn = await asyncpg.connect(_dsn(database_url))
    applied_now = []
    try:
        await conn.execute(
            "CREATE TABLE IF NOT EXISTS schema_migrations ("
            "name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())"
        )
        done = {r["name"] for r in await conn.fetch("SELECT name FROM schema_migrations")}
        for path in sorted(MIGRATIONS_DIR.glob("*.sql")):
            if path.name in done:
                continue
            async with conn.transaction():
                await conn.execute(path.read_text())
                await conn.execute("INSERT INTO schema_migrations (name) VALUES ($1)", path.name)
            applied_now.append(path.name)
    finally:
        await conn.close()
    return applied_now
