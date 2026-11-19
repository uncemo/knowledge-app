import contextlib
from datetime import timedelta

from sqlalchemy import select, update

from app.models import Entry, Suggestion, Thing, utcnow
from app.services.pipeline import process_entry
from app.worker import file_waiting, release_interrupted, suggest_if_due
from tests.fakes import BatchingSuggester, FailingExtractor, ScriptedExtractor, extraction, thing

OLD = timedelta(minutes=10)


def ada():
    return ScriptedExtractor(lambda ctx: extraction(things=[thing("a", "Ada")]))


async def entry(db, text, status="pending", attempts=0, age=OLD):
    e = Entry(kind="text", raw_text=text, status=status, attempts=attempts, created_at=utcnow() - age)
    db.add(e)
    await db.commit()
    return e


async def statuses(db):
    db.expire_all()
    rows = await db.execute(select(Entry.raw_text, Entry.status, Entry.attempts).order_by(Entry.raw_text))
    return [tuple(r) for r in rows]


async def test_waiting_and_failed_entries_are_filed_without_anyone_asking(db, session_factory, services):
    await entry(db, "a waited for the keys")
    await entry(db, "b failed earlier", status="failed", attempts=2)

    filed = await file_waiting(session_factory, services(ada()), max_attempts=5)

    assert filed == 2
    assert await statuses(db) == [("a waited for the keys", "done", 1), ("b failed earlier", "done", 3)]


async def test_an_entry_that_keeps_failing_is_given_up_on(db, session_factory, services):
    await entry(db, "hopeless", status="failed", attempts=4)

    for _ in range(3):
        await file_waiting(session_factory, services(FailingExtractor()), max_attempts=5)

    assert await statuses(db) == [("hopeless", "failed", 5)]  # tried once more, then left alone


async def test_a_just_captured_entry_is_left_to_its_own_request(db, session_factory, services):
    await entry(db, "fresh", age=timedelta(seconds=5))

    assert await file_waiting(session_factory, services(ada()), max_attempts=5) == 0
    assert await statuses(db) == [("fresh", "pending", 0)]


async def test_entries_interrupted_by_a_restart_go_back_in_the_queue_once_their_lease_is_old(db):
    e = await entry(db, "cut off", status="processing", attempts=1)
    e.processing_started_at = utcnow() - timedelta(minutes=31)
    still = await entry(db, "still filing", status="processing", attempts=1)
    still.processing_started_at = utcnow() - timedelta(minutes=2)
    await db.commit()

    assert await release_interrupted(db) == 1
    assert await statuses(db) == [("cut off", "failed", 1), ("still filing", "processing", 1)]


async def test_a_cancelled_filing_is_picked_up_again_after_its_lease(db, session_factory, services):
    import asyncio

    class Slow:
        async def extract(self, ctx):
            await asyncio.sleep(30)

    e = await entry(db, "cut off")

    async def run():
        async with session_factory() as s:
            await process_entry(s, e.id, services(Slow()))

    task = asyncio.create_task(run())
    await asyncio.sleep(0.5)
    task.cancel()
    with contextlib.suppress(asyncio.CancelledError):
        await task
    assert await statuses(db) == [("cut off", "processing", 1)]

    await db.execute(
        update(Entry).values(processing_started_at=utcnow() - timedelta(minutes=31))
    )
    await db.commit()
    assert await file_waiting(session_factory, services(ada()), max_attempts=5) == 1
    assert await statuses(db) == [("cut off", "done", 2)]


async def test_an_entry_is_filed_once_when_the_worker_and_its_own_request_both_try(
    db, session_factory, services
):
    talk = ScriptedExtractor(
        lambda ctx: extraction(
            things=[thing("z", "Zed"), thing("t", "Talk with Zed", type="talk", people=["z"])]
        )
    )
    e = await entry(db, "talked with Zed", age=timedelta(minutes=3))

    await file_waiting(session_factory, services(talk), max_attempts=5)
    async with session_factory() as s:  # the entry's own background task, late
        out = await process_entry(s, e.id, services(talk))

    assert (out.status, out.attempts) == ("done", 1)
    talks = (await db.scalars(select(Thing.name).where(Thing.type == "talk"))).all()
    assert len(talks) == 1


async def test_the_daily_look_and_tidy_run_once_a_day_even_when_the_look_stores_nothing(
    db, session_factory, services, add
):
    await add(
        "Ada and Bo and Cy",
        ScriptedExtractor(
            lambda ctx: extraction(things=[thing("a", "Ada"), thing("b", "Bo"), thing("c", "Cy")])
        ),
    )
    for i in range(6):  # a full feed: the look stores nothing
        db.add(
            Suggestion(
                kind="idea", title=f"idea {i}", status="pending", dedupe_key=f"k{i}",
                created_at=utcnow() - timedelta(days=3),
            )
        )
    await db.commit()
    svc = services(ada())
    svc.suggester = BatchingSuggester()

    for _ in range(4):
        await suggest_if_due(session_factory, svc, every_hours=24)

    assert len(svc.suggester.tidy_calls) == 1
    assert svc.suggester.submitted == {}  # the feed was full: nothing sent


async def test_without_keys_capture_saves_the_entry_and_it_waits(session_factory):
    from httpx import ASGITransport, AsyncClient

    from app.config import get_settings
    from app.db import get_db
    from app.main import app

    async def override_db():
        async with session_factory() as session:
            yield session

    app.dependency_overrides[get_db] = override_db
    headers = {"Authorization": f"Bearer {get_settings().api_token}"}
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test", headers=headers) as c:
            assert not get_settings().ai_configured
            body = (await c.post("/capture", json={"text": "kept for later"})).json()
            detail = (await c.get(f"/entries/{body['id']}")).json()
            assert (detail["status"], detail["attempts"], detail["error"]) == ("pending", 0, None)
    finally:
        app.dependency_overrides.clear()


async def test_retry_endpoint_requeues_entries_that_ran_out_of_tries(client, db):
    await entry(db, "gave up", status="failed", attempts=5)

    assert (await client.post("/entries/retry")).json() == {"requeued": 1}
    assert await statuses(db) == [("gave up", "pending", 0)]


async def test_retry_also_requeues_an_entry_left_waiting_with_no_tries_left(client, db):
    await entry(db, "interrupted on its last try", status="pending", attempts=5)
    await entry(db, "just waiting", status="pending", attempts=1)

    assert (await client.post("/entries/retry")).json() == {"requeued": 1}
    assert await statuses(db) == [("interrupted on its last try", "pending", 0), ("just waiting", "pending", 1)]
