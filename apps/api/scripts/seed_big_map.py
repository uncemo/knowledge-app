"""A big demo map for checking the Map tab at size (docs/app/MAP.md section 9).

Fills a SEPARATE local database, knowledge_demo_big, with about 3,000 pages and 8,000 current
lines that look like a real life filed over a couple of years: circles of friends, colleagues at
companies, ideas, many talks, events, photos, PDFs, opinions and places attached, days for the
events and talks, a few very connected people, and Me linked widely. A few hundred past (ended)
lines are added too; /graph leaves them out.

It is deterministic (fixed random seed), so every builder sees the same map, and fast (bulk
inserts, a few seconds). Only pages, lines and tags are made: no notes, facts or suggestions.

Safety: it refuses to run unless DATABASE_URL is exactly the local big demo database, and it does
nothing if that database already has objects.

    apps/api/scripts/demo_server.sh --big [--reset]      (the usual way)
"""

import asyncio
import os
import random
import sys
import uuid
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

BIG_DATABASE_URL = "postgresql+asyncpg://localhost/knowledge_demo_big"

if os.environ.get("DATABASE_URL") != BIG_DATABASE_URL:
    sys.exit(f"seed_big_map: refusing to run: DATABASE_URL must be exactly {BIG_DATABASE_URL}")

from sqlalchemy import func, insert, select  # noqa: E402
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine  # noqa: E402

from app.config import get_settings  # noqa: E402
from app.models import Link, Tag, Thing, link_tags, thing_tags  # noqa: E402
from app.text import name_keys  # noqa: E402

TZ = ZoneInfo(os.environ.get("TIMEZONE") or "Europe/London")
TODAY = datetime.now(TZ).date()
R = random.Random(20261116)
NS = uuid.UUID("6f1c2b8e-1d2a-4c55-9a0e-3b7d5e2f9a10")  # ids are stable across reseeds

