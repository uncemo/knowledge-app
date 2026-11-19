from datetime import date

from sqlalchemy import func, select

from app.models import Entry, Fact, Link, Suggestion, Tag, Thing
from tests.fakes import (
    FailingExtractor,
    ScriptedExtractor,
    candidate,
    extraction,
    fact,
    fact_handle,
    thing,
)


def selin_dating_mehmet(ctx):
    return extraction(
        things=[
            thing("s", "Selin", existing=candidate(ctx, "Selin"), tags=["friends"]),
            thing("m", "Mehmet", existing=candidate(ctx, "Mehmet"), tags=["friends"]),
        ],
        entry_tags=["relationships"],
    )


async def count(db, model):
    """Rows in a table. For things, my own page is not counted."""
    stmt = select(func.count()).select_from(model)
    if model is Thing:
        stmt = stmt.where(Thing.is_self.is_(False))
    return await db.scalar(stmt)


async def test_first_entry_creates_pages_and_tags(db, add):
    detail = await add("Selin is dating Mehmet", ScriptedExtractor(selin_dating_mehmet))

    assert detail.status == "done"
    assert [(t.name, t.type, t.created) for t in detail.things] == [
        ("Mehmet", "person", True),
        ("Selin", "person", True),
    ]
    assert detail.tags == ["relationships"]
    assert detail.thing_tags == {"Mehmet": ["friends"], "Selin": ["friends"]}


async def test_existing_things_are_shown_to_the_model_and_reused(db, add):
    await add("Selin is dating Mehmet", ScriptedExtractor(selin_dating_mehmet))

    def second(ctx):
        return extraction(
            things=[thing("m", "Mehmet", existing=candidate(ctx, "Mehmet"))],
            facts=[fact("m", "Works in payments")],
        )

    extractor = ScriptedExtractor(second)
    detail = await add("mehmet works in payments", extractor)

    [ctx] = extractor.calls
    assert candidate(ctx, "Mehmet") is not None
    assert [(t.name, t.created) for t in detail.things] == [("Mehmet", False)]
    assert await count(db, Thing) == 2
    assert [f.text for f in detail.facts] == ["Works in payments"]


async def test_candidates_survive_case_initials_accents_and_typos(db, add):
    def first(ctx):
        return extraction(
            things=[
                thing("a", "Selin Yılmaz"),
                thing("b", "Stripe", type="company"),
                thing("c", "Mehmet"),
            ]
        )

    await add("Selin Yılmaz and Mehmet both know people at Stripe", ScriptedExtractor(first))

    seen = {}

    def look(ctx):
        seen[ctx.entry_text] = {c.name for c in ctx.candidates[:3]}
        return extraction()

    extractor = ScriptedExtractor(look)
    for text in ["SELIN called", "Selin Y. called", "selin yilmaz called", "Mehmt called"]:
        await add(text, extractor)

    assert "Selin Yılmaz" in seen["SELIN called"]
    assert "Selin Yılmaz" in seen["Selin Y. called"]
    assert "Selin Yılmaz" in seen["selin yilmaz called"]
    assert "Mehmet" in seen["Mehmt called"]  # typo: found by spelling similarity


async def test_a_new_spelling_becomes_an_alias_of_the_same_page(db, add):
    await add("Selin is dating Mehmet", ScriptedExtractor(selin_dating_mehmet))

    def second(ctx):
        return extraction(
            things=[
                thing("s", "Selin", existing=candidate(ctx, "Selin"), aliases=["Selin Y."])
            ]
        )

    await add("Selin Y. moved to London", ScriptedExtractor(second))

    selin = await db.scalar(select(Thing).where(Thing.name == "Selin"))
    await db.refresh(selin)
    assert selin.aliases == ["Selin Y."]
    assert selin.name_keys == ["selin", "selin y"]
    assert await count(db, Thing) == 2


