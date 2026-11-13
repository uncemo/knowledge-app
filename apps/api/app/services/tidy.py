"""The agent tidying the map on its own.

Safe fixes are made straight away and written to the agent's log: tags that mean the same
are merged, and objects filed as the wrong kind are corrected. Two pages that look like the
same thing are never merged here: that becomes a request waiting for my yes.
"""

import uuid
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai import Services
from app.ai.suggest import SuggestContext
from app.models import AgentLog, Suggestion, Tag
from app.services.mapping import load_view
from app.services.pipeline import local_date
from app.services.suggestions import _slice_of_map
from app.services.tags import TagBook, merge_tag
from app.text import normalize_tag, normalize_type

# Kinds the tidy pass never changes the type of, or to.
FIXED_TYPES = ("photo", "pdf", "day", "agent")


async def run_tidy(session: AsyncSession, services: Services) -> list[str]:
    """Look over a slice of the map for problems. Returns what was done, in plain words."""
    things = await _slice_of_map(session)
    if len(things) < 2:
        return []
    view = await load_view(session, things)
    tags = TagBook(session, list((await session.scalars(select(Tag))).all()))
    known_tags = set(tags.names())
    ctx = SuggestContext(
        today=local_date(datetime.now().astimezone()),
        things=view.map_things,
        lines=view.map_lines,
        tags=tags.names(),
    )
    found = await services.suggester.tidy(ctx)
    done: list[str] = []

    for merge in found.tag_merges:
        source, into = normalize_tag(merge.source), normalize_tag(merge.into)
        if source not in known_tags or into not in known_tags or source == into:
            continue  # only ever fold one existing tag into another existing tag
        if await merge_tag(session, source, into):
            known_tags.discard(source)
            done.append(f"Merged the tag #{source} into #{into}")

    for fix in found.retypes:
        thing = view.by_handle.get(fix.thing)
        kind = normalize_type(fix.type)
        if thing is None or thing.is_self or thing.is_agent:
            continue
        if thing.type in FIXED_TYPES or kind in FIXED_TYPES or kind == thing.type:
            continue
        done.append(f"{thing.name} is now filed as {kind} (was {thing.type})")
        thing.type = kind

    for pair in found.same:
        a, b = view.by_handle.get(pair.a), view.by_handle.get(pair.b)
        if a is None or b is None or a.id == b.id or a.type in FIXED_TYPES or b.type in FIXED_TYPES:
            continue
        newer, older = (a, b) if a.created_at >= b.created_at else (b, a)
        first, second = sorted([str(a.id), str(b.id)])
        new_id = await session.scalar(
            insert(Suggestion)
            .values(
                id=uuid.uuid4(),
                kind="duplicate",
                title=f'Is "{newer.name}" the same as "{older.name}"?',
                body=" ".join(pair.reason.split()) or None,
                payload={"thing_ids": [str(newer.id), str(older.id)]},
                source_entry_ids=[],
                source_thing_ids=[newer.id, older.id],
                status="pending",
                dedupe_key=f"duplicate:{first}:{second}",
            )
            .on_conflict_do_nothing(index_elements=["dedupe_key"])
            .returning(Suggestion.id)
        )
        if new_id is not None:  # not asked before, and not something I already said no to
            done.append(f'Asked whether "{newer.name}" and "{older.name}" are the same')

    for text in done:
        session.add(AgentLog(text=text))
    await session.commit()
    return done
