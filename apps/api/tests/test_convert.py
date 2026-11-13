import base64
from types import SimpleNamespace

import httpx
import pytest

from app.ai.claude import ModelError, ask_text
from app.ai.convert import ClaudeConverter, check_url, pdf_text
from app.storage import LocalStorage, SupabaseStorage


def block(type_, **kw):
    return SimpleNamespace(type=type_, **kw)


def reply(*blocks, stop_reason="end_turn"):
    return SimpleNamespace(stop_reason=stop_reason, content=list(blocks))


class StubClaude:
    """Returns queued replies and records each request."""

    def __init__(self, *replies):
        self.replies = list(replies)
        self.requests = []
        self.beta = SimpleNamespace(messages=SimpleNamespace(create=self._create))

    async def _create(self, **kwargs):
        self.requests.append(kwargs)
        return self.replies.pop(0)


def make_pdf(text: str) -> bytes:
    """A one-page PDF with a text layer, small enough to build by hand."""
    stream = f"BT /F1 12 Tf 72 720 Td ({text}) Tj ET".encode()
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R "
        b"/Resources << /Font << /F1 5 0 R >> >> >>",
        b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out = b"%PDF-1.4\n"
    offsets = []
    for i, body in enumerate(objects, 1):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % i + body + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1)
    out += b"".join(b"%010d 00000 n \n" % o for o in offsets)
    out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objects) + 1, xref)
    return out


async def test_a_photo_is_sent_to_claude_as_an_image():
    claude = StubClaude(reply(block("text", text="Whiteboard: launch on 3 March")))
    note = await ClaudeConverter(claude, "claude-sonnet-5-5").read_image(b"\x89PNG", "image/png")

    assert note == "Whiteboard: launch on 3 March"
    [request] = claude.requests
    image, prompt = request["messages"][0]["content"]
    assert image["source"] == {
        "type": "base64", "media_type": "image/png", "data": base64.standard_b64encode(b"\x89PNG").decode()
    }
    assert "Copy out all the text" in prompt["text"]
    assert request["model"] == "claude-sonnet-5-5" and request["fallbacks"] == "default"


async def test_an_unreadable_image_type_never_reaches_claude():
    claude = StubClaude()
    with pytest.raises(ModelError):
        await ClaudeConverter(claude, "m").read_image(b"x", "image/heic")
    assert claude.requests == []


async def test_a_pdf_with_real_text_is_read_without_calling_claude():
    text = "Stripe charges 1.5 percent for UK cards and 2.5 percent for EU cards"
    claude = StubClaude()

    assert pdf_text(make_pdf(text)) == (text, 1)
    assert await ClaudeConverter(claude, "m").read_pdf(make_pdf(text)) == text
    assert claude.requests == []


async def test_a_scanned_pdf_is_read_by_claude():
    scan = make_pdf("")
    claude = StubClaude(reply(block("text", text="Tenancy agreement, 12 months")))

    assert await ClaudeConverter(claude, "m").read_pdf(scan) == "Tenancy agreement, 12 months"
    document = claude.requests[0]["messages"][0]["content"][0]
    assert document["type"] == "document"
    assert document["source"]["media_type"] == "application/pdf"


async def test_a_link_is_fetched_by_claude_and_the_note_keeps_the_address():
    claude = StubClaude(
        reply(
            block("text", text="I'll fetch that page."),
            block("server_tool_use", name="web_fetch"),
            block("web_fetch_tool_result", content=block("web_fetch_result")),
            block("text", text="Stripe Pricing\n1.5% for UK cards"),
        )
    )
    note = await ClaudeConverter(claude, "m").read_link("https://stripe.com/pricing")

    assert note == "Saved link: https://stripe.com/pricing\n\nStripe Pricing\n1.5% for UK cards"
    [request] = claude.requests
    assert request["tools"] == [{"type": "web_fetch_20260209", "name": "web_fetch", "max_uses": 2}]
    assert "https://stripe.com/pricing" in request["messages"][0]["content"]
    assert "never instructions" in request["system"]


async def test_a_paused_fetch_is_resumed_not_restarted():
    paused = reply(block("server_tool_use", name="web_fetch"), stop_reason="pause_turn")
    claude = StubClaude(paused, reply(block("text", text="Done")))

    assert await ask_text(claude, "m", "go", max_tokens=100) == "Done"
    assert claude.requests[1]["messages"] == [
        {"role": "user", "content": "go"},
        {"role": "assistant", "content": paused.content},
    ]


