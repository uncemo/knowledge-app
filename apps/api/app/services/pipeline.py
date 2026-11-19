"""The entry pipeline.

    convert to text (photo, PDF, link, voice) -> embed -> retrieve candidates
          -> file the entry (things, facts, tags)
          -> update the map (every line, by the map model, shown the relevant part)

The models propose; this module decides what is written. Every handle a model returns is
checked against what it was actually shown, and anything that does not resolve is dropped.
"""

import asyncio
import logging
import re
import uuid
from datetime import date, datetime
from zoneinfo import ZoneInfo

from sqlalchemy import func, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.ai import Embedder, Services
from app.ai.extraction import (
    ActiveFact,
    CandidateThing,
    Extraction,
    ExtractionContext,
    Extractor,
)
from app.ai.mapping import Mapper
from app.config import get_settings
from app.db import lock_map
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
    utcnow,
)
from app.services.mapping import update_map
from app.services.retrieval import find_by_exact_name, find_candidates
from app.services.tags import TagBook, link_tags_for
from app.text import (
    ABOUT,
    CAN_TALK,
    FILE_RELATIONS,
    HAS_A_DAY,
    HAS_ABOUT,
    NOT_ABOUT,
    ON_DAY,
    THINKS,
    TOOK_PART,
    is_main,
    name_keys,
    normalize,
    normalize_type,
)

log = logging.getLogger(__name__)

_CONTEXT_ROWS = 80


async def process_entry(session: AsyncSession, entry_id: uuid.UUID, services: Services) -> Entry:
    """File one entry. Never raises for a failed entry: it is marked failed with the reason."""
    # Claimed in one statement: the worker and the entry's own background task may both try.
    claimed = await session.scalar(
        update(Entry)
        .where(Entry.id == entry_id, Entry.status.in_(("pending", "failed")))
        .values(
            status="processing",
            error=None,
            attempts=func.coalesce(Entry.attempts, 0) + 1,
            processing_started_at=func.now(),
        )
        .returning(Entry.id)
    )
    await session.commit()
    entry = await session.get(Entry, entry_id, populate_existing=True)
    if entry is None:
        raise LookupError(f"No entry {entry_id}")
    if claimed is None:
        return entry  # already filed, or being filed by someone else

    try:
        if not (entry.raw_text or "").strip():
            # Kept as soon as it exists, so a later failure does not mean converting again.
            entry.raw_text = await _to_text(entry, services)
            await session.commit()
        await _file_entry(
            session, entry, services.embedder, services.extractor, services.mapper
        )
        entry.status = "done"
        entry.processed_at = utcnow()
        await session.commit()
    except Exception as exc:  # noqa: BLE001 - whatever went wrong, the entry itself must survive
        log.exception("Entry %s failed", entry_id)
        await session.rollback()
        entry = await session.get(Entry, entry_id)
        entry.status = "failed"
        entry.error = f"{type(exc).__name__}: {exc}"[:2000]
        await session.commit()
    return entry


async def _to_text(entry: Entry, services: Services) -> str:
    """The text an entry stands for: what a photo shows, what a page says, what was spoken."""
    converter = services.converter
    if entry.kind == "text" or converter is None:
        raise ValueError("Entry has no text")
    if entry.kind == "link":
        if not entry.source_url:
            raise ValueError("Link entry has no address")
        return await converter.read_link(entry.source_url)
    if not entry.file_url or services.storage is None:
        raise ValueError("The original file is not available")
    data = await services.storage.get(entry.file_url)
    if entry.kind == "photo":
        return await converter.read_image(data, entry.media_type or "image/jpeg")
    if entry.kind == "pdf":
        return await converter.read_pdf(data)
    if entry.kind == "voice":
        return await converter.transcribe(data, entry.media_type or "audio/m4a")
    raise ValueError(f"Unknown kind of entry: {entry.kind}")


def local_date(moment: datetime) -> date:
    tz_name = get_settings().timezone
    return moment.astimezone(ZoneInfo(tz_name) if tz_name else None).date()


