from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai import Services, get_services
from app.config import get_settings
from app.db import get_db
from app.routers.entries import EntryRunner, get_entry_runner
from app.schemas import AgentIn, AgentOut, AskIn, AskOut
from app.services.agent import run_agent
from app.services.ask import answer_question
from app.services.suggestions import suggestion_out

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


@router.post("/agent", response_model=AgentOut)
async def agent(
    body: AgentIn,
    background: BackgroundTasks,
    db: AsyncSession = Depends(get_db),
    services: Services = Depends(ai_services),
    runner: EntryRunner | None = Depends(get_entry_runner),
):
    """The one box. Type a note, a question or an instruction; the agent works out which.

    Notes are saved at once and filed in the background. Corrections are made straight
    away. Deleting an object or merging two is only done after I say yes: those come back
    under `pending`, and a later message ("yes") or POST /suggestions/{id}/accept confirms.
    """
    history = [turn.model_dump() for turn in body.history]
    result = await run_agent(db, services, body.message.strip(), history, body.web)
    if runner is not None:
        for entry_id in result.queued:
            background.add_task(runner, entry_id)
    return AgentOut(
        reply=result.reply,
        did=result.did,
        pending=[await suggestion_out(db, s) for s in result.pending],
        sources=result.sources,
        saved_entry_ids=result.queued,
    )
