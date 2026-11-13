"""Reading back what was filed from an entry (the feed, and the CLI printout)."""

import uuid

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    Entry,
    Fact,
    Link,
    Suggestion,
    Tag,
    Thing,
    entry_tags,
    entry_things,
    link_tags,
    thing_tags,
)
from app.schemas import EntryDetail, FactOut, LinkOut, SuggestionOut, ThingRef


async def entry_detail(session: AsyncSession, entry: Entry) -> EntryDetail:
    mention_rows = await session.execute(
        select(Thing, entry_things.c.created)
        .join(entry_things, entry_things.c.thing_id == Thing.id)
        .where(entry_things.c.entry_id == entry.id)
        .order_by(Thing.name)
    )
    refs: dict[uuid.UUID, ThingRef] = {
        thing.id: ThingRef(id=thing.id, name=thing.name, type=thing.type, created=created)
        for thing, created in mention_rows
    }
    mentioned = list(refs.values())

    links = list(
        (
            await session.scalars(
                select(Link)
                .where(or_(Link.entry_id == entry.id, Link.ended_by_entry_id == entry.id))
                .order_by(Link.created_at)
            )
        ).all()
    )
    facts = list(
        (
            await session.scalars(
                select(Fact)
                .where(or_(Fact.entry_id == entry.id, Fact.ended_by_entry_id == entry.id))
                .order_by(Fact.created_at)
            )
        ).all()
    )

    # Ended links and facts can point at things this entry did not itself mention.
    needed = {tid for link in links for tid in (link.source_thing_id, link.target_thing_id)}
    needed |= {fact.thing_id for fact in facts}
    missing = needed - set(refs)
    if missing:
        for thing in await session.scalars(select(Thing).where(Thing.id.in_(missing))):
            refs[thing.id] = ThingRef(id=thing.id, name=thing.name, type=thing.type)

    link_tag_names: dict[uuid.UUID, list[str]] = {}
    if links:
        rows = await session.execute(
            select(link_tags.c.link_id, Tag.name)
            .join(Tag, Tag.id == link_tags.c.tag_id)
            .where(link_tags.c.link_id.in_([link.id for link in links]))
            .order_by(Tag.name)
        )
        for link_id, name in rows:
            link_tag_names.setdefault(link_id, []).append(name)

    previous: dict[uuid.UUID, str] = {}
    replaced = [link.replaces_link_id for link in links if link.replaces_link_id]
    if replaced:
        rows = await session.execute(select(Link.id, Link.relation).where(Link.id.in_(replaced)))
        previous = dict(rows.all())

    def link_out(link: Link) -> LinkOut:
        return LinkOut(
            id=link.id,
            source=refs[link.source_thing_id],
            relation=link.relation,
            target=refs[link.target_thing_id],
            note=link.note,
            started_at=link.started_at,
            ended_at=link.ended_at,
            was=previous.get(link.replaces_link_id),
            tags=link_tag_names.get(link.id, []),
        )

    def fact_out(fact: Fact) -> FactOut:
        return FactOut(
            id=fact.id,
            thing=refs[fact.thing_id],
            text=fact.text,
            started_at=fact.started_at,
            ended_at=fact.ended_at,
            origin=fact.origin,
            source_url=fact.source_url,
            entry_id=fact.entry_id,
        )

    tag_names = list(
        (
            await session.scalars(
                select(Tag.name)
                .join(entry_tags, entry_tags.c.tag_id == Tag.id)
                .where(entry_tags.c.entry_id == entry.id)
                .order_by(Tag.name)
            )
        ).all()
    )

    tags_by_thing: dict[str, list[str]] = {}
    if mentioned:
        rows = await session.execute(
            select(thing_tags.c.thing_id, Tag.name)
            .join(Tag, Tag.id == thing_tags.c.tag_id)
            .where(thing_tags.c.thing_id.in_([ref.id for ref in mentioned]))
            .order_by(Tag.name)
        )
        for thing_id, name in rows:
            tags_by_thing.setdefault(refs[thing_id].name, []).append(name)

    suggestions = (
        await session.scalars(
            select(Suggestion)
            .where(Suggestion.source_entry_ids.contains([entry.id]))
            .order_by(Suggestion.created_at)
        )
    ).all()

    return EntryDetail(
        id=entry.id,
        kind=entry.kind,
        raw_text=entry.raw_text,
        source_url=entry.source_url,
        has_file=bool(entry.file_url),
        status=entry.status,
        error=entry.error,
        attempts=entry.attempts or 0,
        created_at=entry.created_at,
        things=mentioned,
        links=[link_out(link) for link in links if link.entry_id == entry.id],
        facts=[fact_out(fact) for fact in facts if fact.entry_id == entry.id],
        ended_links=[link_out(link) for link in links if link.ended_by_entry_id == entry.id],
        ended_facts=[fact_out(fact) for fact in facts if fact.ended_by_entry_id == entry.id],
        tags=tag_names,
        thing_tags=tags_by_thing,
        suggestions=[
            SuggestionOut(id=s.id, kind=s.kind, title=s.title, body=s.body, status=s.status)
            for s in suggestions
        ],
    )
