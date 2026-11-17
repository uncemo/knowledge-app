"""Stand-ins for the AI services, so tests never call a real model."""

import hashlib
import math
import re
import uuid
from collections.abc import Callable
from types import SimpleNamespace

from app.ai.extraction import (
    EndedFact,
    ExtractedFact,
    ExtractedThing,
    Extraction,
    ExtractionContext,
)
from app.config import EMBEDDING_DIM
from app.ai.ask import Answer
from app.ai.mapping import ChangedLine, MapContext, MapUpdate, NewLine
from app.ai.suggest import ProposedConnection, ProposedIdea, Proposals, Tidy
from app.text import normalize


class FakeEmbedder:
    """Deterministic embeddings from character trigrams: similar spelling, similar vector."""

    def __init__(self):
        self.calls: list[tuple[list[str], str]] = []

    async def embed(self, texts, input_type):
        self.calls.append((list(texts), input_type))
        return [self._vector(t) for t in texts]

    @staticmethod
    def _vector(text: str) -> list[float]:
        vec = [0.0] * EMBEDDING_DIM
        padded = f"  {normalize(text)}  "
        for i in range(len(padded) - 2):
            digest = hashlib.md5(padded[i : i + 3].encode()).digest()
            vec[int.from_bytes(digest[:4], "big") % EMBEDDING_DIM] += 1.0
        norm = math.sqrt(sum(v * v for v in vec)) or 1.0
        return [v / norm for v in vec]


class ScriptedExtractor:
    """Returns whatever the test's function builds from the context it was shown."""

    def __init__(self, script: Callable[[ExtractionContext], Extraction]):
        self._script = script
        self.calls: list[ExtractionContext] = []

    async def extract(self, ctx: ExtractionContext) -> Extraction:
        self.calls.append(ctx)
        return self._script(ctx)


class ScriptedMapper:
    """Returns the test's map update. With no script it proposes nothing."""

    def __init__(self, script: Callable[[MapContext], MapUpdate] | None = None):
        self._script = script
        self.calls: list[MapContext] = []

    async def update(self, ctx: MapContext) -> MapUpdate:
        self.calls.append(ctx)
        return self._script(ctx) if self._script else map_update()


def t(ctx: MapContext, name: str) -> str:
    """Handle of a thing in the map, as the map model sees it."""
    return next(thing.handle for thing in ctx.things if thing.name == name)


def ln(ctx: MapContext, relation: str) -> str:
    """Handle of a line in the map."""
    return next(line.handle for line in ctx.lines if line.relation == relation)


def new_line(source, relation, target, tags=("misc",), reason="Because."):
    return NewLine(source=source, target=target, relation=relation, tags=list(tags), reason=reason)


def changed_line(line, relation, tags=("misc",), reason="It changed."):
    return ChangedLine(line=line, relation=relation, tags=list(tags), reason=reason)


def map_update(new=(), changed=(), opinions=()):
    return MapUpdate(new_lines=list(new), changed_lines=list(changed), opinions=list(opinions))


class FakeConverter:
    """Pretends to read files and pages. Records what it was given."""

    def __init__(self, can_transcribe=True, fail=False):
        self.can_transcribe = can_transcribe
        self.fail = fail
        self.calls: list[tuple] = []

    def _answer(self, kind, *args):
        self.calls.append((kind, *args))
        if self.fail:
            raise RuntimeError("reader unavailable")
        return f"text from {kind}"

    async def read_image(self, data, media_type):
        return self._answer("image", data, media_type)

    async def read_pdf(self, data):
        return self._answer("pdf", data)

    async def read_link(self, url):
        return self._answer("link", url)

    async def transcribe(self, data, media_type):
        return self._answer("voice", data, media_type)


class FakeAsker:
    """Answers with a canned reply and records what it was shown."""

    def __init__(self, reply="It is in your notes [E1].", web_sources=()):
        self.reply = reply
        self.web_sources = list(web_sources)
        self.calls = []

    async def answer(self, ctx, web, history):
        self.calls.append((ctx, web, history))
        reply = self.reply(ctx) if callable(self.reply) else self.reply
        return Answer(reply, self.web_sources if web else [])


