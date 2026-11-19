"""The tag list, and the rules that keep it clean."""

import uuid

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Tag, utcnow
from app.text import normalize_tag, tag_key

FALLBACK_LINK_TAG = "related"


class TagBook:
    """The current tag list, plus the rule that near duplicates collapse onto the existing tag."""

    def __init__(self, session: AsyncSession, existing: list[Tag]):
        self._session = session
        self._by_name = {tag.name: tag for tag in existing}
        self._by_key: dict[str, Tag] = {}
        for tag in sorted(existing, key=lambda t: t.created_at):
            self._by_key.setdefault(tag_key(tag.name), tag)

    def names(self) -> list[str]:
        return sorted(self._by_name)

    async def resolve(self, raw_tags: list[str]) -> list[Tag]:
        out: dict[uuid.UUID, Tag] = {}
        for raw in raw_tags:
            name = normalize_tag(raw)
            if not name:
                continue
            tag = self._by_name.get(name) or self._by_key.get(tag_key(name))
            if tag is None:
                # Another request may be making the same tag right now: whoever is first wins.
                await self._session.execute(
                    insert(Tag)
                    .values(id=uuid.uuid4(), name=name, created_at=utcnow())
                    .on_conflict_do_nothing(index_elements=["name"])
                )
                tag = await self._session.scalar(select(Tag).where(Tag.name == name))
                self._by_name[name] = tag
                self._by_key[tag_key(name)] = tag
            out[tag.id] = tag
        return list(out.values())


async def link_tags_for(tags: TagBook, raw_tags: list[str], relation: str) -> list[Tag]:
    """Tags for a link. Every line carries at least one: the relation itself if none was given."""
    return (
        await tags.resolve(raw_tags)
        or await tags.resolve([relation])
        or await tags.resolve([FALLBACK_LINK_TAG])
    )


async def merge_tag(session: AsyncSession, source_name: str, into_name: str) -> str | None:
    """Fold one tag into another, or rename it if the target does not exist.

    Returns the surviving tag's name, or None if there was nothing to do.
    """
    from sqlalchemy import delete, literal

    from app.models import entry_tags, link_tags, thing_tags

    source = await session.scalar(select(Tag).where(Tag.name == normalize_tag(source_name)))
    target_name = normalize_tag(into_name)
    if source is None or not target_name or target_name == source.name:
        return None
    target = await session.scalar(select(Tag).where(Tag.name == target_name))
    if target is None:
        source.name = target_name  # a plain rename
    else:
        for table, column in ((thing_tags, "thing_id"), (link_tags, "link_id"), (entry_tags, "entry_id")):
            await session.execute(
                insert(table)
                .from_select(
                    [column, "tag_id"],
                    select(table.c[column], literal(target.id, table.c.tag_id.type)).where(
                        table.c.tag_id == source.id
                    ),
                )
                .on_conflict_do_nothing()
            )
            await session.execute(delete(table).where(table.c.tag_id == source.id))
        await session.delete(source)
    await session.flush()
    return target_name
