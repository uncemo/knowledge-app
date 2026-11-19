from sqlalchemy import func, select

from app.ai.suggest import Proposals, SuggestContext, render_suggest
from app.models import Fact, Link, Suggestion, Thing
from app.worker import suggest_if_due
from tests.fakes import (
    ScriptedExtractor,
    ScriptedMapper,
    connection,
    extraction,
    fact,
    idea_proposal,
    map_update,
    new_line,
    t,
    thing,
)


async def build(add):
    """Two people, an idea and a company, with one line."""
    first = ScriptedExtractor(
        lambda ctx: extraction(
            things=[
                thing("z", "Zed", tags=["friends"]),
                thing("q", "Quill"),
                thing("r", "Rent splitting app", type="idea"),
                thing("n", "Nimbus", type="company"),
                thing("d", "2026-11-07", type="day"),
            ],
            facts=[fact("z", "Works in payments")],
        )
    )
    works = ScriptedMapper(
        lambda ctx: map_update(new=[new_line(t(ctx, "Zed"), "works at", t(ctx, "Nimbus"), tags=["work"])])
    )
    await add("Zed works at Nimbus in payments. Quill. Idea: rent splitting app.", first, works)


def propose(ctx):
    return Proposals(
        ideas=[
            idea_proposal("Ask Zed about payments for the rent app", [t(ctx, "Zed"), t(ctx, "Rent splitting app")], tags=["Fintech"]),
            idea_proposal("Floating idea", ["T99"]),  # rests on nothing in the map
        ],
        connections=[
            connection(t(ctx, "Zed"), "might know", t(ctx, "Quill")),
            connection(t(ctx, "Zed"), "employed by", t(ctx, "Nimbus")),      # already joined
            connection(t(ctx, "Quill"), "born on", t(ctx, "2026-11-07")),    # never a day
            connection(t(ctx, "Quill"), "is", t(ctx, "Quill")),
        ],
    )


async def test_proposals_become_pending_suggestions_not_part_of_the_map(client, add, suggester, db):
    await build(add)
    suggester._script = propose

    made = (await client.post("/suggestions/run")).json()

    assert sorted((s["kind"], s["title"]) for s in made) == [
        ("idea", "Ask Zed about payments for the rent app"),
        ("link", "Zed → might know → Quill"),
    ]
    assert all(s["status"] == "pending" for s in made)
    idea = next(s for s in made if s["kind"] == "idea")
    assert {x["name"] for x in idea["things"]} == {"Zed", "Rent splitting app"}
    assert idea["source_entry_ids"]  # it lists the notes it rests on

    assert await db.scalar(select(func.count()).select_from(Link)) == 1  # nothing was added to the map
    assert len((await client.get("/suggestions")).json()) == 2  # both are in the feed

    [ctx] = suggester.calls
    assert {x.name for x in ctx.things} >= {"Zed", "Quill", "Rent splitting app", "Nimbus"}
    assert ctx.already == [] and ctx.focus is None


async def test_a_dismissed_suggestion_is_not_proposed_again(client, add, suggester):
    await build(add)
    suggester._script = propose
    made = (await client.post("/suggestions/run")).json()
    link = next(s for s in made if s["kind"] == "link")

    dismissed = (await client.post(f"/suggestions/{link['id']}/dismiss")).json()
    assert dismissed["status"] == "dismissed"

    assert (await client.post("/suggestions/run")).json() == []  # same proposals: nothing new
    assert sorted(suggester.calls[-1].already) == [
        "Ask Zed about payments for the rent app",
        "Zed → might know → Quill",
    ]
    assert [s["kind"] for s in (await client.get("/suggestions")).json()] == ["idea"]
    assert len((await client.get("/suggestions", params={"status": "dismissed"})).json()) == 1

    # A decision is final: a dismissed suggestion cannot be accepted or saved afterwards.
    assert (await client.post(f"/suggestions/{link['id']}/accept")).status_code == 409
    assert (await client.post(f"/suggestions/{link['id']}/save")).status_code == 409
    assert (await client.post(f"/suggestions/{link['id']}/dismiss")).status_code == 200  # same again is fine


async def test_accepting_a_connection_draws_the_line(client, add, suggester, db):
    await build(add)
    suggester._script = propose
    made = (await client.post("/suggestions/run")).json()
    link = next(s for s in made if s["kind"] == "link")

    accepted = (await client.post(f"/suggestions/{link['id']}/accept")).json()
    assert accepted["status"] == "accepted"

    line = await db.scalar(select(Link).where(Link.relation == "might know"))
    assert line.origin == "accepted_suggestion" and line.note == "Same school."
    zed = next(x for x in (await client.get("/things", params={"q": "zed"})).json())
    page = (await client.get(f"/things/{zed['id']}")).json()
    might = next(l for l in page["lines"] if l["relation"] == "might know")
    assert might["target"]["name"] == "Quill" and might["tags"] == ["people"]

    again = (await client.post(f"/suggestions/{link['id']}/accept")).json()  # twice is harmless
    assert again["status"] == "accepted"
    assert await db.scalar(select(func.count()).select_from(Link).where(Link.relation == "might know")) == 1