async def test_same_name_declared_new_creates_a_duplicate_suggestion_not_a_merge(db, add):
    await add("Selin is dating Mehmet", ScriptedExtractor(selin_dating_mehmet))

    def other_mehmet(ctx):
        return extraction(things=[thing("m", "Mehmet", summary="Plumber")])

    detail = await add("Mehmet the plumber fixed the sink", ScriptedExtractor(other_mehmet))

    assert await count(db, Thing) == 3
    [suggestion] = detail.suggestions
    assert suggestion.kind == "duplicate"
    assert suggestion.status == "pending"
    assert suggestion.title == 'Is "Mehmet" the same as "Mehmet"?'
    stored = await db.scalar(select(Suggestion))
    assert len(stored.source_thing_ids) == 2
    assert stored.source_entry_ids == [detail.id]


async def test_model_unsure_creates_a_duplicate_suggestion(db, add):
    await add("Selin is dating Mehmet", ScriptedExtractor(selin_dating_mehmet))

    def unsure(ctx):
        return extraction(things=[thing("s", "Selin K.", unsure=candidate(ctx, "Selin"))])

    detail = await add("Selin K. from the gym", ScriptedExtractor(unsure))

    assert await count(db, Thing) == 3
    [suggestion] = detail.suggestions
    assert suggestion.title == 'Is "Selin K." the same as "Selin"?'
    assert suggestion.body == "The AI was not sure."


async def test_one_entry_naming_a_thing_twice_makes_one_page(db, add):
    def twice(ctx):
        return extraction(
            things=[thing("a", "Deniz"), thing("b", "deniz")],
            facts=[fact("a", "Likes sailing"), fact("b", "Lives in Izmir")],
        )

    detail = await add("Deniz likes sailing. deniz lives in Izmir", ScriptedExtractor(twice))

    assert await count(db, Thing) == 1
    assert len(detail.facts) == 2
    assert not detail.suggestions


async def test_a_changed_fact_is_ended_and_replaced(db, add):
    def first(ctx):
        return extraction(
            things=[thing("m", "Mehmet")], facts=[fact("m", "Works at Stripe")]
        )

    await add("Mehmet works at Stripe", ScriptedExtractor(first))

    def changed(ctx):
        return extraction(
            things=[thing("m", "Mehmet", existing=candidate(ctx, "Mehmet"))],
            facts=[fact("m", "Works at Wise", started_on="2026-11-01")],
            ended_facts=[(fact_handle(ctx, "Stripe"), None)],
        )

    detail = await add("Mehmet moved to Wise this month", ScriptedExtractor(changed))

    facts = (await db.scalars(select(Fact).order_by(Fact.created_at))).all()
    for f in facts:
        await db.refresh(f)
    assert [(f.text, f.ended_at is None) for f in facts] == [
        ("Works at Stripe", False),
        ("Works at Wise", True),
    ]
    assert facts[0].ended_at is not None  # no date given: ends on the entry's date
    assert facts[1].started_at == date(2026, 11, 1)
    assert [f.text for f in detail.ended_facts] == ["Works at Stripe"]


async def test_near_duplicate_tags_collapse_onto_the_existing_tag(db, add):
    def first(ctx):
        return extraction(
            things=[thing("i", "Rent splitting app", type="idea", tags=["startup", "#Ideas"])]
        )

    await add("idea: rent splitting app for student houses", ScriptedExtractor(first))

    def second(ctx):
        assert ctx.tags == ["ideas", "startup"]  # the model is shown the current list
        return extraction(
            things=[thing("i", "Dog walking app", type="idea", tags=["Startups", "start-up", "idea"])],
            entry_tags=["STARTUP"],
        )

    detail = await add("idea: dog walking app", ScriptedExtractor(second))

    assert sorted((await db.scalars(select(Tag.name))).all()) == ["ideas", "startup"]
    assert detail.thing_tags == {"Dog walking app": ["ideas", "startup"]}
    assert detail.tags == ["startup"]


async def test_repeating_a_known_fact_does_not_duplicate_it(db, add):
    def works(ctx):
        return extraction(
            things=[thing("m", "Mehmet", existing=candidate(ctx, "Mehmet"))],
            facts=[fact("m", "Works in payments"), fact("m", "works in payments")],
        )

    await add("Mehmet works in payments", ScriptedExtractor(works))
    await add("mehmet works in payments!", ScriptedExtractor(works))

    assert await count(db, Fact) == 1
    assert await count(db, Thing) == 1


