from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai import Services, get_services
from app.config import get_settings
from app.db import get_db
from app.routers.entries import EntryRunner, get_entry_runner
from app.models import AgentLog
from app.schemas import AgentIn, AgentLogOut, AgentOut, AskIn, AskOut, AskTurn
from app.services.agent import run_agent
from app.services.ask import answer_question
from app.services.suggestions import suggestion_outs
from app.services.tidy import run_tidy

router = APIRouter()


def ai_services() -> Services:
    """The AI services, or a clear error while the keys are missing."""
    if not get_settings().ai_configured:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "The AI keys are not set up yet")
    return get_services()


def maybe_ai_services() -> Services | None:
    """The AI services, or None while the keys are missing (for work that rarely needs them)."""
    return get_services() if get_settings().ai_configured else None


def _text_and_history(text: str, history: list[AskTurn], what: str) -> tuple[str, list[dict]]:
    """The message and the earlier turns, each with something in it besides spaces."""
    text = text.strip()
    if not text:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"Type a {what} first")
    if any(not turn.content.strip() for turn in history):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "The conversation has an empty turn")
    return text, [turn.model_dump() for turn in history]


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
    question, history = _text_and_history(body.question, body.history, "question")
    return await answer_question(db, services, question, body.web, history)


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
    message, history = _text_and_history(body.message, body.history, "message")
    result = await run_agent(db, services, message, history, body.web)
    if runner is not None:
        for entry_id in result.queued:
            background.add_task(runner, entry_id)
    return AgentOut(
        reply=result.reply,
        did=result.did,
        pending=await suggestion_outs(db, result.pending),
        sources=result.sources,
        saved_entry_ids=result.queued,
    )


@router.post("/agent/tidy", response_model=list[str])
async def tidy(db: AsyncSession = Depends(get_db), services: Services = Depends(ai_services)):
    """Have the agent look for problems now. It also does this by itself once a day.

    Returns what it did. Merging two pages is never done here: it becomes a request
    waiting for my yes.
    """
    return await run_tidy(db, services)


@router.get("/agent/log", response_model=list[AgentLogOut])
async def agent_log(limit: int = Query(50, ge=1, le=200), db: AsyncSession = Depends(get_db)):
    """What the agent has done on its own, newest first."""
    rows = await db.scalars(select(AgentLog).order_by(AgentLog.created_at.desc()).limit(limit))
    return [AgentLogOut(text=r.text, created_at=r.created_at) for r in rows.all()]