async def test_accepting_an_idea_makes_it_an_object_joined_to_what_it_draws_on(client, add, suggester):
    await build(add)
    suggester._script = propose
    made = (await client.post("/suggestions/run")).json()
    idea = next(s for s in made if s["kind"] == "idea")

    await client.post(f"/suggestions/{idea['id']}/accept")

    [found] = (await client.get("/things", params={"q": "ask zed about payments"})).json()
    assert found["type"] == "idea" and found["summary"] == "Because."
    assert found["tags"] == ["fintech", "ideas"]
    page = (await client.get(f"/things/{found['id']}")).json()
    assert sorted((l["relation"], l["target"]["name"]) for l in page["lines"]) == [
        ("draws on", "Rent splitting app"),
        ("draws on", "Zed"),
    ]


async def test_a_suggestion_can_be_saved_for_later(client, add, suggester):
    await build(add)
    suggester._script = propose
    made = (await client.post("/suggestions/run")).json()

    saved = (await client.post(f"/suggestions/{made[0]['id']}/save")).json()
    assert saved["status"] == "saved"
    assert len((await client.get("/suggestions", params={"status": "saved"})).json()) == 1
    assert (await client.post("/suggestions/00000000-0000-0000-0000-000000000000/dismiss")).status_code == 404


async def test_ideas_can_be_asked_for_from_a_page(client, add, suggester):
    await build(add)
    suggester._script = lambda ctx: Proposals(
        ideas=[idea_proposal("Rent app pilot at Nimbus", [ctx.focus, t(ctx, "Nimbus")])], connections=[]
    )
    [rent] = (await client.get("/things", params={"q": "rent splitting"})).json()

    made = (await client.post(f"/things/{rent['id']}/suggest", json={"mode": "people"})).json()

    assert [s["title"] for s in made] == ["Rent app pilot at Nimbus"]
    ctx = suggester.calls[-1]
    assert ctx.mode == "people"
    assert next(x.name for x in ctx.things if x.handle == ctx.focus) == "Rent splitting app"
    assert "who do I know that is relevant" in render_suggest(ctx)


async def test_accepting_a_possible_duplicate_merges_the_two_pages(client, add, db):
    await build(add)
    twin = ScriptedExtractor(
        lambda ctx: extraction(
            things=[thing("z", "Zed", summary="Plumber"), thing("b", "Brighton", type="place")],
            facts=[fact("z", "Lives in Brighton"), fact("z", "works in payments")],
        )
    )
    lives = ScriptedMapper(
        lambda ctx: map_update(
            new=[
                new_line(next(x.handle for x in ctx.things if x.name == "Zed" and x.lines == 0), "lives in", t(ctx, "Brighton"), tags=["location"])
            ]
        )
    )
    await add("Zed lives in Brighton", twin, lives)
    assert await db.scalar(select(func.count()).select_from(Thing).where(Thing.name == "Zed")) == 2

    [duplicate] = (await client.get("/suggestions", params={"kind": "duplicate"})).json()
    assert duplicate["title"] == 'Is "Zed" the same as "Zed"?'
    await client.post(f"/suggestions/{duplicate['id']}/accept")

    [zed] = (await client.get("/things", params={"q": "zed"})).json()  # one page again
    page = (await client.get(f"/things/{zed['id']}")).json()
    assert sorted(f["text"] for f in page["facts"]) == ["Lives in Brighton", "Works in payments"]
    assert sorted((l["relation"], l["target"]["name"]) for l in page["lines"]) == [
        ("lives in", "Brighton"),
        ("works at", "Nimbus"),
    ]
    assert page["tags"] == ["friends"] and len(page["entries"]) == 2
    assert await db.scalar(select(func.count()).select_from(Fact)) == 2


async def test_two_pages_can_be_merged_by_hand_and_my_own_page_always_survives(client, add):
    await build(add)
    people = {p["name"]: p for p in (await client.get("/things", params={"type": "person"})).json()}

    merged = await client.post(
        "/things/merge", json={"keep_id": people["Quill"]["id"], "drop_id": people["Zed"]["id"]}
    )
    assert merged.status_code == 200
    page = merged.json()
    assert page["name"] == "Quill" and page["aliases"] == ["Zed"]
    assert [l["target"]["name"] for l in page["lines"]] == ["Nimbus"]
    assert len((await client.get("/things", params={"q": "zed"})).json()) == 1  # found by its old name

    kept = (
        await client.post("/things/merge", json={"keep_id": page["id"], "drop_id": people["Me"]["id"]})
    ).json()
    assert kept["is_self"] and kept["name"] == "Me"

    same = await client.post("/things/merge", json={"keep_id": kept["id"], "drop_id": kept["id"]})
    assert same.status_code == 422


