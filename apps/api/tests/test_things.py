from tests.fakes import (
    ScriptedExtractor,
    ScriptedMapper,
    candidate,
    changed_line,
    extraction,
    fact,
    fact_handle,
    ln,
    map_update,
    new_line,
    t,
    thing,
)

PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 32


async def build_map(add):
    first = ScriptedExtractor(
        lambda ctx: extraction(
            things=[
                thing("s", "Selin Yılmaz", aliases=["Selin"], summary="Friend from university", tags=["friends"]),
                thing("c", "Stripe", type="company", tags=["fintech"]),
                thing("e", "Web Summit 2026", type="event", tags=["events"]),
            ],
            facts=[fact("s", "Lives in London"), fact("s", "Works at Stripe")],
        )
    )
    works = ScriptedMapper(
        lambda ctx: map_update(
            new=[
                new_line(t(ctx, "Selin Yılmaz"), "works at", t(ctx, "Stripe"), tags=["work"]),
                new_line(t(ctx, "Selin Yılmaz"), "attending", t(ctx, "Web Summit 2026"), tags=["events"]),
            ]
        )
    )
    await add("Selin Yılmaz lives in London, works at Stripe, going to Web Summit 2026", first, works)

    second = ScriptedExtractor(
        lambda ctx: extraction(
            things=[thing("s", "Selin Yılmaz", existing=candidate(ctx, "Selin Yılmaz"))],
            facts=[fact("s", "Lives in Berlin")],
            ended_facts=[(fact_handle(ctx, "London"), None)],
        )
    )
    left = ScriptedMapper(
        lambda ctx: map_update(changed=[changed_line(ln(ctx, "works at"), "used to work at", tags=["work"])])
    )
    await add("Selin moved to Berlin and left Stripe", second, left)


async def by_name(client, name):
    [found] = (await client.get("/things", params={"q": name})).json()
    return found


async def test_every_kind_of_thing_has_a_profile(client, add):
    await build_map(add)

    people = (await client.get("/things", params={"type": "person"})).json()
    assert [p["name"] for p in people] == ["Me", "Selin Yılmaz"]
    assert people[0]["is_self"]
    assert [c["name"] for c in (await client.get("/things", params={"type": "company"})).json()] == ["Stripe"]
    assert [e["name"] for e in (await client.get("/things", params={"type": "event"})).json()] == ["Web Summit 2026"]

    for kind in ("company", "event"):
        [item] = (await client.get("/things", params={"type": kind})).json()
        page = (await client.get(f"/things/{item['id']}")).json()
        assert page["name"] == item["name"] and page["lines"]  # connected, with its own page


async def test_a_profile_holds_facts_lines_tags_history_and_sources(client, add):
    await build_map(add)
    selin = await by_name(client, "selin")

    page = (await client.get(f"/things/{selin['id']}")).json()

    assert (page["name"], page["type"], page["summary"]) == ("Selin Yılmaz", "person", "Friend from university")
    assert page["aliases"] == ["Selin"] and page["tags"] == ["friends"]
    assert [f["text"] for f in page["facts"]] == ["Lives in Berlin", "Works at Stripe"]
    assert [f["text"] for f in page["past_facts"]] == ["Lives in London"]
    assert page["past_facts"][0]["ended_at"] is not None

    lines = {(l["source"]["name"], l["relation"], l["target"]["name"]): l for l in page["lines"]}
    assert set(lines) == {
        ("Selin Yılmaz", "used to work at", "Stripe"),
        ("Selin Yılmaz", "attending", "Web Summit 2026"),
    }
    assert lines[("Selin Yılmaz", "used to work at", "Stripe")]["was"] == "works at"
    assert [l["relation"] for l in page["past_lines"]] == ["works at"]

    assert [e["raw_text"] for e in page["entries"]] == [
        "Selin moved to Berlin and left Stripe",
        "Selin Yılmaz lives in London, works at Stripe, going to Web Summit 2026",
    ]


async def test_search_ignores_case_and_accents_and_filters_by_tag(client, add):
    await build_map(add)

    for q in ("SELIN", "yilmaz", "Selin Yılmaz", "stri"):
        assert len((await client.get("/things", params={"q": q})).json()) == 1
    assert (await client.get("/things", params={"q": "nobody"})).json() == []
    assert [x["name"] for x in (await client.get("/things", params={"tag": "#Fintech"})).json()] == ["Stripe"]
    assert (await client.get("/things", params={"type": "spaceship"})).json() == []
    # Types are forgiving: "People" finds persons, "Companies" finds companies.
    assert len((await client.get("/things", params={"type": "People"})).json()) == 2
    assert len((await client.get("/things", params={"type": "Companies"})).json()) == 1


async def test_unknown_profile_is_404_and_profiles_need_the_token(client):
    assert (await client.get("/things/00000000-0000-0000-0000-000000000000")).status_code == 404
    assert (await client.get("/things", headers={"Authorization": "Bearer nope"})).status_code == 401


async def test_the_original_file_can_be_opened_again_and_shows_on_the_profile(client):
    client.set_extractor(ScriptedExtractor(lambda ctx: extraction(things=[thing("s", "Selin")])))
    body = (await client.post("/capture/file", files={"file": ("card.png", PNG, "image/png")})).json()

    original = await client.get(f"/entries/{body['id']}/file")
    assert original.status_code == 200
    assert original.content == PNG and original.headers["content-type"] == "image/png"
    assert "private" in original.headers["cache-control"]

    selin = await by_name(client, "selin")
    [source] = (await client.get(f"/things/{selin['id']}")).json()["entries"]
    assert source["id"] == body["id"] and source["has_file"]  # the app can show the photo here

    text_only = (await client.post("/capture", json={"text": "no file here"})).json()
    assert (await client.get(f"/entries/{text_only['id']}/file")).status_code == 404
    anon = await client.get(f"/entries/{body['id']}/file", headers={"Authorization": "Bearer nope"})
    assert anon.status_code == 401
