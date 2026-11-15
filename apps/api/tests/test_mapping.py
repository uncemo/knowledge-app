from datetime import date

from sqlalchemy import select

from app.ai.mapping import MapContext, MapLine, MapThing, render_map
from app.models import Link, Tag, Thing, link_tags
from app.services.mapping import relevant_thing_ids, update_map
from app.services.tags import TagBook
from tests.fakes import (
    ScriptedExtractor,
    ScriptedMapper,
    candidate,
    changed_line,
    extraction,
    fact,
    ln,
    map_update,
    new_line,
    t,
    thing,
)


def people(*names):
    return ScriptedExtractor(
        lambda ctx: extraction(
            things=[thing(n, n, existing=candidate(ctx, n)) for n in names]
        )
    )


def idea(name):
    return ScriptedExtractor(lambda ctx: extraction(things=[thing("i", name, type="idea")]))


async def lines(db, active_only=True):
    """(source, relation, target, tags) for each line."""
    names = dict((await db.execute(select(Thing.id, Thing.name))).all())
    stmt = select(Link).order_by(Link.created_at)
    if active_only:
        stmt = stmt.where(Link.ended_at.is_(None))
    out = []
    for link in (await db.scalars(stmt)).all():
        await db.refresh(link)
        tags = (
            await db.scalars(
                select(Tag.name)
                .join(link_tags, link_tags.c.tag_id == Tag.id)
                .where(link_tags.c.link_id == link.id)
                .order_by(Tag.name)
            )
        ).all()
        out.append(
            (names[link.source_thing_id], link.relation, names[link.target_thing_id], list(tags))
        )
    return out


def related(a, b):
    """A mapper that joins two things with a plain line."""
    return ScriptedMapper(
        lambda ctx: map_update(new=[new_line(t(ctx, a), "related to", t(ctx, b), tags=["related-to"])])
    )


def dating(ctx):
    return map_update(
        new=[new_line(t(ctx, "Selin"), "Dating", t(ctx, "Mehmet"), tags=["#Relationships"])]
    )


async def test_the_map_model_draws_the_line_a_note_states(db, add):
    mapper = ScriptedMapper(dating)
    detail = await add("Selin is dating Mehmet", people("Selin", "Mehmet"), mapper)

    assert await lines(db) == [("Selin", "dating", "Mehmet", ["relationships"])]
    [shown] = detail.links
    assert shown.note == "Because."
    stored = await db.scalar(select(Link))
    assert stored.entry_id == detail.id  # every line points back to the note behind it


async def test_the_map_model_is_shown_things_facts_tags_and_lines(db, add):
    await add("Selin is dating Mehmet", people("Selin", "Mehmet"), ScriptedMapper(dating))
    works = ScriptedExtractor(
        lambda ctx: extraction(
            things=[thing("a", "Ada", tags=["fintech"])], facts=[fact("a", "Works in payments")]
        )
    )
    mapper = ScriptedMapper()
    await add("Ada works in payments", works, mapper)

    [ctx] = mapper.calls
    # Not only what the new note mentions: a small map fits entirely.
    assert {x.name for x in ctx.things} == {"Selin", "Mehmet", "Ada"}
    ada = next(x for x in ctx.things if x.name == "Ada")
    assert ada.facts == ["Works in payments"]
    assert ada.tags == ["fintech"]
    assert ada.lines == 0
    assert [(x.relation, x.tags) for x in ctx.lines] == [("dating", ["relationships"])]
    assert ctx.entry_text == "Ada works in payments"
    assert ctx.mentioned == [ada.handle]
    assert ctx.tags == ["fintech", "relationships"]


