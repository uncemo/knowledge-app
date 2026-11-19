"""The suggestions feed: proposing, storing, accepting, dismissing.

A suggestion is never part of the map until it is accepted. Each has a stable identity
(dedupe_key), so one that was dismissed is not proposed again.
"""

import re
import uuid
from datetime import datetime

from sqlalchemy import func, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai import Services
from app.ai.suggest import SuggestContext
from app.config import get_settings
from app.db import lock_map
from app.models import (
    AiBatch,
    Entry,
    Link,
    Suggestion,
    Tag,
    Thing,
    entry_things,
    link_tags,
    thing_tags,
    utcnow,
)
from app.schemas import SuggestionOut, ThingRef
from app.services.mapping import load_view, relevant_thing_ids
from app.services.merge import merge_things
from app.services.pipeline import local_date, thing_embedding_text
from app.services.tags import TagBook, link_tags_for
from app.text import NOT_ABOUT, name_keys, normalize

_HANDLE_IN_BRACKETS = re.compile(r"\s*\((?:T|L)\d+\)")
_BARE_HANDLE = re.compile(r"\b(T\d+)\b")


def _plain(text: str, names: dict[str, str]) -> str:
    """Take internal handles out of text the user will read: "the app (T2)" -> "the app"."""
    text = _HANDLE_IN_BRACKETS.sub("", text)
    return _BARE_HANDLE.sub(lambda m: names.get(m.group(1), m.group(1)), text).strip()


RECENT = 40
OLDER = 40
IDEA_RELATION = "draws on"


async def _slice_of_map(session: AsyncSession) -> list[Thing]:
    """What was touched lately, plus a random handful of older things to combine it with."""
    recent = list(
        (await session.scalars(select(Thing).order_by(Thing.updated_at.desc()).limit(RECENT))).all()
    )
    older = list(
        (
            await session.scalars(
                select(Thing)
                .where(Thing.id.not_in([t.id for t in recent] or [uuid.uuid4()]))
                .order_by(func.random())
                .limit(OLDER)
            )
        ).all()
    )
    return recent + older


async def _source_entries(session: AsyncSession, thing_ids: list[uuid.UUID]) -> list[uuid.UUID]:
    if not thing_ids:
        return []
    rows = await session.execute(
        select(entry_things.c.entry_id)
        .join(Entry, Entry.id == entry_things.c.entry_id)
        .where(entry_things.c.thing_id.in_(thing_ids))
        .order_by(Entry.created_at.desc())
        .limit(10)
    )
    return list(dict.fromkeys(r[0] for r in rows))


# Fewer, better suggestions: only strong ones, a few at a time, and none while many wait.
MIN_SCORE = 8
MAX_PER_RUN = 3
MAX_WAITING = 6


async def run_suggestions(
    session: AsyncSession,
    services: Services,
    focus: Thing | None = None,
    mode: str | None = None,
) -> list[Suggestion]:
    """Ask for proposals over a slice of the map and store the new ones. Returns those stored."""
    prepared = await _prepare(session, focus, mode)
    if prepared is None:
        return []
    ctx, by_handle = prepared
    return await _store(session, await services.suggester.suggest(ctx), by_handle)


async def submit_suggestions(session: AsyncSession, services: Services) -> AiBatch | None:
    """The daily look, sent as a batch (half price). Collected by collect_suggestions."""
    prepared = await _prepare(session, None, None)
    if prepared is None:
        return None
    ctx, by_handle = prepared
    batch_id = await services.suggester.submit(ctx)
    batch = AiBatch(
        id=batch_id,
        kind="suggest",
        state={"handles": {h: str(t.id) for h, t in by_handle.items()}},
    )
    session.add(batch)
    await session.commit()
    return batch


async def collect_suggestions(
    session: AsyncSession, services: Services, batch: AiBatch
) -> list[Suggestion] | None:
    """Store a finished batch's proposals. None while it is still running."""
    try:
        proposals = await services.suggester.collect(batch.id)
    except Exception:
        batch.status, batch.ended_at = "failed", utcnow()
        await session.commit()
        raise
    if proposals is None:
        return None
    # The map may have changed meanwhile: pages deleted since are simply left out.
    ids = {h: uuid.UUID(i) for h, i in (batch.state.get("handles") or {}).items()}
    things = {t.id: t for t in await session.scalars(select(Thing).where(Thing.id.in_(ids.values())))}
    by_handle = {h: things[i] for h, i in ids.items() if i in things}
    batch.status, batch.ended_at = "done", utcnow()
    return await _store(session, proposals, by_handle)


