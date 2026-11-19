"""Merging two pages that turned out to be the same thing."""

from sqlalchemy import delete, func, literal, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import lock_map
from app.models import Fact, Link, Suggestion, Thing, entry_things, thing_tags
from app.text import name_keys, normalize


async def merge_things(session: AsyncSession, keep: Thing, drop: Thing) -> Thing:
    """Fold `drop` into `keep`: its lines, facts, tags, sources and names. Then delete it."""
    if keep.id == drop.id:
        raise ValueError("A thing cannot be merged into itself")
    # Wait for any filing in progress, or its new notes and lines on `drop` would go with it.
    await lock_map(session)
    keep_id, drop_id = keep.id, drop.id
    keep = await session.get(Thing, keep_id, populate_existing=True)
    drop = await session.get(Thing, drop_id, populate_existing=True)
    if keep is None or drop is None:
        raise LookupError("One of the things in this suggestion no longer exists")
    if drop.is_self:
        keep, drop = drop, keep  # my own page always survives

    # Lines: repoint, dropping any that would join the page to itself or repeat a line.
    links = (
        await session.scalars(
            select(Link).where(
                or_(Link.source_thing_id == drop.id, Link.target_thing_id == drop.id)
            )
        )
    ).all()
    for link in links:
        source = keep.id if link.source_thing_id == drop.id else link.source_thing_id
        target = keep.id if link.target_thing_id == drop.id else link.target_thing_id
        duplicate = None
        if source != target and link.ended_at is None:
            duplicate = await session.scalar(
                select(Link.id).where(
                    Link.id != link.id,
                    Link.ended_at.is_(None),
                    func.lower(Link.relation) == link.relation.lower(),
                    or_(
                        (Link.source_thing_id == source) & (Link.target_thing_id == target),
                        (Link.source_thing_id == target) & (Link.target_thing_id == source),
                    ),
                )
            )
        if source == target or duplicate is not None:
            await session.delete(link)
        else:
            link.source_thing_id, link.target_thing_id = source, target
        await session.flush()

    # Facts: move, dropping exact repeats.
    known = {
        text.lower()
        for (text,) in await session.execute(
            select(Fact.text).where(Fact.thing_id == keep.id, Fact.ended_at.is_(None))
        )
    }
    for fact in (await session.scalars(select(Fact).where(Fact.thing_id == drop.id))).all():
        if fact.ended_at is None and fact.text.lower() in known:
            await session.delete(fact)
        else:
            fact.thing_id = keep.id
            known.add(fact.text.lower())
    await session.flush()

    # Tags and source entries.
    await session.execute(
        insert(thing_tags)
        .from_select(
            ["thing_id", "tag_id"],
            select(literal(keep.id, thing_tags.c.thing_id.type), thing_tags.c.tag_id).where(
                thing_tags.c.thing_id == drop.id
            ),
        )
        .on_conflict_do_nothing()
    )
    await session.execute(
        insert(entry_things)
        .from_select(
            ["entry_id", "thing_id", "created"],
            select(
                entry_things.c.entry_id,
                literal(keep.id, entry_things.c.thing_id.type),
                entry_things.c.created,
            ).where(entry_things.c.thing_id == drop.id),
        )
        .on_conflict_do_nothing()
    )
    await session.execute(delete(thing_tags).where(thing_tags.c.thing_id == drop.id))
    await session.execute(delete(entry_things).where(entry_things.c.thing_id == drop.id))

    # Names: everything the dropped page was called becomes an alias.
    seen = set(name_keys(keep.name, keep.aliases))
    aliases = list(keep.aliases)
    for name in [drop.name, *drop.aliases]:
        if normalize(name) and normalize(name) not in seen:
            aliases.append(name)
            seen.add(normalize(name))
    keep.aliases = aliases
    keep.name_keys = name_keys(keep.name, aliases)
    if not keep.summary and drop.summary:
        keep.summary = drop.summary

    # Any "are these the same?" question about this pair is now answered.
    pending = (
        await session.scalars(
            select(Suggestion).where(
                Suggestion.kind == "duplicate",
                Suggestion.status == "pending",
                Suggestion.source_thing_ids.contains([drop.id]),
            )
        )
    ).all()
    for suggestion in pending:
        suggestion.status = "accepted" if keep.id in suggestion.source_thing_ids else "dismissed"

    await session.delete(drop)
    await session.flush()
    return keep