async def test_a_breakup_changes_the_line_to_ex_and_keeps_the_old_one_as_history(db, add):
    await add("Selin is dating Mehmet", people("Selin", "Mehmet"), ScriptedMapper(dating))

    def broke_up(ctx):
        return map_update(
            changed=[changed_line(ln(ctx, "dating"), "ex-partner of", tags=["relationships", "ex"])]
        )

    detail = await add(
        "Selin and Mehmet broke up", people("Selin", "Mehmet"), ScriptedMapper(broke_up)
    )

    # The two are still joined by a line; it now says what is true.
    assert await lines(db) == [("Selin", "ex-partner of", "Mehmet", ["ex", "relationships"])]
    assert [(l.relation, l.was) for l in detail.links] == [("ex-partner of", "dating")]

    old, new = (await db.scalars(select(Link).order_by(Link.created_at))).all()
    assert old.relation == "dating" and old.ended_at is not None  # history, not deleted
    assert old.ended_by_entry_id == detail.id
    assert new.replaces_link_id == old.id
    assert new.started_at == old.ended_at

    # The next time, the model sees only the current line.
    later = ScriptedMapper()
    await add("Selin is fine", people("Selin"), later)
    assert [x.relation for x in later.calls[0].lines] == ["ex-partner of"]


async def test_lines_are_dynamic_a_later_note_can_sharpen_an_earlier_line(db, add):
    await add("idea: rent splitting app", idea("Rent splitting app"))
    await add(
        "idea: chore rota app", idea("Chore rota app"), related("Chore rota app", "Rent splitting app")
    )
    assert [l[1] for l in await lines(db)] == ["related to"]

    def sharpen(ctx):
        return map_update(
            changed=[changed_line(ln(ctx, "related to"), "could be one product with", tags=["ideas"])],
            new=[new_line(t(ctx, "Mehmet"), "could advise on", t(ctx, "Rent splitting app"), tags=["ideas", "fintech"])],
        )

    await add("Mehmet works in payments", people("Mehmet"), ScriptedMapper(sharpen))

    assert sorted(await lines(db)) == [
        ("Chore rota app", "could be one product with", "Rent splitting app", ["ideas"]),
        ("Mehmet", "could advise on", "Rent splitting app", ["fintech", "ideas"]),
    ]
    assert len(await lines(db, active_only=False)) == 3


async def test_a_thing_with_nothing_related_is_left_unconnected(db, add):
    await add("idea: rent splitting app", idea("Rent splitting app"))
    await add("Zanzibar trip notes", idea("Zanzibar trip"))  # the map model draws nothing

    assert await lines(db) == []  # no forced, meaningless line

    # It stays in view, marked as unconnected, so a later note can connect it.
    later = ScriptedMapper()
    await add("Selin called", people("Selin"), later)
    shown = {x.name: x.lines for x in later.calls[0].things}
    assert shown["Zanzibar trip"] == 0 and shown["Rent splitting app"] == 0


async def test_every_line_has_a_tag_even_if_the_model_gives_none(db, add):
    def untagged(ctx):
        return map_update(new=[new_line(t(ctx, "Selin"), "works with", t(ctx, "Mehmet"), tags=[])])

    await add("Selin works with Mehmet", people("Selin", "Mehmet"), ScriptedMapper(untagged))

    assert await lines(db) == [("Selin", "works with", "Mehmet", ["works-with"])]


async def test_the_same_line_is_never_drawn_twice(db, add):
    def both_ways(ctx):
        return map_update(
            new=[
                new_line(t(ctx, "Selin"), "dating", t(ctx, "Mehmet")),
                new_line(t(ctx, "Mehmet"), "Dating", t(ctx, "Selin")),
            ]
        )

    for _ in range(2):
        await add("Selin is dating Mehmet", people("Selin", "Mehmet"), ScriptedMapper(both_ways))

    assert len(await lines(db, active_only=False)) == 1


async def test_retagging_a_line_without_rewording_it_keeps_the_same_line(db, add):
    await add("Selin is dating Mehmet", people("Selin", "Mehmet"), ScriptedMapper(dating))

    def retag(ctx):
        return map_update(changed=[changed_line(ln(ctx, "dating"), "dating", tags=["couples"])])

    await add("they are a couple", people("Selin", "Mehmet"), ScriptedMapper(retag))

    assert await lines(db, active_only=False) == [("Selin", "dating", "Mehmet", ["couples"])]


