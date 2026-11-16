"""The map at any size: the area around one page, and an overview made of groups.

The whole map is never drawn at once. A view either walks out from one page (two steps by
default), or shows the groups the map falls into. Small things (talks, photos, PDFs,
opinions, events) only get a bubble next to the page in focus; elsewhere they are counted on
the page they hang off ("hidden").
"""

import uuid
from collections import Counter, defaultdict
from dataclasses import dataclass, field

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Link, Tag, Thing, link_tags
from app.schemas import (
    GraphEdge,
    GraphGroup,
    GraphNode,
    GraphOut,
    GroupEdge,
    GroupsOut,
    ThingRef,
)
from app.services.things import _tags_by_thing, opinion_holders
from app.text import is_main

LOOSE = "loose"  # the group for pages with nothing much around them
MIN_GROUP = 3  # main pages a group needs to stand on its own
MAX_GROUPS = 30
HUB_LIMIT = 30  # a talk or event with more main pages than this says little about any pair


@dataclass
class Graph:
    things: dict[uuid.UUID, Thing]
    links: dict[uuid.UUID, Link]
    adj: dict[uuid.UUID, list[tuple[uuid.UUID, uuid.UUID]]] = field(
        default_factory=lambda: defaultdict(list)
    )  # thing -> [(link id, other thing)]

    def degree(self, tid: uuid.UUID) -> int:
        return len(self.adj.get(tid, ()))


def _is_hub(t: Thing) -> bool:
    """Me and the assistant touch everything; walking through them would reach the whole map."""
    return bool(t.is_self or t.is_agent)


def _small(t: Thing) -> bool:
    """Attached things: shown only next to the page in focus."""
    return not is_main(t.type) and not _is_hub(t) and t.type != "place"


async def load_graph(session: AsyncSession) -> Graph:
    things = {t.id: t for t in await session.scalars(select(Thing))}
    links = {
        link.id: link
        for link in await session.scalars(select(Link).where(Link.ended_at.is_(None)))
        if link.source_thing_id in things and link.target_thing_id in things
    }
    g = Graph(things, links)
    for link in links.values():
        g.adj[link.source_thing_id].append((link.id, link.target_thing_id))
        g.adj[link.target_thing_id].append((link.id, link.source_thing_id))
    return g


async def _graph_out(
    session: AsyncSession,
    g: Graph,
    ids: list[uuid.UUID],
    *,
    depth: dict[uuid.UUID, int] | None = None,
    group_of: dict[uuid.UUID, str] | None = None,
    center: uuid.UUID | None = None,
    total: int | None = None,
) -> GraphOut:
    keep = set(ids)
    edges = [
        link
        for link in g.links.values()
        if link.source_thing_id in keep and link.target_thing_id in keep
    ]
    in_view: Counter[uuid.UUID] = Counter()
    for link in edges:
        in_view[link.source_thing_id] += 1
        in_view[link.target_thing_id] += 1
    things = [g.things[i] for i in ids]
    tags = await _tags_by_thing(session, ids)
    holders = await opinion_holders(session, things)
    edge_tags: dict[uuid.UUID, list[str]] = defaultdict(list)
    if edges:
        for link_id, name in await session.execute(
            select(link_tags.c.link_id, Tag.name)
            .join(Tag, Tag.id == link_tags.c.tag_id)
            .where(link_tags.c.link_id.in_([link.id for link in edges]))
            .order_by(Tag.name)
        ):
            edge_tags[link_id].append(name)

    def hidden(tid: uuid.UUID) -> int:
        return sum(
            1
            for _, other in g.adj.get(tid, ())
            if other not in keep and g.things[other].type != "day" and _small(g.things[other])
        )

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
                tags=tags.get(t.id, []),
                lines=in_view.get(t.id, 0),
                depth=(depth or {}).get(t.id),
                hidden=hidden(t.id),
                group=(group_of or {}).get(t.id),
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
            for link in edges
        ],
        center=center,
        total=total,
    )


async def around(
    session: AsyncSession, center_id: uuid.UUID, depth: int = 2, limit: int = 150
) -> GraphOut | None:
    """The page, what it is joined to, and what those are joined to.

    Small things are shown only right next to the centre. A talk or event next to the centre
    still leads on to the people in it, so "Zed -> talk -> Selin" shows Selin.
    """
    g = await load_graph(session)
    center = g.things.get(center_id)
    if center is None:
        return None
    seen: dict[uuid.UUID, int] = {center_id: 0}
    frontier = [center_id]
    for d in range(1, depth + 1):
        nxt: list[uuid.UUID] = []
        for u in frontier:
            if d > 1 and _is_hub(g.things[u]):
                continue  # never walk on through Me or the assistant
            for _, v in g.adj.get(u, ()):
                if v in seen:
                    continue
                t = g.things[v]
                if t.type == "day" and center.type != "day":
                    continue  # a day joins everything that happened on it
                if d > 1 and _small(t):
                    continue  # small things only next to the centre
                seen[v] = d
                nxt.append(v)
        frontier = nxt

    ranked = sorted(
        seen,
        key=lambda i: (seen[i], not is_main(g.things[i].type), -g.degree(i), str(i)),
    )
    ids = ranked[:limit]
    return await _graph_out(session, g, ids, depth=seen, center=center_id, total=len(seen))


@dataclass
class Grouping:
    group_of: dict[uuid.UUID, str]  # every page except days, Me and the assistant
    out: GroupsOut
    graph: Graph