async def test_the_server_looks_for_suggestions_by_itself_but_not_too_often(db, add, services, session_factory, suggester):
    await build(add)
    suggester._script = propose
    svc = services(None)

    assert await suggest_if_due(session_factory, svc, every_hours=0) == 0   # switched off
    assert await suggest_if_due(session_factory, svc, every_hours=24) == 2  # first time
    assert await suggest_if_due(session_factory, svc, every_hours=24) == 0  # not again today
    assert len(suggester.calls) == 1


def test_the_suggestion_prompt_lists_what_was_already_proposed():
    prompt = render_suggest(SuggestContext(today=__import__("datetime").date(2026, 11, 13), things=[], lines=[], already=["Old idea"]))
    assert "Already proposed (do not repeat):\n- Old idea" in prompt
    assert "especially across different areas" in prompt


async def test_internal_handles_never_reach_the_text_i_read(client, add, suggester):
    await build(add)
    suggester._script = lambda ctx: Proposals(
        ideas=[
            idea_proposal(
                "Pilot the app (%s) with Zed" % t(ctx, "Rent splitting app"),
                [t(ctx, "Zed"), t(ctx, "Rent splitting app")],
                body="Offer the rent app (%s) to %s first." % (t(ctx, "Rent splitting app"), t(ctx, "Zed")),
            )
        ],
        connections=[],
    )
    [made] = (await client.post("/suggestions/run")).json()

    assert made["title"] == "Pilot the app with Zed"
    assert made["body"] == "Offer the rent app to Zed first."


async def test_only_the_few_strongest_suggestions_are_kept(client, add, suggester):
    await build(add)

    def many(ctx):
        zed, rent, quill, nimbus = (t(ctx, n) for n in ("Zed", "Rent splitting app", "Quill", "Nimbus"))
        return Proposals(
            ideas=[
                idea_proposal("Weak idea", [zed, rent], score=6),
                idea_proposal("Good idea", [zed, rent], score=8),
                idea_proposal("Best idea", [rent, nimbus], score=10),
            ],
            connections=[
                connection(zed, "might know", quill, score=9),
                connection(quill, "could advise", rent, score=8),  # strong, but a fourth one
            ],
        )

    suggester._script = many
    made = (await client.post("/suggestions/run")).json()
    assert [s["title"] for s in made] == ["Good idea", "Best idea", "Zed → might know → Quill"]


async def test_no_new_suggestions_while_the_feed_is_full(client, add, suggester, db):
    from app.services.suggestions import MAX_WAITING

    await build(add)
    for i in range(MAX_WAITING):
        db.add(Suggestion(kind="idea", title=f"Waiting {i}", status="pending", dedupe_key=f"w{i}"))
    await db.commit()
    suggester._script = propose

    assert (await client.post("/suggestions/run")).json() == []
    assert suggester.calls == []  # the AI is not even asked until I get through the feed


async def test_deleting_or_merging_needs_no_ai(client, db):
    """Only a new idea uses the AI; a delete suggestion is accepted with the keys missing."""
    import uuid as _uuid

    from app.main import app
    from app.models import Suggestion, Thing
    from app.routers.ask import maybe_ai_services

    t = Thing(id=_uuid.uuid4(), name="Old group", type="person", aliases=[], name_keys=["old group"])
    db.add(t)
    await db.flush()
    s = Suggestion(id=_uuid.uuid4(), kind="delete", title="Delete Old group?", body="", status="pending",
                   payload={"thing_id": str(t.id)}, source_thing_ids=[t.id], source_entry_ids=[], dedupe_key=f"delete:{t.id}")
    idea = Suggestion(id=_uuid.uuid4(), kind="idea", title="An idea", body="", status="pending",
                      payload={}, source_thing_ids=[], source_entry_ids=[], dedupe_key="idea:x")
    db.add_all([s, idea])
    await db.commit()
    app.dependency_overrides[maybe_ai_services] = lambda: None
    assert (await client.post(f"/suggestions/{s.id}/accept")).status_code == 200
    assert (await client.post(f"/suggestions/{idea.id}/accept")).status_code == 503


