"""The map at any size: around one page, and the overview made of groups."""

import uuid
from datetime import date

from app.models import Link, Thing


async def build(db):
    """Two circles of friends that barely touch, plus Me, a talk, a photo and a day."""
    made: dict[str, Thing] = {}

    def thing(name, type_="person", **kw):
        t = Thing(id=uuid.uuid4(), name=name, type=type_, aliases=[], name_keys=[name.lower()], **kw)
        db.add(t)
        made[name] = t
        return t

    def line(a, relation, b, ended=False):
        db.add(
            Link(
                id=uuid.uuid4(),
                source_thing_id=made[a].id,
                target_thing_id=made[b].id,
                relation=relation,
                ended_at=date(2026, 1, 1) if ended else None,
            )
        )

    thing("Me", is_self=True)
    for n in ("Ann", "Bob", "Cem", "Dia"):
        thing(n)
    thing("Book club", "idea")
    for n in ("Eve", "Fay", "Gus"):
        thing(n)
    thing("Acme", "company")
    thing("Lonely")
    thing("Lunch with Ann and Bob", "talk")
    thing("2026-11-01", "day")
    thing("Ann at the lake", "photo")
    thing("Old friend")
    await db.flush()

    for a, b in (("Ann", "Bob"), ("Bob", "Cem"), ("Cem", "Ann"), ("Dia", "Ann")):
        line(a, "friend of", b)
    line("Ann", "runs", "Book club")
    for n in ("Eve", "Fay", "Gus"):
        line(n, "works at", "Acme")
    line("Eve", "colleague of", "Fay")
    line("Cem", "knows", "Eve")  # the one bridge between the circles
    for n in ("Ann", "Bob"):
        line(n, "took part in", "Lunch with Ann and Bob")
    line("Lunch with Ann and Bob", "on", "2026-11-01")
    line("Ann at the lake", "shows", "Ann")
    for n in ("Ann", "Eve", "Lonely"):
        line("Me", "knows", n)  # Me touches everything
    line("Ann", "dated", "Old friend", ended=True)  # history is not on the map
    await db.commit()
    return made


async def test_the_map_around_a_page_walks_two_steps_out(client, db):
    m = await build(db)
    out = (await client.get(f"/graph/around/{m['Bob'].id}")).json()
    depth = {n["name"]: n["depth"] for n in out["nodes"]}

    assert out["center"] == str(m["Bob"].id)
    assert depth["Bob"] == 0
    assert depth["Ann"] == depth["Cem"] == depth["Lunch with Ann and Bob"] == 1
    # Two steps out: main pages only, small things stay counted on their page.
    assert depth["Dia"] == depth["Book club"] == depth["Eve"] == 2
    assert "Ann at the lake" not in depth
    ann = next(n for n in out["nodes"] if n["name"] == "Ann")
    assert ann["hidden"] == 1  # the photo
    # Days are not walked through, nor is Me (who would reach the whole map).
    assert "2026-11-01" not in depth
    assert "Lonely" not in depth
    assert "Old friend" not in depth  # an ended line is history, not the map
    assert out["total"] == len(out["nodes"])


async def test_small_things_spread_out_next_to_the_centre(client, db):
    m = await build(db)
    out = (await client.get(f"/graph/around/{m['Ann'].id}", params={"depth": 1})).json()
    names = {n["name"] for n in out["nodes"]}
    assert {"Ann at the lake", "Lunch with Ann and Bob", "Me", "Book club"} <= names
    ann = next(n for n in out["nodes"] if n["name"] == "Ann")
    assert ann["hidden"] == 0


async def test_a_big_neighbourhood_is_cut_to_the_limit(client, db):
    m = await build(db)
    out = (await client.get(f"/graph/around/{m['Bob'].id}", params={"limit": 3})).json()
    assert len(out["nodes"]) == 3 and out["total"] > 3
    assert out["nodes"][0]["name"] == "Bob"  # nearest and most important first
    assert (await client.get(f"/graph/around/{uuid.uuid4()}")).status_code == 404


async def test_the_overview_finds_the_groups(client, db):
    m = await build(db)
    out = (await client.get("/graph/groups")).json()

    def holding(name):
        return next(g for g in out["groups"] if name in {t["name"] for t in g["top"]})

    friends, work = holding("Ann"), holding("Acme")
    assert {t["name"] for t in friends["top"]} >= {"Ann", "Bob", "Cem", "Dia"}
    assert {t["name"] for t in work["top"]} == {"Acme", "Eve", "Fay", "Gus"}
    # Small things go with the page they hang off; Me and days are in no group.
    assert friends["size"] == 7  # 4 people, the idea, the talk and the photo
    assert friends["kinds"]["person"] == 4
    assert out["self_id"] == str(m["Me"].id)
    loose = next(g for g in out["groups"] if g["id"] == "loose")
    assert {t["name"] for t in loose["top"]} == {"Lonely", "Old friend"}  # an ended line joins nothing
    assert out["groups"][-1]["id"] == "loose"
    # The one bridge shows as a line between the groups.
    assert {(e["source"], e["target"], e["weight"]) for e in out["edges"] if "loose" not in (e["source"], e["target"])} == {
        tuple(sorted((friends["id"], work["id"]))) + (1,)
    }

    # Open a group: its pages, with small things counted on them.
    inside = (await client.get(f"/graph/groups/{friends['id']}")).json()
    names = {n["name"] for n in inside["nodes"]}
    assert {"Ann", "Bob", "Cem", "Dia", "Book club"} <= names
    assert "Ann at the lake" not in names
    assert all(n["group"] == friends["id"] for n in inside["nodes"])
    assert (await client.get("/graph/groups/nope")).status_code == 404


async def test_groups_are_named_after_a_shared_tag(client, db):
    from app.models import Tag, thing_tags

    m = await build(db)
    tag = Tag(id=uuid.uuid4(), name="work/acme-team")
    db.add(tag)
    await db.flush()
    await db.execute(
        thing_tags.insert().values([{"thing_id": m[n].id, "tag_id": tag.id} for n in ("Eve", "Fay", "Gus")])
    )
    await db.commit()
    groups = (await client.get("/graph/groups")).json()["groups"]
    label = {t["name"]: g["label"] for g in groups for t in g["top"]}
    assert label["Acme"] == "Acme team"
    assert label["Ann"].startswith("Ann & ")  # no shared tag: named after its best connected pages
