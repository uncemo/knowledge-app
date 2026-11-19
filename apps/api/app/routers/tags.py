"""Tags and the graph: the two views that cut across the whole map."""

import hashlib
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_db
from app.models import Entry, Link, Tag, Thing, entry_tags, link_tags, thing_tags
from app.schemas import (
    EntryOut,
    GraphEdge,
    GraphNode,
    GraphOut,
    GroupsOut,
    LinkOut,
    TagCount,
    TagMergeIn,
    TagPage,
    ThingRef,
)
from app.services.tags import merge_tag
from app.services import graph as graph_views
from app.services.things import list_things, opinion_holders
from app.text import is_main, normalize_tag, normalize_type

router = APIRouter()


def _count(table) -> dict:
    return select(table.c.tag_id, func.count().label("n")).group_by(table.c.tag_id).subquery()


@router.get("/tags", response_model=list[TagCount])
async def tags(db: AsyncSession = Depends(get_db)):
    """Every tag, with how many objects, lines and entries carry it."""
    things, links, entries = _count(thing_tags), _count(link_tags), _count(entry_tags)
    rows = await db.execute(
        select(
            Tag.name,
            func.coalesce(things.c.n, 0),
            func.coalesce(links.c.n, 0),
            func.coalesce(entries.c.n, 0),
        )
        .outerjoin(things, things.c.tag_id == Tag.id)
        .outerjoin(links, links.c.tag_id == Tag.id)
        .outerjoin(entries, entries.c.tag_id == Tag.id)
        .order_by(Tag.name)
    )
    return [TagCount(name=n, things=t, lines=l, entries=e) for n, t, l, e in rows]


async def _tag(db: AsyncSession, name: str) -> Tag:
    tag = await db.scalar(select(Tag).where(Tag.name == normalize_tag(name)))
    if tag is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such tag")
    return tag


@router.post("/tags/merge", response_model=TagCount)
async def merge_tags(body: TagMergeIn, db: AsyncSession = Depends(get_db)):
    """Fold one tag into another. If the target does not exist yet, this is a rename."""
    source = await _tag(db, body.source)
    target_name = normalize_tag(body.into)
    if not target_name:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Give the tag a name")
    if target_name == source.name:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "That is the same tag")

    await merge_tag(db, source.name, target_name)
    await db.commit()
    return next(t for t in await tags(db) if t.name == target_name)


@router.get("/tags/{name:path}", response_model=TagPage)
async def tag_page(name: str, db: AsyncSession = Depends(get_db)):
    """Everything under one tag, and the tags that most often appear alongside it."""
    tag = await _tag(db, name)
    things = await list_things(db, tag=tag.name, limit=200)

    links = (
        await db.scalars(
            select(Link)
            .join(link_tags, link_tags.c.link_id == Link.id)
            .where(link_tags.c.tag_id == tag.id, Link.ended_at.is_(None))
            .order_by(Link.created_at.desc())
            .limit(200)
        )
    ).all()
    ids = {i for link in links for i in (link.source_thing_id, link.target_thing_id)}
    refs = {}
    if ids:
        refs = {
            t.id: ThingRef.of(t)
            for t in await db.scalars(select(Thing).where(Thing.id.in_(ids)))
        }

    entries = (
        await db.scalars(
            select(Entry)
            .join(entry_tags, entry_tags.c.entry_id == Entry.id)
            .where(entry_tags.c.tag_id == tag.id)
            .order_by(Entry.created_at.desc())
            .limit(100)
        )
    ).all()

    other = thing_tags.alias()
    related = await db.execute(
        select(Tag.name, func.count().label("n"))
        .select_from(thing_tags)
        .join(other, other.c.thing_id == thing_tags.c.thing_id)
        .join(Tag, Tag.id == other.c.tag_id)
        .where(thing_tags.c.tag_id == tag.id, other.c.tag_id != tag.id)
        .group_by(Tag.name)
        .order_by(func.count().desc(), Tag.name)
        .limit(15)
    )

    return TagPage(
        name=tag.name,
        things=things,
        lines=[
            LinkOut(
                id=link.id,
                source=refs[link.source_thing_id],
                relation=link.relation,
                target=refs[link.target_thing_id],
                note=link.note,
                started_at=link.started_at,
                ended_at=link.ended_at,
                tags=[tag.name],
            )
            for link in links
        ],
        entries=[EntryOut.model_validate(e, from_attributes=True) for e in entries],
        related=[TagCount(name=n, things=c) for n, c in related],
    )


# Values per IN (...) when looking up the lines' tags; Postgres allows 32,767 per query.
GRAPH_IN_CHUNK = 10_000


# What /graph shows changes only when one of these does. Thing.updated_at moves on a rename,
# a retype or a tag change; lines are never edited in place, only added, ended or deleted;
# anything a filing changes (say, a line's tags) comes with a new processed_at.
_GRAPH_VERSION = text(
    """
    SELECT (SELECT count(*) FROM things), (SELECT max(updated_at) FROM things),
           (SELECT max(created_at) FROM things),
           (SELECT count(*) FROM links), (SELECT count(*) FROM links WHERE ended_at IS NULL),
           (SELECT max(created_at) FROM links),
           (SELECT count(*) FROM thing_tags), (SELECT count(*) FROM link_tags),
           (SELECT md5(coalesce(string_agg(id::text || name, ',' ORDER BY id), '')) FROM tags),
           (SELECT max(processed_at) FROM entries)
    """
)