async def test_handles_the_map_model_invents_are_ignored(db, add):
    def nonsense(ctx):
        return map_update(
            new=[
                new_line("T99", "knows", t(ctx, "Selin")),
                new_line(t(ctx, "Selin"), "is", t(ctx, "Selin")),
                new_line(t(ctx, "Selin"), "  ", t(ctx, "Mehmet")),
            ],
            changed=[changed_line("L99", "ex-partner of")],
        )

    detail = await add("Selin and Mehmet", people("Selin", "Mehmet"), ScriptedMapper(nonsense))

    assert detail.status == "done"
    assert await lines(db) == []


async def test_if_the_map_model_fails_the_entry_fails_cleanly_and_can_be_retried(db, add):
    def boom(ctx):
        raise RuntimeError("model unavailable")

    detail = await add("Selin is dating Mehmet", people("Selin", "Mehmet"), ScriptedMapper(boom))

    assert detail.status == "failed"
    assert (await db.scalars(select(Thing))).all() == []  # nothing half-filed


async def test_the_whole_map_can_be_reviewed_without_a_new_note(db, add):
    await add("Selin and Mehmet", people("Selin", "Mehmet"), related("Selin", "Mehmet"))

    def review(ctx):
        assert ctx.entry_text is None
        return map_update(changed=[changed_line(ln(ctx, "related to"), "friends with", tags=["friends"])])

    tags = TagBook(db, list((await db.scalars(select(Tag))).all()))
    made = await update_map(db, tags, ScriptedMapper(review), date(2026, 11, 13))
    await db.commit()

    assert len(made) == 1
    [(source, relation, target, tags)] = await lines(db)
    assert ({source, target}, relation, tags) == ({"Selin", "Mehmet"}, "friends with", ["friends"])


def test_the_map_prompt_shows_things_facts_lines_and_what_is_unconnected():
    prompt = render_map(
        MapContext(
            today=date(2026, 11, 13),
            things=[
                MapThing("T1", "Selin", "person", ["Selin Y."], "Friend", ["friends"], [], 1),
                MapThing("T2", "Mehmet", "person", [], None, [], ["Works in payments"], 1),
                MapThing("T3", "Rent splitting app", "idea", [], None, ["ideas"], [], 0),
            ],
            lines=[MapLine("L1", "T1", "dating", "T2", ["relationships"], date(2026, 10, 1))],
            tags=["friends", "ideas", "relationships"],
            entry_text="Selin and Mehmet broke up",
            mentioned=["T1", "T2"],
        )
    )
    assert "T1 | person | Selin | also known as: Selin Y. | Friend | #friends" in prompt
    assert "T2 | person | Mehmet\n    - Works in payments" in prompt
    assert "T3 | idea | Rent splitting app | #ideas | NO LINES" in prompt
    assert "Things (the whole map):" in prompt
    assert "L1 | Selin (T1) -> dating -> Mehmet (T2) | #relationships | since 2026-10-01" in prompt
    assert "It mentions: Selin (T1), Mehmet (T2)" in prompt
    assert "Review the map as a whole" not in prompt


async def test_only_the_relevant_part_of_a_big_map_is_shown(db, add, embedder):
    await add("Selin is dating Mehmet", people("Selin", "Mehmet"), ScriptedMapper(dating))
    await add("idea: rent splitting app", idea("Rent splitting app"))
    for n in range(8):
        await add(f"Zzyx{n} quartz", idea(f"Zzyx{n} quartz"))

    mapper = ScriptedMapper()
    await add("selin has a rent idea", people("Selin"), mapper)
    full_map = mapper.calls[0]
    assert len(full_map.things) == 11  # a small map fits in one view

    selin = await db.scalar(select(Thing).where(Thing.name == "Selin"))
    names = dict((await db.execute(select(Thing.id, Thing.name))).all())
    ids = await relevant_thing_ids(db, [selin.id], embedder._vector("rent splitting"), limit=4)

    picked = [names[i] for i in ids]
    assert len(picked) == 4
    assert picked[0] == "Selin"  # what the note mentions comes first
    assert "Mehmet" in picked  # then what it is connected to
    assert "Rent splitting app" in picked  # then what looks related

    shown = ScriptedMapper()
    tags = TagBook(db, list((await db.scalars(select(Tag))).all()))
    await update_map(
        db, tags, shown, date(2026, 11, 13), mentioned=[selin],
        entry_embedding=embedder._vector("rent splitting"), limit=4,
    )
    [ctx] = shown.calls
    assert ctx.partial
    assert len(ctx.things) == 4
    handles = {x.handle for x in ctx.things}
    assert "dating" in [x.relation for x in ctx.lines]
    assert all(x.source in handles and x.target in handles for x in ctx.lines)


