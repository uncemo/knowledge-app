"""A stress map: 1,000 people and as many lines between them as asked (STRESS_LINES).

Fills a SEPARATE local database, knowledge_demo_stress. The people sit in 25 circles of 40; most
lines stay inside a circle and the rest cross between circles, so the map still has islands until
the lines get so many that everyone knows everyone. At most every pair once: 499,500 lines.
You are linked to everyone too (those lines are hidden on the map).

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


def build(owner: str, lines: int):
    n = 0

    def new_id() -> uuid.UUID:
        nonlocal n
        n += 1
        return uuid.uuid5(NS, str(n))

    start = datetime(2025, 1, 1, 9, tzinfo=UTC)
    things: list[dict] = []
    names: set[str] = set()

    def thing(name: str, *, is_self=False) -> uuid.UUID:
        base, i = name, 2
        while name in names:
            name = f"{base} ({i})"
            i += 1
        names.add(name)
        tid = new_id()
        created = start + timedelta(minutes=len(things))
        things.append(
            {
                "id": tid, "name": name, "type": "person", "summary": None, "aliases": [],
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
            print(f"seed_stress_map: {len(things)} people, {made} lines between them (+{PEOPLE} to you)")
    finally:
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())