FIRST = """Ada Aylin Ali Amir Ana Anna Arda Aria Ayşe Baran Ben Berk Bora Can Cansu Carla Chen Chloe
Cem Dan Daria Defne Deniz Derya Diego Dilan Ece Elif Ella Emir Emma Eren Ezgi Felix Finn Gizem Grace
Hana Hasan Ida Ilker Ines Ipek Isaac Jack Jade James Jin Jonas Kaan Kai Kemal Kerem Lara Leo Lena
Liam Lucas Luca Maya Mehmet Mei Mert Mia Mila Murat Nadia Nina Noah Nora Oğuz Olivia Omar Oscar Ozan
Pablo Pelin Priya Rafael Rosa Ruby Sam Sara Selin Sena Sofia Sophie Tara Theo Tom Tuna Umut Vera
Yağmur Yusuf Zara Zed Zeynep""".split()
LAST = """Acar Adams Aksoy Arslan Aydın Bauer Becker Bianchi Brown Çelik Chen Clarke Costa Demir Doğan
Dubois Erdem Evans Fischer Garcia Gill Güneş Hall Hansen Ivanova Jensen Kaya Khan Koch Kılıç Kurt Lee
Lopez Martin Meyer Moreau Müller Nakamura Natarajan Novak Öztürk Patel Petrov Rossi Sato Schmidt Şahin
Silva Smith Tan Taylor Tanaka Turner Vogel Wagner Walsh Wong Yıldız Yılmaz Young Zhang""".split()
CO_A = """Atlas Blue Cedar Copper Delta Ember Fern Granite Harbor Indigo Juniper Kite Lumen Maple
Nimbus North Oak Orbit Pine Quartz River Saffron Slate Summit Tidal Umber Vela Willow Zephyr""".split()
CO_B = """Labs Studio Bank Health Works Capital Systems Foods Media Robotics Analytics Ventures
Energy Logistics Games Bio Cloud Design Partners Collective""".split()
CITIES = """London Istanbul Berlin Lisbon Paris Amsterdam New-York San-Francisco Tokyo Barcelona
Ankara Izmir Copenhagen Stockholm Zurich Milan Dublin Edinburgh Athens Vienna""".split()
SPOTS = """Bar Italia|Monmouth Coffee|Kahve Dünyası|The Barbican|Victoria Park|Moda pier|Prince
Charles Cinema|Climbing wall in Hackney|Borough Market|Karaköy Lokantası|Tate Modern|British
Library|Columbia Road|Galata Tower|Soho House|Hampstead Heath|Kadıköy market|Shoreditch office|
Brick Lane|Bebek coffee shop""".replace("\n", " ").split("|")
IDEA_A = """Shared|Voice|Tiny|Open|Local|Family|Weekly|Quiet|Pocket|Slow|Smart|Community|Instant|Offline""".split("|")
IDEA_B = """reading club|journaling|budget tracker|recipe box|rent app|trip planner|photo vault|garden
planner|language swap|repair log|book swap|run club|dinner club|newsletter|podcast|tool library|
habit tracker|gift list|study group|map of friends""".replace("\n", " ").split("|")
TOPICS = """pricing|hiring|fundraising|the move|holidays|design|AI|health|books|football|housing|
travel|the wedding|the launch|retention|burnout|music|cooking|investing|the new office""".replace("\n", " ").split("|")
OPINION = [
    "{x} is underpriced", "{x} should hire slower", "{x} needs a clearer story", "{x} will do well",
    "{x} is too early", "{x} is worth more time", "{x} should focus on one city", "{x} is overrated",
]
CIRCLES = [
    ("school friends", "friends/school"), ("university", "friends/uni"), ("Istanbul friends", "istanbul"),
    ("climbing", "sport/climbing"), ("family", "family"), ("book club", "reading"),
    ("founders", "founders"), ("investors", "investors"), ("neighbours", "housing"),
    ("design people", "design"), ("football", "sport/football"), ("running club", "sport/running"),
    ("old flatmates", "housing"), ("conference friends", "work/events"), ("Berlin crowd", "berlin"),
    ("Lisbon trip", "travel"), ("music", "music"), ("parents at school", "family/school"),
    ("ex-colleagues", "work"), ("fintech", "fintech"), ("health", "health"), ("cooking", "food"),
]


def at(day_: date, hour: int, minute: int = 0) -> datetime:
    return datetime.combine(day_, time(hour, minute), TZ).astimezone(UTC)


def past_day(max_back: int = 700, min_back: int = 0) -> date:
    # More recent days are more likely, like a real diary.
    back = int(min_back + (max_back - min_back) * (R.random() ** 1.8))
    return TODAY - timedelta(days=back)


class Big:
    def __init__(self) -> None:
        self.n = 0
        self.things: list[dict] = []
        self.links: list[dict] = []
        self.tags: dict[str, uuid.UUID] = {}
        self.thing_tag_rows: set[tuple[uuid.UUID, uuid.UUID]] = set()
        self.link_tag_rows: set[tuple[uuid.UUID, uuid.UUID]] = set()
        self.names: set[str] = set()
        self.days: dict[date, uuid.UUID] = {}
        self.pairs: set[tuple[uuid.UUID, uuid.UUID, str]] = set()
        self.name_of: dict[uuid.UUID, str] = {}

    def _id(self) -> uuid.UUID:
        self.n += 1
        return uuid.uuid5(NS, str(self.n))

    def tag(self, name: str) -> uuid.UUID:
        if name not in self.tags:
            self.tags[name] = self._id()
        return self.tags[name]

    def unique(self, name: str) -> str:
        base, i = name, 2
        while name in self.names:
            name = f"{base} ({i})"
            i += 1
        self.names.add(name)
        return name

    def thing(self, name: str, type_: str, *, created: datetime, tags=(), summary=None, **extra) -> uuid.UUID:
        tid = self._id()
        name = self.unique(name)
        self.name_of[tid] = name
        self.things.append(
            {
                "id": tid, "name": name, "type": type_, "summary": summary, "aliases": [],
                "name_keys": name_keys(name, []), "is_self": False, "is_agent": False,
                "file_entry_id": None, "created_at": created, "updated_at": created, **extra,
            }
        )  # fmt: skip
        for t in tags:
            self.thing_tag_rows.add((tid, self.tag(t)))
        return tid

    def line(self, src, relation, dst, *, when: datetime, tags=(), ended: date | None = None) -> bool:
        if src == dst or (src, dst, relation) in self.pairs:
            return False
        self.pairs.add((src, dst, relation))
        lid = self._id()
        self.links.append(
            {
                "id": lid, "source_thing_id": src, "target_thing_id": dst, "relation": relation,
                "note": None, "started_at": None, "ended_at": ended, "entry_id": None,
                "ended_by_entry_id": None, "replaces_link_id": None, "origin": "ai", "created_at": when,
            }
        )  # fmt: skip
        for t in tags or (relation.replace(" ", "-"),):
            self.link_tag_rows.add((lid, self.tag(t)))
        return True

    def day(self, d: date) -> uuid.UUID:
        if d not in self.days:
            self.days[d] = self.thing(d.isoformat(), "day", created=at(d, 8))
        return self.days[d]


