import uuid
from datetime import date, datetime
from typing import Any, Literal

from pydantic import BaseModel, Field

# Whose an opinion is: mine or the assistant's.
Holder = Literal["self", "agent"]


class CaptureIn(BaseModel):
    """Either some text or a link."""

    text: str | None = Field(default=None, max_length=50_000)
    url: str | None = Field(default=None, max_length=2_000)


class ThingRef(BaseModel):
    id: uuid.UUID
    name: str
    type: str
    created: bool = False  # true when this entry made the page
    is_self: bool = False  # my own page
    is_agent: bool = False  # the assistant's page

    @classmethod
    def of(cls, thing: Any, created: bool = False) -> "ThingRef":
        return cls(
            id=thing.id,
            name=thing.name,
            type=thing.type,
            created=created,
            is_self=bool(thing.is_self),
            is_agent=bool(thing.is_agent),
        )


class LinkOut(BaseModel):
    id: uuid.UUID
    source: ThingRef
    relation: str
    target: ThingRef
    note: str | None
    started_at: date | None
    ended_at: date | None
    was: str | None = None  # what the line said before it changed, e.g. "dating"
    tags: list[str] = []


class FactOut(BaseModel):
    id: uuid.UUID
    thing: ThingRef
    text: str
    started_at: date | None
    ended_at: date | None
    origin: str = "user"  # 'web' = from a saved link, not something I said
    source_url: str | None = None
    entry_id: uuid.UUID | None = None


class SuggestionOut(BaseModel):
    id: uuid.UUID
    kind: str
    title: str
    body: str | None
    status: str
    things: list[ThingRef] = []  # what it is based on
    source_entry_ids: list[uuid.UUID] = []
    created_at: datetime | None = None


class EntryOut(BaseModel):
    id: uuid.UUID
    kind: str
    raw_text: str | None
    source_url: str | None = None
    has_file: bool = False
    status: str
    error: str | None
    attempts: int = 0
    created_at: datetime


class EntryDetail(EntryOut):
    """An entry plus everything the AI filed from it."""

    things: list[ThingRef] = []
    links: list[LinkOut] = []
    facts: list[FactOut] = []
    ended_links: list[LinkOut] = []
    ended_facts: list[FactOut] = []
    tags: list[str] = []
    thing_tags: dict[str, list[str]] = {}  # thing name -> tags
    suggestions: list[SuggestionOut] = []


class ThingSummary(BaseModel):
    id: uuid.UUID
    name: str
    type: str
    main: bool = False  # a person, company or idea: the pages I go to
    summary: str | None
    aliases: list[str] = []
    is_self: bool = False
    is_agent: bool = False
    holder: Holder | None = None  # for an opinion: whose it is
    tags: list[str] = []
    # For a photo or PDF: the entry that holds the file (GET /entries/{id}/file).
    file_entry_id: uuid.UUID | None = None


class AttachedOut(BaseModel):
    """An event, talk, photo, PDF or opinion as it appears on another object's profile."""

    id: uuid.UUID
    name: str
    type: str
    summary: str | None = None
    relation: str  # how it is joined to this profile, e.g. "took part in"
    day: date | None = None  # for events and talks
    file_entry_id: uuid.UUID | None = None
    holder: Holder | None = None  # for an opinion: whose it is
    tags: list[str] = []


class ThingProfile(ThingSummary):
    """Everything known about one person, company, event, idea or place."""

    created_at: datetime
    facts: list[FactOut] = []  # the free notes about it
    past_facts: list[FactOut] = []
    events: list[AttachedOut] = []  # newest first
    talks: list[AttachedOut] = []
    photos: list[AttachedOut] = []
    pdfs: list[AttachedOut] = []
    opinions: list[AttachedOut] = []
    lines: list[LinkOut] = []
    past_lines: list[LinkOut] = []
    entries: list[EntryOut] = []  # the notes, photos and files it came from, newest first


class AskTurn(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=20_000)


class AskIn(BaseModel):
    question: str = Field(min_length=1, max_length=4_000)
    web: bool = False  # allow a web search when my notes are not enough
    history: list[AskTurn] = Field(default_factory=list, max_length=20)


class AskSource(BaseModel):
    ref: str  # the marker used in the answer, e.g. "E3"
    entry: EntryOut


class WebSourceOut(BaseModel):
    url: str
    title: str


class AskOut(BaseModel):
    answer: str
    sources: list[AskSource] = []  # my own notes the answer cites
    things: list[ThingRef] = []  # objects that were looked at
    web_sources: list[WebSourceOut] = []
    used_web: bool = False


class SuggestIn(BaseModel):
    mode: Literal["ideas", "people"] = "ideas"


class MergeIn(BaseModel):
    keep_id: uuid.UUID
    drop_id: uuid.UUID


class TagCount(BaseModel):
    name: str
    things: int = 0
    lines: int = 0
    entries: int = 0


class TagPage(BaseModel):
    """Everything under one tag."""

    name: str
    things: list[ThingSummary] = []
    lines: list[LinkOut] = []
    entries: list[EntryOut] = []
    related: list[TagCount] = []  # tags that appear on the same objects, most common first


class TagMergeIn(BaseModel):
    source: str = Field(min_length=1, max_length=100)
    into: str = Field(min_length=1, max_length=100)


class GraphNode(BaseModel):
    id: uuid.UUID
    name: str
    type: str
    main: bool = False
    is_self: bool = False
    is_agent: bool = False
    holder: Holder | None = None  # for an opinion: whose it is
    tags: list[str] = []
    lines: int = 0  # how many lines it has within this view
    depth: int | None = None  # steps from the centre, in a map around one page
    hidden: int = 0  # small things joined to it (talks, photos...) left out of this view
    group: str | None = None  # which overview group it belongs to


class GraphEdge(BaseModel):
    id: uuid.UUID
    source: uuid.UUID
    target: uuid.UUID
    relation: str
    tags: list[str] = []


class GraphOut(BaseModel):
    nodes: list[GraphNode]
    edges: list[GraphEdge]
    center: uuid.UUID | None = None  # set for a map around one page
    total: int | None = None  # how many there were before the view was cut down


class GraphGroup(BaseModel):
    """A cluster of closely connected pages, for the zoomed-out overview."""

    id: str
    label: str
    size: int  # every page in it, small ones included
    main: int  # people, companies and ideas in it
    kinds: dict[str, int] = {}
    tags: list[str] = []  # its most common tags
    top: list[ThingRef] = []  # its best connected pages


class GroupEdge(BaseModel):
    source: str
    target: str
    weight: int  # how many lines run between the two groups


class GroupsOut(BaseModel):
    groups: list[GraphGroup]
    edges: list[GroupEdge]
    self_id: uuid.UUID | None = None  # my own page sits apart: it touches everything


class AgentIn(BaseModel):
    """Anything I type into the one box: a note, a question or an instruction."""

    message: str = Field(min_length=1, max_length=50_000)
    history: list[AskTurn] = Field(default_factory=list, max_length=30)
    web: bool = False


class AgentOut(BaseModel):
    reply: str
    did: list[str] = []  # what was changed, in plain words
    pending: list[SuggestionOut] = []  # merges and deletions waiting for my yes
    sources: list[AskSource] = []  # my notes the reply cites
    saved_entry_ids: list[uuid.UUID] = []  # notes that were saved and are being filed


class AgentLogOut(BaseModel):
    text: str
    created_at: datetime
