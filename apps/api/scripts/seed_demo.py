"""Demo data for the local demo server (scripts/demo_server.sh), for building and checking the app.

Written with the app's own ORM models, so it matches what the pipeline makes. It covers every
state the screens must show: the owner's and the agent's pages, people, companies, ideas, events
with their days, talks (two with the same person on the same day), opinions held by Me and by the
Agent, a photo and a PDF with real files, past notes and a reworded line, notes from the web,
many tags, notes in every status, suggestions of every kind, and what the agent did on its own.

Safety: it refuses to run unless DATABASE_URL is exactly the local demo database, and it does
nothing if the database already has objects. Dates are relative to today, so "Today" and
"Yesterday" always show.

    PYTHONPATH=apps/api apps/api/.venv/bin/python apps/api/scripts/seed_demo.py
"""

import asyncio
import os
import struct
import sys
import uuid
import zlib
from datetime import UTC, date, datetime, time, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

DEMO_DATABASE_URL = "postgresql+asyncpg://localhost/knowledge_demo"

if os.environ.get("DATABASE_URL") != DEMO_DATABASE_URL:
    sys.exit(f"seed_demo: refusing to run: DATABASE_URL must be exactly {DEMO_DATABASE_URL}")

from sqlalchemy import func, insert, select  # noqa: E402
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine  # noqa: E402

