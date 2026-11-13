"""The server files waiting entries by itself, so nothing ever has to be re-run by hand.

Every few minutes it picks up entries that are still waiting or that failed, and tries
again, up to a limit per entry. While the AI keys are not configured it does nothing:
entries simply wait, and are filed once the keys are there.
"""

import asyncio
import logging
import uuid
from datetime import timedelta

from sqlalchemy import func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.ai import Services
from app.config import get_settings
from app.models import Entry, Suggestion, utcnow
from app.services.pipeline import process_entry
from app.services.suggestions import run_suggestions
from app.services.tidy import run_tidy

log = logging.getLogger(__name__)

# A just-captured entry is being filed by its own request; leave it alone for a moment.
FRESH = timedelta(minutes=2)


async def release_interrupted(session: AsyncSession) -> int:
    """Entries caught mid-filing by a restart go back in the queue. Run once at startup."""
    result = await session.execute(
        update(Entry).where(Entry.status == "processing").values(status="pending")
    )
    await session.commit()
    return result.rowcount


async def waiting_entries(session: AsyncSession, max_attempts: int) -> list[uuid.UUID]:
    cutoff = utcnow() - FRESH
    rows = await session.scalars(
        select(Entry.id)
        .where(
            Entry.attempts < max_attempts,
            or_(
                Entry.status == "failed",
                (Entry.status == "pending") & (Entry.created_at < cutoff),
            ),
        )
        .order_by(Entry.created_at)
        .limit(50)
    )
    return list(rows.all())


async def file_waiting(sessions: async_sessionmaker, services: Services, max_attempts: int) -> int:
    """Try every waiting entry once, oldest first. Returns how many were filed."""
    async with sessions() as session:
        ids = await waiting_entries(session, max_attempts)
        done = 0
        for entry_id in ids:
            entry = await process_entry(session, entry_id, services)
            done += entry.status == "done"
        return done


async def suggest_if_due(sessions: async_sessionmaker, services: Services, every_hours: int) -> int:
    """Look across the map for suggestions and for things to tidy.

    At most once per period, and only if notes were added since the last time.
    """
    if every_hours <= 0:
        return 0
    async with sessions() as session:
        last = await session.scalar(
            select(func.max(Suggestion.created_at)).where(Suggestion.kind.in_(["idea", "link"]))
        )
        if last is not None and utcnow() - last < timedelta(hours=every_hours):
            return 0
        newest = await session.scalar(
            select(func.max(Entry.processed_at)).where(Entry.status == "done")
        )
        if newest is None or (last is not None and newest <= last):
            return 0  # nothing new to think about
        made = len(await run_suggestions(session, services))
        tidied = await run_tidy(session, services)
        if tidied:
            log.info("Tidied: %s", "; ".join(tidied))
        return made


async def run_forever(sessions: async_sessionmaker) -> None:
    from app.ai import get_services

    settings = get_settings()
    async with sessions() as session:
        released = await release_interrupted(session)
        if released:
            log.info("Requeued %d interrupted entries", released)
    while True:
        try:
            if settings.ai_configured:
                filed = await file_waiting(sessions, get_services(), settings.max_attempts)
                if filed:
                    log.info("Filed %d waiting entries", filed)
                made = await suggest_if_due(sessions, get_services(), settings.suggest_every_hours)
                if made:
                    log.info("Added %d suggestions", made)
        except Exception:  # noqa: BLE001 - the loop must outlive any one bad pass
            log.exception("Retry pass failed")
        await asyncio.sleep(settings.retry_minutes * 60)