def _label_propagation(nodes: list[uuid.UUID], weights: dict[uuid.UUID, Counter]) -> dict:
    """Each page takes the group most of its neighbours are in, until nothing changes."""
    label = {n: str(n) for n in nodes}
    for _ in range(30):
        changed = False
        for n in nodes:
            score: Counter[str] = Counter()
            for m, w in weights[n].items():
                score[label[m]] += w
            if not score:
                continue
            best = max(score.values())
            choices = sorted(lab for lab, s in score.items() if s == best)
            new = label[n] if label[n] in choices else choices[0]
            if new != label[n]:
                label[n] = new
                changed = True
        if not changed:
            break
    return label


async def grouping(session: AsyncSession) -> Grouping:
    g = await load_graph(session)
    self_id = next((t.id for t in g.things.values() if t.is_self), None)
    mains = [i for i, t in g.things.items() if is_main(t.type) and not _is_hub(t)]
    main_set = set(mains)

    # How strongly two main pages belong together: a direct line, or sharing a small thing
    # (they were in the same talk, at the same event, in the same photo).
    weights: dict[uuid.UUID, Counter] = {m: Counter() for m in mains}
    for link in g.links.values():
        a, b = link.source_thing_id, link.target_thing_id
        if a in main_set and b in main_set and a != b:
            weights[a][b] += 3
            weights[b][a] += 3
    for x, t in g.things.items():
        if x in main_set or _is_hub(t) or t.type == "day":
            continue
        around_x = sorted({o for _, o in g.adj.get(x, ()) if o in main_set}, key=str)
        if len(around_x) > HUB_LIMIT:
            continue
        for i, a in enumerate(around_x):
            for b in around_x[i + 1 :]:
                weights[a][b] += 1
                weights[b][a] += 1

    order = sorted(mains, key=lambda i: (-g.degree(i), str(i)))
    label = _label_propagation(order, weights)

    members: dict[str, list[uuid.UUID]] = defaultdict(list)
    for m in order:
        members[label[m]].append(m)
    # Small groups, and anything past the biggest few, go together as loose ends.
    big = sorted(
        (lab for lab, ms in members.items() if len(ms) >= MIN_GROUP),
        key=lambda lab: (-len(members[lab]), lab),
    )[:MAX_GROUPS]
    keep = set(big)
    group_of: dict[uuid.UUID, str] = {}
    for lab, ms in members.items():
        # The group is named after its best connected page, so its id stays put as it grows.
        gid = str(ms[0]) if lab in keep else LOOSE
        for m in ms:
            group_of[m] = gid

    # Everything else joins the group of the main page it is most joined to.
    for x, t in g.things.items():
        if x in group_of or _is_hub(t) or t.type == "day":
            continue
        votes = Counter(group_of[o] for _, o in g.adj.get(x, ()) if o in group_of and o in main_set)
        group_of[x] = (
            sorted(votes.items(), key=lambda kv: (-kv[1], kv[0]))[0][0] if votes else LOOSE
        )

    by_group: dict[str, list[uuid.UUID]] = defaultdict(list)
    for x, gid in group_of.items():
        by_group[gid].append(x)
    tags = await _tags_by_thing(session, list(group_of))

    groups: list[GraphGroup] = []
    used_labels: set[str] = set()
    for gid in sorted(by_group, key=lambda k: (k == LOOSE, -len(by_group[k]), k)):
        ids = by_group[gid]
        main_ids = sorted(
            (i for i in ids if i in main_set), key=lambda i: (-g.degree(i), str(i))
        )
        tag_count = Counter(tag for i in main_ids or ids for tag in tags.get(i, []))
        top_tags = [tag for tag, _ in tag_count.most_common(3)]
        top = [ThingRef.of(g.things[i]) for i in main_ids[:5]]
        if gid == LOOSE:
            name = "Loose ends"
        else:
            best_tag, n = tag_count.most_common(1)[0] if tag_count else ("", 0)
            leaf = best_tag.split("/")[-1].replace("-", " ")
            if leaf and n >= max(2, 0.35 * len(main_ids)) and leaf not in used_labels:
                name = leaf[:1].upper() + leaf[1:]
            else:
                names = [r.name for r in top[:2]]
                name = " & ".join(names) if names else "Group"
        used_labels.add(name.lower())
        groups.append(
            GraphGroup(
                id=gid,
                label=name,
                size=len(ids),
                main=len(main_ids),
                kinds=dict(Counter(g.things[i].type for i in ids).most_common()),
                tags=top_tags,
                top=top,
            )
        )

    crossing: Counter[tuple[str, str]] = Counter()
    for link in g.links.values():
        a, b = group_of.get(link.source_thing_id), group_of.get(link.target_thing_id)
        if a and b and a != b:
            crossing[tuple(sorted((a, b)))] += 1
    edges = [GroupEdge(source=a, target=b, weight=w) for (a, b), w in sorted(crossing.items())]
    return Grouping(group_of, GroupsOut(groups=groups, edges=edges, self_id=self_id), g)


async def group_members(session: AsyncSession, group_id: str, limit: int = 200) -> GraphOut | None:
    """One group's pages. Small things stay counted on their page until it is in focus."""
    result = await grouping(session)
    ids = [i for i, gid in result.group_of.items() if gid == group_id]
    if not ids:
        return None
    g = result.graph
    shown = [i for i in ids if not _small(g.things[i])] or ids
    shown.sort(key=lambda i: (not is_main(g.things[i].type), -g.degree(i), str(i)))
    return await _graph_out(
        session, g, shown[:limit], group_of=result.group_of, total=len(shown)
    )