async def test_unconnected_things_are_shown_to_the_map_model_but_never_forced(db, add, embedder):
    await add("Selin is dating Mehmet", people("Selin", "Mehmet"), ScriptedMapper(dating))
    db.add(Thing(name="Old orphan", type="topic", name_keys=["old orphan"],
                 embedding=embedder._vector("Old orphan")))
    await db.commit()
    selin = await db.scalar(select(Thing).where(Thing.name == "Selin"))

    mapper = ScriptedMapper()
    tags = TagBook(db, list((await db.scalars(select(Tag))).all()))
    await update_map(db, tags, mapper, date(2026, 11, 13), mentioned=[selin], limit=3)
    await db.commit()

    shown = {x.name: x.lines for x in mapper.calls[0].things}
    assert shown["Old orphan"] == 0
    assert [l[1] for l in await lines(db)] == ["dating"]  # still unconnected, by choice


async def test_my_own_page_is_shown_when_mentioned_and_not_expanded(db, add, embedder):
    def mine(ctx):
        me = next(x for x in ctx.things if x.is_self)
        assert me.handle in ctx.mentioned
        return map_update(new=[new_line(me.handle, "friends with", t(ctx, "Selin"), tags=["friends"])])

    me_and_selin = ScriptedExtractor(
        lambda ctx: extraction(things=[thing("me", "Me", existing="C1"), thing("s", "Selin")])
    )
    await add("Selin is my friend", me_and_selin, ScriptedMapper(mine))
    assert await lines(db) == [("Me", "friends with", "Selin", ["friends"])]

    # My page is not expanded: mentioning me does not pull in everything I am connected to.
    me = await db.scalar(select(Thing).where(Thing.is_self))
    assert await relevant_thing_ids(db, [me.id], None, limit=60) == [me.id]


async def test_one_sentence_can_hold_many_objects_of_any_kind(db, add, client):
    sentence = "On Saturday Selin gave me a Kindle at Deniz's birthday in Kadikoy and said 'read more'"
    many = ScriptedExtractor(
        lambda ctx: extraction(
            things=[
                thing("d", "2026-11-14", type="Day"),
                thing("s", "Selin", type="People"),
                thing("k", "Kindle", type="product"),
                thing("b", "Deniz's birthday", type="event"),
                thing("p", "Kadikoy", type="Location"),
                thing("q", "Talk with Selin on 2026-11-14", type="sentence", people=["s"], day="d"),
                thing("g", "Monopoly", type="Board Games"),
            ]
        )
    )
    gave = ScriptedMapper(
        lambda ctx: map_update(
            new=[
                new_line(t(ctx, "Selin"), "gave", t(ctx, "Kindle"), tags=["gifts"]),
                new_line(t(ctx, "Deniz's birthday"), "happened on", t(ctx, "2026-11-14"), tags=["dates"]),
                new_line(t(ctx, "Deniz's birthday"), "held in", t(ctx, "Kadikoy"), tags=["location"]),
            ]
        )
    )
    detail = await add(sentence, many, gave)

    assert {(x.name, x.type) for x in detail.things} == {
        ("2026-11-14", "day"),
        ("Selin", "person"),
        ("Kindle", "item"),
        ("Deniz's birthday", "event"),
        ("Kadikoy", "place"),
        ("Talk with Selin on 2026-11-14", "talk"),  # something said is a talk
        ("Monopoly", "board-game"),  # a type outside the usual list is kept
    }
    assert len(detail.links) == 5  # three from the map step, two the code drew for the talk
    # The game has no line, and that is fine.
    days = (await client.get("/things", params={"type": "day"})).json()
    assert [d["name"] for d in days] == ["2026-11-14"]


