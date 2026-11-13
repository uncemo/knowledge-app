"""Finding the existing things an entry might be talking about.

Three signals, most trusted first:
  1. a name or alias appears word for word in the entry          (exact)
  2. a word of a name or alias appears in the entry              (token: "Selin Y." finds "Selin")
  3. spelling similarity or meaning similarity to the entry      (typos, descriptions)
Recall matters more than precision here: the model makes the final call, and it can only
reuse a page it has been shown.
"""

import uuid

from pgvector.sqlalchemy import Vector
from sqlalchemy import Text, bindparam, select, text
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import EMBEDDING_DIM
from app.models import Thing
from app.text import content_tokens, ngrams, normalize

_CANDIDATES = text(
    """
    SELECT id FROM (
        SELECT t.id,
               t.created_at,
               (t.name_keys && :ngrams) AS exact,
               EXISTS (
                   SELECT 1
                   FROM unnest(t.name_keys) AS k, unnest(string_to_array(k, ' ')) AS tok
                   WHERE tok = ANY(:tokens)
               ) AS token_hit,
               COALESCE((SELECT max(word_similarity(k, :norm)) FROM unnest(t.name_keys) AS k), 0)
                   AS spelling,
               COALESCE(1 - (t.embedding <=> :qvec), 0) AS meaning
        FROM things t
    ) scored
    ORDER BY exact DESC, token_hit DESC, GREATEST(spelling, meaning) DESC, created_at
    LIMIT :limit
    """
).bindparams(
    bindparam("ngrams", type_=ARRAY(Text)),
    bindparam("tokens", type_=ARRAY(Text)),
    bindparam("qvec", type_=Vector(EMBEDDING_DIM)),
)


async def find_candidates(
    session: AsyncSession, entry_text: str, query_embedding: list[float], limit: int
) -> list[Thing]:
    rows = await session.execute(
        _CANDIDATES,
        {
            "ngrams": ngrams(entry_text),
            "tokens": content_tokens(entry_text),
            "norm": normalize(entry_text),
            "qvec": query_embedding,
            "limit": limit,
        },
    )
    ids: list[uuid.UUID] = [r[0] for r in rows]
    if not ids:
        return []
    things = (await session.scalars(select(Thing).where(Thing.id.in_(ids)))).all()
    by_id = {t.id: t for t in things}
    return [by_id[i] for i in ids]


async def find_by_exact_name(session: AsyncSession, name: str) -> list[Thing]:
    """Things whose name or an alias equals this name after normalisation."""
    key = normalize(name)
    if not key:
        return []
    stmt = select(Thing).where(Thing.name_keys.contains([key])).order_by(Thing.created_at)
    return list((await session.scalars(stmt)).all())
