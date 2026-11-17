from datetime import timedelta

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_db
from app.models import AiUsage, utcnow

router = APIRouter()


@router.get("/ai/usage")
async def usage(days: int = Query(30, ge=1, le=365), db: AsyncSession = Depends(get_db)):
    """What the AI was used for lately, per step and model: calls and tokens.

    cache_read is input read back from the cache (a fraction of the price); batch calls cost half.
    """
    since = utcnow() - timedelta(days=days)
    rows = await db.execute(
        select(
            AiUsage.role,
            AiUsage.model,
            AiUsage.batch,
            func.count(),
            func.sum(AiUsage.input_tokens),
            func.sum(AiUsage.output_tokens),
            func.sum(AiUsage.cache_read),
            func.sum(AiUsage.cache_write),
        )
        .where(AiUsage.created_at >= since)
        .group_by(AiUsage.role, AiUsage.model, AiUsage.batch)
        .order_by(AiUsage.role, AiUsage.model)
    )
    return {
        "days": days,
        "steps": [
            {
                "role": role,
                "model": model,
                "batch": batch,
                "calls": calls,
                "input_tokens": int(i or 0),
                "output_tokens": int(o or 0),
                "cache_read": int(cr or 0),
                "cache_write": int(cw or 0),
            }
            for role, model, batch, calls, i, o, cr, cw in rows
        ],
    }
