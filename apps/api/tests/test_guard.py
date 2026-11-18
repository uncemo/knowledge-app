"""Strangers and oversized bodies are turned away before the body is read."""

from httpx import ASGITransport, AsyncClient

from app.config import get_settings
from app.main import app


def raw_client(headers=None):
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test", headers=headers or {})


async def test_no_token_is_refused_before_the_upload_is_read():
    async with raw_client() as c:
        r = await c.post("/capture/file", files={"file": ("a.pdf", b"x" * 100_000, "application/pdf")})
    assert r.status_code == 401 and r.headers["www-authenticate"] == "Bearer"


async def test_a_wrong_token_is_refused_everywhere_but_health():
    async with raw_client({"Authorization": "Bearer nope"}) as c:
        assert (await c.post("/capture", json={"text": "hi"})).status_code == 401
        assert (await c.get("/entries")).status_code == 401
        assert (await c.get("/health")).status_code == 200


async def test_bodies_over_the_cap_are_refused(client):
    big = "x" * (3 * 1024 * 1024)
    r = await client.post("/capture", json={"text": big})
    assert r.status_code == 413


async def test_uploads_may_be_as_big_as_the_upload_limit(client, monkeypatch):
    monkeypatch.setattr(get_settings(), "max_upload_mb", 1)
    r = await client.post("/capture/file", files={"file": ("a.pdf", b"x" * (3 * 1024 * 1024), "application/pdf")})
    assert r.status_code == 413


async def test_the_web_builds_preflight_still_works():
    async with raw_client() as c:
        r = await c.options(
            "/entries",
            headers={"Origin": "http://localhost:8097", "Access-Control-Request-Method": "GET"},
        )
    assert r.status_code == 200


async def test_a_streamed_body_over_the_cap_gets_413(client):
    async def chunks():
        for _ in range(4):
            yield b"x" * (1024 * 1024)

    r = await client.post("/capture", content=chunks(), headers={"Content-Type": "application/json"})
    assert r.status_code == 413
