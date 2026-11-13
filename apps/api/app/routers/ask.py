from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai import Services, get_services
from app.config import get_settings
from app.db import get_db
from app.schemas import AskIn, AskOut
from app.services.ask import answer_question

router = APIRouter()


def ai_services() -> Services:
    """The AI services, or a clear error while the keys are missing."""
    if not get_settings().ai_configured:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "The AI keys are not set up yet")
    return get_services()


@router.post("/ask", response_model=AskOut)
async def ask(
    body: AskIn,
    db: AsyncSession = Depends(get_db),
    services: Services = Depends(ai_services),
):
    """A question answered from my own notes, with the notes it came from.

    With web=true it may search the web when my notes are not enough; what comes from
    the web is kept apart in the answer and listed under web_sources.
    """
    history = [turn.model_dump() for turn in body.history]
    return await answer_question(db, services, body.question.strip(), body.web, history)