def build(owner: str, agent_name: str) -> Big:
    g = Big()
    start = TODAY - timedelta(days=720)
    me = g.thing(owner, "person", created=at(start, 9), summary="The person this map belongs to.")
    g.things[-1]["is_self"] = True
    agent = g.thing(agent_name, "agent", created=at(start, 9), summary="The assistant that looks after this map.")
    g.things[-1]["is_agent"] = True

    def made() -> datetime:
        return at(past_day(), R.randint(8, 22), R.randint(0, 59))

    # ---- places
    cities = [g.thing(c.replace("-", " "), "place", created=made(), tags=["places"]) for c in CITIES]
    spots = [g.thing(s.strip(), "place", created=made(), tags=["places", "london"]) for s in SPOTS]
    g.line(me, "lives in", cities[0], when=at(start, 9))
    g.line(me, "from", cities[1], when=at(start, 9))

    # ---- companies (120), a few big ones
    companies: list[uuid.UUID] = []
    while len(companies) < 120:
        name = f"{R.choice(CO_A)} {R.choice(CO_B)}"
        if name in g.names:
            continue
        companies.append(g.thing(name, "company", created=made(), tags=[R.choice(["work", "fintech", "design", "health", "founders"])]))
    big_cos = companies[:8]
    for c in companies:
        g.line(c, "based in", R.choice(cities[:8]), when=made(), tags=("places",))

    # ---- people (660), in circles; a few hubs know a lot of people
    circle_members: list[list[uuid.UUID]] = [[] for _ in CIRCLES]
    people: list[uuid.UUID] = []
    person_circle: dict[uuid.UUID, int] = {}
    employer: dict[uuid.UUID, uuid.UUID] = {}
    while len(people) < 660:
        ci = min(int(R.expovariate(1 / 6)), len(CIRCLES) - 1)  # some circles much bigger than others
        name = f"{R.choice(FIRST)} {R.choice(LAST)}"
        p = g.thing(name, "person", created=made(), tags=[CIRCLES[ci][1]])
        people.append(p)
        person_circle[p] = ci
        circle_members[ci].append(p)
    hubs = R.sample(people, 12)

    for p in people:
        ci = person_circle[p]
        circle = circle_members[ci]
        # Friends in the same circle, sometimes across circles.
        for _ in range(R.choice((1, 1, 1, 2, 2, 3))):
            other = R.choice(circle) if R.random() < 0.85 else R.choice(people)
            g.line(p, R.choice(("friends with", "knows", "friends with")), other, when=made(), tags=(CIRCLES[ci][1],))
        # Work: bigger companies take more people.
        if R.random() < 0.82:
            co = R.choice(big_cos) if R.random() < 0.3 else R.choice(companies)
            employer[p] = co
            g.line(p, "works at", co, when=made(), tags=("work",))
            if R.random() < 0.12:  # a past job, ended: /graph must leave it out
                g.line(p, "worked at", R.choice(companies), when=made(), tags=("work",), ended=past_day(300, 30))
        if R.random() < 0.35:
            g.line(p, "lives in", R.choice(cities), when=made(), tags=("places",))
        # Me knows a good share of people, most of all family and close circles.
        if R.random() < (0.55 if ci < 5 else 0.2):
            rel = "cousin of" if CIRCLES[ci][0] == "family" and R.random() < 0.5 else "knows"
            g.line(p, rel, me, when=made(), tags=(CIRCLES[ci][1],))
    for h in hubs:
        for other in R.sample(people, R.randint(20, 35)):
            g.line(h, "knows", other, when=made(), tags=("work",))
        g.line(h, "introduced me to", R.choice(people), when=made(), tags=("friends",))
        g.line(me, "knows", h, when=made(), tags=("friends",))
    for co in R.sample(companies, 20):  # founders
        g.line(R.choice(people), "founded", co, when=made(), tags=("founders",))
    for _ in range(40):  # companies working together
        a, b = R.sample(companies, 2)
        g.line(a, R.choice(("partners with", "invests in", "customer of")), b, when=made(), tags=("work",))
    g.line(me, "works at", big_cos[0], when=at(start, 9), tags=("work",))

    # ---- ideas (130)
    ideas: list[uuid.UUID] = []
    while len(ideas) < 130:
        name = f"{R.choice(IDEA_A)} {R.choice(IDEA_B).strip()}"
        if name in g.names:
            continue
        i = g.thing(name, "idea", created=made(), tags=["ideas"] + (["ideas/start-up"] if R.random() < 0.4 else []))
        ideas.append(i)
        if R.random() < 0.5:
            g.line(me, "came up with", i, when=made(), tags=("ideas",))
        for _ in range(R.randint(1, 4)):
            g.line(i, R.choice(("inspired by", "could help", "for")), R.choice(people + companies), when=made(), tags=("ideas",))

    mains = people + companies + ideas

    def anyone(n: int) -> list[uuid.UUID]:
        # Mostly from one circle, so attached things cluster where friends are.
        circle = circle_members[min(int(R.expovariate(1 / 6)), len(CIRCLES) - 1)]
        pool = circle if len(circle) >= n and R.random() < 0.75 else people
        return R.sample(pool, n)

    # ---- talks (600): someone took part, about something, on a day
    for _ in range(600):
        d = past_day()
        who = anyone(R.choice((1, 1, 1, 2, 2, 3)))
        names = " and ".join(n.split()[0] for n in (_name(g, w) for w in who))
        talk = g.thing(f"Talk with {names} on {d.isoformat()}", "talk", created=at(d, 18), tags=[R.choice(TOPICS)])
        for w in who:
            g.line(w, "took part in", talk, when=at(d, 18), tags=("took-part-in",))
        g.line(talk, "about", R.choice(mains) if R.random() < 0.6 else employer.get(who[0], R.choice(companies)), when=at(d, 18), tags=("about",))
        g.line(talk, "on", g.day(d), when=at(d, 18), tags=("on",))
        if R.random() < 0.2:
            g.line(talk, "at", R.choice(spots), when=at(d, 18), tags=("places",))
        if R.random() < 0.15:
            g.line(me, "took part in", talk, when=at(d, 18), tags=("took-part-in",))

    # ---- events (240): several went, for a company or idea, on a day, at a place
    for _ in range(240):
        d = past_day()
        kind = R.choice(("dinner", "birthday", "launch party", "meetup", "wedding", "offsite", "match", "concert", "hike"))
        who = anyone(R.randint(2, 8))
        ev = g.thing(f"{_name(g, who[0]).split()[0]}'s {kind}", "event", created=at(d, 20), tags=["events"])
        for w in who:
            g.line(w, "went to", ev, when=at(d, 20), tags=("events",))
        if R.random() < 0.4:
            g.line(me, "went to", ev, when=at(d, 20), tags=("events",))
        if R.random() < 0.4:
            g.line(ev, "for", R.choice(companies + ideas), when=at(d, 20), tags=("work",))
        g.line(ev, "on", g.day(d), when=at(d, 20), tags=("on",))
        g.line(ev, "at", R.choice(spots + cities), when=at(d, 20), tags=("places",))

    # ---- photos (260) and PDFs (120): no real files, the map only needs the pages
    for _ in range(260):
        d = past_day()
        who = anyone(R.randint(1, 3))
        ph = g.thing(f"Photo from {d.strftime('%d %b %Y')}", "photo", created=at(d, 15), tags=["photos"])
        for w in who:
            g.line(ph, "shows", w, when=at(d, 15), tags=("shows",))
    for _ in range(120):
        d = past_day()
        target = R.choice(companies + ideas)
        pdf = g.thing(f"{_name(g, target)} {R.choice(('deck', 'contract', 'report', 'notes', 'invoice'))}", "pdf", created=at(d, 11), tags=["files"])
        g.line(pdf, "mentions", target, when=at(d, 11), tags=("mentions",))
        if R.random() < 0.5:
            g.line(pdf, "mentions", R.choice(people), when=at(d, 11), tags=("mentions",))

    # ---- opinions (220): held by Me (most) or the Agent, about one main page
    for _ in range(220):
        d = past_day(400)
        about = R.choice(mains)
        op = g.thing(R.choice(OPINION).format(x=_name(g, about)), "opinion", created=at(d, 21), tags=["opinions"])
        g.line(me if R.random() < 0.8 else agent, "thinks", op, when=at(d, 21), tags=("thinks",))
        g.line(op, "about", about, when=at(d, 21), tags=("about",))

    # ---- topics and items, and a few pages with no lines at all
    for t in TOPICS:
        top = g.thing(t.capitalize(), "topic", created=made(), tags=["topics"])
        for m in R.sample(mains, R.randint(2, 6)):
            g.line(m, "interested in", top, when=made(), tags=("topics",))
    for k in range(60):
        it = g.thing(f"{R.choice(('Bike', 'Camera', 'Guitar', 'Board game', 'Book', 'Plant', 'Lamp'))} from {_name(g, people[k]).split()[0]}", "item", created=made(), tags=["things"])
        g.line(people[k], "gave me", it, when=made(), tags=("things",))
    for k in range(25):
        g.thing(f"Loose note {k + 1}", "other", created=made(), tags=["inbox"])

    # ---- ended lines (past, not drawn), so /graph's filter is exercised
    for _ in range(200):
        a, b = R.sample(people, 2)
        g.line(a, "dating", b, when=made(), tags=("friends",), ended=past_day(400, 20))
    return g


def _name(g: Big, tid: uuid.UUID) -> str:
    return g.name_of[tid]


async def main() -> None:
    settings = get_settings()
    if settings.database_url != BIG_DATABASE_URL:
        sys.exit("seed_big_map: refusing to run: settings point at another database")
    engine = create_async_engine(settings.database_url)
    try:
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        async with sessions() as session:
            if await session.scalar(select(func.count()).select_from(Thing)):
                print("seed_big_map: objects already exist, leaving the big demo data as it is")
                return
            g = build(settings.owner_name, settings.agent_name)
            await session.execute(insert(Tag), [{"id": i, "name": n} for n, i in g.tags.items()])
            await session.execute(insert(Thing), g.things)
            await session.execute(insert(Link), g.links)
            await session.execute(insert(thing_tags), [{"thing_id": a, "tag_id": b} for a, b in g.thing_tag_rows])
            await session.execute(insert(link_tags), [{"link_id": a, "tag_id": b} for a, b in g.link_tag_rows])
            await session.commit()
            current = sum(1 for link in g.links if link["ended_at"] is None)
            print(f"seed_big_map: {len(g.things)} pages ({len(g.days)} days), {current} current lines, {len(g.links) - current} ended")
    finally:
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())
