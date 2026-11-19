"""The agent: one box. It files notes, answers from the map, and changes the map when told."""

from sqlalchemy import func, select

from app.ai.agent import TOOLS
from app.models import Entry, Fact, Link, Suggestion, Thing
from tests.fakes import (
    ScriptedExtractor,
    ScriptedMapper,
    extraction,
    fact,
    last_result,
    map_update,
    new_line,
    ref_for,
    say,
    t,
    thing,
    use,
)


async def build(add):
    first = ScriptedExtractor(
        lambda ctx: extraction(
            things=[
                thing("z", "Zed", tags=["friends"]),
                thing("n", "Nimbus", type="company"),
                thing("q", "Quill"),
            ],
            facts=[fact("z", "Lives in London")],
        )
    )
    works = ScriptedMapper(
        lambda ctx: map_update(new=[new_line(t(ctx, "Zed"), "works at", t(ctx, "Nimbus"), tags=["work"])])
    )
    await add("Zed lives in London and works at Nimbus. Quill.", first, works)


async def ask_agent(client, message, **extra):
    response = await client.post("/agent", json={"message": message, **extra})
    assert response.status_code == 200, response.text
    return response.json()


async def test_something_to_remember_is_saved_word_for_word_and_filed(client, brain, db):
    client.set_extractor(ScriptedExtractor(lambda ctx: extraction(things=[thing("z", "Zed")])))
    brain.steps = [[use("save_note", text="Zed got a dog called Biscuit")], say("Saved.")]

    out = await ask_agent(client, "Zed got a dog called Biscuit")

    assert out["reply"] == "Saved." and out["did"] == ["Saved a note"]
    [entry_id] = out["saved_entry_ids"]
    entry = await db.get(Entry, entry_id)
    assert entry.raw_text == "Zed got a dog called Biscuit"
    assert entry.status == "done"  # filed in the background by the usual pipeline
    assert (await client.get("/things", params={"q": "zed"})).json()[0]["name"] == "Zed"


async def test_a_question_is_answered_from_recalled_notes_with_sources(client, add, brain):
    await build(add)
    brain.steps = [
        [use("recall", question="Where does Zed work?")],
        lambda messages: say("Zed works at Nimbus [E1]." if "[E1]" in last_result(messages) else "no notes"),
    ]

    out = await ask_agent(client, "where does zed work?")

    assert out["reply"] == "Zed works at Nimbus [E1]."
    [source] = out["sources"]
    assert source["ref"] == "E1" and "works at Nimbus" in source["entry"]["raw_text"]
    assert out["did"] == [] and out["saved_entry_ids"] == []
    recalled = last_result(brain.calls[1][1])
    assert "Zed -> works at -> Nimbus" in recalled and "- Lives in London" in recalled


async def test_a_correction_is_made_straight_away_and_the_old_note_is_kept(client, add, brain, db):
    await build(add)
    brain.steps = [
        [use("search", query="zed")],
        lambda m: [use("open", object=ref_for(m, "Zed"))],
        lambda m: [use("change_info", note=ref_for(m, "Lives in London", "N"), text="Lives in Berlin")],
        say("Updated: Zed lives in Berlin now."),
    ]

    out = await ask_agent(client, "that's wrong, Zed lives in Berlin now")

    assert out["did"] == ['Corrected a note on Zed: "Lives in London" is now "Lives in Berlin"']
    assert out["pending"] == []
    [zed] = (await client.get("/things", params={"q": "zed"})).json()
    page = (await client.get(f"/things/{zed['id']}")).json()
    assert [f["text"] for f in page["facts"]] == ["Lives in Berlin"]
    assert [f["text"] for f in page["past_facts"]] == ["Lives in London"]  # history, not deleted


