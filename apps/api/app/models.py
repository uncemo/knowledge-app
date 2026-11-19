"""ORM models. The schema itself is defined by the SQL files in migrations/."""

import uuid
from datetime import UTC, date, datetime
from typing import Any

from pgvector.sqlalchemy import Vector
from sqlalchemy import Boolean, Column, Date, DateTime, ForeignKey, Integer, Table, Text
from sqlalchemy.dialects.postgresql import ARRAY, JSONB, UUID
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

from app.config import EMBEDDING_DIM


class Base(DeclarativeBase):
    pass


def utcnow() -> datetime:
    return datetime.now(UTC)


def _id() -> Mapped[uuid.UUID]:
    return mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)


def _created() -> Mapped[datetime]:
    return mapped_column(DateTime(timezone=True), default=utcnow)


class Entry(Base):
    __tablename__ = "entries"

    id: Mapped[uuid.UUID] = _id()
    kind: Mapped[str] = mapped_column(Text, default="text")
    raw_text: Mapped[str | None] = mapped_column(Text)
    file_url: Mapped[str | None] = mapped_column(Text)
    source_url: Mapped[str | None] = mapped_column(Text)
    media_type: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(Text, default="pending")
    error: Mapped[str | None] = mapped_column(Text)
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    embedding: Mapped[Any | None] = mapped_column(Vector(EMBEDDING_DIM), deferred=True)
    created_at: Mapped[datetime] = _created()
    processed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Set when filing starts: a lease, so an entry whose filing was killed is picked up again.
    processing_started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    @property
    def has_file(self) -> bool:
        return bool(self.file_url)


class Thing(Base):
    __tablename__ = "things"

    id: Mapped[uuid.UUID] = _id()
    name: Mapped[str] = mapped_column(Text)
    type: Mapped[str] = mapped_column(Text, default="other")
    summary: Mapped[str | None] = mapped_column(Text)
    aliases: Mapped[list[str]] = mapped_column(ARRAY(Text), default=list)
    name_keys: Mapped[list[str]] = mapped_column(ARRAY(Text), default=list)
    is_self: Mapped[bool] = mapped_column(Boolean, default=False)
    is_agent: Mapped[bool] = mapped_column(Boolean, default=False)
    file_entry_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("entries.id", ondelete="SET NULL")
    )
    embedding: Mapped[Any | None] = mapped_column(Vector(EMBEDDING_DIM), deferred=True)
    created_at: Mapped[datetime] = _created()
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class Link(Base):
    __tablename__ = "links"

    id: Mapped[uuid.UUID] = _id()
    source_thing_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("things.id", ondelete="CASCADE"))
    target_thing_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("things.id", ondelete="CASCADE"))
    relation: Mapped[str] = mapped_column(Text)
    note: Mapped[str | None] = mapped_column(Text)
    started_at: Mapped[date | None] = mapped_column(Date)
    ended_at: Mapped[date | None] = mapped_column(Date)
    entry_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("entries.id", ondelete="SET NULL")
    )
    ended_by_entry_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("entries.id", ondelete="SET NULL")
    )
    replaces_link_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("links.id", ondelete="SET NULL")
    )
    origin: Mapped[str] = mapped_column(Text, default="ai")
    created_at: Mapped[datetime] = _created()


class Fact(Base):
    __tablename__ = "facts"

    id: Mapped[uuid.UUID] = _id()
    thing_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("things.id", ondelete="CASCADE"))
    text: Mapped[str] = mapped_column(Text)
    started_at: Mapped[date | None] = mapped_column(Date)
    ended_at: Mapped[date | None] = mapped_column(Date)
    entry_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("entries.id", ondelete="SET NULL")
    )
    ended_by_entry_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("entries.id", ondelete="SET NULL")
    )
    origin: Mapped[str] = mapped_column(Text, default="user")
    source_url: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = _created()


class Tag(Base):
    __tablename__ = "tags"

    id: Mapped[uuid.UUID] = _id()
    name: Mapped[str] = mapped_column(Text, unique=True)
    created_at: Mapped[datetime] = _created()


class Suggestion(Base):
    __tablename__ = "suggestions"

    id: Mapped[uuid.UUID] = _id()
    kind: Mapped[str] = mapped_column(Text)
    title: Mapped[str] = mapped_column(Text)
    body: Mapped[str | None] = mapped_column(Text)
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict)
    source_entry_ids: Mapped[list[uuid.UUID]] = mapped_column(
        ARRAY(UUID(as_uuid=True)), default=list
    )
    source_thing_ids: Mapped[list[uuid.UUID]] = mapped_column(
        ARRAY(UUID(as_uuid=True)), default=list
    )
    status: Mapped[str] = mapped_column(Text, default="pending")
    dedupe_key: Mapped[str | None] = mapped_column(Text, unique=True)
    created_at: Mapped[datetime] = _created()


class WorkerRun(Base):
    """When the server last did one of its periodic jobs."""

    __tablename__ = "worker_runs"

    name: Mapped[str] = mapped_column(Text, primary_key=True)
    ran_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class AgentLog(Base):
    """Something the agent did on its own."""

    __tablename__ = "agent_log"

    id: Mapped[uuid.UUID] = _id()
    text: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = _created()


def _pk(name: str, target: str) -> Column:
    return Column(name, ForeignKey(target, ondelete="CASCADE"), primary_key=True)


thing_tags = Table(
    "thing_tags", Base.metadata, _pk("thing_id", "things.id"), _pk("tag_id", "tags.id")
)
entry_tags = Table(
    "entry_tags", Base.metadata, _pk("entry_id", "entries.id"), _pk("tag_id", "tags.id")
)
link_tags = Table(
    "link_tags", Base.metadata, _pk("link_id", "links.id"), _pk("tag_id", "tags.id")
)
entry_things = Table(
    "entry_things",
    Base.metadata,
    _pk("entry_id", "entries.id"),
    _pk("thing_id", "things.id"),
    Column("created", Boolean, nullable=False, default=False),
)


class AiUsage(Base):
    """What one AI call cost."""

    __tablename__ = "ai_usage"

    id: Mapped[uuid.UUID] = _id()
    role: Mapped[str] = mapped_column(Text)
    model: Mapped[str] = mapped_column(Text)
    input_tokens: Mapped[int] = mapped_column(default=0)
    output_tokens: Mapped[int] = mapped_column(default=0)
    cache_read: Mapped[int] = mapped_column(default=0)
    cache_write: Mapped[int] = mapped_column(default=0)
    batch: Mapped[bool] = mapped_column(default=False)
    created_at: Mapped[datetime] = _created()


class AiBatch(Base):
    """Work sent to the AI to be done later at half price."""

    __tablename__ = "ai_batches"

    id: Mapped[str] = mapped_column(Text, primary_key=True)
    kind: Mapped[str] = mapped_column(Text)
    state: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict)
    status: Mapped[str] = mapped_column(Text, default="pending")
    created_at: Mapped[datetime] = _created()
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
