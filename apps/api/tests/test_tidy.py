from sqlalchemy import func, select

from app.ai.suggest import Retype, SameThing, TagMerge, Tidy
from app.models import Thing
from app.worker import suggest_if_due
from tests.fakes import ScriptedExtractor, extraction, say, t, thing, use


async def build(add):
    await add(
        "a messy map",
        ScriptedExtractor(
            lambda ctx: extraction(
                things=[
                    thing("z", "Zed", tags=["uk", "friends"]),
                    thing("z2", "Zed Okafor", type="company", tags=["United Kingdom"]),
                    thing("r", "Roost", type="person", tags=["family"]),
                    thing("d", "2026-11-12", type="day"),
                ]
            )
        ),
    )


def problems(ctx):
    return Tidy(
        same=[
            SameThing(a=t(ctx, "Zed"), b=t(ctx, "Zed Okafor"), reason="Same first name and employer."),
            SameThing(a=t(ctx, "Zed"), b=t(ctx, "Zed"), reason="x"),
            SameThing(a=t(ctx, "Zed"), b="T99", reason="x"),
        ],
        tag_merges=[
            TagMerge(source="United Kingdom", into="#uk"),
            TagMerge(source="friends", into="mates"),      # "mates" is not an existing tag
            TagMerge(source="family", into="family"),
        ],
        retypes=[
            Retype(thing=t(ctx, "Roost"), type="Companies"),
            Retype(thing=t(ctx, "2026-11-12"), type="event"),   # a day stays a day
            Retype(thing=t(ctx, "Me"), type="company"),          # never me
            Retype(thing=t(ctx, "Zed"), type="person"),          # already right
        ],
    )


async def test_safe_fixes_are_made_and_logged_and_merging_pages_waits_for_my_yes(client, add, suggester, db):
    await build(add)
    suggester.tidy_script = problems

    done = (await client.post("/agent/tidy")).json()

    assert done == [
        "Merged the tag #united-kingdom into #uk",
        "Roost is now filed as company (was person)",
        'Asked whether "Zed Okafor" and "Zed" are the same',
    ]
    assert sorted(x["name"] for x in (await client.get("/tags")).json()) == ["family", "friends", "uk"]
    assert len((await client.get("/tags/uk")).json()["things"]) == 2
    [roost] = (await client.get("/things", params={"q": "roost"})).json()
    assert roost["type"] == "company" and roost["main"]
    assert (await client.get("/things", params={"type": "day"})).json()[0]["name"] == "2026-11-12"

    # The two Zeds are still two pages until I say yes.
    assert await db.scalar(select(func.count()).select_from(Thing).where(Thing.name.like("Zed%"))) == 2
    [waiting] = (await client.get("/suggestions", params={"kind": "duplicate"})).json()
    assert waiting["title"] == 'Is "Zed Okafor" the same as "Zed"?'
    assert waiting["body"] == "Same first name and employer."

    log = (await client.get("/agent/log")).json()
    assert sorted(x["text"] for x in log) == sorted(done)


async def test_a_question_i_already_said_no_to_is_not_asked_again(client, add, suggester):
    await build(add)
    suggester.tidy_script = problems
    await client.post("/agent/tidy")
    [waiting] = (await client.get("/suggestions", params={"kind": "duplicate"})).json()
    await client.post(f"/suggestions/{waiting['id']}/dismiss")

    again = (await client.post("/agent/tidy")).json()

    assert again == []  # tags and types are already fixed, and the merge was refused
    assert (await client.get("/suggestions", params={"kind": "duplicate"})).json() == []


async def test_what_tidying_found_is_merged_with_a_tap_in_suggestions_not_by_chat(client, add, suggester, brain):
    await build(add)
    suggester.tidy_script = problems
    await client.post("/agent/tidy")

    # A "yes" in chat does not reach merges found in the background (nothing it read can fake one).
    brain.steps = [[use("confirm", action="A1")], say("ok")]
    out = (await client.post("/agent", json={"message": "yes, they are the same Zed"})).json()
    assert "Waiting for a yes:\n(nothing)" in brain.calls[0][0]
    assert out["did"] == []

    # Accepting it in Suggestions merges.
    [waiting] = (await client.get("/suggestions", params={"kind": "duplicate"})).json()
    assert (await client.post(f"/suggestions/{waiting['id']}/accept")).status_code == 200
    [zed] = (await client.get("/things", params={"q": "zed"})).json()
    assert zed["name"] == "Zed" and zed["aliases"] == ["Zed Okafor"]


async def test_nothing_to_fix_is_the_normal_answer(client, add, suggester):
    await build(add)

    assert (await client.post("/agent/tidy")).json() == []
    assert (await client.get("/agent/log")).json() == []
    assert len(suggester.tidy_calls) == 1


async def test_the_server_tidies_by_itself_in_the_daily_pass(db, add, services, session_factory, suggester):
    await build(add)
    suggester.tidy_script = problems

    await suggest_if_due(session_factory, services(None), every_hours=24)

    assert len(suggester.tidy_calls) == 1
    assert await db.scalar(select(Thing.type).where(Thing.name == "Roost")) == "company"