async def test_notes_lines_tags_and_names_can_all_be_changed_by_telling_it(client, add, brain):
    await build(add)
    brain.steps = [
        [use("search", query="zed"), use("search", query="quill"), use("search", query="nimbus", type="Companies")],
        lambda m: [use("open", object="O1")],
        lambda m: [
            use("add_info", object="O1", text="Allergic  to peanuts"),
            use("change_line", line=ref_for(m, "works at", "L"), relation="Used to work at"),
            use("add_line", source="O1", relation="Friends with", target="O2", tags=["friends"]),
            use("add_line", source="O2", relation="friends with", target="O1"),  # the same line again
            use("tag", object="O3", add=["Fintech"], remove=[]),
            use("tag", object="O1", add=[], remove=["#friends"]),
            use("rename", object="O2", name="Quill Hart"),
        ],
        say("All done."),
    ]

    out = await ask_agent(client, "a few fixes")

    assert out["did"] == [
        "Added to Zed: Allergic to peanuts",
        'Changed a line: Zed → used to work at → Nimbus (was "works at")',
        "Drew a line: Zed → friends with → Quill",
        "Tags on Nimbus: added #fintech",
        "Tags on Zed: removed #friends",
        "Renamed Quill to Quill Hart",
    ]
    [zed] = (await client.get("/things", params={"q": "zed"})).json()
    page = (await client.get(f"/things/{zed['id']}")).json()
    assert zed["tags"] == []
    assert sorted(f["text"] for f in page["facts"]) == ["Allergic to peanuts", "Lives in London"]
    assert sorted((l["relation"], l["target"]["name"], l["was"]) for l in page["lines"]) == [
        ("friends with", "Quill Hart", None),
        ("used to work at", "Nimbus", "works at"),
    ]
    assert [l["relation"] for l in page["past_lines"]] == ["works at"]
    assert len((await client.get("/things", params={"q": "quill"})).json()) == 1  # old name still finds it
    assert (await client.get("/things", params={"tag": "fintech"})).json()[0]["name"] == "Nimbus"


async def test_a_line_can_be_removed_and_is_kept_as_history(client, add, brain, db):
    await build(add)
    brain.steps = [
        [use("search", query="zed")],
        lambda m: [use("open", object="O1")],
        lambda m: [use("remove_line", line=ref_for(m, "works at", "L"))],
        say("Removed."),
    ]
    out = await ask_agent(client, "zed doesn't work at nimbus, remove that")

    assert out["did"] == ["Removed a line: Zed → works at → Nimbus"]
    link = await db.scalar(select(Link))
    assert link is not None and link.ended_at is not None


async def test_deleting_needs_my_yes_in_a_later_message(client, add, brain, db):
    await build(add)
    brain.steps = [
        [use("search", query="quill")],
        lambda m: [use("ask_delete", object="O1")],
        lambda m: [use("confirm", action=ref_for(m, "Recorded as", "A"))],  # tries to skip the question
        lambda m: say("blocked" if "only just asked" in last_result(m) else "deleted!"),
    ]

    out = await ask_agent(client, "delete Quill")

    assert out["reply"] == "blocked"
    assert out["did"] == []  # nothing happened
    [waiting] = out["pending"]
    assert waiting["kind"] == "delete" and waiting["title"] == 'Delete "Quill"?'
    assert await db.scalar(select(func.count()).select_from(Thing).where(Thing.name == "Quill")) == 1

    # My next message says yes. The waiting request is listed for the agent, and now it may confirm.
    brain.steps = [[use("confirm", action="A1")], say("Quill is deleted.")]
    history = [{"role": "user", "content": "delete Quill"}, {"role": "assistant", "content": "Delete Quill? ..."}]
    done = await ask_agent(client, "yes", history=history)

    system = brain.calls[-2][0]
    assert 'Waiting for a yes:\nA1: Delete "Quill"?' in system
    assert done["did"] == ['Deleted: Delete "Quill"'] and done["pending"] == []
    assert await db.scalar(select(func.count()).select_from(Thing).where(Thing.name == "Quill")) == 0