async def _file_entry(
    session: AsyncSession,
    entry: Entry,
    embedder: Embedder,
    extractor: Extractor,
    mapper: Mapper,
) -> None:
    entry_text = (entry.raw_text or "").strip()
    if not entry_text:
        raise ValueError("Entry has no text")
    today = local_date(entry.created_at)

    (doc_vec,), (query_vec,) = await asyncio.gather(
        embedder.embed([entry_text], "document"), embedder.embed([entry_text], "query")
    )

    # One entry is filed at a time, so two entries naming the same new person cannot both create them.
    await lock_map(session)
    entry.embedding = doc_vec

    candidates = await find_candidates(
        session, entry_text, query_vec, get_settings().candidate_limit
    )
    me = await ensure_self(session)
    candidates = [me, *(c for c in candidates if c.id != me.id)]
    by_handle = {f"C{i}": thing for i, thing in enumerate(candidates, 1)}
    ctx, facts_by_handle = await _build_context(session, today, entry_text, by_handle)
    tags = TagBook(session, list((await session.scalars(select(Tag))).all()))
    ctx.tags = tags.names()

    extraction = await extractor.extract(ctx)
    mentioned = await _save(
        session, entry, today, extraction, by_handle, facts_by_handle, tags, embedder, me
    )

    if not any(t.id != me.id for t in mentioned):
        return  # only about me ("slept badly"): no line to draw, so the map model is not asked

    await update_map(
        session,
        tags,
        mapper,
        today,
        entry,
        mentioned,
        query_vec,
        get_settings().map_limit,
        embedder=embedder,
    )


async def ensure_self(session: AsyncSession) -> Thing:
    """My own page. Made the first time it is needed; embedded with the entry's other things."""
    me = await session.scalar(select(Thing).where(Thing.is_self))
    if me is None:
        name = get_settings().owner_name
        me = Thing(
            id=uuid.uuid4(),
            name=name,
            type="person",
            summary="The person this map belongs to.",
            aliases=[],
            name_keys=name_keys(name),
            is_self=True,
        )
        me.needs_embedding = True  # picked up by the entry's one embedding request
        session.add(me)
        await session.flush()
    return me


async def _build_context(
    session: AsyncSession, today: date, entry_text: str, by_handle: dict[str, Thing]
) -> tuple[ExtractionContext, dict[str, Fact]]:
    handle_of = {thing.id: handle for handle, thing in by_handle.items()}
    names = {thing.id: thing.name for thing in by_handle.values()}
    facts: list[Fact] = []
    if handle_of:
        facts = list(
            (
                await session.scalars(
                    select(Fact)
                    .where(Fact.ended_at.is_(None), Fact.thing_id.in_(list(handle_of)))
                    .order_by(Fact.created_at.desc())
                    .limit(_CONTEXT_ROWS)
                )
            ).all()
        )
    facts_by_handle = {f"F{i}": fact for i, fact in enumerate(facts, 1)}
    ctx = ExtractionContext(
        today=today,
        entry_text=entry_text,
        candidates=[
            CandidateThing(handle, t.name, t.type, list(t.aliases), t.summary, t.is_self)
            for handle, t in by_handle.items()
        ],
        facts=[
            ActiveFact(handle, f"{names[fact.thing_id]} ({handle_of[fact.thing_id]})", fact.text)
            for handle, fact in facts_by_handle.items()
        ],
    )
    return ctx, facts_by_handle


