"""Profiles: everything known about one person, company, event, idea or place."""

import uuid
from datetime import date

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.models import Entry, Fact, Link, Tag, Thing, entry_things, link_tags, thing_tags
from app.schemas import (
    AttachedOut,
    EntryOut,
    FactOut,
    LinkOut,
    ThingProfile,
    ThingRef,
    ThingSummary,
)
from app.text import HAS_A_DAY, MAIN_TYPES, THINKS, is_main, normalize

# Kinds of attached object that get their own section on a profile.
SECTIONS = ("event", "talk", "photo", "pdf", "opinion")


async def _tags_by_thing(session: AsyncSession, ids: list[uuid.UUID]) -> dict[uuid.UUID, list[str]]:
    out: dict[uuid.UUID, list[str]] = {}
    if ids:
        rows = await session.execute(
            select(thing_tags.c.thing_id, Tag.name)
            .join(Tag, Tag.id == thing_tags.c.tag_id)
            .where(thing_tags.c.thing_id.in_(ids))
            .order_by(Tag.name)
        )
        for thing_id, name in rows:
            out.setdefault(thing_id, []).append(name)
    return out


async def opinion_holders(session: AsyncSession, things: list[Thing]) -> dict[uuid.UUID, str]:
    """Whose each opinion is: "self" for mine, "agent" for the assistant's."""
    ids = [t.id for t in things if t.type == "opinion"]
    out: dict[uuid.UUID, str] = {}
    if ids:
        holder = aliased(Thing)
        rows = await session.execute(
            select(Link.target_thing_id, holder.is_self, holder.is_agent)
            .join(holder, holder.id == Link.source_thing_id)
            .where(Link.target_thing_id.in_(ids), Link.relation == THINKS, Link.ended_at.is_(None))
        )
        for opinion_id, is_self, is_agent in rows:
            if is_self:
                out[opinion_id] = "self"
            elif is_agent:
                out.setdefault(opinion_id, "agent")
    return out


def _summary(thing: Thing, tags: list[str], holder: str | None = None) -> dict:
    return {
        "id": thing.id,
        "name": thing.name,
        "type": thing.type,
        "main": is_main(thing.type),
        "summary": thing.summary,
        "aliases": list(thing.aliases),
        "is_self": thing.is_self,
        "is_agent": thing.is_agent,
        "holder": holder,
        "tags": tags,
        "file_entry_id": thing.file_entry_id,
    }


async def list_things(
    session: AsyncSession,
    type_: str | None = None,
    tag: str | None = None,
    q: str | None = None,
    limit: int = 50,
    offset: int = 0,
    main: bool | None = None,
) -> list[ThingSummary]:
    stmt = select(Thing)
    if main is True:
        stmt = stmt.where(Thing.type.in_(MAIN_TYPES))
    elif main is False:
        stmt = stmt.where(Thing.type.not_in(MAIN_TYPES))
    if type_:
        stmt = stmt.where(Thing.type == type_)
    if tag:
        stmt = stmt.where(
            Thing.id.in_(
                select(thing_tags.c.thing_id)
                .join(Tag, Tag.id == thing_tags.c.tag_id)
                .where(Tag.name == tag.strip().lstrip("#").lower())
            )
        )
    if q and normalize(q):
        # Matches the name or any alias, ignoring case, accents and punctuation.
        stmt = stmt.where(func.array_to_string(Thing.name_keys, " ").contains(normalize(q)))
    stmt = stmt.order_by(func.lower(Thing.name), Thing.id).limit(limit).offset(offset)
    things = list((await session.scalars(stmt)).all())
    tags = await _tags_by_thing(session, [t.id for t in things])
    holders = await opinion_holders(session, things)
    return [ThingSummary(**_summary(t, tags.get(t.id, []), holders.get(t.id))) for t in things]


