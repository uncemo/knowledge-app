"""A stress map: 1,000 people, as many lines between them as asked (STRESS_LINES), and the rest
of a life around them: companies, ideas, places, talks, events, photos, PDFs and opinions (about
3,800 more pages, so the whole map stays under the app's 5,000 pages).

Fills a SEPARATE local database, knowledge_demo_stress. The people sit in 25 circles of 40; most
lines stay inside a circle and the rest cross between circles, so the map still has islands until
the lines get so many that everyone knows everyone. At most every pair once: 499,500 lines.
Talks, events and photos mostly gather people of one circle. You are linked to every person too
(those lines are hidden on the map).

    STRESS_LINES=20000 apps/api/scripts/demo_server.sh --stress --reset

Safety: it refuses to run unless DATABASE_URL is exactly the local stress database, and it does
nothing if that database already has objects.
"""

import asyncio
import os
import random
import sys
import uuid
from datetime import UTC, datetime, timedelta

STRESS_DATABASE_URL = "postgresql+asyncpg://localhost/knowledge_demo_stress"

if os.environ.get("DATABASE_URL") != STRESS_DATABASE_URL:
    sys.exit(f"seed_stress_map: refusing to run: DATABASE_URL must be exactly {STRESS_DATABASE_URL}")

from sqlalchemy import func, insert, select  # noqa: E402
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine  # noqa: E402

from app.config import get_settings  # noqa: E402
from app.models import Link, Thing  # noqa: E402
from app.text import name_keys  # noqa: E402

PEOPLE = 1000
CIRCLES = 25
IN_CIRCLE = 0.85  # share of lines inside a circle, while there is room
MAX_LINES = PEOPLE * (PEOPLE - 1) // 2
R = random.Random(20261117)
NS = uuid.UUID("0b8f6a52-3c1e-4f7a-9d2b-7e5a1c9f4d33")
CHUNK = 2000  # rows per insert (Postgres allows ~32k parameters per statement)

FIRST = """Ada Aylin Ali Amir Ana Anna Arda Aria Ayşe Baran Ben Berk Bora Can Cansu Carla Chen Chloe
Cem Dan Daria Defne Deniz Derya Diego Dilan Ece Elif Ella Emir Emma Eren Ezgi Felix Finn Gizem Grace
Hana Hasan Ida Ilker Ines Ipek Isaac Jack Jade James Jin Jonas Kaan Kai Kemal Kerem Lara Leo Lena
Liam Lucas Luca Maya Mehmet Mei Mert Mia Mila Murat Nadia Nina Noah Nora Oğuz Olivia Omar Oscar Ozan
Pablo Pelin Priya Rafael Rosa Ruby Sam Sara Selin Sena Sofia Sophie Tara Theo Tom Tuna Umut Vera
Yağmur Yusuf Zara Zed Zeynep""".split()
LAST = """Acar Adams Aksoy Arslan Aydın Bauer Becker Bianchi Brown Çelik Chen Clarke Costa Demir Doğan
Dubois Erdem Evans Fischer Garcia Gill Güneş Hall Hansen Ivanova Jensen Kaya Khan Koch Kılıç Kurt Lee
Martin Meyer Moreau Müller Novak Öztürk Park Rossi Sato Schmidt Silva Şahin Turner Vogel Wagner Walsh
Yılmaz Young""".split()


CO_A = "Blue Kite Maple North Granite Indigo Atlas Nimbus Fern Silver Harbor Oak Copper Lumen".split()
CO_B = "Systems Studio Labs Media Foods Bank Ventures Bio Works Health Logistics Energy".split()
IDEA_A = "Rent splitting Voice journaling Shared garden Book swap Language exchange Bike repair Podcast Meal planning".split()
IDEA_B = "app club map service project newsletter".split()
PLACES = ["Kadıköy", "Moda", "Cihangir", "Kreuzberg", "Shoreditch", "Bebek", "Alsancak", "Neukölln", "Hackney", "Galata",
          "Brixton", "Mitte", "Beşiktaş", "Camden", "Prenzlauer Berg", "Karaköy", "Peckham", "Nişantaşı", "Islington", "Üsküdar"]  # fmt: skip
EVENTS = ["Birthday dinner", "Climbing session", "Football match", "Board game night", "Concert", "Wedding", "Hike",
          "Book club", "Picnic", "House party", "Running club", "Exhibition", "Meetup"]  # fmt: skip
PDFS = ["Contract", "Invoice", "Lease", "Report", "Ticket", "Payslip", "Brochure"]
OPINION_ON = ["remote work", "city life", "start-ups", "AI tools", "renting vs buying", "social media"]


