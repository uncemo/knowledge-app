from datetime import date
from types import SimpleNamespace

import pytest

from app.ai.extraction import (
    ActiveFact,
    CandidateThing,
    ClaudeExtractor,
    Extraction,
    ExtractionContext,
    render_context,
)
from app.ai.claude import ModelError
from tests.fakes import extraction


def context():
    return ExtractionContext(
        today=date(2026, 11, 13),
        entry_text="Selin and Mehmet broke up",
        candidates=[
            CandidateThing("C1", "Selin", "person", ["Selin Y."], "Friend from university"),
            CandidateThing("C2", "Mehmet", "person", [], None),
        ],
        facts=[ActiveFact("F1", "Mehmet (C2)", "Works in payments")],
        tags=["friends", "relationships"],
    )


def test_the_model_is_shown_handles_never_database_ids():
    prompt = render_context(context())

    assert "Today is 2026-11-13 (Friday)." in prompt
    assert "friends, relationships" in prompt
    assert "C1 | person | Selin | also known as: Selin Y. | Friend from university" in prompt
    assert "C2 | person | Mehmet" in prompt
    assert "F1 | Mehmet (C2) | Works in payments" in prompt
    assert "<entry>\nSelin and Mehmet broke up\n</entry>" in prompt


def test_an_empty_map_renders_cleanly():
    prompt = render_context(ExtractionContext(today=date(2026, 11, 13), entry_text="hello"))
    assert "(none yet)" in prompt
    assert "Facts currently recorded" not in prompt


class StubMessages:
    def __init__(self, response):
        self.response = response
        self.kwargs = None

    async def parse(self, **kwargs):
        self.kwargs = kwargs
        return self.response


def stub_client(stop_reason="end_turn", parsed=None):
    messages = StubMessages(SimpleNamespace(stop_reason=stop_reason, parsed_output=parsed))
    return SimpleNamespace(beta=SimpleNamespace(messages=messages))


async def test_claude_extractor_asks_for_structured_output():
    expected = extraction()
    client = stub_client(parsed=expected)

    result = await ClaudeExtractor(client, "claude-opus-5-5").extract(context())

    assert result is expected
    sent = client.beta.messages.kwargs
    assert sent["model"] == "claude-sonnet-5-5"  # a short note goes to the cheaper model
    assert sent["system"][0]["cache_control"] == {"type": "ephemeral"}  # instructions are cached
    assert sent["fallbacks"] == "default"  # a declined request is re-run, not lost
    assert sent["output_format"] is Extraction
    assert "Selin and Mehmet broke up" in sent["messages"][0]["content"]


@pytest.mark.parametrize("stop_reason", ["refusal", "max_tokens"])
async def test_claude_extractor_raises_when_the_model_does_not_finish(stop_reason):
    client = stub_client(stop_reason=stop_reason)
    with pytest.raises(ModelError):
        await ClaudeExtractor(client, "claude-opus-5-5").extract(context())


async def test_a_long_note_goes_to_the_strong_model():
    client = stub_client(parsed=extraction())
    ctx = context()
    ctx.entry_text = "We talked for hours. " * 40
    await ClaudeExtractor(client, "claude-opus-5-5").extract(ctx)
    assert client.beta.messages.kwargs["model"] == "claude-opus-5-5"
