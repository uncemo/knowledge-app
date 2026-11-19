from tests.fakes import ScriptedExtractor, ScriptedMapper, extraction, map_update, new_line, t, thing


async def build(add):
    first = ScriptedExtractor(
        lambda ctx: extraction(
            things=[
                thing("z", "Zed", tags=["friends", "london"]),
                thing("q", "Quill", tags=["friends", "brighton"]),
                thing("n", "Nimbus", type="company", tags=["fintech", "london"]),
                thing("r", "Rent splitting app", type="idea", tags=["Start-ups"]),
            ],
            entry_tags=["friends"],
        )
    )
    lines = ScriptedMapper(
        lambda ctx: map_update(
            new=[
                new_line(t(ctx, "Zed"), "works at", t(ctx, "Nimbus"), tags=["work"]),
                new_line(t(ctx, "Zed"), "friends with", t(ctx, "Quill"), tags=["friends"]),
            ]
        )
    )
    await add("Zed and Quill are friends; Zed works at Nimbus; idea: rent splitting app", first, lines)


async def test_tags_are_listed_with_counts(client, add):
    await build(add)
    listed = {x["name"]: x for x in (await client.get("/tags")).json()}

    assert listed["friends"] == {"name": "friends", "things": 2, "lines": 1, "entries": 1}
    assert listed["london"]["things"] == 2 and listed["work"]["lines"] == 1
    assert "start-ups" in listed


async def test_a_tag_page_shows_everything_under_it_and_related_tags(client, add):
    await build(add)
    page = (await client.get("/tags/%23Friends")).json()  # "#Friends" finds "friends"

    assert page["name"] == "friends"
    assert [x["name"] for x in page["things"]] == ["Quill", "Zed"]
    assert [(l["source"]["name"], l["relation"], l["target"]["name"]) for l in page["lines"]] == [
        ("Zed", "friends with", "Quill")
    ]
    assert len(page["entries"]) == 1
    assert [(r["name"], r["things"]) for r in page["related"]] == [("brighton", 1), ("london", 1)]
    assert (await client.get("/tags/nope")).status_code == 404


async def test_tags_can_be_renamed_and_merged(client, add):
    await build(add)

    renamed = (await client.post("/tags/merge", json={"source": "start-ups", "into": "Ideas/Startup"})).json()
    assert renamed == {"name": "ideas/startup", "things": 1, "lines": 0, "entries": 0}
    assert (await client.get("/tags/ideas/startup")).json()["things"][0]["name"] == "Rent splitting app"

    merged = (await client.post("/tags/merge", json={"source": "brighton", "into": "london"})).json()
    assert merged["things"] == 3  # Quill joined Zed and Nimbus; nothing counted twice
    names = [x["name"] for x in (await client.get("/tags")).json()]
    assert "brighton" not in names and "start-ups" not in names

    assert (await client.post("/tags/merge", json={"source": "london", "into": "London"})).status_code == 422
    assert (await client.post("/tags/merge", json={"source": "ghost", "into": "x"})).status_code == 404


async def test_the_graph_returns_nodes_and_lines_and_filters_combine(client, add):
    await build(add)

    whole = (await client.get("/graph")).json()
    names = {n["id"]: n["name"] for n in whole["nodes"]}
    assert set(names.values()) == {"Me", "Zed", "Quill", "Nimbus", "Rent splitting app"}
    assert sorted((names[e["source"]], e["relation"], names[e["target"]], e["tags"]) for e in whole["edges"]) == [
        ("Zed", "friends with", "Quill", ["friends"]),
        ("Zed", "works at", "Nimbus", ["work"]),
    ]
    zed = next(n for n in whole["nodes"] if n["name"] == "Zed")
    assert zed["lines"] == 2 and zed["tags"] == ["friends", "london"]
    assert next(n for n in whole["nodes"] if n["name"] == "Me")["is_self"]

    both = (await client.get("/graph", params=[("tags", "friends"), ("tags", "#London")])).json()
    assert [n["name"] for n in both["nodes"]] == ["Zed"] and both["edges"] == []

    friends = (await client.get("/graph", params={"tags": "friends"})).json()
    assert {n["name"] for n in friends["nodes"]} == {"Zed", "Quill"}
    assert [e["relation"] for e in friends["edges"]] == ["friends with"]  # only lines inside the view

    typed = (await client.get("/graph", params=[("types", "Companies"), ("types", "idea")])).json()
    assert {n["name"] for n in typed["nodes"]} == {"Nimbus", "Rent splitting app"}

    empty = (await client.get("/graph", params={"tags": "nothing"})).json()
    assert empty["nodes"] == [] and empty["edges"] == []
    assert (await client.get("/graph", headers={"Authorization": "Bearer no"})).status_code == 401


async def test_line_tags_come_back_when_looked_up_in_parts(client, add, monkeypatch):
    # A big map has more lines than Postgres takes values in one query; the tags are fetched in parts.
    from app.routers import tags as tags_router

    await build(add)
    monkeypatch.setattr(tags_router, "GRAPH_IN_CHUNK", 1)
    edges = (await client.get("/graph")).json()["edges"]
    assert sorted(e["tags"] for e in edges) == [["friends"], ["work"]]


async def test_big_answers_come_compressed(client, add):
    await build(add)
    r = await client.get("/graph", headers={"Accept-Encoding": "gzip"})
    assert r.status_code == 200 and r.headers.get("content-encoding") == "gzip"
    assert len(r.json()["nodes"]) == 5  # the client unpacks it as usual


async def test_two_requests_making_the_same_new_tag_share_it(session_factory):
    import asyncio

    from app.services.tags import TagBook

    first = session_factory()
    [mine] = await TagBook(first, []).resolve(["Rowing"])  # made, not yet committed

    async def other():
        async with session_factory() as s:
            [theirs] = await TagBook(s, []).resolve(["rowing"])
            await s.commit()
            return theirs.id

    waiting = asyncio.create_task(other())
    await asyncio.sleep(0.3)  # it waits for the first request instead of failing
    await first.commit()
    await first.close()
    assert await waiting == mine.id


async def test_an_unchanged_graph_is_answered_with_304(client, add, db):
    from sqlalchemy import select

    from app.models import Thing

    await build(add)
    first = await client.get("/graph")
    etag = first.headers["etag"]
    assert etag.startswith('W/"')

    again = await client.get("/graph", headers={"If-None-Match": etag})
    assert (again.status_code, again.content, again.headers["etag"]) == (304, b"", etag)
    other_filter = await client.get("/graph", params={"tags": "friends"}, headers={"If-None-Match": etag})
    assert other_filter.status_code == 200

    zed = await db.scalar(select(Thing).where(Thing.name == "Zed"))
    zed.name = "Zed K"
    await db.commit()
    changed = await client.get("/graph", headers={"If-None-Match": etag})
    assert changed.status_code == 200 and changed.headers["etag"] != etag
    assert "Zed K" in {n["name"] for n in changed.json()["nodes"]}
    assert first.json()["edges"] == changed.json()["edges"]  # same shape as before
