import uuid
from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_db
from app.models import Thing
from app.schemas import ThingProfile, ThingSummary
from app.services.things import list_things, thing_profile
from app.text import normalize_type

router = APIRouter()

@router.get("/things", response_model=list[ThingSummary])
async def things(
    type: str | None = Query(None, max_length=40),
    main: bool | None = Query(None, description="true: only people, companies and ideas"),
    tag: str | None = None,
    q: str | None = Query(None, max_length=200),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    db: AsyncSession = Depends(get_db),
):
    """List and search: by type (person, company, event, item, day ...), by tag, or by name."""
    return await list_things(
        db, normalize_type(type) if type else None, tag, q, limit, offset, main
    )


@router.get("/things/{thing_id}", response_model=ThingProfile)
async def profile(thing_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    """The profile of one thing: facts, lines, tags, history and the entries behind them."""
    thing = await db.get(Thing, thing_id)
    if thing is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    return await thing_profile(db, thing)
