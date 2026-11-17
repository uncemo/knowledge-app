"""One way of asking Claude for structured output, shared by every role."""

from dataclasses import dataclass
from typing import TypeVar

from anthropic import AsyncAnthropic
from pydantic import BaseModel

from app.ai.usage import record

T = TypeVar("T", bound=BaseModel)

# Models whose safety classifiers can decline a request. For these the API is asked to
# re-run a declined request on a fallback model instead of failing the entry.
_FALLBACK_MODELS = ("claude-fable-5", "claude-opus-5", "claude-sonnet-5-5")
_FALLBACK_BETA = "server-side-fallback-2026-07-01"


class ModelError(RuntimeError):
    pass


def _fallback_args(model: str) -> dict:
    if model.startswith(_FALLBACK_MODELS):
        return {"betas": [_FALLBACK_BETA], "fallbacks": "default"}
    return {}


def _check_finished(response) -> None:
    if response.stop_reason == "refusal":
        raise ModelError("The model declined this request.")
    if response.stop_reason == "max_tokens":
        raise ModelError("The answer was longer than fits in one response.")


def cached_system(system: str) -> list[dict]:
    """The instructions never change between calls, so they are cached: a note filed within
    five minutes of another reads them back at a fraction of the price."""
    return [{"type": "text", "text": system, "cache_control": {"type": "ephemeral"}}]


async def ask_structured(
    client: AsyncAnthropic,
    model: str,
    system: str,
    user: str,
    schema: type[T],
    max_tokens: int,
    role: str = "other",
) -> T:
    response = await client.beta.messages.parse(
        model=model,
        max_tokens=max_tokens,
        system=cached_system(system),
        messages=[{"role": "user", "content": user}],
        output_format=schema,
        **_fallback_args(model),
    )
    await record(role, model, getattr(response, "usage", None))
    _check_finished(response)
    if response.parsed_output is None:
        raise ModelError("The model returned no structured output.")
    return response.parsed_output


@dataclass(frozen=True)
class WebSource:
    url: str
    title: str


async def ask_cited(
    client: AsyncAnthropic,
    model: str,
    messages: list[dict],
    max_tokens: int,
    system: str | None = None,
    tools: list[dict] | None = None,
    role: str = "other",
) -> tuple[str, list[WebSource]]:
    """A text answer, plus the web pages it cites. Server tools are allowed to run to the end."""
    kwargs: dict = {"model": model, "max_tokens": max_tokens, **_fallback_args(model)}
    if system:
        kwargs["system"] = system
    if tools:
        kwargs["tools"] = tools

    sent = list(messages)
    for _ in range(4):
        response = await client.beta.messages.create(messages=sent, **kwargs)
        await record(role, model, getattr(response, "usage", None))
        if response.stop_reason != "pause_turn":
            break
        # A long server-tool turn paused: send it back unchanged and the server resumes it.
        sent = [*messages, {"role": "assistant", "content": response.content}]
    else:
        raise ModelError("The model did not finish.")
    _check_finished(response)

    text: list[str] = []
    sources: dict[str, WebSource] = {}
    for block in response.content:
        if block.type == "text":
            text.append(block.text)
            for citation in getattr(block, "citations", None) or []:
                url = getattr(citation, "url", None)
                if url:
                    sources.setdefault(url, WebSource(url, getattr(citation, "title", None) or url))
            continue
        text.clear()  # words before a tool call are narration, not the answer
        sources.clear()
        result = getattr(block, "content", None)
        if block.type.endswith("_tool_result") and str(getattr(result, "type", "")).endswith("error"):
            raise ModelError(f"Could not read the page ({getattr(result, 'error_code', 'error')}).")
    answer = "".join(text).strip()
    if not answer:
        raise ModelError("The model returned no text.")
    return answer, list(sources.values())


async def ask_text(
    client: AsyncAnthropic,
    model: str,
    content,
    max_tokens: int,
    system: str | None = None,
    tools: list[dict] | None = None,
    role: str = "other",
) -> str:
    """One question, one text answer."""
    answer, _ = await ask_cited(
        client, model, [{"role": "user", "content": content}], max_tokens, system, tools, role
    )
    return answer
