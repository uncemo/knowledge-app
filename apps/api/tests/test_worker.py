from datetime import timedelta

from sqlalchemy import select

from app.models import Entry, utcnow
from app.worker import file_waiting, release_interrupted
from tests.fakes import FailingExtractor, ScriptedExtractor, extraction, thing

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


async def test_entries_interrupted_by_a_restart_go_back_in_the_queue(db):
    await entry(db, "cut off", status="processing", attempts=1)

    assert await release_interrupted(db) == 1
    assert await statuses(db) == [("cut off", "pending", 1)]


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