async def test_a_talk_runs_from_who_said_it_to_what_it_is_about(db, add, client):
    said = ScriptedExtractor(
        lambda ctx: extraction(
            things=[
                thing("me", "Me", existing="C1"),
                thing("z", "Zed", existing=candidate(ctx, "Zed")),
                thing("n", "Nimbus", type="company", existing=candidate(ctx, "Nimbus")),
                thing("d", "2026-11-12", type="day", existing=candidate(ctx, "2026-11-12")),
                thing("t", "Talk with Zed on 2026-11-12", type="Quote", people=["z", "me", "d", "ghost"],
                      day="d", about=["n", "z", "d", "ghost"],
                      existing=candidate(ctx, "Talk with Zed on 2026-11-12"),
                      tags=["job", "career"]),
                thing("r", "Rent app", type="idea", existing=candidate(ctx, "Rent app")),
            ],
            facts=[fact("t", "Zed said he is thinking of quitting his job at Nimbus")],
        )
    )

    def eager(ctx):
        talk = t(ctx, "Talk with Zed on 2026-11-12")
        return map_update(
            new=[
                new_line(t(ctx, "Zed"), "works at", t(ctx, "Nimbus"), tags=["work"]),
                new_line(talk, "about job at", t(ctx, "Nimbus")),  # already joined
                new_line(t(ctx, "Rent app"), "came up in", talk, tags=["ideas"]),  # turned round
                new_line(talk, "happened on", t(ctx, "2026-11-12")),  # its day is already set
                new_line(t(ctx, "Zed"), "told me on", t(ctx, "2026-11-12")),  # a day is not for people
            ]
        )

    text = "Zed told me yesterday he is thinking of quitting his job at Nimbus"
    detail = await add(text, said, ScriptedMapper(eager))
    assert ("Talk with Zed on 2026-11-12", "talk") in {(x.name, x.type) for x in detail.things}
    assert [f.text for f in detail.facts] == ["Zed said he is thinking of quitting his job at Nimbus"]

    expected = [
        ("Me", "took part in", "Talk with Zed on 2026-11-12", ["career", "job"]),
        # From the people who said it, through the talk, on to what it was about.
        ("Talk with Zed on 2026-11-12", "about", "Nimbus", ["career", "job"]),
        ("Talk with Zed on 2026-11-12", "about", "Rent app", ["career", "ideas", "job"]),
        ("Talk with Zed on 2026-11-12", "on", "2026-11-12", ["dates"]),
        ("Zed", "took part in", "Talk with Zed on 2026-11-12", ["career", "job"]),
        ("Zed", "works at", "Nimbus", ["work"]),
    ]
    assert sorted(await lines(db)) == expected

    await add(text, said, ScriptedMapper(eager))  # the same talk again adds nothing
    assert sorted(await lines(db)) == expected

    # So the talk shows on the company's page as well as on Zed's.
    [nimbus] = (await client.get("/things", params={"q": "nimbus"})).json()
    page = (await client.get(f"/things/{nimbus['id']}")).json()
    assert [(x["name"], x["relation"], x["day"]) for x in page["talks"]] == [
        ("Talk with Zed on 2026-11-12", "about", "2026-11-12")
    ]


