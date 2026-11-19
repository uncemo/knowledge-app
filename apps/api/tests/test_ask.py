from datetime import date
from types import SimpleNamespace

from app.ai.ask import AskContext, AskNote, ClaudeAsker, render_ask
from app.ai.claude import WebSource
from app.ai.mapping import MapLine, MapThing
from tests.fakes import ScriptedExtractor, ScriptedMapper, extraction, fact, map_update, new_line, t, thing


async def build(add):
    zed = ScriptedExtractor(
        lambda ctx: extraction(
            things=[thing("z", "Zed"), thing("n", "Nimbus", type="company")],
            facts=[fact("z", "Works in payments")],
        )
    )
    works = ScriptedMapper(
        lambda ctx: map_update(new=[new_line(t(ctx, "Zed"), "works at", t(ctx, "Nimbus"), tags=["work"])])
    )
    await add("Zed works at Nimbus, in payments", zed, works)
    await add("Bought oat milk", ScriptedExtractor(lambda ctx: extraction()))


async def test_an_answer_comes_with_the_notes_it_cites(client, add, asker):
    await build(add)
    asker.reply = lambda ctx: "Zed works at Nimbus " + "".join(
        f"[{n.handle}]" for n in ctx.notes if "Nimbus" in n.text
    ) + " and an unknown one [E99]."

    out = (await client.post("/ask", json={"question": "Where does zed work?"})).json()

    assert out["answer"].startswith("Zed works at Nimbus [E")
    [source] = out["sources"]  # only notes that were shown and cited
    assert source["entry"]["raw_text"] == "Zed works at Nimbus, in payments"
    assert source["ref"] in out["answer"]
    assert {x["name"] for x in out["things"]} >= {"Zed", "Nimbus"}
    assert out["used_web"] is False and out["web_sources"] == []

    [(ctx, web, history)] = asker.calls
    assert web is False and history == []
    assert ctx.question == "Where does zed work?"
    zed = next(x for x in ctx.things if x.name == "Zed")
    assert zed.facts == ["Works in payments"]
    assert [(x.relation) for x in ctx.lines] == ["works at"]
    assert {"Zed works at Nimbus, in payments", "Bought oat milk"} >= {n.text for n in ctx.notes}


async def test_web_search_is_only_used_when_asked_for_and_is_kept_apart(client, add, asker):
    await build(add)
    asker.reply = "Your notes do not say.\n\nFrom the web: Nimbus was founded in 2019."
    asker.web_sources = [WebSource("https://nimbus.example/about", "About Nimbus")]

    plain = (await client.post("/ask", json={"question": "When was Nimbus founded?"})).json()
    assert plain["used_web"] is False and plain["web_sources"] == []

    out = (await client.post("/ask", json={"question": "When was Nimbus founded?", "web": True})).json()
    assert out["used_web"] is True
    assert out["web_sources"] == [{"url": "https://nimbus.example/about", "title": "About Nimbus"}]
    assert out["sources"] == []  # nothing from my own notes was cited
    assert asker.calls[-1][1] is True


async def test_a_chat_carries_its_history(client, add, asker):
    await build(add)
    history = [
        {"role": "user", "content": "Where does Zed work?"},
        {"role": "assistant", "content": "At Nimbus [E1]."},
    ]
    await client.post("/ask", json={"question": "And what does he do there?", "history": history})

    assert asker.calls[-1][2] == history
    assert (await client.post("/ask", json={"question": ""})).status_code == 422
    bad = [{"role": "system", "content": "x"}]
    assert (await client.post("/ask", json={"question": "q", "history": bad})).status_code == 422


async def test_ask_on_an_empty_map_still_answers(client, asker):
    asker.reply = "There is nothing about that in your notes."
    out = (await client.post("/ask", json={"question": "Who is Zed?"})).json()

    assert out["sources"] == [] and out["things"] == []
    assert asker.calls[0][0].notes == []


async def test_ask_needs_the_token(client):
    response = await client.post("/ask", json={"question": "q"}, headers={"Authorization": "Bearer no"})
    assert response.status_code == 401


def context():
    return AskContext(
        today=date(2026, 11, 13),
        question="Where does Zed work?",
        things=[
            MapThing("T1", "Zed", "person", [], "Friend", ["friends"], ["Works in payments"], 1),
            MapThing("T2", "Nimbus", "company", [], None, [], [], 1),
        ],
        lines=[MapLine("L1", "T1", "works at", "T2", ["work"], None)],
        notes=[
            AskNote("E1", date(2026, 11, 12), "text", "Zed works at Nimbus"),
            AskNote("E2", date(2026, 11, 10), "link", "x" * 2000, "https://nimbus.example"),
        ],
    )


def test_the_question_is_shown_with_objects_lines_and_numbered_notes():
    prompt = render_ask(context())

    assert "person | Zed | Friend | #friends\n    - Works in payments" in prompt
    assert "Zed -> works at -> Nimbus" in prompt
    assert "[E1] 2026-11-12 (text): Zed works at Nimbus" in prompt
    assert "[E2] 2026-11-10 (link, from https://nimbus.example): " in prompt
    assert "... (continues)" in prompt  # a very long note is shortened, and says so
    assert prompt.endswith("Question: Where does Zed work?")


async def test_claude_is_given_web_search_only_when_allowed():
    requests = []

    async def create(**kwargs):
        requests.append(kwargs)
        cite = SimpleNamespace(url="https://nimbus.example", title="Nimbus")
        return SimpleNamespace(
            stop_reason="end_turn",
            content=[SimpleNamespace(type="text", text="At Nimbus [E1].", citations=[cite, cite])],
        )

    client = SimpleNamespace(beta=SimpleNamespace(messages=SimpleNamespace(create=create)))
    asker = ClaudeAsker(client, "claude-sonnet-5-5")
    history = [{"role": "user", "content": "hi"}, {"role": "assistant", "content": "hello"}]

    off = await asker.answer(context(), web=False, history=[])
    on = await asker.answer(context(), web=True, history=history)

    assert off.text == "At Nimbus [E1]."
    assert "tools" not in requests[0] and "cannot search the web" in requests[0]["system"]
    assert requests[1]["tools"] == [{"type": "web_search_20260209", "name": "web_search", "max_uses": 3}]
    assert 'begins "From the web:"' in requests[1]["system"]
    assert requests[1]["messages"][:2] == history and requests[1]["model"] == "claude-sonnet-5-5"
    assert on.web_sources == [WebSource("https://nimbus.example", "Nimbus")]  # listed once


async def test_blank_questions_messages_and_turns_are_turned_away_with_a_reason(client):
    history = [{"role": "user", "content": "   "}]
    for path, body in (
        ("/ask", {"question": "   "}),
        ("/agent", {"message": "  \n "}),
        ("/ask", {"question": "who is Zed?", "history": history}),
        ("/agent", {"message": "hi", "history": history}),
    ):
        response = await client.post(path, json=body)
        assert response.status_code == 422, (path, body)
        assert isinstance(response.json()["detail"], str)