async def test_the_daily_look_goes_as_a_half_price_batch(db, add, services, session_factory):
    from app.models import AiBatch, Thing
    from tests.fakes import BatchingSuggester

    await build(add)
    svc = services(None)
    svc.suggester = BatchingSuggester(propose)

    assert await suggest_if_due(session_factory, svc, every_hours=24) == 0  # sent, not back yet
    batch = (await db.scalars(select(AiBatch))).one()
    assert batch.status == "pending" and batch.state["handles"]
    assert await suggest_if_due(session_factory, svc, every_hours=24) == 0  # still running
    assert len(svc.suggester.submitted) == 1  # not sent twice

    svc.suggester.ready = True
    assert await suggest_if_due(session_factory, svc, every_hours=24) == 2  # collected and stored
    await db.refresh(batch)
    assert batch.status == "done"
    assert await suggest_if_due(session_factory, svc, every_hours=24) == 0
    assert len(svc.suggester.submitted) == 1  # not again today
    assert await db.scalar(select(func.count()).select_from(Thing)) > 0


async def test_a_look_that_found_nothing_is_not_repeated_every_few_minutes(db, add, services, session_factory, suggester):
    await build(add)
    svc = services(None)  # the live suggester proposes nothing
    from tests.fakes import BatchingSuggester

    svc.suggester = BatchingSuggester()
    svc.suggester.ready = True
    await suggest_if_due(session_factory, svc, every_hours=24)  # one batch, finds nothing
    await suggest_if_due(session_factory, svc, every_hours=24)  # collected
    await suggest_if_due(session_factory, svc, every_hours=24)
    assert len(svc.suggester.submitted) == 1


async def test_accepting_the_same_idea_twice_at_once_makes_one_page(db, session_factory, services, add):
    import asyncio

    from app.services.suggestions import accept

    await build(add)
    zed = await db.scalar(select(Thing).where(Thing.name == "Zed"))
    s = Suggestion(kind="idea", title="Big idea", status="pending",
                   payload={"thing_ids": [str(zed.id)]}, source_thing_ids=[zed.id])
    db.add(s)
    await db.commit()

    async def tap():
        async with session_factory() as session:
            await accept(session, services(None), await session.get(Suggestion, s.id))

    await asyncio.gather(tap(), tap())
    assert await db.scalar(select(func.count()).select_from(Thing).where(Thing.name == "Big idea")) == 1


async def test_accepting_a_duplicate_whose_page_is_gone_is_a_conflict(client, db):
    import uuid as _uuid

    a = Thing(name="A", type="person", aliases=[], name_keys=["a"])
    db.add(a)
    await db.commit()
    s = Suggestion(kind="duplicate", title="?", status="pending",
                   payload={"thing_ids": [str(_uuid.uuid4()), str(a.id)]})
    db.add(s)
    await db.commit()

    response = await client.post(f"/suggestions/{s.id}/accept")
    assert (response.status_code, response.json()["detail"]) == (
        409, "One of the things in this suggestion no longer exists"
    )
    assert await db.scalar(select(Suggestion.status).where(Suggestion.id == s.id)) == "pending"


async def test_accepting_a_connection_already_drawn_does_not_draw_it_twice(client, add, db):
    await build(add)
    zed = await db.scalar(select(Thing).where(Thing.name == "Zed"))
    quill = await db.scalar(select(Thing).where(Thing.name == "Quill"))
    db.add(Link(source_thing_id=quill.id, target_thing_id=zed.id, relation="might know", origin="user"))
    s = Suggestion(kind="link", title="Zed → might know → Quill", status="pending",
                   payload={"source_id": str(zed.id), "target_id": str(quill.id), "relation": "might know"})
    db.add(s)
    await db.commit()

    assert (await client.post(f"/suggestions/{s.id}/accept")).json()["status"] == "accepted"
    assert await db.scalar(select(func.count()).select_from(Link).where(Link.relation == "might know")) == 1


async def test_a_merge_waits_for_a_filing_in_progress_and_keeps_what_it_added(db, session_factory):
    import asyncio

    from app.db import lock_map
    from app.services.merge import merge_things

    keep = Thing(name="Selin", type="person", aliases=[], name_keys=["selin"])
    drop = Thing(name="Selin Y", type="person", aliases=[], name_keys=["selin y"])
    db.add_all([keep, drop])
    await db.commit()

    filing = session_factory()
    await lock_map(filing)  # as _file_entry does
    filing.add(Fact(thing_id=drop.id, text="Moved to Berlin", origin="user"))
    await filing.flush()

    async def merge():
        async with session_factory() as s:
            await merge_things(s, await s.get(Thing, keep.id), await s.get(Thing, drop.id))
            await s.commit()

    merging = asyncio.create_task(merge())
    await asyncio.sleep(0.3)
    assert not merging.done()  # waiting for the filing
    await filing.commit()
    await filing.close()
    await merging

    moved = await db.scalar(select(Fact).where(Fact.text == "Moved to Berlin"))
    assert moved is not None and moved.thing_id == keep.id