async def test_handles_the_model_invents_are_ignored(db, add):
    def nonsense(ctx):
        return extraction(
            things=[thing("a", "Ada", existing="C99"), thing("e", "  ")],
            facts=[fact("ghost", "Does not exist")],
            ended_facts=[("F42", None)],
        )

    detail = await add("Ada", ScriptedExtractor(nonsense))

    assert detail.status == "done"
    assert [t.name for t in detail.things] == ["Ada"]  # unknown handle -> treated as new
    assert await count(db, Link) == 0
    assert await count(db, Fact) == 0


async def test_a_failed_extraction_keeps_the_entry_and_saves_nothing_else(db, add):
    detail = await add("Selin is dating Mehmet", FailingExtractor())

    assert detail.status == "failed"
    assert "model unavailable" in detail.error
    assert await count(db, Entry) == 1  # the raw entry is never lost
    assert await count(db, Thing) == 0
    assert await count(db, Tag) == 0


async def test_embeddings_use_document_for_storing_and_query_for_searching(db, add, embedder):
    await add("Selin is dating Mehmet", ScriptedExtractor(selin_dating_mehmet))

    assert ("Selin is dating Mehmet", "document") in [(t[0], kind) for t, kind in embedder.calls]
    assert ("Selin is dating Mehmet", "query") in [(t[0], kind) for t, kind in embedder.calls]
    # One request for the entry as stored, one as a search, one for every new page together.
    assert len(embedder.calls) == 3
    [things_call] = [texts for texts, kind in embedder.calls if kind == "document" and len(texts) > 1]
    assert sorted(things_call) == sorted(
        ["Selin (person)", "Mehmet (person)", "Me (person). The person this map belongs to."]
    )
    with_vectors = await db.scalar(
        select(func.count())
        .select_from(Thing)
        .where(Thing.embedding.is_not(None), Thing.is_self.is_(False))
    )
    assert with_vectors == 2


async def test_i_have_my_own_page_and_details_about_me_go_on_it(db, add):
    def about_me(ctx):
        me = next(c for c in ctx.candidates if c.is_self)
        assert me.handle == "C1" and me.name == "Me"  # always shown, always first
        return extraction(
            things=[thing("me", "Me", existing=me.handle)],
            facts=[fact("me", "Born in Izmir"), fact("me", "Allergic to nuts")],
        )

    detail = await add("I was born in Izmir and I'm allergic to nuts", ScriptedExtractor(about_me))
    await add("I still hate mornings", ScriptedExtractor(
        lambda ctx: extraction(
            things=[thing("me", "Me", existing="C1")], facts=[fact("me", "Hates mornings")]
        )
    ))

    assert [(t.name, t.created) for t in detail.things] == [("Me", False)]
    assert sorted(f.text for f in detail.facts) == ["Allergic to nuts", "Born in Izmir"]
    selves = (await db.scalars(select(Thing).where(Thing.is_self))).all()
    assert len(selves) == 1  # one page for me, however many entries
    assert await count(db, Fact) == 3


async def test_a_note_only_about_me_skips_the_map_model(db, add):
    """Nothing to connect, so the second (and dearest) AI step is not asked."""
    from tests.fakes import ScriptedMapper

    only_me = ScriptedExtractor(
        lambda ctx: extraction(things=[thing("me", "Me", existing="C1")], facts=[fact("me", "Slept badly")])
    )
    mapper = ScriptedMapper()
    await add("Seeded so the map is not empty", ScriptedExtractor(selin_dating_mehmet))
    detail = await add("I slept badly", only_me, mapper)
    assert detail.status == "done" and mapper.calls == []

    await add("Selin is dating Mehmet", ScriptedExtractor(selin_dating_mehmet), mapper)
    assert len(mapper.calls) == 1  # a note about others still gets its lines drawn


def test_a_misspelt_timezone_falls_back_to_local_in_development_and_stops_production():
    import pytest
    from pydantic import ValidationError

    from app.config import Settings

    assert Settings(timezone="Europe/Lodnon").timezone == ""
    assert Settings(timezone="Europe/London").timezone == "Europe/London"
    with pytest.raises(ValidationError, match="TIMEZONE"):
        Settings(
            environment="production",
            api_token="x" * 40,
            database_url="postgresql+asyncpg://db.example/kb",
            timezone="Europe/Lodnon",
        )
