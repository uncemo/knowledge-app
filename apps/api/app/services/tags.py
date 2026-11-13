"""The tag list, and the rules that keep it clean."""

import uuid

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
                tag = Tag(id=uuid.uuid4(), name=name, created_at=utcnow())
                self._session.add(tag)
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
