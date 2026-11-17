"""What every AI call cost, written to ai_usage so savings are measured, not guessed.

Recording never gets in the way: if the write fails, the call it describes still succeeds.
"""

import logging

log = logging.getLogger(__name__)


def usage_row(role: str, model: str, usage, batch: bool = False) -> dict:
    get = lambda name: int(getattr(usage, name, 0) or 0)  # noqa: E731
    return {
        "role": role,
        "model": model,
        "input_tokens": get("input_tokens"),
        "output_tokens": get("output_tokens"),
        "cache_read": get("cache_read_input_tokens"),
        "cache_write": get("cache_creation_input_tokens"),
        "batch": batch,
    }


async def record(role: str, model: str, usage, batch: bool = False) -> None:
    if usage is None:
        return
    try:
        from app.db import SessionLocal
        from app.models import AiUsage

        async with SessionLocal() as session:
            session.add(AiUsage(**usage_row(role, model, usage, batch)))
            await session.commit()
    except Exception:  # noqa: BLE001 - a missing cost line must never fail the note
        log.warning("Could not record AI usage", exc_info=True)
