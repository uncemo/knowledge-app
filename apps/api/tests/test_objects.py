"""Main objects (people, companies, ideas) and what is attached to them."""

from sqlalchemy import select

from app.models import Entry, Thing
from tests.fakes import ScriptedExtractor, ScriptedMapper, candidate, extraction, map_update, new_line, t, thing

PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 32


async def test_a_photo_becomes_an_object_joined_to_the_people_and_companies_in_it(client, db):
    client.set_extractor(
        ScriptedExtractor(
            lambda ctx: extraction(
                title="  Roost launch whiteboard ",
                things=[
                    thing("q", "Quill"),
                    thing("r", "Roost", type="company"),
                    thing("b", "Brighton", type="place"),
                ],
                entry_tags=["work"],
            )
        )
    )
    body = (await client.post("/capture/file", files={"file": ("board.png", PNG, "image/png")})).json()

    [photo] = (await client.get("/things", params={"type": "photo"})).json()
    assert photo["name"] == "Roost launch whiteboard" and photo["tags"] == ["work"]
    assert photo["file_entry_id"] == body["id"] and not photo["main"]
    # The app opens the picture through the entry that holds it.
    assert (await client.get(f"/entries/{photo['file_entry_id']}/file")).content == PNG

    page = (await client.get(f"/things/{photo['id']}")).json()
    assert sorted((l["relation"], l["target"]["name"]) for l in page["lines"]) == [
        ("shows", "Quill"),
        ("shows", "Roost"),  # people and companies, not the place
    ]

    [quill] = (await client.get("/things", params={"q": "quill"})).json()
    profile = (await client.get(f"/things/{quill['id']}")).json()
    assert [(p["name"], p["file_entry_id"]) for p in profile["photos"]] == [
        ("Roost launch whiteboard", body["id"])
    ]
    assert profile["pdfs"] == []


async def test_a_pdf_about_nobody_floats_and_filing_it_twice_makes_one_object(client, db, services):
    from app.services.pipeline import process_entry

    client.set_extractor(ScriptedExtractor(lambda ctx: extraction(title="")))
    body = (
        await client.post("/capture/file", files={"file": ("x.pdf", b"%PDF-1.4 x", "application/pdf")})
    ).json()

    [pdf] = (await client.get("/things", params={"type": "pdf"})).json()
    assert pdf["name"].startswith("PDF from ")  # no title was given
    assert (await client.get(f"/things/{pdf['id']}")).json()["lines"] == []  # floating is fine

    entry = await db.get(Entry, body["id"])
    await process_entry(db, entry.id, services(ScriptedExtractor(lambda ctx: extraction(title="Again"))))
    assert len((await db.scalars(select(Thing).where(Thing.type == "pdf"))).all()) == 1


async def test_a_profile_has_sections_for_events_talks_and_opinions_in_date_order(client, add):
    first = ScriptedExtractor(
        lambda ctx: extraction(
            things=[
                thing("z", "Zed"),
                thing("d1", "2026-11-07", type="day"),
                thing("d2", "2026-11-12", type="day"),
                thing("e1", "Quill's birthday", type="event", day="d1"),
                thing("e2", "Coffee with Zed", type="event", day="d2"),
                thing("e3", "Undated thing", type="event"),
                thing("t1", "Talk with Zed on 2026-11-12", type="talk", people=["z"], day="d2", summary="About his job"),
                thing("o", "Zed should stay in his job", type="opinion", about=["z"]),
            ]
        )
    )
    attended = ScriptedMapper(
        lambda ctx: map_update(
            new=[
                new_line(t(ctx, "Zed"), "attended", t(ctx, e), tags=["events"])
                for e in ("Quill's birthday", "Coffee with Zed", "Undated thing")
            ]
        )
    )
    await add("a week with Zed", first, attended)

    [zed] = (await client.get("/things", params={"q": "zed", "type": "person"})).json()
    assert zed["main"]
    page = (await client.get(f"/things/{zed['id']}")).json()

    assert [(e["name"], e["day"]) for e in page["events"]] == [
        ("Coffee with Zed", "2026-11-12"),      # newest first
        ("Quill's birthday", "2026-11-07"),
        ("Undated thing", None),
    ]
    assert [(x["name"], x["day"], x["relation"], x["summary"]) for x in page["talks"]] == [
        ("Talk with Zed on 2026-11-12", "2026-11-12", "took part in", "About his job")
    ]
    assert [o["name"] for o in page["opinions"]] == ["Zed should stay in his job"]
    assert page["photos"] == [] and page["pdfs"] == []


async def test_main_objects_can_be_listed_apart_from_attached_ones(client, add):
    await add(
        "mixed",
        ScriptedExtractor(
            lambda ctx: extraction(
                things=[
                    thing("z", "Zed"),
                    thing("n", "Nimbus", type="company"),
                    thing("r", "Rent app", type="idea"),
                    thing("e", "Launch party", type="event"),
                    thing("p", "Brighton", type="place"),
                ]
            )
        ),
    )

    mains = (await client.get("/things", params={"main": "true"})).json()
    assert sorted(x["name"] for x in mains) == ["Me", "Nimbus", "Rent app", "Zed"]
    attached = (await client.get("/things", params={"main": "false"})).json()
    assert sorted(x["name"] for x in attached) == ["Brighton", "Launch party"]

    nodes = {n["name"]: n["main"] for n in (await client.get("/graph")).json()["nodes"]}
    assert nodes == {"Me": True, "Zed": True, "Nimbus": True, "Rent app": True, "Launch party": False, "Brighton": False}
