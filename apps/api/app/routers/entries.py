import uuid
from collections.abc import Awaitable, Callable
from pathlib import PurePosixPath

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    File,
    HTTPException,
    Query,
    Response,
    UploadFile,
    status,
)
from sqlalchemy import or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai import get_converter, get_services, get_storage
from app.ai.convert import IMAGE_TYPES, Converter, check_url
from app.config import get_settings
from app.db import SessionLocal, get_db
from app.models import Entry
from app.schemas import CaptureIn, EntryDetail, EntryOut
from app.services.entries import entry_detail, entry_details
from app.services.pipeline import process_entry
from app.storage import Storage

router = APIRouter()

EntryRunner = Callable[[uuid.UUID], Awaitable[None]]


def get_entry_runner() -> EntryRunner | None:
    """Files an entry in the background, on its own database session.

    None while the AI keys are missing: the entry then waits, and the server files it
    by itself once the keys are there.
    """
    if not get_settings().ai_configured:
        return None

    async def run(entry_id: uuid.UUID) -> None:
        async with SessionLocal() as session:
            await process_entry(session, entry_id, get_services())

    return run


async def _accept(
    db: AsyncSession, entry: Entry, background: BackgroundTasks, run: EntryRunner | None
) -> Entry:
    db.add(entry)
    await db.commit()
    if run is not None:
        background.add_task(run, entry.id)
    return entry


@router.post("/capture", response_model=EntryOut, status_code=status.HTTP_202_ACCEPTED)
async def capture(
    body: CaptureIn,
    background: BackgroundTasks,
    db: AsyncSession = Depends(get_db),
    run: EntryRunner | None = Depends(get_entry_runner),
):
    """Save some text or a link and return at once. The AI files it in the background."""
    text = (body.text or "").strip()
    url = (body.url or "").strip()
    if bool(text) == bool(url):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "Send either some text or a link"
        )
    if url:
        try:
            entry = Entry(kind="link", source_url=check_url(url))
        except ValueError as exc:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(exc)) from exc
    else:
        entry = Entry(kind="text", raw_text=text)
    return await _accept(db, entry, background, run)


def _kind_of(media_type: str) -> str | None:
    if media_type in IMAGE_TYPES:
        return "photo"
    if media_type == "application/pdf":
        return "pdf"
    if media_type.startswith("audio/"):
        return "voice"
    return None


@router.post("/capture/file", response_model=EntryOut, status_code=status.HTTP_202_ACCEPTED)
async def capture_file(
    background: BackgroundTasks,
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
    run: EntryRunner | None = Depends(get_entry_runner),
    storage: Storage | None = Depends(get_storage),
    converter: Converter = Depends(get_converter),
):
    """Save a photo, screenshot, PDF or voice note. The original is kept; the AI reads it."""
    media_type = (file.content_type or "").split(";")[0].strip().lower()
    kind = _kind_of(media_type)
    if kind is None:
        raise HTTPException(
            status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            "Send a JPEG, PNG, GIF or WebP image, a PDF, or an audio recording",
        )
    if kind == "voice" and not converter.can_transcribe:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Voice notes are not set up yet")
    if storage is None:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "File storage is not set up yet")

    limit = get_settings().max_upload_mb * 1024 * 1024
    data = await file.read(limit + 1)
    if len(data) > limit:
        raise HTTPException(
            status.HTTP_413_CONTENT_TOO_LARGE,
            f"Files can be up to {get_settings().max_upload_mb} MB",
        )
    if not data:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "The file is empty")

    entry_id = uuid.uuid4()
    suffix = PurePosixPath(file.filename or "").suffix.lower()[:10]
    path = f"{entry_id}/original{suffix if suffix.replace('.', '').isalnum() else ''}"
    await storage.put(path, data, media_type)
    entry = Entry(id=entry_id, kind=kind, file_url=path, media_type=media_type)
    return await _accept(db, entry, background, run)


@router.get("/entries", response_model=list[EntryDetail])
async def feed(
    limit: int = Query(30, ge=1, le=100),
    offset: int = Query(0, ge=0),
    db: AsyncSession = Depends(get_db),
):
    entries = await db.scalars(
        select(Entry).order_by(Entry.created_at.desc()).limit(limit).offset(offset)
    )
    return await entry_details(db, list(entries.all()))


@router.post("/entries/retry")
async def retry_failed(db: AsyncSession = Depends(get_db)) -> dict[str, int]:
    """Give entries that ran out of tries another go. The server picks them up within minutes."""
    out_of_tries = (Entry.status == "pending") & (Entry.attempts >= get_settings().max_attempts)
    result = await db.execute(
        update(Entry)
        .where(or_(Entry.status == "failed", out_of_tries))
        .values(status="pending", attempts=0, error=None)
    )
    await db.commit()
    return {"requeued": result.rowcount}


@router.get("/entries/{entry_id}/file")
async def entry_file(
    entry_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    storage: Storage | None = Depends(get_storage),
):
    """The original photo, PDF or recording, exactly as it was sent."""
    entry = await db.get(Entry, entry_id)
    if entry is None or not entry.file_url:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "This entry has no file")
    if storage is None:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "File storage is not set up yet")
    data = await storage.get(entry.file_url)
    return Response(
        content=data,
        media_type=entry.media_type or "application/octet-stream",
        headers={"Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff"},
    )


@router.get("/entries/{entry_id}", response_model=EntryDetail)
async def get_entry(entry_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    entry = await db.get(Entry, entry_id)
    if entry is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Entry not found")
    return await entry_detail(db, entry)
