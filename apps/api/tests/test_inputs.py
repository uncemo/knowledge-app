"""Links, photos, PDFs and voice notes: each becomes text, then goes through the same pipeline."""

from sqlalchemy import select

from app.models import Entry, Fact
from app.services.pipeline import process_entry
from tests.fakes import FailingExtractor, ScriptedExtractor, extraction, fact, thing

PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 32


def stripe_fact():
    return ScriptedExtractor(
        lambda ctx: extraction(
            things=[thing("s", "Stripe", type="company")],
            facts=[fact("s", "Charges 1.5% for UK cards")],
        )
    )


async def test_a_link_is_read_and_what_it_says_is_marked_as_from_the_web(client, db, converter):
    extractor = stripe_fact()
    client.set_extractor(extractor)

    body = (await client.post("/capture", json={"url": " https://stripe.com/pricing "})).json()
    assert (body["status"], body["source_url"], body["raw_text"]) == (
        "pending", "https://stripe.com/pricing", None
    )

    detail = (await client.get(f"/entries/{body['id']}")).json()
    assert detail["status"] == "done"
    assert detail["raw_text"] == "text from link"
    assert converter.calls == [("link", "https://stripe.com/pricing")]
    assert extractor.calls[0].entry_text == "text from link"  # same pipeline as typed text

    stored = await db.scalar(select(Fact))
    assert (stored.origin, stored.source_url) == ("web", "https://stripe.com/pricing")


async def test_typed_text_is_still_marked_as_mine(client, db):
    client.set_extractor(stripe_fact())
    await client.post("/capture", json={"text": "Stripe charges 1.5% for UK cards"})

    stored = await db.scalar(select(Fact))
    assert (stored.origin, stored.source_url) == ("user", None)


async def test_capture_needs_exactly_one_of_text_or_link(client):
    for body in ({}, {"text": " "}, {"text": "a", "url": "https://a.example"}):
        assert (await client.post("/capture", json=body)).status_code == 422
    for bad in ("ftp://files.example/x", "javascript:alert(1)", "not a link"):
        assert (await client.post("/capture", json={"url": bad})).status_code == 422


async def test_a_photo_is_stored_and_read(client, db, converter, storage):
    client.set_extractor(ScriptedExtractor(lambda ctx: extraction()))

    response = await client.post(
        "/capture/file", files={"file": ("Whiteboard.PNG", PNG, "image/png")}
    )
    assert response.status_code == 202
    body = response.json()
    assert body["has_file"] and body["status"] == "pending"

    entry = await db.get(Entry, body["id"])
    assert (entry.kind, entry.media_type) == ("photo", "image/png")
    assert entry.file_url == f"{entry.id}/original.png"
    assert await storage.get(entry.file_url) == PNG  # the original is kept
    assert converter.calls == [("image", PNG, "image/png")]
    assert entry.raw_text == "text from image"
    assert entry.status == "done"


async def test_pdfs_and_voice_notes_go_to_the_right_reader(client, converter):
    client.set_extractor(ScriptedExtractor(lambda ctx: extraction()))

    await client.post("/capture/file", files={"file": ("cv.pdf", b"%PDF-1.4 x", "application/pdf")})
    await client.post("/capture/file", files={"file": ("note.m4a", b"audio", "audio/m4a; codecs=aac")})

    assert [call[0] for call in converter.calls] == ["pdf", "voice"]
    assert converter.calls[1][2] == "audio/m4a"


async def test_files_that_cannot_be_read_are_refused_up_front(client, converter):
    refused = await client.post(
        "/capture/file", files={"file": ("a.zip", b"PK", "application/zip")}
    )
    assert refused.status_code == 415
    heic = await client.post("/capture/file", files={"file": ("a.heic", b"x", "image/heic")})
    assert heic.status_code == 415  # the phone app must send JPEG
    empty = await client.post("/capture/file", files={"file": ("a.png", b"", "image/png")})
    assert empty.status_code == 422

    converter.can_transcribe = False
    voice = await client.post("/capture/file", files={"file": ("a.m4a", b"x", "audio/m4a")})
    assert (voice.status_code, voice.json()["detail"]) == (503, "Voice notes are not set up yet")


async def test_a_file_over_the_size_limit_is_refused(client, monkeypatch):
    from app.config import get_settings

    monkeypatch.setattr(get_settings(), "max_upload_mb", 0)
    response = await client.post("/capture/file", files={"file": ("a.png", PNG, "image/png")})
    assert response.status_code == 413


async def test_without_storage_files_are_refused_not_lost(client):
    from app.ai import get_storage
    from app.main import app

    app.dependency_overrides[get_storage] = lambda: None
    response = await client.post("/capture/file", files={"file": ("a.png", PNG, "image/png")})
    assert (response.status_code, response.json()["detail"]) == (503, "File storage is not set up yet")


async def test_a_failed_read_fails_the_entry_and_is_read_again_on_retry(db, services, converter):
    entry = Entry(kind="link", source_url="https://a.example")
    db.add(entry)
    await db.commit()

    converter.fail = True
    first = await process_entry(db, entry.id, services(ScriptedExtractor(lambda c: extraction())))
    assert (first.status, first.raw_text) == ("failed", None)
    assert "reader unavailable" in first.error

    converter.fail = False
    second = await process_entry(db, entry.id, services(ScriptedExtractor(lambda c: extraction())))
    assert (second.status, second.raw_text, second.attempts) == ("done", "text from link", 2)


async def test_text_already_read_is_not_read_again_when_filing_fails(db, services, converter):
    entry = Entry(kind="link", source_url="https://a.example")
    db.add(entry)
    await db.commit()

    failed = await process_entry(db, entry.id, services(FailingExtractor()))
    assert (failed.status, failed.raw_text) == ("failed", "text from link")  # kept

    await process_entry(db, entry.id, services(ScriptedExtractor(lambda c: extraction())))
    assert len(converter.calls) == 1  # reading costs money; it happened once