from app.config import get_settings  # noqa: E402
from app.models import (  # noqa: E402
    AgentLog,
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
from app.text import name_keys  # noqa: E402

TZ = ZoneInfo(os.environ.get("TIMEZONE") or "Europe/London")
TODAY = datetime.now(TZ).date()


def day(offset: int) -> date:
    """A calendar day relative to today (negative = past)."""
    return TODAY + timedelta(days=offset)


def at(offset: int, hour: int, minute: int = 0) -> datetime:
    """A moment on a day relative to today, local time, stored as UTC."""
    return datetime.combine(day(offset), time(hour, minute), TZ).astimezone(UTC)


# ---------------------------------------------------------------- small real files


def tiny_png(width: int = 96, height: int = 72) -> bytes:
    """A real PNG: a soft blue-to-teal gradient with a light square (a 'whiteboard')."""
    rows = []
    for y in range(height):
        row = bytearray([0])  # filter: none
        for x in range(width):
            inside = 18 <= x < width - 18 and 14 <= y < height - 14
            if inside:
                r, g, b = 245, 245, 240
                if (y - 14) % 10 == 5 and 24 <= x < width - 30:
                    r, g, b = 70, 90, 200  # lines of "writing"
            else:
                r = 40 + x
                g = 90 + y
                b = 200 - y
            row += bytes((min(r, 255), min(g, 255), max(min(b, 255), 0)))
        rows.append(bytes(row))
    raw = b"".join(rows)

    def chunk(kind: bytes, data: bytes) -> bytes:
        body = kind + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")


def tiny_pdf(lines: list[str]) -> bytes:
    """A real one-page PDF with a few lines of text."""

    def esc(s: str) -> str:
        return s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")

    text_ops = ["BT", "/F1 20 Tf", "72 720 Td", f"({esc(lines[0])}) Tj", "/F1 12 Tf"]
    for line in lines[1:]:
        text_ops += ["0 -22 Td", f"({esc(line)}) Tj"]
    text_ops.append("ET")
    stream = "\n".join(text_ops).encode("latin-1")
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
        b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for i, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += f"{i} 0 obj\n".encode() + body + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode()
    for off in offsets:
        out += f"{off:010d} 00000 n \n".encode()
    out += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return bytes(out)


# ---------------------------------------------------------------- the seed


class Seed:
    def __init__(self, session):
        self.s = session
        self.tags: dict[str, Tag] = {}
        self.things: dict[str, Thing] = {}
        self.thing_tag_rows: set[tuple[uuid.UUID, uuid.UUID]] = set()
        self.entry_tag_rows: set[tuple[uuid.UUID, uuid.UUID]] = set()
        self.link_tag_rows: set[tuple[uuid.UUID, uuid.UUID]] = set()
        self.entry_thing_rows: dict[tuple[uuid.UUID, uuid.UUID], bool] = {}
        # The models have no relationships, so insert order is set by hand: entries, things,
        # links (in the order made, for replaces_link_id), facts.
        self.pending: dict[str, list] = {"entries": [], "things": [], "links": [], "facts": []}

    def tag(self, name: str) -> Tag:
        if name not in self.tags:
            self.tags[name] = Tag(id=uuid.uuid4(), name=name)
        return self.tags[name]

    def thing(self, key: str, name: str, type_: str, *, summary=None, aliases=(), tags=(), created=None, **extra) -> Thing:
        t = Thing(
            id=uuid.uuid4(),
            name=name,
            type=type_,
            summary=summary,
            aliases=list(aliases),
            name_keys=name_keys(name, list(aliases)),
            created_at=created or at(-30, 9),
            updated_at=created or at(-30, 9),
            **extra,
        )
        self.pending["things"].append(t)
        self.things[key] = t
        for name_ in tags:
            self.thing_tag_rows.add((t.id, self.tag(name_).id))
        return t

    def entry(self, text, *, when, kind="text", status="done", mentions=(), creates=(), tags=(), **extra) -> Entry:
        e = Entry(
            id=extra.pop("id", None) or uuid.uuid4(),
            kind=kind,
            raw_text=text,
            status=status,
            created_at=when,
            processed_at=when + timedelta(seconds=40) if status == "done" else None,
            attempts=1 if status == "done" else extra.pop("attempts", 0),
            **extra,
        )
        self.pending["entries"].append(e)
        for key in creates:
            self.entry_thing_rows[(e.id, self.things[key].id)] = True
        for key in mentions:
            self.entry_thing_rows.setdefault((e.id, self.things[key].id), False)
        for name_ in tags:
            self.entry_tag_rows.add((e.id, self.tag(name_).id))
        return e

    def line(self, src, relation, dst, *, entry=None, tags=(), note=None, started=None, ended=None, ended_by=None, replaces=None, origin="ai", when=None) -> Link:
        link = Link(
            id=uuid.uuid4(),
            source_thing_id=self.things[src].id,
            target_thing_id=self.things[dst].id,
            relation=relation,
            note=note,
            started_at=started,
            ended_at=ended,
            entry_id=entry.id if entry else None,
            ended_by_entry_id=ended_by.id if ended_by else None,
            replaces_link_id=replaces.id if replaces else None,
            origin=origin,
            created_at=when or (entry.created_at if entry else at(-30, 9)),
        )
        self.pending["links"].append(link)
        # Every line has a tag; with none given, the relation itself is the tag.
        for name_ in tags or (relation.replace(" ", "-"),):
            self.link_tag_rows.add((link.id, self.tag(name_).id))
        return link

    def fact(self, key, text, *, entry=None, started=None, ended=None, ended_by=None, origin="user", source_url=None, when=None) -> Fact:
        f = Fact(
            id=uuid.uuid4(),
            thing_id=self.things[key].id,
            text=text,
            started_at=started,
            ended_at=ended,
            entry_id=entry.id if entry else None,
            ended_by_entry_id=ended_by.id if ended_by else None,
            origin=origin,
            source_url=source_url,
            created_at=when or (entry.created_at if entry else at(-30, 9)),
        )
        self.pending["facts"].append(f)
        return f

    def day_page(self, offset: int) -> str:
        key = f"day:{offset}"
        if key not in self.things:
            self.thing(key, day(offset).isoformat(), "day", created=at(offset, 8))
        return key

    async def flush_joins(self):
        self.s.add_all(self.tags.values())
        for group in ("entries", "things", "links", "facts"):
            if group == "links":
                for link in self.pending[group]:  # one at a time: a line may point at an earlier one
                    self.s.add(link)
                    await self.s.flush()
            else:
                self.s.add_all(self.pending[group])
                await self.s.flush()
        if self.thing_tag_rows:
            await self.s.execute(insert(thing_tags), [{"thing_id": a, "tag_id": b} for a, b in self.thing_tag_rows])
        if self.entry_tag_rows:
            await self.s.execute(insert(entry_tags), [{"entry_id": a, "tag_id": b} for a, b in self.entry_tag_rows])
        if self.link_tag_rows:
            await self.s.execute(insert(link_tags), [{"link_id": a, "tag_id": b} for a, b in self.link_tag_rows])
        if self.entry_thing_rows:
            await self.s.execute(
                insert(entry_things),
                [{"entry_id": a, "thing_id": b, "created": c} for (a, b), c in self.entry_thing_rows.items()],
            )


async def seed(session, storage_dir: Path) -> None:
    g = Seed(session)
    settings = get_settings()

    # ---- the two special pages
    g.thing("me", settings.owner_name, "person", summary="The person this map belongs to.", is_self=True, created=at(-60, 9))
    g.thing("agent", settings.agent_name, "agent", summary="The assistant that looks after this map.", is_agent=True, created=at(-60, 9))

    # ---- people (8+), companies (4), ideas (3), places
    g.thing("zed", "Zed Kaya", "person", summary="Founder of Nimbus. Met through Selin.", aliases=["Zed K.", "Zeddy"], tags=["friends", "work", "founders"], created=at(-45, 10))
    g.thing("zedk", "Zed K", "person", summary="Mentioned once at the offsite.", tags=["work"], created=at(-2, 18))
    g.thing("selin", "Selin Yılmaz", "person", summary="Old friend from Istanbul, product designer.", aliases=["Selin Y."], tags=["friends", "design", "istanbul"], created=at(-58, 12))
    g.thing("mehmet", "Mehmet Demir", "person", summary="Works at Atlas Bank on payments.", tags=["friends", "fintech", "payments"], created=at(-58, 12))
    g.thing("ayse", "Ayşe Arslan", "person", summary="My cousin. Runs a small reading group.", tags=["family", "reading"], created=at(-50, 20))
    g.thing("tom", "Tom Becker", "person", summary="Angel investor in London.", tags=["investors", "london"], created=at(-40, 15))
    g.thing("priya", "Priya Natarajan", "person", summary="Engineering lead at Northwind Labs.", tags=["work", "london"], created=at(-35, 11))
    g.thing("leo", "Leo Martin", "person", summary="Designer at Fernway Studio.", tags=["design", "london"], created=at(-20, 16))
    g.thing("hana", "Hana Sato", "person", summary="Landlord of the Hackney flat. Interested in proptech.", tags=["housing", "london"], created=at(-14, 9))
    g.thing("oldflat", "Old flatmates group", "person", summary="A group chat, filed as a person by mistake.", tags=["housing"], created=at(-55, 22))

    g.thing("nimbus", "Nimbus", "company", summary="Zed's start-up: shared cloud storage for families.", tags=["work", "ideas/start-up", "founders"], created=at(-45, 10))
    g.thing("atlas", "Atlas Bank", "company", summary="A digital bank. Mehmet works there.", tags=["fintech", "payments"], created=at(-58, 12))
    g.thing("fernway", "Fernway Studio", "company", summary="A small design studio in Shoreditch.", tags=["design", "london"], created=at(-20, 16))
    g.thing("northwind", "Northwind Labs", "company", summary="Developer tools company.", tags=["work"], created=at(-35, 11))

    g.thing("rentapp", "Rent app", "idea", summary="An app that lets tenants and landlords settle repairs and rent in one place.", tags=["ideas", "ideas/start-up", "housing"], created=at(-14, 9))
    g.thing("readclub", "Shared reading club", "idea", summary="A monthly reading club with friends, notes kept in one place.", tags=["ideas", "reading"], created=at(-50, 20))
    g.thing("voicejournal", "Voice journaling", "idea", summary="Record a minute a day and let it be filed for you.", tags=["ideas"], created=at(-6, 21))

    g.thing("london", "London", "place", tags=["london"], created=at(-58, 12))
    g.thing("istanbul", "Istanbul", "place", tags=["istanbul"], created=at(-58, 12))
    g.thing("soho", "Bar Italia, Soho", "place", tags=["london"], created=at(0, 10))
    g.thing("boardgame", "Wingspan", "board-game", summary="The bird board game Selin brought.", tags=["games"], created=at(-9, 21))

    # ---- events with days
    g.thing("launch", "Nimbus launch party", "event", summary="Launch of the family storage beta.", tags=["work", "founders"], created=at(-12, 20))
    g.thing("birthday", "Selin's birthday dinner", "event", summary="Dinner at a Turkish place in Dalston.", tags=["friends"], created=at(-9, 21))
    g.thing("offsite", "Product offsite", "event", summary="Two days planning with Northwind Labs.", tags=["work"], created=at(-3, 9))
    g.thing("demo", "Rent app demo with Hana", "event", summary="Show Hana the first mock-ups.", tags=["housing", "ideas/start-up"], created=at(0, 12))

    # ---- talks: same person, same day = "(2)"
    talk_zed = f"Talk with Zed on {day(0).isoformat()}"
    g.thing("talk_zed1", talk_zed, "talk", summary="Coffee in Soho about Nimbus pricing.", tags=["work"], created=at(0, 9, 30))
    g.thing("talk_zed2", talk_zed + " (2)", "talk", summary="Evening call about hiring.", tags=["work"], created=at(0, 19, 10))
    g.thing("talk_sm", f"Talk with Selin and Mehmet on {day(-9).isoformat()}", "talk", summary="At Selin's birthday dinner.", tags=["friends"], created=at(-9, 23))
    g.thing("talk_priya", f"Talk with Priya on {day(-3).isoformat()}", "talk", summary="At the offsite.", tags=["work"], created=at(-3, 17))
    g.thing("talk_tom", f"Talk with Tom on {day(-1).isoformat()}", "talk", summary="Tom on what investors want to see.", tags=["investors"], created=at(-1, 13))

    # ---- opinions (only Me and the Agent hold them)
    g.thing("op_me", "Nimbus is underpriced", "opinion", summary="Families would pay twice as much for this.", tags=["work"], created=at(0, 11))
    g.thing("op_agent", "The Rent app needs a landlord on board first", "opinion", summary="Hana could be the first one.", tags=["ideas/start-up", "housing"], created=at(-13, 7))

    # ---- photo and PDF objects, with real files
    photo_entry_id, pdf_entry_id = uuid.uuid4(), uuid.uuid4()
    for entry_id, name, data in ((photo_entry_id, "original.png", tiny_png()), (pdf_entry_id, "original.pdf", tiny_pdf([
        "Nimbus - seed deck",
        "Shared cloud storage for families.",
        "Founder: Zed Kaya",
        "Raising 1.2M to reach 50,000 families.",
    ]))):
        target = storage_dir / str(entry_id) / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)

    g.thing("photo", "Whiteboard from the offsite", "photo", summary="Roadmap sketched by Priya and Zed.", tags=["work"], created=at(-3, 16), file_entry_id=photo_entry_id)
    g.thing("pdf", "Nimbus seed deck", "pdf", summary="Zed's pitch deck for the seed round.", tags=["work", "investors"], created=at(-5, 10), file_entry_id=pdf_entry_id)

    # ---- days for events and talks
    for key, offset in (("launch", -12), ("birthday", -9), ("offsite", -3), ("demo", 2), ("talk_zed1", 0), ("talk_zed2", 0), ("talk_sm", -9), ("talk_priya", -3), ("talk_tom", -1)):
        g.line(key, "on", g.day_page(offset), tags=("on",), when=g.things[key].created_at)

    # ---- entries, oldest first, with what was filed from each
    e_meet = g.entry("Met Selin and her boyfriend Mehmet in Istanbul. Mehmet works at Atlas Bank on payments.", when=at(-58, 12), creates=("selin", "mehmet", "atlas", "istanbul"), tags=["friends"])
    g.fact("selin", "Product designer, freelances for start-ups.", entry=e_meet)
    g.fact("mehmet", "Works on card payments at Atlas Bank.", entry=e_meet, started=day(-400))
    dating = g.line("selin", "dating", "mehmet", entry=e_meet, tags=("friends",), started=day(-700), ended=day(-20))
    g.line("mehmet", "works at", "atlas", entry=e_meet, tags=("work",))
    g.line("selin", "from", "istanbul", entry=e_meet, tags=("istanbul",))
    g.fact("selin", "Lives in Istanbul.", entry=e_meet, ended=day(-30))

    e_ayse = g.entry("Ayşe wants to start a reading club with friends. First book: The Overstory.", when=at(-50, 20), creates=("ayse", "readclub"), mentions=("me",), tags=["reading", "family"])
    g.line("ayse", "cousin of", "me", entry=e_ayse, tags=("family",))
    g.line("ayse", "runs", "readclub", entry=e_ayse, tags=("reading",))
    g.fact("readclub", "First book: The Overstory.", entry=e_ayse)

    e_zed = g.entry("Selin introduced me to Zed Kaya. He is building Nimbus, cloud storage for families.", when=at(-45, 10), creates=("zed", "nimbus"), mentions=("selin", "me"), tags=["work", "founders"])
    g.line("zed", "founded", "nimbus", entry=e_zed, tags=("founders", "work"))
    g.line("selin", "introduced me to", "zed", entry=e_zed, tags=("friends",))
    g.fact("zed", "Studied computer science in Ankara.", entry=e_zed)
    g.fact("nimbus", "Pre-seed, team of four.", entry=e_zed, ended=day(-5))

    e_tom = g.entry("Tom Becker is an angel in London, mostly fintech. Could be useful for Nimbus.", when=at(-40, 15), creates=("tom", "london"), mentions=("nimbus",), tags=["investors"])
    g.line("tom", "lives in", "london", entry=e_tom, tags=("london",))
    g.line("tom", "invests in", "atlas", entry=e_tom, tags=("investors", "fintech"), note="Small cheque in 2023")
    g.fact("tom", "Writes cheques of 25k to 50k.", entry=e_tom)

    e_priya = g.entry("Priya leads engineering at Northwind Labs. Sharp, very direct.", when=at(-35, 11), creates=("priya", "northwind"), tags=["work"])
    g.line("priya", "works at", "northwind", entry=e_priya, tags=("work",), started=day(-900))
    g.fact("priya", "Sharp, very direct.", entry=e_priya)

    e_web = g.entry(None, kind="link", source_url="https://www.techcrunch.com/2026/10/nimbus-family-storage", when=at(-30, 8), mentions=("nimbus", "zed"), tags=["work", "founders"])
    e_web.raw_text = "TechCrunch: Nimbus wants to be the family photo vault. The London start-up has 3,000 families on its waitlist."
    g.fact("nimbus", "3,000 families on the waitlist.", entry=e_web, origin="web", source_url=e_web.source_url)
    g.fact("zed", "Previously an engineer at a large cloud company.", entry=e_web, origin="web", source_url=e_web.source_url)

    e_launch = g.entry("Nimbus launch party tonight. Zed gave a great speech, Tom was there too.", when=at(-12, 22), creates=("launch",), mentions=("nimbus", "zed", "tom"), tags=["work", "founders"])
    for who in ("zed", "tom", "me"):
        g.line(who, "went to", "launch", entry=e_launch, tags=("events",))
    g.line("launch", "for", "nimbus", entry=e_launch, tags=("work",))

    e_hana = g.entry("My landlord Hana is into proptech. Idea: an app for tenants and landlords to sort repairs and rent.", when=at(-14, 9), creates=("hana", "rentapp"), mentions=("me",), tags=["housing", "ideas"])
    g.line("hana", "landlord of", "me", entry=e_hana, tags=("housing",))
    g.line("rentapp", "inspired by", "hana", entry=e_hana, tags=("ideas", "housing"))
    g.fact("rentapp", "Tenants report a repair with a photo; the landlord sees it at once.", entry=e_hana)
    g.line("agent", "thinks", "op_agent", tags=("thinks",), when=at(-13, 7))
    g.line("op_agent", "about", "rentapp", tags=("about",), when=at(-13, 7))

    e_bday = g.entry("Selin's birthday dinner. She and Mehmet broke up last month, still friends. Mehmet said Atlas is hiring designers.", when=at(-9, 23), creates=("birthday", "talk_sm", "boardgame"), mentions=("selin", "mehmet", "atlas"), tags=["friends"])
    g.line("selin", "ex-partner of", "mehmet", entry=e_bday, tags=("friends",), started=day(-20), replaces=dating)
    dating.ended_by_entry_id = e_bday.id
    for who in ("selin", "mehmet", "me"):
        g.line(who, "went to", "birthday", entry=e_bday, tags=("events",))
    g.line("selin", "took part in", "talk_sm", entry=e_bday, tags=("took-part-in",))
    g.line("mehmet", "took part in", "talk_sm", entry=e_bday, tags=("took-part-in",))
    g.line("talk_sm", "about", "atlas", entry=e_bday, tags=("about",))
    g.fact("talk_sm", "Mehmet said Atlas is hiring two product designers.", entry=e_bday)
    g.fact("talk_sm", "Selin said she might move to London next year.", entry=e_bday)
    g.line("selin", "brought", "boardgame", entry=e_bday, tags=("games",))
    g.fact("selin", "Thinking about moving to London.", entry=e_bday, started=day(-9))

    e_leo = g.entry("Leo from Fernway Studio did the Nimbus logo. Nice guy, very calm.", when=at(-20, 16), creates=("leo", "fernway"), mentions=("nimbus",), tags=["design"])
    g.line("leo", "works at", "fernway", entry=e_leo, tags=("design",))
    g.line("fernway", "designed for", "nimbus", entry=e_leo, tags=("design", "work"))

    e_pdf = g.entry("Nimbus - seed deck. Shared cloud storage for families. Founder: Zed Kaya. Raising 1.2M to reach 50,000 families.", kind="pdf", when=at(-5, 10), creates=("pdf",), mentions=("nimbus", "zed"), tags=["investors"], file_url=f"{pdf_entry_id}/original.pdf", media_type="application/pdf", id=pdf_entry_id)
    g.line("pdf", "mentions", "nimbus", entry=e_pdf, tags=("mentions",))
    g.line("pdf", "mentions", "zed", entry=e_pdf, tags=("mentions",))
    g.fact("nimbus", "Raising 1.2M for the seed round.", entry=e_pdf, started=day(-5))
    g.fact("nimbus", "Team of six after two hires.", entry=e_pdf, started=day(-5))

    e_offsite = g.entry("Product offsite with Northwind. Priya thinks we should ship weekly. Zed joined for the afternoon.", when=at(-3, 17), creates=("offsite", "talk_priya"), mentions=("priya", "northwind", "zed"), tags=["work"])
    for who in ("priya", "zed", "me"):
        g.line(who, "went to", "offsite", entry=e_offsite, tags=("events",))
    g.line("offsite", "with", "northwind", entry=e_offsite, tags=("work",))
    g.line("priya", "took part in", "talk_priya", entry=e_offsite, tags=("took-part-in",))
    g.line("talk_priya", "about", "northwind", entry=e_offsite, tags=("about",))
    g.fact("talk_priya", "Priya said we should ship every week, not every month.", entry=e_offsite)

    e_photo = g.entry("A whiteboard with a roadmap: Q1 sharing, Q2 family plans, Q3 Android.", kind="photo", when=at(-3, 16), creates=("photo",), mentions=("priya", "zed", "offsite"), tags=["work"], file_url=f"{photo_entry_id}/original.png", media_type="image/png", id=photo_entry_id)
    g.line("photo", "shows", "priya", entry=e_photo, tags=("shows",))
    g.line("photo", "shows", "zed", entry=e_photo, tags=("shows",))
    g.line("photo", "shows", "offsite", entry=e_photo, tags=("shows",))
    g.fact("photo", "Roadmap: Q1 sharing, Q2 family plans, Q3 Android.", entry=e_photo)

    e_zedk = g.entry("Zed K wants to talk about the offsite notes.", when=at(-2, 18), creates=("zedk",), mentions=("offsite",), tags=["work"])
    g.line("zedk", "interested in", "offsite", entry=e_zedk, tags=("work",))

    e_tomtalk = g.entry("Lunch with Tom. He said investors want to see retention before anything else, and that Nimbus should charge more.", when=at(-1, 14), creates=("talk_tom",), mentions=("tom", "nimbus"), tags=["investors"])
    g.line("tom", "took part in", "talk_tom", entry=e_tomtalk, tags=("took-part-in",))
    g.line("talk_tom", "about", "nimbus", entry=e_tomtalk, tags=("about",))
    g.fact("talk_tom", "Investors want to see retention before anything else.", entry=e_tomtalk)
    g.fact("talk_tom", "Nimbus should charge more.", entry=e_tomtalk)

    e_voice = g.entry("Idea for later: record a minute a day and let the app file it for me.", kind="voice", when=at(-6, 21), creates=("voicejournal",), mentions=("me",), tags=["ideas"], file_url=None, media_type="audio/m4a")
    g.line("me", "came up with", "voicejournal", entry=e_voice, tags=("ideas",))

    e_coffee = g.entry("Coffee with Zed at Bar Italia. He wants to raise prices for Nimbus to 6 pounds a month. I think it's still underpriced.", when=at(0, 9, 45), creates=("talk_zed1", "soho", "op_me"), mentions=("zed", "nimbus", "me"), tags=["work"])
    g.line("zed", "took part in", "talk_zed1", entry=e_coffee, tags=("took-part-in",))
    g.line("talk_zed1", "about", "nimbus", entry=e_coffee, tags=("about",))
    g.line("talk_zed1", "at", "soho", entry=e_coffee, tags=("london",))
    g.fact("talk_zed1", "Zed wants to raise the price to 6 pounds a month.", entry=e_coffee)
    g.fact("talk_zed1", "Zed said churn is under 2% a month.", entry=e_coffee)
    g.line("me", "thinks", "op_me", entry=e_coffee, tags=("thinks",))
    g.line("op_me", "about", "nimbus", entry=e_coffee, tags=("about",))
    g.fact("nimbus", "Price going up to 6 pounds a month.", entry=e_coffee, started=day(0))

    e_call = g.entry("Second call with Zed tonight. He's hiring a designer, asked if I know anyone. Thought of Leo.", when=at(0, 19, 20), creates=("talk_zed2",), mentions=("zed", "leo"), tags=["work"])
    g.line("zed", "took part in", "talk_zed2", entry=e_call, tags=("took-part-in",))
    g.line("talk_zed2", "about", "leo", entry=e_call, tags=("about",))
    g.fact("talk_zed2", "Zed is hiring a product designer.", entry=e_call)
    g.line("hana", "invited to", "demo", entry=e_call, tags=("housing",))
    g.line("demo", "for", "rentapp", entry=e_call, tags=("ideas/start-up",))

    # Waiting, failed and fresh notes.
    g.entry("Ask Mehmet whether Atlas would pilot a rent-splitting feature.", when=at(0, 8, 10), status="pending")
    g.entry(None, kind="link", source_url="https://www.theguardian.com/money/2026/nov/renters-repairs", when=at(0, 7, 55), status="pending")
    g.entry(None, kind="photo", when=at(-1, 18), status="failed", attempts=5, error="ModelError: Images of type image/heic cannot be read")
    g.entry("Notes from the board game night: Selin won twice.", when=at(-8, 23), status="failed", attempts=3, error="TimeoutError: The filing model took too long to answer (60 s). It will be tried again.")

    await g.flush_joins()

    # ---- suggestions of every kind
    T = g.things

    def suggestion(kind, title, body, payload, things, status="pending", when=None, entries=()):
        session.add(
            Suggestion(
                id=uuid.uuid4(),
                kind=kind,
                title=title,
                body=body,
                payload=payload,
                source_entry_ids=[e.id for e in entries],
                source_thing_ids=[t.id for t in things],
                status=status,
                dedupe_key=f"demo:{kind}:{title}",
                created_at=when or at(0, 6),
            )
        )

    suggestion(
        "idea",
        "Family plans for renters",
        "Nimbus could offer a shared plan for flatmates, sold through landlords like Hana.",
        {"thing_ids": [str(T["nimbus"].id), str(T["hana"].id), str(T["rentapp"].id)], "tags": ["housing"]},
        [T["nimbus"], T["hana"], T["rentapp"]],
        when=at(0, 6, 5),
        entries=(e_coffee, e_hana),
    )
    suggestion(
        "link",
        f"{T['leo'].name} → could design for → {T['nimbus'].name}",
        "Zed is hiring a designer and Leo already did the Nimbus logo.",
        {"source_id": str(T["leo"].id), "target_id": str(T["nimbus"].id), "relation": "could design for", "tags": ["design"]},
        [T["leo"], T["nimbus"]],
        when=at(0, 6, 4),
        entries=(e_call, e_leo),
    )
    suggestion(
        "link",
        f"{T['mehmet'].name} → could help with → {T['rentapp'].name}",
        "He works on payments at Atlas Bank.",
        {"source_id": str(T["mehmet"].id), "target_id": str(T["rentapp"].id), "relation": "could help with", "tags": ["payments"]},
        [T["mehmet"], T["rentapp"]],
        when=at(-1, 6),
    )
    suggestion(
        "duplicate",
        f'Is "{T["zedk"].name}" the same as "{T["zed"].name}"?',
        "Both are linked to the product offsite.",
        {"thing_ids": [str(T["zedk"].id), str(T["zed"].id)]},
        [T["zedk"], T["zed"]],
        when=at(-2, 18, 1),
        entries=(e_zedk,),
    )
    suggestion(
        "delete",
        f'Delete "{T["oldflat"].name}"?',
        "It has no notes and no lines. It looks like a group chat, not a person.",
        {"thing_id": str(T["oldflat"].id)},
        [T["oldflat"]],
        when=at(-1, 5),
    )
    suggestion(
        "idea",
        "Reading club for founders",
        "Ayşe's reading club, but with Zed, Priya and Tom: one business book a month.",
        {"thing_ids": [str(T["readclub"].id), str(T["zed"].id), str(T["priya"].id)]},
        [T["readclub"], T["zed"], T["priya"]],
        status="saved",
        when=at(-4, 6),
    )
    suggestion(
        "idea",
        "Voice notes for landlords",
        None,
        {"thing_ids": [str(T["voicejournal"].id), str(T["hana"].id)]},
        [T["voicejournal"], T["hana"]],
        status="dismissed",
        when=at(-5, 6),
    )

    # ---- what the agent did on its own
    for offset, text in (
        (-1, 'Merged the tags "startup" and "start-up" into "ideas/start-up".'),
        (-1, 'Changed "Bar Italia, Soho" from a company to a place.'),
        (-2, 'Asked whether "Zed K" is the same as "Zed Kaya". It is waiting in Suggestions.'),
        (-7, 'Merged the tags "fin-tech" and "fintech".'),
        (-8, 'Changed "Wingspan" from an item to a board game.'),
    ):
        session.add(AgentLog(id=uuid.uuid4(), text=text, created_at=at(offset, 4)))

    await session.commit()


async def main() -> None:
    settings = get_settings()
    if settings.database_url != DEMO_DATABASE_URL:
        sys.exit("seed_demo: refusing to run: settings point at another database")
    storage_dir = Path(settings.storage_dir).resolve()
    engine = create_async_engine(settings.database_url)
    try:
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        async with sessions() as session:
            if await session.scalar(select(func.count()).select_from(Thing)):
                print("seed_demo: objects already exist, leaving the demo data as it is")
                return
            await seed(session, storage_dir)
            print("seed_demo: demo data added")
    finally:
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())
