"""The server files waiting entries by itself, so nothing ever has to be re-run by hand.

Every few minutes it picks up entries that are still waiting or that failed, and tries
again, up to a limit per entry. While the AI keys are not configured it does nothing:
entries simply wait, and are filed once the keys are there.
"""

import asyncio
import logging
import uuid
from datetime import datetime, timedelta

from sqlalchemy import func, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.ai import Services
from app.config import get_settings
from app.models import AiBatch, Entry, Suggestion, WorkerRun, utcnow
from app.services.pipeline import process_entry
from app.services.suggestions import collect_suggestions, run_suggestions, submit_suggestions
from app.services.tidy import run_tidy

log = logging.getLogger(__name__)

# A just-captured entry is being filed by its own request; leave it alone for a moment.
FRESH = timedelta(minutes=2)


# A filing takes minutes at most. One that started longer ago than this was killed.
LEASE = timedelta(minutes=30)


async def release_interrupted(session: AsyncSession) -> int:
    """Entries whose filing was cut off (a restart, a deploy) go back in the queue.

    Only once their lease is old: during a deploy the old server may still be filing them.
    They come back as failed, so the try is counted and POST /entries/retry can reset them.
    """
    cutoff = utcnow() - LEASE
    result = await session.execute(
        update(Entry)
        .where(
            Entry.status == "processing",
            or_(
                Entry.processing_started_at < cutoff,
                # Claimed before the lease existed: judged by its age.
                Entry.processing_started_at.is_(None) & (Entry.created_at < cutoff),
            ),
        )
        .values(status="failed", error="Interrupted while being filed")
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
        released = await release_interrupted(session)
        if released:
            log.info("Requeued %d interrupted entries", released)
        ids = await waiting_entries(session, max_attempts)
        done = 0
        for entry_id in ids:
            entry = await process_entry(session, entry_id, services)
            done += entry.status == "done"
        return done


# A batch is normally done within the hour and always within a day.
BATCH_GIVE_UP = timedelta(hours=25)


async def suggest_if_due(sessions: async_sessionmaker, services: Services, every_hours: int) -> int:
    """Look across the map for suggestions and for things to tidy.

    At most once per period, and only if notes were added since the last look. The look is
    sent as a batch (half price) when the AI client can do that, and collected on a later
    pass. Returns how many suggestions were added.
    """
    if every_hours <= 0:
        return 0
    batching = hasattr(services.suggester, "submit")
    async with sessions() as session:
        waiting = await session.scalar(
            select(AiBatch)
            .where(AiBatch.kind == "suggest", AiBatch.status == "pending")
            .order_by(AiBatch.created_at.desc())
            .limit(1)
        )
        if waiting is not None and batching:
            if utcnow() - waiting.created_at > BATCH_GIVE_UP:
                waiting.status, waiting.ended_at = "failed", utcnow()
                await session.commit()
            else:
                made = await collect_suggestions(session, services, waiting)
                return len(made or [])

        # Each periodic job is due once per period, and only if notes were filed since it last ran.
        newest = await session.scalar(
            select(func.max(Entry.processed_at)).where(Entry.status == "done")
        )
        made = 0
        if await _due(session, "look", every_hours, newest, legacy=await _last_look(session)):
            await _ran(session, "look")  # even if it stores nothing: the feed may be full
            if batching:
                await submit_suggestions(session, services)
            else:
                made = len(await run_suggestions(session, services))
        if await _due(session, "tidy", every_hours, newest):
            await _ran(session, "tidy")  # before the call: a failing tidy is not retried every pass
            tidied = await run_tidy(session, services)
            if tidied:
                log.info("Tidied: %s", "; ".join(tidied))
        return made


async def _last_look(session: AsyncSession) -> datetime | None:
    """Before looks were recorded: a stored suggestion or a batch marks the last one."""
    last_suggestion = await session.scalar(
        select(func.max(Suggestion.created_at)).where(Suggestion.kind.in_(["idea", "link"]))
    )
    last_batch = await session.scalar(
        select(func.max(AiBatch.created_at)).where(AiBatch.kind == "suggest")
    )
    return max((t for t in (last_suggestion, last_batch) if t is not None), default=None)


async def _due(
    session: AsyncSession,
    name: str,
    every_hours: int,
    newest: datetime | None,
    legacy: datetime | None = None,
) -> bool:
    ran = await session.scalar(select(WorkerRun.ran_at).where(WorkerRun.name == name))
    last = max((t for t in (ran, legacy) if t is not None), default=None)
    if last is not None and utcnow() - last < timedelta(hours=every_hours):
        return False
    return newest is not None and (last is None or newest > last)  # else nothing new to think about


async def _ran(session: AsyncSession, name: str) -> None:
    await session.execute(
        insert(WorkerRun)
        .values(name=name, ran_at=utcnow())
        .on_conflict_do_update(index_elements=["name"], set_={"ran_at": utcnow()})
    )
    await session.commit()


async def run_forever(sessions: async_sessionmaker) -> None:
    from app.ai import get_services

    settings = get_settings()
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
