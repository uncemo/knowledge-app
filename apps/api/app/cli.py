"""Command line for the brain: add entries and see exactly what was filed.

    kb init                       create the database and tables
    kb add "Selin is dating Mehmet"
    kb add --file entries.txt     one entry per line
    kb things [--type person]
    kb show Selin                 the page for one thing
    kb tags
    kb suggestions
    kb remap                      have the map model review every line in the map
    kb retry                      file again any entries that failed
    kb check                      look for things that share a name
"""

import argparse
import asyncio
import logging
import sys
from pathlib import Path

from sqlalchemy import func, or_, select

from app.config import get_settings
from app.schemas import EntryDetail


def _print_detail(detail: EntryDetail) -> None:
    if detail.status == "failed":
        print(f"  FAILED: {detail.error}")
        return
    if not (detail.things or detail.links or detail.facts or detail.tags):
        print("  (nothing extracted)")
    for thing in detail.things:
        marker = "new     " if thing.created else "existing"
        tags = " ".join(f"#{t}" for t in detail.thing_tags.get(thing.name, []))
        print(f"  {marker}  {thing.type:<8} {thing.name}  {tags}".rstrip())
    for link in detail.links:
        was = f"  (was: {link.was})" if link.was else ""
        tags = "  " + " ".join(f"#{t}" for t in link.tags) if link.tags else ""
        print(f"  line      {link.source.name} -> {link.relation} -> {link.target.name}{tags}{was}")
    for fact in detail.facts:
        print(f"  fact      {fact.thing.name}: {fact.text}")
    for fact in detail.ended_facts:
        print(f"  ended     {fact.thing.name}: {fact.text}  (ended {fact.ended_at})")
    if detail.tags:
        print("  tags      " + " ".join(f"#{t}" for t in detail.tags))
    for suggestion in detail.suggestions:
        print(f"  suggest   {suggestion.title} {suggestion.body or ''}".rstrip())


async def _init() -> None:
    from app.migrate import apply_migrations, ensure_database

    url = get_settings().database_url
    if await ensure_database(url):
        print("Created database.")
    applied = await apply_migrations(url)
    print("Applied: " + ", ".join(applied) if applied else "Schema is up to date.")


async def _file(session, entries) -> int:
    from app.ai import get_services
    from app.services.entries import entry_detail
    from app.services.pipeline import process_entry

    # A failed entry is reported in the printout; no need for the traceback as well.
    logging.getLogger("app.services.pipeline").setLevel(logging.CRITICAL)
    failures = 0
    for entry in entries:
        print(f"\n> {entry.raw_text}")
        entry = await process_entry(session, entry.id, get_services())
        failures += entry.status == "failed"
        _print_detail(await entry_detail(session, entry))
    return failures


async def _add(texts: list[str]) -> int:
    from app.db import SessionLocal, engine
    from app.models import Entry

    try:
        async with SessionLocal() as session:
            entries = [Entry(kind="text", raw_text=text) for text in texts]
            session.add_all(entries)
            await session.commit()
            return await _file(session, entries)
    finally:
        await engine.dispose()


async def _retry() -> int:
    from app.db import SessionLocal, engine
    from app.models import Entry

    try:
        async with SessionLocal() as session:
            entries = (
                await session.scalars(
                    select(Entry)
                    .where(Entry.status.in_(["failed", "pending"]))
                    .order_by(Entry.created_at)
                )
            ).all()
            if not entries:
                print("Nothing to retry.")
            return await _file(session, entries)
    finally:
        await engine.dispose()


async def _things(type_: str | None) -> None:
    from app.db import SessionLocal, engine
    from app.models import Thing

    async with SessionLocal() as session:
        stmt = select(Thing).order_by(Thing.type, func.lower(Thing.name))
        if type_:
            stmt = stmt.where(Thing.type == type_)
        for thing in await session.scalars(stmt):
            aka = f"  (aka {', '.join(thing.aliases)})" if thing.aliases else ""
            summary = f"  - {thing.summary}" if thing.summary else ""
            print(f"{thing.type:<8} {thing.name}{aka}{summary}")
    await engine.dispose()


async def _show(name: str) -> None:
    from app.db import SessionLocal, engine
    from app.models import Entry, Fact, Link, Tag, Thing, entry_things, thing_tags
    from app.services.retrieval import find_by_exact_name

    async with SessionLocal() as session:
        matches = await find_by_exact_name(session, name)
        if not matches:
            print(f'No thing named "{name}".')
        for thing in matches:
            print(f"\n{thing.name}  [{thing.type}]")
            if thing.aliases:
                print(f"  also known as: {', '.join(thing.aliases)}")
            if thing.summary:
                print(f"  {thing.summary}")
            tags = await session.scalars(
                select(Tag.name)
                .join(thing_tags, thing_tags.c.tag_id == Tag.id)
                .where(thing_tags.c.thing_id == thing.id)
                .order_by(Tag.name)
            )
            tag_line = " ".join(f"#{t}" for t in tags)
            if tag_line:
                print(f"  {tag_line}")

            facts = (
                await session.scalars(
                    select(Fact).where(Fact.thing_id == thing.id).order_by(Fact.created_at)
                )
            ).all()
            if facts:
                print("  Facts")
            for fact in facts:
                ended = f"  (ended {fact.ended_at})" if fact.ended_at else ""
                print(f"    - {fact.text}{ended}")

            links = (
                await session.scalars(
                    select(Link)
                    .where(
                        or_(Link.source_thing_id == thing.id, Link.target_thing_id == thing.id)
                    )
                    .order_by(Link.created_at)
                )
            ).all()
            if links:
                print("  Links")
            for link in links:
                source = await session.get(Thing, link.source_thing_id)
                target = await session.get(Thing, link.target_thing_id)
                ended = f"  (ended {link.ended_at})" if link.ended_at else ""
                print(f"    - {source.name} -> {link.relation} -> {target.name}{ended}")

            entries = (
                await session.scalars(
                    select(Entry)
                    .join(entry_things, entry_things.c.entry_id == Entry.id)
                    .where(entry_things.c.thing_id == thing.id)
                    .order_by(Entry.created_at)
                )
            ).all()
            if entries:
                print("  Source entries")
            for entry in entries:
                print(f"    - {entry.created_at:%Y-%m-%d}  {entry.raw_text}")
    await engine.dispose()


