"""Which model does the work: the strong one only when the note needs it."""

from app.config import get_settings


def is_light(text: str | None, things: int | None = None) -> bool:
    """A short note about a few things. Long notes, and long pages or PDFs read into text, are not."""
    s = get_settings()
    if not s.light_model or not text:
        return False
    text = text.strip()
    if len(text) > s.light_note_chars or text.count("\n") > 3:
        return False
    return things is None or things <= s.light_note_things


def pick(strong: str, text: str | None, things: int | None = None) -> str:
    return get_settings().light_model if is_light(text, things) else strong