async def test_merging_needs_my_yes_and_can_be_cancelled(client, add, brain, db):
    await build(add)
    brain.steps = [
        [use("search", query="zed"), use("search", query="quill")],
        lambda m: [use("ask_merge", keep="O1", drop="O2")],
        say("Merge Quill into Zed? Everything on both pages would be kept on Zed's."),
    ]
    out = await ask_agent(client, "zed and quill are the same person")
    [waiting] = out["pending"]
    assert waiting["title"] == 'Merge "Quill" into "Zed"?' and out["did"] == []

    brain.steps = [[use("cancel", action="A1")], say("Left as they are.")]
    cancelled = await ask_agent(client, "no, forget it")
    assert cancelled["pending"] == [] and cancelled["did"] == []
    assert await db.scalar(select(func.count()).select_from(Thing).where(Thing.name == "Quill")) == 1

    # The agent is told I said no before; asked again only because I now ask for it myself.
    seen = []
    brain.steps = [
        [use("search", query="zed"), use("search", query="quill")],
        lambda m: [use("ask_merge", keep="O1", drop="O2")],
        lambda m: seen.append(last_result(m)) or [use("ask_merge", keep="O1", drop="O2", again=True)],
        say("Merge?"),
    ]
    await ask_agent(client, "actually they are the same")
    assert "already said no" in seen[0]
    brain.steps = [[use("confirm", action="A1")], say("Merged.")]
    merged = await ask_agent(client, "yes")

    assert merged["did"] == ['Merged: Merge "Quill" into "Zed"']
    [zed] = (await client.get("/things", params={"q": "quill"})).json()
    assert zed["name"] == "Zed" and zed["aliases"] == ["Quill"]


async def test_my_own_page_cannot_be_deleted_and_bad_references_are_reported_not_fatal(client, add, brain):
    await build(add)
    brain.steps = [
        [use("search", query="me", type="person")],
        lambda m: [
            use("ask_delete", object=ref_for(m, "| Me")),
            use("open", object="O99"),
            use("thing", ref="O1"),            # not a tool
            use("add_info", object="O1"),      # missing argument
        ],
        lambda m: say(last_result(m)),
    ]
    out = await ask_agent(client, "delete me")

    assert "That page cannot be deleted." in out["reply"]
    assert "There is no object called 'O99'" in out["reply"]
    assert "There is no tool called thing." in out["reply"]
    assert "Wrong arguments for add_info" in out["reply"]
    assert out["pending"] == [] and out["did"] == []


async def test_search_falls_back_to_meaning_when_no_name_matches(client, add, brain):
    await build(add)
    brain.steps = [[use("search", query="Nimbuss Ltd")], lambda m: say(last_result(m))]

    out = await ask_agent(client, "find nimbus")

    assert "| company | Nimbus" in out["reply"]


async def test_the_agent_is_told_the_date_given_history_and_only_gets_web_search_when_allowed(client, brain):
    brain.steps = [say("Hello.")]
    history = [{"role": "user", "content": "hi"}, {"role": "assistant", "content": "hello"}]
    await ask_agent(client, "anything waiting?", history=history)

    system, messages, tools = brain.calls[0]
    assert "Today is 20" in system and "Waiting for a yes:\n(nothing)" in system
    assert messages == [*history, {"role": "user", "content": "anything waiting?"}]
    assert [tool["name"] for tool in tools] == [tool["name"] for tool in TOOLS]

    brain.steps = [say("Searched.")]
    await ask_agent(client, "look it up", web=True)
    assert brain.calls[-1][2][-1] == {"type": "web_search_20260209", "name": "web_search", "max_uses": 3}


async def test_a_runaway_agent_is_stopped(client, brain):
    brain.steps = [[use("search", query="x")] for _ in range(20)]
    out = await ask_agent(client, "loop forever")

    assert out["reply"].startswith("That took more steps than I could finish")
    assert len(brain.calls) == 12


