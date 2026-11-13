"""Keeping the lines of the map up to date.

After every entry the map model is shown the relevant part of the map and returns lines to
add and lines to change. This module picks that part, checks what comes back and writes it.
Two rules hold whatever the model says:
  - a line is never deleted: a changed line is ended and a new one takes its place
  - every line has at least one tag
A talk is joined only to the people in it and to its day, and those lines are made when
the entry is filed (pipeline.py), never here. An opinion has its holder's line made the same
way, and may also be joined here to the things it is about. A day is only ever joined to
an event or a talk. The agent may record opinions of its own.
A thing may have no lines at all. Unconnected things keep being shown to the model, so
they get connected once something related arrives.

What counts as relevant to an entry, in order of priority:
  1. the things the entry mentions
  2. the things those are already connected to
  3. the things most similar to each mentioned thing
  4. the things most similar to the entry as a whole
  5. things that still have no line
"""

import uuid
from dataclasses import dataclass
from datetime import date

from pgvector.sqlalchemy import Vector
from sqlalchemy import bindparam, delete, func, or_, select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import EMBEDDING_DIM, get_settings
from app.ai import Embedder
from app.ai.mapping import MapContext, MapLine, Mapper, MapThing
from app.models import Entry, Fact, Link, Tag, Thing, link_tags, thing_tags
from app.services.tags import TagBook, link_tags_for
from app.text import ABOUT, NOT_ABOUT, THINKS, name_keys, normalize

FACTS_PER_THING = 12

SIMILAR_PER_THING = 5
SIMILAR_TO_ENTRY = 20
UNCONNECTED = 10

_NEAREST = text(
    """
    SELECT id FROM things
    WHERE id <> :id AND embedding IS NOT NULL AND NOT is_self AND NOT is_agent
      AND (SELECT embedding FROM things WHERE id = :id) IS NOT NULL
    ORDER BY embedding <=> (SELECT embedding FROM things WHERE id = :id)
    LIMIT :n
    """
)

_NEAREST_TO_ENTRY = text(
    "SELECT id FROM things WHERE embedding IS NOT NULL AND NOT is_self ORDER BY embedding <=> :qvec LIMIT :n"
).bindparams(bindparam("qvec", type_=Vector(EMBEDDING_DIM)))

_UNCONNECTED = text(
    """
    SELECT t.id FROM things t
    WHERE NOT t.is_self AND NOT t.is_agent AND NOT EXISTS (
        SELECT 1 FROM links l
        WHERE l.ended_at IS NULL AND (l.source_thing_id = t.id OR l.target_thing_id = t.id)
    )
    ORDER BY t.created_at DESC, t.id
    LIMIT :n
    """
)


async def relevant_thing_ids(
    session: AsyncSession,
    mentioned: list[uuid.UUID],
    entry_embedding: list[float] | None,
    limit: int,
) -> list[uuid.UUID]:
    """The part of the map worth showing for one entry, most relevant first."""
    picked: dict[uuid.UUID, None] = dict.fromkeys(mentioned)

    # My own page touches a large share of the map, so it is shown but not expanded.
    self_id = await session.scalar(select(Thing.id).where(Thing.is_self))
    mentioned = [thing_id for thing_id in mentioned if thing_id != self_id]
    if mentioned:
        rows = await session.execute(
            select(Link.source_thing_id, Link.target_thing_id)
            .where(
                Link.ended_at.is_(None),
                or_(Link.source_thing_id.in_(mentioned), Link.target_thing_id.in_(mentioned)),
            )
            .order_by(Link.created_at.desc())
        )
        for source_id, target_id in rows:
            picked.setdefault(source_id)
            picked.setdefault(target_id)
        for thing_id in mentioned:
            rows = await session.execute(_NEAREST, {"id": thing_id, "n": SIMILAR_PER_THING})
            for (other_id,) in rows:
                picked.setdefault(other_id)

    if entry_embedding is not None:
        rows = await session.execute(
            _NEAREST_TO_ENTRY, {"qvec": entry_embedding, "n": SIMILAR_TO_ENTRY}
        )
        for (other_id,) in rows:
            picked.setdefault(other_id)

    for (other_id,) in await session.execute(_UNCONNECTED, {"n": UNCONNECTED}):
        picked.setdefault(other_id)

    return list(picked)[: max(limit, len(mentioned) + 1)]