async def _graph_etag(db: AsyncSession, *params) -> str:
    version = (await db.execute(_GRAPH_VERSION)).one()
    digest = hashlib.sha256(repr((tuple(version), params)).encode()).hexdigest()[:32]
    return f'W/"{digest}"'


def _matches(if_none_match: str | None, etag: str) -> bool:
    if not if_none_match:
        return False
    tags = {t.strip().removeprefix("W/") for t in if_none_match.split(",")}
    return "*" in tags or etag.removeprefix("W/") in tags


@router.get("/graph", response_model=GraphOut)
async def graph(
    request: Request,
    response: Response,
    tags: list[str] = Query(default_factory=list, description="Objects must carry all of these"),
    types: list[str] = Query(default_factory=list, description="Objects of any of these types"),
    limit: int = Query(1000, ge=1, le=5000),
    db: AsyncSession = Depends(get_db),
):
    """Nodes and lines for the map view. Filters combine: #friends + #london, people only.

    Carries an ETag: sent back in If-None-Match, an unchanged map is answered with 304.
    """
    etag = await _graph_etag(db, sorted(tags), sorted(types), limit)
    if _matches(request.headers.get("if-none-match"), etag):
        return Response(status_code=status.HTTP_304_NOT_MODIFIED, headers={"ETag": etag})
    response.headers["ETag"] = etag
    stmt = select(Thing)
    for raw in tags:
        stmt = stmt.where(
            Thing.id.in_(
                select(thing_tags.c.thing_id)
                .join(Tag, Tag.id == thing_tags.c.tag_id)
                .where(Tag.name == normalize_tag(raw))
            )
        )
    if types:
        stmt = stmt.where(Thing.type.in_([normalize_type(t) for t in types]))
    things = list((await db.scalars(stmt.order_by(Thing.created_at).limit(limit))).all())
    ids = [t.id for t in things]
    if not ids:
        return GraphOut(nodes=[], edges=[])

    tag_names: dict[uuid.UUID, list[str]] = {}
    for thing_id, name in await db.execute(
        select(thing_tags.c.thing_id, Tag.name)
        .join(Tag, Tag.id == thing_tags.c.tag_id)
        .where(thing_tags.c.thing_id.in_(ids))
        .order_by(Tag.name)
    ):
        tag_names.setdefault(thing_id, []).append(name)

    links = (
        await db.scalars(
            select(Link).where(
                Link.ended_at.is_(None),
                Link.source_thing_id.in_(ids),
                Link.target_thing_id.in_(ids),
            )
        )
    ).all()
    edge_tags: dict[uuid.UUID, list[str]] = {}
    link_ids = [link.id for link in links]
    # In parts: Postgres takes at most 32,767 values per query, and a big map has more lines.
    for i in range(0, len(link_ids), GRAPH_IN_CHUNK):
        for link_id, name in await db.execute(
            select(link_tags.c.link_id, Tag.name)
            .join(Tag, Tag.id == link_tags.c.tag_id)
            .where(link_tags.c.link_id.in_(link_ids[i : i + GRAPH_IN_CHUNK]))
            .order_by(Tag.name)
        ):
            edge_tags.setdefault(link_id, []).append(name)

    holders = await opinion_holders(db, things)
    degree: dict[uuid.UUID, int] = {}
    for link in links:
        for i in (link.source_thing_id, link.target_thing_id):
            degree[i] = degree.get(i, 0) + 1

    return GraphOut(
        nodes=[
            GraphNode(
                id=t.id,
                name=t.name,
                type=t.type,
                main=is_main(t.type),
                is_self=t.is_self,
                is_agent=t.is_agent,
                holder=holders.get(t.id),
                tags=tag_names.get(t.id, []),
                lines=degree.get(t.id, 0),
            )
            for t in things
        ],
        edges=[
            GraphEdge(
                id=link.id,
                source=link.source_thing_id,
                target=link.target_thing_id,
                relation=link.relation,
                tags=edge_tags.get(link.id, []),
            )
            for link in links
        ],
    )


@router.get("/graph/around/{thing_id}", response_model=GraphOut)
async def graph_around(
    thing_id: uuid.UUID,
    depth: int = Query(2, ge=1, le=3),
    limit: int = Query(150, ge=1, le=500),
    db: AsyncSession = Depends(get_db),
):
    """The map around one page: it, what it is joined to, and what those are joined to."""
    out = await graph_views.around(db, thing_id, depth, limit)
    if out is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Thing not found")
    return out


@router.get("/graph/groups", response_model=GroupsOut)
async def graph_groups(db: AsyncSession = Depends(get_db)):
    """The zoomed-out overview: the groups the map falls into, and how they connect."""
    return (await graph_views.grouping(db)).out


@router.get("/graph/groups/{group_id}", response_model=GraphOut)
async def graph_group(
    group_id: str,
    limit: int = Query(200, ge=1, le=500),
    db: AsyncSession = Depends(get_db),
):
    """The pages in one group. Small things are counted on their page, not drawn."""
    out = await graph_views.group_members(db, group_id, limit)
    if out is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such group")
    return out
