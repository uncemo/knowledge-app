"""Answering a question from the map: find what is relevant, ask, and return the sources."""

import re
import uuid
from datetime import datetime

from pgvector.sqlalchemy import Vector
from sqlalchemy import bindparam, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai import Services
from app.ai.ask import AskContext, AskNote
from app.config import EMBEDDING_DIM
from app.models import Entry, entry_things
from app.schemas import AskOut, AskSource, EntryOut, ThingRef, WebSourceOut
from app.services.mapping import load_view
from app.services.pipeline import local_date
from app.services.retrieval import find_candidates

THINGS = 12
NEAREST_NOTES = 12
NOTES_PER_THING = 3
MAX_NOTES = 30

_NEAREST_ENTRIES = text(
    "SELECT id FROM entries WHERE embedding IS NOT NULL AND status = 'done' "
    "ORDER BY embedding <=> :qvec LIMIT :n"
).bindparams(bindparam("qvec", type_=Vector(EMBEDDING_DIM)))

_CITED = re.compile(r"\[E(\d+)\]")


async def gather(
    session: AsyncSession, services: Services, question: str
) -> tuple[AskContext, dict[str, Entry], list]:
    """What the map holds that is relevant to a question: objects, lines and numbered notes."""
    (qvec,) = await services.embedder.embed([question], "query")

    things = await find_candidates(session, question, qvec, THINGS)
    view = await load_view(session, things)

    picked: dict[uuid.UUID, None] = {}
    for (entry_id,) in await session.execute(_NEAREST_ENTRIES, {"qvec": qvec, "n": NEAREST_NOTES}):
        picked.setdefault(entry_id)
    for thing in things[:6]:
        rows = await session.execute(
            select(Entry.id)
            .join(entry_things, entry_things.c.entry_id == Entry.id)
            .where(entry_things.c.thing_id == thing.id, Entry.status == "done")
            .order_by(Entry.created_at.desc())
            .limit(NOTES_PER_THING)
        )
        for (entry_id,) in rows:
            picked.setdefault(entry_id)
    ids = list(picked)[:MAX_NOTES]

    entries: list[Entry] = []
    if ids:
        found = {e.id: e for e in await session.scalars(select(Entry).where(Entry.id.in_(ids)))}
        entries = sorted((found[i] for i in ids if i in found), key=lambda e: e.created_at, reverse=True)
    by_handle = {f"E{i}": entry for i, entry in enumerate(entries, 1)}

    ctx = AskContext(
        today=local_date(datetime.now().astimezone()),
        question=question,
        things=view.map_things,
        lines=view.map_lines,
        notes=[
            AskNote(handle, local_date(e.created_at), e.kind, e.raw_text or "", e.source_url)
            for handle, e in by_handle.items()
        ],
    )
    return ctx, by_handle, things


def cited_sources(text: str, by_handle: dict[str, Entry]) -> list[AskSource]:
    """The notes an answer actually cites, in the order it cites them."""
    cited: dict[str, Entry] = {}
    for number in _CITED.findall(text):
        handle = f"E{number}"
        if handle in by_handle:
            cited.setdefault(handle, by_handle[handle])
    return [
        AskSource(ref=handle, entry=EntryOut.model_validate(entry, from_attributes=True))
        for handle, entry in cited.items()
    ]


async def answer_question(
    session: AsyncSession,
    services: Services,
    question: str,
    web: bool = False,
    history: list[dict] | None = None,
) -> AskOut:
    ctx, by_handle, things = await gather(session, services, question)
    answer = await services.asker.answer(ctx, web, history or [])
    return AskOut(
        answer=answer.text,
        sources=cited_sources(answer.text, by_handle),
        things=[ThingRef(id=t.id, name=t.name, type=t.type) for t in things],
        web_sources=[WebSourceOut(url=s.url, title=s.title) for s in answer.web_sources],
        used_web=bool(answer.web_sources),
    )