async def test_my_opinion_is_held_by_me_and_joined_to_what_it_is_about(db, add):
    opinion = ScriptedExtractor(
        lambda ctx: extraction(
            things=[
                thing("z", "Zed", existing=candidate(ctx, "Zed")),
                thing("n", "Nimbus", type="company", existing=candidate(ctx, "Nimbus")),
                thing("d", "2026-11-12", type="day", existing=candidate(ctx, "2026-11-12")),
                thing("o", "Zed should stay in his job", type="Opinions",
                      existing=candidate(ctx, "Zed should stay in his job"),
                      about=["z", "d", "ghost"], tags=["job", "career"]),
            ]
        )
    )

    def eager(ctx):
        held = t(ctx, "Zed should stay in his job")
        return map_update(
            new=[
                new_line(t(ctx, "Nimbus"), "is judged by", held, tags=["work"]),  # turned round
                new_line(held, "concerns", t(ctx, "Zed")),         # already joined
                new_line(held, "formed on", t(ctx, "2026-11-12")),  # never a day
            ]
        )

    text = "I think Zed should stay in his job at Nimbus"
    await add(text, opinion, ScriptedMapper(eager))

    expected = [
        ("Me", "thinks", "Zed should stay in his job", ["career", "job"]),  # I was not even named
        ("Zed should stay in his job", "about", "Nimbus", ["career", "job", "work"]),
        ("Zed should stay in his job", "about", "Zed", ["career", "job"]),
    ]
    assert sorted(await lines(db)) == expected

    await add(text, opinion, ScriptedMapper(eager))  # the same opinion again adds nothing
    assert sorted(await lines(db)) == expected


async def test_the_agent_can_record_opinions_of_its_own(db, add, client):
    from app.ai.mapping import OwnOpinion

    def with_a_view(ctx):
        rent = t(ctx, "Rent splitting app")
        return map_update(
            opinions=[
                OwnOpinion(text="The rent app needs a way to handle late payers", about=[rent, "T99"], tags=["ideas", "risk"]),
                OwnOpinion(text="Floating view", about=["T99"], tags=[]),  # about nothing in the map
            ]
        )

    again = ScriptedExtractor(
        lambda ctx: extraction(
            things=[thing("r", "Rent splitting app", type="idea", existing=candidate(ctx, "Rent splitting app"))]
        )
    )
    await add("idea: rent splitting app", idea("Rent splitting app"))
    await add("idea: chore rota app", idea("Chore rota app"))
    await add("more on the rent app", again, ScriptedMapper(with_a_view))

    assert sorted(await lines(db)) == [
        ("Agent", "thinks", "The rent app needs a way to handle late payers", ["ideas", "risk"]),
        ("The rent app needs a way to handle late payers", "about", "Rent splitting app", ["ideas", "risk"]),
    ]
    [agent] = (await client.get("/things", params={"type": "agent"})).json()
    assert agent["is_agent"] and not agent["main"]
    [rent] = (await client.get("/things", params={"q": "rent splitting"})).json()
    page = (await client.get(f"/things/{rent['id']}")).json()
    assert [(o["name"], o["relation"], o["holder"]) for o in page["opinions"]] == [
        ("The rent app needs a way to handle late payers", "about", "agent")
    ]
    [held] = (await client.get("/things", params={"type": "opinion"})).json()
    assert held["holder"] == "agent"
    agent_page = (await client.get(f"/things/{agent['id']}")).json()
    assert agent_page["lines"][0]["source"]["is_agent"]  # it shows as the assistant wherever it appears
    nodes = {n["name"]: n for n in (await client.get("/graph")).json()["nodes"]}
    assert nodes["Agent"]["is_agent"] and nodes[held["name"]]["holder"] == "agent"

    await add("again", again, ScriptedMapper(with_a_view))  # the same view is not recorded twice
    assert len(await lines(db)) == 2


async def test_a_talk_with_nobody_valid_in_it_is_left_floating(db, add):
    loose = ScriptedExtractor(
        lambda ctx: extraction(
            things=[
                thing("p", "Brighton", type="place"),
                thing("t", "Talk overheard", type="talk", people=["p", "nobody"]),  # a place cannot talk
            ]
        )
    )
    await add("overheard in Brighton: stay hungry", loose)

    [(talk, relation, day, _)] = await lines(db)  # only its date: nobody valid was in it
    assert relation == "on" and talk == f"Talk overheard on {day}"