class ScriptedSuggester:
    """Returns the test's proposals. With no script it proposes nothing."""

    def __init__(self, script=None):
        self._script = script
        self.calls = []

    async def suggest(self, ctx):
        self.calls.append(ctx)
        return self._script(ctx) if self._script else Proposals(ideas=[], connections=[])

    tidy_script = None

    async def tidy(self, ctx):
        self.tidy_calls = [*getattr(self, "tidy_calls", []), ctx]
        return self.tidy_script(ctx) if self.tidy_script else Tidy(same=[], tag_merges=[], retypes=[])


def idea_proposal(title, things, body="Because.", tags=("ideas",), score=9):
    return ProposedIdea(title=title, body=body, things=list(things), tags=list(tags), score=score)


def connection(source, relation, target, reason="Same school.", tags=("people",), score=9):
    return ProposedConnection(
        source=source, target=target, relation=relation, reason=reason, tags=list(tags), score=score
    )


def use(tool, /, **arguments):
    """A tool call, as the agent's model would make it."""
    return SimpleNamespace(type="tool_use", id=f"tu_{uuid.uuid4().hex[:8]}", name=tool, input=arguments)


def say(text):
    return SimpleNamespace(type="text", text=text)


class ScriptedBrain:
    """Plays the agent's model: each step is a list of blocks, or a function of the messages so far."""

    def __init__(self, *steps):
        self.steps = list(steps)
        self.calls = []  # (system, messages, tools) per step

    async def step(self, system, messages, tools):
        self.calls.append((system, [dict(m) for m in messages], tools))
        step = self.steps.pop(0)
        blocks = step(messages) if callable(step) else step
        blocks = blocks if isinstance(blocks, list) else [blocks]
        stop = "tool_use" if any(b.type == "tool_use" for b in blocks) else "end_turn"
        return SimpleNamespace(stop_reason=stop, content=blocks)


def last_result(messages):
    """The text of the most recent tool result, as the model would read it."""
    for message in reversed(messages):
        if message["role"] == "user" and isinstance(message["content"], list):
            return "\n".join(str(block["content"]) for block in message["content"])
    return ""


def ref_for(messages, text, kind="O"):
    """The O, N, L or A reference on the line of the last tool result that contains text."""
    for line in last_result(messages).splitlines():
        if text in line:
            found = re.findall(rf"\b({kind}\d+)\b", line)
            if found:
                return found[0]
    raise AssertionError(f"no {kind} reference for {text!r} in:\n{last_result(messages)}")


class FailingExtractor:
    async def extract(self, ctx):
        raise RuntimeError("model unavailable")


def candidate(ctx: ExtractionContext, name: str) -> str | None:
    """Handle of the candidate with this name, as the model would see it."""
    return next((c.handle for c in ctx.candidates if c.name == name), None)


def fact_handle(ctx: ExtractionContext, contains: str) -> str | None:
    return next((f.handle for f in ctx.facts if contains in f.text), None)


def thing(
    ref, name, type="person", existing=None, unsure=None, aliases=(), summary=None, tags=(),
    people=(), day=None, about=(),
):  # fmt: skip
    return ExtractedThing(
        ref=ref,
        existing=existing,
        possible_duplicate_of=unsure,
        name=name,
        type=type,
        aliases=list(aliases),
        summary=summary,
        people=list(people),
        day=day,
        about=list(about),
        tags=list(tags),
    )


def fact(thing_ref, text, started_on=None):
    return ExtractedFact(thing=thing_ref, text=text, started_on=started_on)


def extraction(things=(), facts=(), ended_facts=(), entry_tags=(), title="Note"):
    return Extraction(
        title=title,
        things=list(things),
        facts=list(facts),
        ended_facts=[EndedFact(fact=h, ended_on=d) for h, d in ended_facts],
        entry_tags=list(entry_tags),
    )


class BatchingSuggester(ScriptedSuggester):
    """Like the real client: the daily look is submitted, then collected once it is ready."""

    def __init__(self, script=None):
        super().__init__(script)
        self.ready = False
        self.submitted: dict[str, object] = {}

    async def submit(self, ctx):
        batch_id = f"batch_{len(self.submitted) + 1}"
        self.submitted[batch_id] = ctx
        return batch_id

    async def collect(self, batch_id):
        if not self.ready:
            return None
        return await self.suggest(self.submitted[batch_id])