async def _save(
    session: AsyncSession,
    entry: Entry,
    today: date,
    extraction: Extraction,
    by_handle: dict[str, Thing],
    facts_by_handle: dict[str, Fact],
    tags: TagBook,
    embedder: Embedder,
    me: Thing,
) -> list[Thing]:
    """Write what was extracted. Returns the things the entry mentions."""
    by_ref: dict[str, Thing] = {}
    new_in_entry: dict[tuple[str, str], Thing] = {}
    created: set[uuid.UUID] = set()
    to_embed: dict[uuid.UUID, Thing] = {}
    possible_duplicates: list[tuple[Thing, Thing, str]] = []
    talk_dates: dict[str, date] = {}  # new talks, by ref: the day they happened
    thing_tag_rows: set[tuple[uuid.UUID, uuid.UUID]] = set()

    # ---- things ----
    for item in extraction.things:
        name = " ".join(item.name.split())
        if not name:
            continue
        aliases = _clean_aliases(item.aliases, name)
        kind = normalize_type(item.type)
        summary = (item.summary or "").strip() or None

        thing = by_handle.get(item.existing or "")
        if thing is None:
            thing = new_in_entry.get((kind, normalize(name)))

        if thing is None and kind == "day":
            # A day is a date: the same date is always the same object.
            thing = next((t for t in await find_by_exact_name(session, name) if t.type == "day"), None)

        if thing is None and kind == "talk":
            # Every conversation is its own talk, dated, even two with the same person on
            # the same day. Its name carries the date, and a number if the name is taken.
            talk_date = _talk_date(item, extraction, name, today)
            if not _DATE.search(name):
                name = f"{name} on {talk_date.isoformat()}"
            name = await _free_talk_name(session, name, new_in_entry)
            talk_dates[item.ref] = talk_date

        if thing is None:
            # The model says this is new. Check that claim before making a page.
            unsure_about = by_handle.get(item.possible_duplicate_of or "")
            # Talks are meant to share names ("Talk with Zed on ..."); that is not a duplicate.
            same_name = [] if kind == "talk" else await find_by_exact_name(session, name)
            thing = Thing(
                id=uuid.uuid4(),
                name=name,
                type=kind,
                summary=summary,
                aliases=aliases,
                name_keys=name_keys(name, aliases),
            )
            session.add(thing)
            new_in_entry[(kind, normalize(name))] = thing
            created.add(thing.id)
            to_embed[thing.id] = thing
            if unsure_about is not None:
                possible_duplicates.append((thing, unsure_about, "The AI was not sure."))
            for other in same_name[:3]:
                if unsure_about is None or other.id != unsure_about.id:
                    possible_duplicates.append((thing, other, "They have the same name."))
        else:
            changed = False
            known = set(thing.name_keys)
            for alias in [name, *aliases]:
                if normalize(alias) and normalize(alias) not in known:
                    thing.aliases = [*thing.aliases, alias]
                    known.add(normalize(alias))
                    changed = True
            if summary and not thing.summary:
                thing.summary = summary
                changed = True
            if changed:
                thing.name_keys = name_keys(thing.name, thing.aliases)
                to_embed[thing.id] = thing

        by_ref[item.ref] = thing
        for tag in await tags.resolve(item.tags):
            thing_tag_rows.add((thing.id, tag.id))

    # ---- a photo or a PDF is an object itself, so it can be linked and found ----
    file_object: Thing | None = None
    if entry.kind in FILE_RELATIONS:
        file_object = await session.scalar(select(Thing).where(Thing.file_entry_id == entry.id))
        if file_object is None:
            title = " ".join((extraction.title or "").split())[:120]
            title = title or f"{'PDF' if entry.kind == 'pdf' else 'Photo'} from {today.isoformat()}"
            file_object = Thing(
                id=uuid.uuid4(),
                name=title,
                type=entry.kind,
                aliases=[],
                name_keys=name_keys(title),
                file_entry_id=entry.id,
            )
            session.add(file_object)
            created.add(file_object.id)
            to_embed[file_object.id] = file_object
        for tag in await tags.resolve(extraction.entry_tags):
            thing_tag_rows.add((file_object.id, tag.id))

    await session.flush()

    # ---- embeddings for new and changed things (one request for all of them) ----
    for thing in by_handle.values():
        if getattr(thing, "needs_embedding", False) and thing.id not in to_embed:
            to_embed[thing.id] = thing
    if to_embed:
        things = list(to_embed.values())
        vectors = await embedder.embed([thing_embedding_text(t) for t in things], "document")
        for thing, vector in zip(things, vectors, strict=True):
            thing.embedding = vector
            thing.needs_embedding = False

    # ---- lines the code draws itself, the same way every time ----
    #   opinion   me -> thinks -> it
    #   talk      everyone in it -> took part in -> it
    #   talk or opinion -> about -> each thing it is about
    #   talk or event -> on -> its day
    #   photo or PDF -> shows / mentions -> each main object in it
    link_tag_rows: set[tuple[uuid.UUID, uuid.UUID]] = set()

    async def join(source: Thing, target: Thing, relation: str, raw_tags: list[str]) -> None:
        already = await session.scalar(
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
        if already is not None:
            return
        link = Link(
            id=uuid.uuid4(),
            source_thing_id=source.id,
            target_thing_id=target.id,
            relation=relation,
            entry_id=entry.id,
            origin="ai",
        )
        session.add(link)
        await session.flush()
        for tag in await link_tags_for(tags, raw_tags, relation):
            link_tag_rows.add((link.id, tag.id))

    async def has_a_day(thing: Thing) -> bool:
        other = aliased(Thing)
        return (
            await session.scalar(
                select(Link.id)
                .join(other, other.id == Link.target_thing_id)
                .where(Link.source_thing_id == thing.id, Link.ended_at.is_(None), other.type == "day")
                .limit(1)
            )
        ) is not None

    for item in extraction.things:
        thing = by_ref.get(item.ref)
        if thing is None:
            continue
        if thing.type == "opinion":
            await join(me, thing, THINKS, item.tags or ["opinions"])
        elif thing.type == "talk":
            for ref in item.people:
                person = by_ref.get(ref)
                if person is None or person.id == thing.id or person.type not in CAN_TALK:
                    continue
                await join(person, thing, TOOK_PART, item.tags or ["talks"])
        if thing.type in HAS_ABOUT:
            # From the people who said or think it, through it, on to what it is about.
            # Someone who is already in the talk is not also listed as its subject.
            for ref in item.about:
                subject = by_ref.get(ref)
                if subject is None or subject.id == thing.id or subject.type in NOT_ABOUT:
                    continue
                await join(thing, subject, ABOUT, item.tags or [f"{thing.type}s"])
        if thing.type in HAS_A_DAY and item.day:
            day = by_ref.get(item.day)
            if day is not None and day.type == "day" and not await has_a_day(thing):
                await join(thing, day, ON_DAY, ["dates"])
        if thing.type == "talk" and item.ref in talk_dates and not await has_a_day(thing):
            # No day given: a talk is always dated, by the note when nothing else says.
            await join(thing, await _day(session, talk_dates[item.ref]), ON_DAY, ["dates"])

    if file_object is not None:
        relation = FILE_RELATIONS[file_object.type]
        seen: set[uuid.UUID] = set()
        for thing in by_ref.values():
            if thing.id in seen or thing.id == file_object.id or not is_main(thing.type):
                continue
            seen.add(thing.id)
            await join(file_object, thing, relation, extraction.entry_tags or [file_object.type])

    # ---- facts ----
    for item in extraction.facts:
        thing = by_ref.get(item.thing)
        fact_text = " ".join(item.text.split())
        if thing is None or not fact_text:
            continue
        already = await session.scalar(
            select(Fact.id).where(
                Fact.thing_id == thing.id,
                Fact.ended_at.is_(None),
                func.lower(Fact.text) == fact_text.lower(),
            )
        )
        if already is None:
            session.add(
                Fact(
                    thing_id=thing.id,
                    text=fact_text,
                    started_at=_parse_date(item.started_on),
                    entry_id=entry.id,
                    # What a saved page says is the web's claim, not mine.
                    origin="web" if entry.kind == "link" else "user",
                    source_url=entry.source_url if entry.kind == "link" else None,
                )
            )
            await session.flush()

    # ---- history: end what is no longer true, never delete ----
    for item in extraction.ended_facts:
        fact = facts_by_handle.get(item.fact)
        if fact is not None and fact.ended_at is None:
            fact.ended_at = _parse_date(item.ended_on) or today
            fact.ended_by_entry_id = entry.id

    # ---- tags and mentions ----
    entry_tag_rows = {(entry.id, tag.id) for tag in await tags.resolve(extraction.entry_tags)}
    await session.flush()
    await _insert_pairs(session, thing_tags, ("thing_id", "tag_id"), thing_tag_rows)
    await _insert_pairs(session, entry_tags, ("entry_id", "tag_id"), entry_tag_rows)
    await _insert_pairs(session, link_tags, ("link_id", "tag_id"), link_tag_rows)

    mentioned = {thing.id: thing for thing in by_ref.values()}
    if file_object is not None:
        mentioned[file_object.id] = file_object
    if mentioned:
        await session.execute(
            insert(entry_things)
            .values(
                [
                    {"entry_id": entry.id, "thing_id": tid, "created": tid in created}
                    for tid in mentioned
                ]
            )
            .on_conflict_do_nothing()
        )

    # ---- possible duplicates go to the user, not into the graph ----
    for new, other, reason in possible_duplicates:
        first, second = sorted([str(new.id), str(other.id)])
        await session.execute(
            insert(Suggestion)
            .values(
                id=uuid.uuid4(),
                kind="duplicate",
                title=f'Is "{new.name}" the same as "{other.name}"?',
                body=reason,
                payload={"thing_ids": [str(new.id), str(other.id)]},
                source_entry_ids=[entry.id],
                source_thing_ids=[new.id, other.id],
                status="pending",
                dedupe_key=f"duplicate:{first}:{second}",
            )
            .on_conflict_do_nothing(index_elements=["dedupe_key"])
        )

    return list(mentioned.values())


_DATE = re.compile(r"\b(\d{4}-\d{2}-\d{2})\b")


def _talk_date(item, extraction: Extraction, name: str, today: date) -> date:
    """When a talk happened: its day object, else a date in its name, else the note's day."""
    day_item = next((i for i in extraction.things if item.day and i.ref == item.day), None)
    for text in (day_item.name if day_item else "", name):
        found = _DATE.search(text or "")
        if found:
            parsed = _parse_date(found.group(1))
            if parsed:
                return parsed
    return today


async def _free_talk_name(session: AsyncSession, name: str, new_in_entry: dict) -> str:
    """The name, or the name with (2), (3)... if a talk is already called that."""
    taken = {
        normalize(t.name)
        for t in await session.scalars(
            select(Thing).where(Thing.type == "talk", Thing.name.ilike(f"{name}%"))
        )
    } | {key for kind, key in new_in_entry if kind == "talk"}
    candidate, n = name, 1
    while normalize(candidate) in taken:
        n += 1
        candidate = f"{name} ({n})"
    return candidate


async def _day(session: AsyncSession, when: date) -> Thing:
    """The day object for a date, made if it does not exist yet."""
    name = when.isoformat()
    day = next((t for t in await find_by_exact_name(session, name) if t.type == "day"), None)
    if day is None:
        day = Thing(id=uuid.uuid4(), name=name, type="day", aliases=[], name_keys=name_keys(name))
        session.add(day)
        await session.flush()
    return day


def thing_embedding_text(thing: Thing) -> str:
    parts = [f"{thing.name} ({thing.type})"]
    if thing.aliases:
        parts.append("also known as " + ", ".join(thing.aliases))
    if thing.summary:
        parts.append(thing.summary)
    return ". ".join(parts)


def _clean_aliases(aliases: list[str], name: str) -> list[str]:
    seen = {normalize(name)}
    out = []
    for alias in aliases:
        alias = " ".join(alias.split())
        key = normalize(alias)
        if key and key not in seen:
            seen.add(key)
            out.append(alias)
    return out


def _parse_date(value: str | None) -> date | None:
    if not value:
        return None
    try:
        return date.fromisoformat(value.strip()[:10])
    except ValueError:
        return None


async def _insert_pairs(session: AsyncSession, table, columns: tuple[str, str], rows: set) -> None:
    if rows:
        await session.execute(
            insert(table).values([dict(zip(columns, row)) for row in rows]).on_conflict_do_nothing()
        )