async def _prepare(
    session: AsyncSession, focus: Thing | None, mode: str | None
) -> tuple[SuggestContext, dict[str, Thing]] | None:
    """What the model is shown, and which page each handle stands for."""
    if focus is not None:
        ids = await relevant_thing_ids(session, [focus.id], None, get_settings().map_limit)
        things = list((await session.scalars(select(Thing).where(Thing.id.in_(ids)))).all())
    else:
        things = await _slice_of_map(session)
    if len(things) < 3:
        return None  # too little to combine
    if focus is None:
        waiting = await session.scalar(
            select(func.count())
            .select_from(Suggestion)
            .where(Suggestion.status == "pending", Suggestion.kind.in_(["idea", "link"]))
        )
        if waiting >= MAX_WAITING:
            return None  # the feed is full: let me get through what is there first

    view = await load_view(session, things)
    already = list(
        (
            await session.scalars(
                select(Suggestion.title)
                .where(Suggestion.kind.in_(["idea", "link"]))
                .order_by(Suggestion.created_at.desc())
                .limit(150)
            )
        ).all()
    )
    tags = TagBook(session, list((await session.scalars(select(Tag))).all()))
    ctx = SuggestContext(
        today=local_date(datetime.now().astimezone()),
        things=view.map_things,
        lines=view.map_lines,
        tags=tags.names(),
        already=already,
        focus=view.handle_of.get(focus.id) if focus else None,
        mode=mode,
    )
    return ctx, dict(view.by_handle)


async def _store(session: AsyncSession, proposals, by_handle: dict[str, Thing]) -> list[Suggestion]:
    # Only the strongest few: a feed full of weak proposals stops being read.
    ranked = sorted(
        [*proposals.ideas, *proposals.connections], key=lambda p: p.score, reverse=True
    )
    best = [p for p in ranked if p.score >= MIN_SCORE][:MAX_PER_RUN]
    proposals.ideas = [p for p in proposals.ideas if any(p is b for b in best)]
    proposals.connections = [p for p in proposals.connections if any(p is b for b in best)]
    names = {handle: thing.name for handle, thing in by_handle.items()}

    stored: list[uuid.UUID] = []

    async def store(kind, title, body, payload, thing_ids, key) -> None:
        new_id = await session.scalar(
            insert(Suggestion)
            .values(
                id=uuid.uuid4(),
                kind=kind,
                title=title,
                body=body,
                payload=payload,
                source_entry_ids=await _source_entries(session, thing_ids),
                source_thing_ids=thing_ids,
                status="pending",
                dedupe_key=key,
            )
            .on_conflict_do_nothing(index_elements=["dedupe_key"])
            .returning(Suggestion.id)
        )
        if new_id is not None:
            stored.append(new_id)

    for idea in proposals.ideas:
        title = " ".join(_plain(idea.title, names).split())
        used = list(dict.fromkeys(by_handle[h].id for h in idea.things if h in by_handle))
        if not title or not used:
            continue  # an idea must rest on things in the map
        await store(
            "idea",
            title,
            _plain(idea.body, names) or None,
            {"thing_ids": [str(i) for i in used], "tags": list(idea.tags)},
            used,
            f"idea:{normalize(title)}",
        )

    for link in proposals.connections:
        source, target = by_handle.get(link.source), by_handle.get(link.target)
        relation = " ".join(link.relation.lower().split())
        if source is None or target is None or source.id == target.id or not relation:
            continue
        if source.type in NOT_ABOUT or target.type in NOT_ABOUT:
            continue
        joined = await session.scalar(
            select(Link.id)
            .where(
                Link.ended_at.is_(None),
                or_(
                    (Link.source_thing_id == source.id) & (Link.target_thing_id == target.id),
                    (Link.source_thing_id == target.id) & (Link.target_thing_id == source.id),
                ),
            )
            .limit(1)
        )
        if joined is not None:
            continue  # the map already connects them
        first, second = sorted([str(source.id), str(target.id)])
        await store(
            "link",
            f"{source.name} → {relation} → {target.name}",
            _plain(link.reason, names) or None,
            {
                "source_id": str(source.id),
                "target_id": str(target.id),
                "relation": relation,
                "tags": list(link.tags),
            },
            [source.id, target.id],
            f"link:{first}:{second}",
        )

    await session.commit()
    if not stored:
        return []
    return list(
        (
            await session.scalars(
                select(Suggestion).where(Suggestion.id.in_(stored)).order_by(Suggestion.created_at)
            )
        ).all()
    )


async def suggestion_out(session: AsyncSession, suggestion: Suggestion) -> SuggestionOut:
    [out] = await suggestion_outs(session, [suggestion])
    return out


