import uuid
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai import Services
from app.db import get_db
from app.models import Suggestion, Thing
from app.routers.ask import ai_services, maybe_ai_services
from app.schemas import MergeIn, SuggestIn, SuggestionOut, ThingProfile
from app.services.merge import merge_things
from app.services.suggestions import (
    accept,
    run_suggestions,
    set_status,
    suggestion_out,
    suggestion_outs,
)
from app.services.things import thing_profile

router = APIRouter()

Status = Literal["pending", "accepted", "dismissed", "saved"]


async def _load(db: AsyncSession, suggestion_id: uuid.UUID) -> Suggestion:
    suggestion = await db.get(Suggestion, suggestion_id)
    if suggestion is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Suggestion not found")
    return suggestion


async def _undecided(db: AsyncSession, suggestion_id: uuid.UUID, wanted: str) -> Suggestion:
    """A suggestion that can still take this decision. Accepted or dismissed ones are settled."""
    suggestion = await _load(db, suggestion_id)
    if suggestion.status in ("accepted", "dismissed") and suggestion.status != wanted:
        raise HTTPException(status.HTTP_409_CONFLICT, f"This was already {suggestion.status}")
    return suggestion


@router.get("/suggestions", response_model=list[SuggestionOut])
async def feed(
    status: Status = "pending",
    kind: Literal["idea", "link", "duplicate", "delete"] | None = None,
    limit: int = Query(50, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
):
    """Ideas, possible connections and possible duplicates waiting for a decision."""
    stmt = select(Suggestion).where(Suggestion.status == status)
    if kind:
        stmt = stmt.where(Suggestion.kind == kind)
    rows = await db.scalars(stmt.order_by(Suggestion.created_at.desc()).limit(limit))
    return await suggestion_outs(db, list(rows.all()))


@router.post("/suggestions/run", response_model=list[SuggestionOut])
async def run(db: AsyncSession = Depends(get_db), services: Services = Depends(ai_services)):
    """Look across the map now. The server also does this by itself once a day."""
    return await suggestion_outs(db, await run_suggestions(db, services))


@router.post("/suggestions/{suggestion_id}/accept", response_model=SuggestionOut)
async def accept_suggestion(
    suggestion_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    services: Services | None = Depends(maybe_ai_services),
):
    """Make it part of the map: a line, a new idea, or two pages merged into one.

    Only a new idea needs the AI (its page is embedded); lines, merges and deletes do not.
    """
    suggestion = await _undecided(db, suggestion_id, "accepted")
    if suggestion.kind == "idea" and suggestion.status != "accepted" and services is None:
        ai_services()  # raises the usual 503
    try:
        suggestion = await accept(db, services, suggestion)
    except LookupError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    return await suggestion_out(db, suggestion)


@router.post("/suggestions/{suggestion_id}/dismiss", response_model=SuggestionOut)
async def dismiss_suggestion(suggestion_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    """Not wanted. It is remembered, so the same thing is not proposed again."""
    suggestion = await _undecided(db, suggestion_id, "dismissed")
    return await suggestion_out(db, await set_status(db, suggestion, "dismissed"))


@router.post("/suggestions/{suggestion_id}/save", response_model=SuggestionOut)
async def save_suggestion(suggestion_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    """Keep it for later without making it part of the map."""
    suggestion = await _undecided(db, suggestion_id, "saved")
    return await suggestion_out(db, await set_status(db, suggestion, "saved"))


@router.post("/things/{thing_id}/suggest", response_model=list[SuggestionOut])
async def suggest_from_thing(
    thing_id: uuid.UUID,
    body: SuggestIn,
    db: AsyncSession = Depends(get_db),
    services: Services = Depends(ai_services),
):
    """From a page: "give me ideas from this", or "who do I know relevant to this?"."""
    thing = await db.get(Thing, thing_id)
    if thing is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    made = await run_suggestions(db, services, focus=thing, mode=body.mode)
    return await suggestion_outs(db, made)


@router.post("/things/merge", response_model=ThingProfile)
async def merge(body: MergeIn, db: AsyncSession = Depends(get_db)):
    """Two pages that are the same thing become one. Nothing recorded about either is lost."""
    keep, drop = await db.get(Thing, body.keep_id), await db.get(Thing, body.drop_id)
    if keep is None or drop is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    if keep.id == drop.id:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Pick two different pages")
    try:
        kept = await merge_things(db, keep, drop)
    except LookupError as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found") from exc
    await db.commit()
    return await thing_profile(db, kept)
