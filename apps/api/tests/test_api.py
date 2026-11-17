from httpx import ASGITransport, AsyncClient

from app.main import app
from tests.fakes import ScriptedExtractor, extraction, thing


async def test_every_data_endpoint_requires_the_token(session_factory):
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as anon:
        assert (await anon.get("/health")).json() == {"status": "ok", "ai": False}  # nothing about the data
        assert (await anon.get("/entries")).status_code == 401
        assert (await anon.post("/capture", json={"text": "hi"})).status_code == 401
        wrong = {"Authorization": "Bearer nope"}
        assert (await anon.get("/entries", headers=wrong)).status_code == 401


async def test_capture_returns_at_once_and_files_in_the_background(client):
    client.set_extractor(
        ScriptedExtractor(
            lambda ctx: extraction(
                things=[thing("s", "Selin"), thing("m", "Mehmet")],
            )
        )
    )

    response = await client.post("/capture", json={"text": "  Selin is dating Mehmet  "})
    assert response.status_code == 202
    body = response.json()
    assert body["status"] == "pending"  # the response does not wait for the AI
    assert body["raw_text"] == "Selin is dating Mehmet"

    detail = (await client.get(f"/entries/{body['id']}")).json()
    assert detail["status"] == "done"
    assert [t["name"] for t in detail["things"]] == ["Mehmet", "Selin"]
    assert detail["links"] == []  # the map model drew nothing, and nothing is forced

    feed = (await client.get("/entries")).json()
    assert [e["id"] for e in feed] == [body["id"]]


async def test_capture_rejects_empty_text(client):
    assert (await client.post("/capture", json={"text": ""})).status_code == 422
    assert (await client.post("/capture", json={"text": "   "})).status_code == 422


async def test_unknown_entry_is_404(client):
    response = await client.get("/entries/00000000-0000-0000-0000-000000000000")
    assert response.status_code == 404


async def test_ai_usage_is_summed_per_step(client, db):
    from app.models import AiUsage

    db.add_all([
        AiUsage(role="extract", model="claude-sonnet-5-5", input_tokens=900, output_tokens=200, cache_read=2500),
        AiUsage(role="extract", model="claude-sonnet-5-5", input_tokens=800, output_tokens=150, cache_write=2500),
        AiUsage(role="suggest", model="claude-fable-5-2", input_tokens=5000, output_tokens=900, batch=True),
    ])
    await db.commit()
    steps = (await client.get("/ai/usage")).json()["steps"]
    extract = next(s for s in steps if s["role"] == "extract")
    assert extract["calls"] == 2 and extract["input_tokens"] == 1700 and extract["cache_read"] == 2500
    assert next(s for s in steps if s["role"] == "suggest")["batch"] is True