def _relation(raw: str) -> str:
    return " ".join(raw.lower().split())


@dataclass
class View:
    """A part of the map as a model is shown it: things and lines under short handles."""

    things: list[Thing]
    by_handle: dict[str, Thing]
    handle_of: dict[uuid.UUID, str]
    links: list[Link]
    links_by_handle: dict[str, Link]
    thing_tag_names: dict[uuid.UUID, list[str]]
    line_count: dict[uuid.UUID, int]
    map_things: list[MapThing]
    map_lines: list[MapLine]


async def load_view(session: AsyncSession, things: list[Thing]) -> View:
    """Everything a model needs to see about these things: tags, facts, and the lines between them."""
    shown = [t.id for t in things]

    handle_of = {t.id: f"T{i}" for i, t in enumerate(things, 1)}
    by_handle = {handle_of[t.id]: t for t in things}

    links = list(
        (
            await session.scalars(
                select(Link)
                .where(
                    Link.ended_at.is_(None),
                    Link.source_thing_id.in_(shown),
                    Link.target_thing_id.in_(shown),
                )
                .order_by(Link.created_at, Link.id)
            )
        ).all()
    )
    links_by_handle = {f"L{i}": link for i, link in enumerate(links, 1)}

    thing_tag_names: dict[uuid.UUID, list[str]] = {}
    for thing_id, name in await session.execute(
        select(thing_tags.c.thing_id, Tag.name)
        .join(Tag, Tag.id == thing_tags.c.tag_id)
        .where(thing_tags.c.thing_id.in_(shown))
        .order_by(Tag.name)
    ):
        thing_tag_names.setdefault(thing_id, []).append(name)

    link_tag_names: dict[uuid.UUID, list[str]] = {}
    for link_id, name in await session.execute(
        select(link_tags.c.link_id, Tag.name)
        .join(Tag, Tag.id == link_tags.c.tag_id)
        .where(link_tags.c.link_id.in_([link.id for link in links]))
        .order_by(Tag.name)
    ):
        link_tag_names.setdefault(link_id, []).append(name)

    facts: dict[uuid.UUID, list[str]] = {}
    for thing_id, fact_text in await session.execute(
        select(Fact.thing_id, Fact.text)
        .where(Fact.ended_at.is_(None), Fact.thing_id.in_(shown))
        .order_by(Fact.created_at)
    ):
        facts.setdefault(thing_id, []).append(fact_text)

    # Counted over the whole map, so a thing is only called unconnected when it truly is.
    line_count: dict[uuid.UUID, int] = {}
    for source_id, target_id in await session.execute(
        select(Link.source_thing_id, Link.target_thing_id).where(
            Link.ended_at.is_(None),
            or_(Link.source_thing_id.in_(shown), Link.target_thing_id.in_(shown)),
        )
    ):
        for thing_id in (source_id, target_id):
            line_count[thing_id] = line_count.get(thing_id, 0) + 1

    return View(
        things=things,
        by_handle=by_handle,
        handle_of=handle_of,
        links=links,
        links_by_handle=links_by_handle,
        thing_tag_names=thing_tag_names,
        line_count=line_count,
        map_things=[
            MapThing(
                handle=handle_of[t.id],
                name=t.name,
                type=t.type,
                aliases=list(t.aliases),
                summary=t.summary,
                tags=thing_tag_names.get(t.id, []),
                facts=facts.get(t.id, [])[-FACTS_PER_THING:],
                lines=line_count.get(t.id, 0),
                is_self=t.is_self,
                is_agent=t.is_agent,
            )
            for t in things
        ],
        map_lines=[
            MapLine(
                handle=handle,
                source=handle_of[link.source_thing_id],
                relation=link.relation,
                target=handle_of[link.target_thing_id],
                tags=link_tag_names.get(link.id, []),
                since=link.started_at,
            )
            for handle, link in links_by_handle.items()
        ],
    )