async def suggestion_outs(session: AsyncSession, suggestions: list[Suggestion]) -> list[SuggestionOut]:
    """Suggestions as the app reads them, with the pages they rest on. One query for all pages."""
    wanted = {i for s in suggestions for i in (s.source_thing_ids or [])}
    found: dict[uuid.UUID, Thing] = {}
    if wanted:
        found = {t.id: t for t in await session.scalars(select(Thing).where(Thing.id.in_(wanted)))}
    return [
        SuggestionOut(
            id=suggestion.id,
            kind=suggestion.kind,
            title=suggestion.title,
            body=suggestion.body,
            status=suggestion.status,
            things=[
                ThingRef.of(t)
                for t in (found.get(i) for i in suggestion.source_thing_ids or [])
                if t is not None
            ],
            source_entry_ids=list(suggestion.source_entry_ids),
            created_at=suggestion.created_at,
        )
        for suggestion in suggestions
    ]


async def accept(session: AsyncSession, services: Services | None, suggestion: Suggestion) -> Suggestion:
    """Make the suggestion part of the map. Accepting it twice (a double tap) does it once."""
    if suggestion.status == "accepted":
        return suggestion
    if suggestion.kind in ("duplicate", "delete"):
        await lock_map(session)  # never while an entry is being filed onto these pages
    claimed = await session.scalar(
        update(Suggestion)
        .where(Suggestion.id == suggestion.id, Suggestion.status != "accepted")
        .values(status="accepted")
        .returning(Suggestion.id)
    )
    if claimed is None:
        await session.refresh(suggestion)
        return suggestion  # someone else accepted it meanwhile
    payload = suggestion.payload or {}
    tags = TagBook(session, list((await session.scalars(select(Tag))).all()))

    async def tag_link(link: Link, raw: list[str]) -> None:
        rows = [{"link_id": link.id, "tag_id": t.id} for t in await link_tags_for(tags, raw, link.relation)]
        await session.flush()
        await session.execute(insert(link_tags).values(rows).on_conflict_do_nothing())

    if suggestion.kind == "link":
        source = await session.get(Thing, uuid.UUID(payload["source_id"]))
        target = await session.get(Thing, uuid.UUID(payload["target_id"]))
        if source is None or target is None:
            raise LookupError("One of the things in this suggestion no longer exists")
        drawn = await session.scalar(
            select(Link.id).where(
                Link.ended_at.is_(None),
                func.lower(Link.relation) == payload["relation"].lower(),
                or_(
                    (Link.source_thing_id == source.id) & (Link.target_thing_id == target.id),
                    (Link.source_thing_id == target.id) & (Link.target_thing_id == source.id),
                ),
            ).limit(1)
        )
        if drawn is None:  # the map already has this line: accepting adds nothing twice
            link = Link(
                id=uuid.uuid4(),
                source_thing_id=source.id,
                target_thing_id=target.id,
                relation=payload["relation"],
                note=suggestion.body,
                origin="accepted_suggestion",
            )
            session.add(link)
            await session.flush()
            await tag_link(link, payload.get("tags", []))

    elif suggestion.kind == "idea":
        idea = Thing(
            id=uuid.uuid4(),
            name=suggestion.title,
            type="idea",
            summary=suggestion.body,
            aliases=[],
            name_keys=name_keys(suggestion.title),
        )
        assert services is not None, "a new idea needs the AI"
        (idea.embedding,) = await services.embedder.embed([thing_embedding_text(idea)], "document")
        session.add(idea)
        await session.flush()
        idea_tags = await tags.resolve([*payload.get("tags", []), "ideas"])
        await session.flush()
        await session.execute(
            insert(thing_tags)
            .values([{"thing_id": idea.id, "tag_id": t.id} for t in idea_tags])
            .on_conflict_do_nothing()
        )
        for raw_id in payload.get("thing_ids", []):
            other = await session.get(Thing, uuid.UUID(raw_id))
            if other is None:
                continue
            link = Link(
                id=uuid.uuid4(),
                source_thing_id=idea.id,
                target_thing_id=other.id,
                relation=IDEA_RELATION,
                origin="accepted_suggestion",
            )
            session.add(link)
            await session.flush()
            await tag_link(link, ["ideas"])
        suggestion.payload = {**payload, "idea_id": str(idea.id)}

    elif suggestion.kind == "duplicate":
        new_id, other_id = (uuid.UUID(i) for i in payload["thing_ids"])
        new, other = await session.get(Thing, new_id), await session.get(Thing, other_id)
        if new is None or other is None:
            raise LookupError("One of the things in this suggestion no longer exists")
        await merge_things(session, keep=other, drop=new)  # the older page stays

    elif suggestion.kind == "delete":
        thing = await session.get(Thing, uuid.UUID(payload["thing_id"]))
        if thing is not None:
            if thing.is_self or thing.is_agent:
                raise LookupError("That page cannot be deleted")
            await session.delete(thing)

    suggestion.status = "accepted"
    await session.commit()
    return suggestion


async def set_status(session: AsyncSession, suggestion: Suggestion, status: str) -> Suggestion:
    suggestion.status = status
    await session.commit()
    return suggestion