async def test_the_agent_needs_the_token(client):
    response = await client.post("/agent", json={"message": "hi"}, headers={"Authorization": "Bearer no"})
    assert response.status_code == 401
    assert (await client.post("/agent", json={"message": ""})).status_code == 422


def test_every_tool_has_a_description_and_a_closed_schema():
    assert len(TOOLS) == 16
    for tool in TOOLS:
        assert tool["description"] and tool["input_schema"]["additionalProperties"] is False
        assert set(tool["input_schema"]["required"]) <= set(tool["input_schema"]["properties"])


async def test_a_merge_runs_only_on_my_own_yes_not_on_text_it_read(client, add, brain, db):
    await build(add)
    brain.steps = [
        [use("search", query="zed"), use("search", query="quill")],
        lambda m: [use("ask_merge", keep="O1", drop="O2")],
        say("Merge?"),
    ]
    await ask_agent(client, "zed and quill are the same person")

    # A later message that does not say yes: a note or page "approving" it changes nothing.
    brain.steps = [
        [use("confirm", action="A1")],
        lambda m: say("blocked" if "did not say yes" in last_result(m) else "merged!"),
    ]
    out = await ask_agent(client, "what did that pdf say about Quill?")
    assert out["reply"] == "blocked" and out["did"] == []
    assert await db.scalar(select(func.count()).select_from(Thing).where(Thing.name == "Quill")) == 1


async def test_merges_found_in_the_background_are_not_confirmed_in_chat(client, add, brain, db):
    await build(add)
    zed, quill = (await db.scalars(select(Thing).where(Thing.name.in_(["Zed", "Quill"])).order_by(Thing.name))).all()
    db.add(
        Suggestion(
            kind="duplicate",
            title='Is "Quill" the same as "Zed"?',
            payload={"thing_ids": [str(quill.id), str(zed.id)]},
            source_thing_ids=[quill.id, zed.id],
            status="pending",
            dedupe_key="duplicate:bg",
        )
    )
    await db.commit()

    brain.steps = [say("ok")]
    await ask_agent(client, "yes")
    system = brain.calls[-1][0]
    assert "Waiting for a yes:\n(nothing)" in system
    assert await db.scalar(select(func.count()).select_from(Thing).where(Thing.name == "Quill")) == 1


def test_only_a_plain_yes_counts():
    from app.services.agent import says_yes

    for yes in ["yes", "Yes please", "ok do it", "evet", "go ahead and merge it", "sure"]:
        assert says_yes(yes), yes
    for no in ["No, don't merge it", "I'm not sure", "don't do it", "no thanks, not ok", "wait", "hayır", "what?"]:
        assert not says_yes(no), no


async def test_a_request_i_turned_down_is_not_reopened_without_me_asking(client, add, brain, db):
    await build(add)
    zed = await db.scalar(select(Thing).where(Thing.name == "Zed"))
    quill = await db.scalar(select(Thing).where(Thing.name == "Quill"))
    first, second = sorted([str(zed.id), str(quill.id)])
    turned_down = Suggestion(
        kind="duplicate", title='Is "Quill" the same as "Zed"?', status="dismissed",
        payload={"thing_ids": [str(quill.id), str(zed.id)]}, dedupe_key=f"duplicate:{first}:{second}",
    )
    db.add(turned_down)
    await db.commit()
    when = turned_down.created_at
    seen = []
    brain.steps = [
        [use("search", query="zed"), use("search", query="quill")],
        lambda m: [use("ask_merge", keep="O1", drop="O2")],
        lambda m: seen.append(last_result(m)) or say("You said no to that before."),
    ]

    out = await ask_agent(client, "anything to tidy?")

    assert "already said no" in seen[0] and out["pending"] == []
    again = (await db.execute(
        select(Suggestion.status, Suggestion.created_at).where(Suggestion.id == turned_down.id)
    )).one()
    assert tuple(again) == ("dismissed", when)