async def test_a_day_is_only_ever_joined_to_an_event(db, add):
    dated = ScriptedExtractor(
        lambda ctx: extraction(
            things=[
                thing("z", "Zed"),
                thing("d", "2026-11-07", type="day"),
                thing("e", "Quill's birthday", type="event"),
                thing("q", "Talk with Zed", type="talk", people=["z"]),
            ]
        )
    )

    def eager(ctx):
        day = t(ctx, "2026-11-07")
        return map_update(
            new=[
                new_line(t(ctx, "Zed"), "told me on", day),                       # person: no
                new_line(next(x.handle for x in ctx.things if x.name.startswith("Talk with Zed")), "said on", day),  # filing step only
                new_line(day, "was the day of", t(ctx, "Quill's birthday"), tags=["dates"]),  # backwards
            ]
        )

    await add("Zed said read more at Quill's birthday on Saturday", dated, ScriptedMapper(eager))

    found = sorted(await lines(db))
    talk = next(target for _, rel, target, _ in found if rel == "took part in")
    today = talk.removeprefix("Talk with Zed on ")
    assert found == sorted([
        ("Quill's birthday", "was the day of", "2026-11-07", ["dates"]),
        ("Zed", "took part in", talk, ["talks"]),
        (talk, "on", today, ["dates"]),  # dated by the note, never by a line the map step drew
    ])


async def test_a_talk_with_no_date_is_dated_by_the_note(db, add, client):
    from app.services.pipeline import local_date
    from app.models import Entry

    undated = ScriptedExtractor(
        lambda ctx: extraction(things=[thing("z", "Zed", existing=candidate(ctx, "Zed")),
                                       thing("t", "Talk with Zed", type="talk", people=["z"])])
    )
    detail = await add("Zed once told me to read more", undated)

    entry = await db.get(Entry, detail.id)
    day = local_date(entry.created_at).isoformat()
    [talk] = [x for x in detail.things if x.type == "talk"]
    assert talk.name == f"Talk with Zed on {day}"
    assert (f"Talk with Zed on {day}", "on", day, ["dates"]) in await lines(db)


async def test_two_conversations_with_the_same_person_on_the_same_day_stay_separate(db, add, client):
    def call(ctx):
        return extraction(
            things=[
                thing("z", "Zed", existing=candidate(ctx, "Zed")),
                thing("d", "2026-11-12", type="day", existing=candidate(ctx, "2026-11-12")),
                thing("t", "Talk with Zed on 2026-11-12", type="talk", people=["z"], day="d"),
            ]
        )

    await add("Zed called me on the 12th", ScriptedExtractor(call))
    await add("Zed called again later on the 12th", ScriptedExtractor(call))
    await add("and a third time", ScriptedExtractor(call))

    talks = sorted(x["name"] for x in (await client.get("/things", params={"type": "talk"})).json())
    assert talks == [
        "Talk with Zed on 2026-11-12",
        "Talk with Zed on 2026-11-12 (2)",
        "Talk with Zed on 2026-11-12 (3)",
    ]
    days = (await client.get("/things", params={"type": "day"})).json()
    assert [d["name"] for d in days] == ["2026-11-12"]  # one day, not three
    assert (await client.get("/suggestions", params={"kind": "duplicate"})).json() == []  # not asked
    [zed] = (await client.get("/things", params={"q": "zed", "type": "person"})).json()
    assert len((await client.get(f"/things/{zed['id']}")).json()["talks"]) == 3


async def test_a_day_named_again_is_the_same_day_even_if_the_model_calls_it_new(db, add, client):
    for text in ("party on the 7th", "another party on the 7th"):
        await add(text, ScriptedExtractor(lambda ctx: extraction(things=[thing("d", "2026-11-07", type="day")])))

    assert [d["name"] for d in (await client.get("/things", params={"type": "day"})).json()] == ["2026-11-07"]
    assert (await client.get("/suggestions", params={"kind": "duplicate"})).json() == []