async def ensure_agent(session: AsyncSession) -> Thing:
    """The agent's own page. Its opinions hang off it. Made the first time it is needed."""
    agent = await session.scalar(select(Thing).where(Thing.is_agent))
    if agent is None:
        name = get_settings().agent_name
        agent = Thing(
            id=uuid.uuid4(),
            name=name,
            type="agent",
            summary="The assistant that looks after this map.",
            aliases=[],
            name_keys=name_keys(name),
            is_agent=True,
        )
        session.add(agent)
        await session.flush()
    return agent


async def update_map(
    session: AsyncSession,
    tags: TagBook,
    mapper: Mapper,
    today: date,
    entry: Entry | None = None,
    mentioned: list[Thing] | None = None,
    entry_embedding: list[float] | None = None,
    limit: int | None = None,
    embedder: Embedder | None = None,
) -> list[Link]:
    """Show the map model the relevant part of the map and apply its changes.

    With a limit, only the part relevant to the entry is shown. Without one (a full
    review), the whole map is. Returns the new lines.
    """
    total = await session.scalar(select(func.count()).select_from(Thing))
    if total < 2:
        return []  # one thing alone has nothing to be connected to

    stmt = select(Thing).order_by(Thing.created_at, Thing.id)
    if limit is not None:
        await session.flush()
        ids = await relevant_thing_ids(
            session, [t.id for t in (mentioned or [])], entry_embedding, limit
        )
        stmt = stmt.where(Thing.id.in_(ids))
    things = list((await session.scalars(stmt)).all())
    view = await load_view(session, things)
    by_handle, handle_of = view.by_handle, view.handle_of
    links, links_by_handle = view.links, view.links_by_handle
    thing_tag_names, line_count = view.thing_tag_names, view.line_count

    ctx = MapContext(
        today=today,
        things=view.map_things,
        lines=view.map_lines,
        tags=tags.names(),
        entry_text=entry.raw_text if entry else None,
        partial=len(things) < total,
        mentioned=[handle_of[t.id] for t in (mentioned or []) if t.id in handle_of],
    )

    update = await mapper.update(ctx)

    entry_id = entry.id if entry else None
    made: list[Link] = []
    tag_rows: set[tuple[uuid.UUID, uuid.UUID]] = set()
    retagged: list[uuid.UUID] = []
    # What is true right now, so the same line is never drawn twice.
    current = {
        (frozenset((link.source_thing_id, link.target_thing_id)), _relation(link.relation))
        for link in links
    }

    def draw(source_id, target_id, relation, note, replaces=None, started=None) -> Link:
        link = Link(
            id=uuid.uuid4(),
            source_thing_id=source_id,
            target_thing_id=target_id,
            relation=relation,
            note=note,
            started_at=started,
            entry_id=entry_id,
            replaces_link_id=replaces,
            origin="ai",
        )
        session.add(link)
        made.append(link)
        current.add((frozenset((source_id, target_id)), relation))
        return link

    # ---- changed lines: the old one becomes history, the new one takes its place ----
    for change in update.changed_lines:
        old = links_by_handle.get(change.line)
        relation = _relation(change.relation)
        if old is None or old.ended_at is not None or not relation:
            continue
        if relation == _relation(old.relation):
            # Same wording, so only the tags move.
            for tag in await link_tags_for(tags, change.tags, relation):
                tag_rows.add((old.id, tag.id))
            retagged.append(old.id)
            continue
        pair = frozenset((old.source_thing_id, old.target_thing_id))
        old.ended_at = today
        old.ended_by_entry_id = entry_id
        current.discard((pair, _relation(old.relation)))
        if (pair, relation) in current:
            continue  # the line it should turn into is already there
        new = draw(
            old.source_thing_id,
            old.target_thing_id,
            relation,
            change.reason.strip() or None,
            replaces=old.id,
            started=today,
        )
        for tag in await link_tags_for(tags, change.tags, relation):
            tag_rows.add((new.id, tag.id))

    # ---- new lines ----
    for line in update.new_lines:
        source, target = by_handle.get(line.source), by_handle.get(line.target)
        relation = _relation(line.relation)
        if source is None or target is None or source.id == target.id or not relation:
            continue
        line_tags = list(line.tags)
        if "talk" in (source.type, target.type):
            # A talk is joined to the people in it and to its day, and those lines are
            # made when the entry is filed. Nothing else may be attached to it.
            continue
        if "opinion" in (source.type, target.type):
            # An opinion may also be joined to what it is about: opinion -> about -> thing.
            opinion, subject = (source, target) if source.type == "opinion" else (target, source)
            if subject.type in NOT_ABOUT:
                continue
            joined = await session.scalar(
                select(Link.id)
                .where(
                    Link.ended_at.is_(None),
                    or_(
                        (Link.source_thing_id == opinion.id) & (Link.target_thing_id == subject.id),
                        (Link.source_thing_id == subject.id) & (Link.target_thing_id == opinion.id),
                    ),
                )
                .limit(1)
            )
            if joined is not None:
                continue  # already joined, for instance to whoever holds it
            source, target, relation = opinion, subject, ABOUT
            line_tags = [*line_tags, *thing_tag_names.get(opinion.id, [])]
        if "day" in (source.type, target.type):
            # A day is only ever joined to an event: event -> ... -> day.
            day, other = (source, target) if source.type == "day" else (target, source)
            if other.type != "event":
                continue  # a talk's day is set when the entry is filed
            source, target = other, day
        if (frozenset((source.id, target.id)), relation) in current:
            continue
        new = draw(source.id, target.id, relation, line.reason.strip() or None)
        for tag in await link_tags_for(tags, line_tags, relation):
            tag_rows.add((new.id, tag.id))

    # ---- the agent's own opinions ----
    for view_of in update.opinions:
        wording = " ".join(view_of.text.split())[:300]
        subjects = [
            by_handle[h] for h in dict.fromkeys(view_of.about)
            if h in by_handle and by_handle[h].type not in NOT_ABOUT
        ]  # fmt: skip
        if not wording or not subjects:
            continue  # an opinion has to be about something in the map
        exists = await session.scalar(
            select(Thing.id).where(Thing.type == "opinion", Thing.name_keys.contains([normalize(wording)]))
        )
        if exists is not None:
            continue
        agent = await ensure_agent(session)
        opinion = Thing(
            id=uuid.uuid4(),
            name=wording,
            type="opinion",
            aliases=[],
            name_keys=name_keys(wording),
        )
        if embedder is not None:
            (opinion.embedding,) = await embedder.embed([f"{wording} (opinion)"], "document")
        session.add(opinion)
        await session.flush()
        opinion_tags = await tags.resolve(view_of.tags or ["opinions"])
        await session.flush()
        if opinion_tags:
            await session.execute(
                insert(thing_tags)
                .values([{"thing_id": opinion.id, "tag_id": t.id} for t in opinion_tags])
                .on_conflict_do_nothing()
            )
        raw_tags = view_of.tags or ["opinions"]
        held = draw(agent.id, opinion.id, THINKS, None)
        for tag in await link_tags_for(tags, raw_tags, THINKS):
            tag_rows.add((held.id, tag.id))
        for subject in subjects:
            about = draw(opinion.id, subject.id, ABOUT, None)
            for tag in await link_tags_for(tags, raw_tags, ABOUT):
                tag_rows.add((about.id, tag.id))

    await session.flush()
    if retagged:
        await session.execute(delete(link_tags).where(link_tags.c.link_id.in_(retagged)))
    if tag_rows:
        await session.execute(
            insert(link_tags)
            .values([{"link_id": link_id, "tag_id": tag_id} for link_id, tag_id in tag_rows])
            .on_conflict_do_nothing()
        )
    return made