async def _tags() -> None:
    from app.db import SessionLocal, engine
    from app.models import Tag, entry_tags, link_tags, thing_tags

    async with SessionLocal() as session:
        for tag in await session.scalars(select(Tag).order_by(Tag.name)):
            counts = []
            for label, table in (("things", thing_tags), ("links", link_tags), ("entries", entry_tags)):
                n = await session.scalar(
                    select(func.count()).select_from(table).where(table.c.tag_id == tag.id)
                )
                if n:
                    counts.append(f"{n} {label}")
            print(f"#{tag.name:<28} {', '.join(counts)}")
    await engine.dispose()


async def _suggestions() -> None:
    from app.db import SessionLocal, engine
    from app.models import Suggestion

    async with SessionLocal() as session:
        rows = await session.scalars(
            select(Suggestion)
            .where(Suggestion.status == "pending")
            .order_by(Suggestion.created_at)
        )
        for s in rows:
            print(f"[{s.kind}] {s.title} {s.body or ''}".rstrip())
    await engine.dispose()


async def _remap() -> None:
    """Walk the whole map a few things at a time, showing the map model each neighbourhood."""
    from datetime import datetime

    from app.ai import get_mapper
    from app.db import SessionLocal, engine
    from app.models import Tag, Thing
    from app.services.mapping import update_map
    from app.services.pipeline import local_date
    from app.services.tags import TagBook

    batch = 15
    async with SessionLocal() as session:
        things = list((await session.scalars(select(Thing).order_by(Thing.created_at))).all())
        names = {t.id: t.name for t in things}
        today = local_date(datetime.now().astimezone())
        total = 0
        for start in range(0, len(things), batch):
            tags = TagBook(session, list((await session.scalars(select(Tag))).all()))
            links = await update_map(
                session,
                tags,
                get_mapper(),
                today,
                mentioned=things[start : start + batch],
                limit=get_settings().map_limit,
            )
            await session.commit()
            total += len(links)
            for link in links:
                print(
                    f"  line      {names[link.source_thing_id]} -> {link.relation} -> "
                    f"{names[link.target_thing_id]}"
                )
        print(f"{total} lines added or changed across {len(things)} things.")
    await engine.dispose()


async def _check() -> int:
    """Things that share a normalised name or alias: the duplicates to look for after a trial run."""
    from app.db import SessionLocal, engine
    from app.models import Thing

    async with SessionLocal() as session:
        things = (await session.scalars(select(Thing).order_by(Thing.created_at))).all()
    await engine.dispose()

    by_key: dict[str, list[Thing]] = {}
    for thing in things:
        for key in thing.name_keys:
            by_key.setdefault(key, []).append(thing)
    clashes = {key: group for key, group in by_key.items() if len(group) > 1}
    if not clashes:
        print(f"No shared names across {len(things)} things.")
        return 0
    for key, group in sorted(clashes.items()):
        print(f'"{key}" is used by: ' + "; ".join(f"{t.name} [{t.type}]" for t in group))
    return 1


def main() -> None:
    parser = argparse.ArgumentParser(prog="kb", description="Personal knowledge map")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("init", help="create the database and tables")
    add = sub.add_parser("add", help="add entries and print what was extracted")
    add.add_argument("text", nargs="*", help="the entry (quote it)")
    add.add_argument("--file", type=Path, help="text file with one entry per line")
    things = sub.add_parser("things", help="list things")
    things.add_argument("--type")
    show = sub.add_parser("show", help="show the page for a thing")
    show.add_argument("name", nargs="+")
    sub.add_parser("tags", help="list tags with counts")
    sub.add_parser("suggestions", help="list pending suggestions")
    sub.add_parser("remap", help="have the map model review every line in the map")
    sub.add_parser("retry", help="file again any entries that failed")
    sub.add_parser("check", help="look for things that share a name")
    args = parser.parse_args()

    if args.command == "init":
        asyncio.run(_init())
    elif args.command == "add":
        texts = [" ".join(args.text)] if args.text else []
        if args.file:
            texts += [
                line.strip()
                for line in args.file.read_text().splitlines()
                if line.strip() and not line.lstrip().startswith("#")
            ]
        if not texts:
            parser.error("give an entry or --file")
        sys.exit(1 if asyncio.run(_add(texts)) else 0)
    elif args.command == "things":
        asyncio.run(_things(args.type))
    elif args.command == "show":
        asyncio.run(_show(" ".join(args.name)))
    elif args.command == "tags":
        asyncio.run(_tags())
    elif args.command == "suggestions":
        asyncio.run(_suggestions())
    elif args.command == "remap":
        asyncio.run(_remap())
    elif args.command == "retry":
        sys.exit(1 if asyncio.run(_retry()) else 0)
    elif args.command == "check":
        sys.exit(asyncio.run(_check()))


if __name__ == "__main__":
    main()