async def thing_profile(session: AsyncSession, thing: Thing) -> ThingProfile:
    tags = (await _tags_by_thing(session, [thing.id])).get(thing.id, [])

    facts = (
        await session.scalars(
            select(Fact)
            .where(Fact.thing_id == thing.id)
            .order_by(Fact.ended_at.is_not(None), Fact.created_at.desc())
        )
    ).all()

    links = list(
        (
            await session.scalars(
                select(Link)
                .where(or_(Link.source_thing_id == thing.id, Link.target_thing_id == thing.id))
                .order_by(Link.ended_at.is_not(None), Link.created_at.desc())
            )
        ).all()
    )
    other_ids = {
        tid for link in links for tid in (link.source_thing_id, link.target_thing_id)
    } - {thing.id}
    refs = {thing.id: ThingRef.of(thing)}
    others: dict[uuid.UUID, Thing] = {}
    if other_ids:
        for other in await session.scalars(select(Thing).where(Thing.id.in_(other_ids))):
            others[other.id] = other
            refs[other.id] = ThingRef.of(other)

    # What is attached to this profile: its events, talks, photos, PDFs and opinions.
    attached_tags = await _tags_by_thing(session, list(others))
    day_of: dict[uuid.UUID, date] = {}
    dated = [i for i, o in others.items() if o.type in HAS_A_DAY]
    if dated:
        day_thing = aliased(Thing)
        rows = await session.execute(
            select(Link.source_thing_id, day_thing.name)
            .join(day_thing, day_thing.id == Link.target_thing_id)
            .where(
                Link.source_thing_id.in_(dated), Link.ended_at.is_(None), day_thing.type == "day"
            )
        )
        for source_id, name in rows:
            try:
                day_of[source_id] = date.fromisoformat(name)
            except ValueError:
                pass

    holders = await opinion_holders(session, list(others.values()))
    sections: dict[str, list[AttachedOut]] = {k: [] for k in SECTIONS}
    for link in links:
        if link.ended_at is not None:
            continue
        other_id = link.target_thing_id if link.source_thing_id == thing.id else link.source_thing_id
        other = others.get(other_id)
        if other is None or other.type not in SECTIONS:
            continue
        sections[other.type].append(
            AttachedOut(
                id=other.id,
                name=other.name,
                type=other.type,
                summary=other.summary,
                relation=link.relation,
                day=day_of.get(other.id),
                file_entry_id=other.file_entry_id,
                holder=holders.get(other.id),
                tags=attached_tags.get(other.id, []),
            )
        )
    for key in ("event", "talk"):
        sections[key].sort(key=lambda a: (a.day is None, -(a.day.toordinal() if a.day else 0)))

    link_tag_names: dict[uuid.UUID, list[str]] = {}
    previous: dict[uuid.UUID, str] = {}
    if links:
        rows = await session.execute(
            select(link_tags.c.link_id, Tag.name)
            .join(Tag, Tag.id == link_tags.c.tag_id)
            .where(link_tags.c.link_id.in_([link.id for link in links]))
            .order_by(Tag.name)
        )
        for link_id, name in rows:
            link_tag_names.setdefault(link_id, []).append(name)
        previous = {link.id: link.relation for link in links}

    me = refs[thing.id]
    entries = (
        await session.scalars(
            select(Entry)
            .join(entry_things, entry_things.c.entry_id == Entry.id)
            .where(entry_things.c.thing_id == thing.id)
            .order_by(Entry.created_at.desc())
            .limit(200)
        )
    ).all()

    def line(link: Link) -> LinkOut:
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

    def fact(f: Fact) -> FactOut:
        return FactOut(
            id=f.id,
            thing=me,
            text=f.text,
            started_at=f.started_at,
            ended_at=f.ended_at,
            origin=f.origin,
            source_url=f.source_url,
            entry_id=f.entry_id,
        )

    return ThingProfile(
        **_summary(thing, tags),
        created_at=thing.created_at,
        facts=[fact(f) for f in facts if f.ended_at is None],
        past_facts=[fact(f) for f in facts if f.ended_at is not None],
        events=sections["event"],
        talks=sections["talk"],
        photos=sections["photo"],
        pdfs=sections["pdf"],
        opinions=sections["opinion"],
        lines=[line(link) for link in links if link.ended_at is None],
        past_lines=[line(link) for link in links if link.ended_at is not None],
        entries=[EntryOut.model_validate(e, from_attributes=True) for e in entries],
    )