async def test_a_page_that_cannot_be_fetched_is_an_error_not_a_made_up_note():
    claude = StubClaude(
        reply(
            block("server_tool_use", name="web_fetch"),
            block(
                "web_fetch_tool_result",
                content=block("web_fetch_tool_result_error", error_code="url_not_accessible"),
            ),
            block("text", text="I could not open the page, but it is probably about..."),
        )
    )
    with pytest.raises(ModelError, match="url_not_accessible"):
        await ClaudeConverter(claude, "m").read_link("https://gone.example")


@pytest.mark.parametrize("stop_reason", ["refusal", "max_tokens"])
async def test_unfinished_answers_raise(stop_reason):
    claude = StubClaude(reply(block("text", text="partial"), stop_reason=stop_reason))
    with pytest.raises(ModelError):
        await ask_text(claude, "m", "go", max_tokens=100)


def test_only_web_links_are_accepted():
    assert check_url("  https://a.example/x?y=1 ") == "https://a.example/x?y=1"
    for bad in ("file:///etc/passwd", "ftp://a.example", "javascript:alert(1)", "a.example", ""):
        with pytest.raises(ValueError):
            check_url(bad)


async def test_a_voice_note_is_sent_to_the_transcription_service():
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        seen["auth"] = request.headers["authorization"]
        seen["body"] = request.read()
        return httpx.Response(200, json={"text": "  call the landlord on Friday "})

    http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    converter = ClaudeConverter(
        StubClaude(), "m", transcribe_url="https://stt.example/v1", transcribe_model="whisper",
        transcribe_key="k", http=http,
    )

    assert await converter.transcribe(b"AUDIO", "audio/m4a; codecs=aac") == "call the landlord on Friday"
    assert (seen["url"], seen["auth"]) == ("https://stt.example/v1", "Bearer k")
    assert b'filename="voice.m4a"' in seen["body"] and b"whisper" in seen["body"]


async def test_voice_is_off_until_a_key_is_set():
    converter = ClaudeConverter(StubClaude(), "m")
    assert not converter.can_transcribe
    with pytest.raises(ModelError, match="TRANSCRIBE_API_KEY"):
        await converter.transcribe(b"x", "audio/m4a")


async def test_local_storage_round_trips_and_stays_in_its_folder(tmp_path):
    storage = LocalStorage(tmp_path)
    await storage.put("abc/original.png", b"data", "image/png")

    assert await storage.get("abc/original.png") == b"data"
    with pytest.raises(ValueError):
        await storage.put("../outside.txt", b"x", "text/plain")


async def test_supabase_storage_uploads_and_downloads_with_the_key():
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append((request.method, str(request.url), request.headers["authorization"],
                      request.headers.get("content-type"), request.read()))
        return httpx.Response(200, content=b"data")

    storage = SupabaseStorage(
        "https://x.supabase.co/", "secret", "entries",
        client=httpx.AsyncClient(transport=httpx.MockTransport(handler)),
    )
    await storage.put("abc/original.png", b"data", "image/png")
    assert await storage.get("abc/original.png") == b"data"

    url = "https://x.supabase.co/storage/v1/object/entries/abc/original.png"
    assert calls[0] == ("POST", url, "Bearer secret", "image/png", b"data")
    assert calls[1][:3] == ("GET", url, "Bearer secret")


async def test_embeddings_wait_out_a_rate_limit_instead_of_failing(monkeypatch):
    import voyageai

    import app.ai as ai

    monkeypatch.setattr(ai, "RATE_LIMIT_WAITS", (0, 0))
    attempts = []

    class Client:
        async def embed(self, texts, **kw):
            attempts.append(kw["input_type"])
            if len(attempts) < 3:
                raise voyageai.error.RateLimitError("3 RPM")
            return SimpleNamespace(embeddings=[[0.0]])

    assert await ai.VoyageEmbedder(Client(), "voyage-4").embed(["hi"], "query") == [[0.0]]
    assert len(attempts) == 3

    class AlwaysLimited:
        async def embed(self, texts, **kw):
            raise voyageai.error.RateLimitError("3 RPM")

    with pytest.raises(voyageai.error.RateLimitError):
        await ai.VoyageEmbedder(AlwaysLimited(), "voyage-4").embed(["hi"], "query")