def build(owner: str, lines: int):
    n = 0

    def new_id() -> uuid.UUID:
        nonlocal n
        n += 1
        return uuid.uuid5(NS, str(n))

    start = datetime(2025, 1, 1, 9, tzinfo=UTC)
    things: list[dict] = []
    names: set[str] = set()
    name_of: dict[uuid.UUID, str] = {}

    def thing(name: str, *, is_self=False, type_: str = "person") -> uuid.UUID:
        base, i = name, 2
        while name in names:
            name = f"{base} ({i})"
            i += 1
        names.add(name)
        tid = new_id()
        name_of[tid] = name
        created = start + timedelta(minutes=len(things))
        things.append(
            {
                "id": tid, "name": name, "type": type_, "summary": None, "aliases": [],
                "name_keys": name_keys(name, []), "is_self": is_self, "is_agent": False,
                "file_entry_id": None, "created_at": created, "updated_at": created,
            }
        )  # fmt: skip
        return tid

    me = thing(owner, is_self=True)
    people = [thing(f"{R.choice(FIRST)} {R.choice(LAST)}") for _ in range(PEOPLE)]
    circle = [i % CIRCLES for i in range(PEOPLE)]
    members = [[i for i in range(PEOPLE) if circle[i] == c] for c in range(CIRCLES)]

    lines = min(lines, MAX_LINES)
    pairs: set[tuple[int, int]] = set()
    if lines >= MAX_LINES * 0.5:
        # Dense: take pairs from the full list (inside circles first), no rejection sampling.
        inside = [(a, b) for m in members for x, a in enumerate(m) for b in m[x + 1 :]]
        cross = [(a, b) for a in range(PEOPLE) for b in range(a + 1, PEOPLE) if circle[a] != circle[b]]
        R.shuffle(cross)
        take_in = min(len(inside), round(lines * IN_CIRCLE)) if lines < MAX_LINES else len(inside)
        R.shuffle(inside)
        pairs.update(inside[:take_in])
        pairs.update(cross[: lines - take_in])
        if len(pairs) < lines:
            pairs.update(inside[take_in : take_in + lines - len(pairs)])
    else:
        room_in = sum(len(m) * (len(m) - 1) // 2 for m in members)
        want_in = min(room_in, round(lines * IN_CIRCLE))
        while len(pairs) < want_in:
            m = members[R.randrange(CIRCLES)]
            a, b = R.sample(m, 2)
            pairs.add((min(a, b), max(a, b)))
        while len(pairs) < lines:
            a, b = R.sample(range(PEOPLE), 2)
            pairs.add((min(a, b), max(a, b)))

    rows: list[dict] = []

    def link(src: uuid.UUID, dst: uuid.UUID, relation: str) -> None:
        rows.append(
            {
                "id": new_id(), "source_thing_id": src, "target_thing_id": dst, "relation": relation,
                "note": None, "started_at": None, "ended_at": None, "entry_id": None,
                "ended_by_entry_id": None, "replaces_link_id": None, "origin": "ai", "created_at": start,
            }
        )  # fmt: skip

    for p in people:
        link(me, p, "knows")
    for a, b in pairs:
        link(people[a], people[b], "friend of" if circle[a] == circle[b] else "knows")

    # ---- the rest of a life: a few people of one circle (sometimes one from another) per thing
    def some(lo: int, hi: int) -> list[uuid.UUID]:
        m = members[R.randrange(CIRCLES)]
        picked = R.sample(m, min(len(m), R.randint(lo, hi)))
        if R.random() < 0.2:
            picked.append(R.randrange(PEOPLE))
        return [people[i] for i in dict.fromkeys(picked)]

    companies = [thing(f"{R.choice(CO_A)} {R.choice(CO_B)}", type_="company") for _ in range(60)]
    for c in companies:
        for p in some(6, 18):
            link(p, c, "works at")
    ideas = [thing(f"{R.choice(IDEA_A)} {R.choice(IDEA_B)}", type_="idea") for _ in range(120)]
    for i in ideas:
        for p in some(1, 5):
            link(p, i, "talked about")
        if R.random() < 0.5:
            link(me, i, "thinks about")
    places = [thing(p, type_="place") for p in PLACES]
    when = start
    for k in range(1100):
        when += timedelta(hours=R.randint(3, 20))
        who = some(1, 4)
        first = [name_of[p].split(" ")[0] for p in who]
        with_ = first[0] if len(first) == 1 else f"{first[0]} and {first[1]}" if len(first) == 2 else f"{first[0]} and others"
        talk = thing(f"Talk with {with_} on {when:%-d %b %Y}", type_="talk")
        for p in who:
            link(p, talk, "took part in")
    for k in range(800):
        when += timedelta(hours=R.randint(5, 30))
        ev = thing(f"{R.choice(EVENTS)} {when:%-d %b %Y}", type_="event")
        for p in some(3, 10):
            link(p, ev, "went to")
        link(ev, R.choice(places), "at")
    for k in range(1300):
        ph = thing(f"Photo from {start + timedelta(days=R.randint(0, 700)):%-d %b %Y} ({k})", type_="photo")
        for p in some(1, 4):
            link(ph, p, "shows")
    for k in range(250):
        pdf = thing(f"{R.choice(PDFS)} {k + 1}", type_="pdf")
        link(pdf, R.choice(companies) if R.random() < 0.5 else people[R.randrange(PEOPLE)], "about")
    for k in range(200):
        op = thing(f"Opinion on {R.choice(OPINION_ON)} ({k + 1})", type_="opinion")
        link(people[R.randrange(PEOPLE)], op, "holds")
        link(op, R.choice(ideas), "about")
    return things, rows, len(pairs)



async def main() -> None:
    settings = get_settings()
    if settings.database_url != STRESS_DATABASE_URL:
        sys.exit("seed_stress_map: refusing to run: settings point at another database")
    lines = int(os.environ.get("STRESS_LINES") or 20000)
    engine = create_async_engine(settings.database_url)
    try:
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        async with sessions() as session:
            if await session.scalar(select(func.count()).select_from(Thing)):
                print("seed_stress_map: objects already exist, leaving the stress data as it is")
                return
            things, rows, made = build(settings.owner_name, lines)
            await session.execute(insert(Thing), things)
            for i in range(0, len(rows), CHUNK):
                await session.execute(insert(Link), rows[i : i + CHUNK])
            await session.commit()
            kinds: dict[str, int] = {}
            for t in things:
                kinds[t["type"]] = kinds.get(t["type"], 0) + 1
            print(f"seed_stress_map: {len(things)} pages {kinds}, {made} lines between people, {len(rows)} lines in all")
    finally:
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())
