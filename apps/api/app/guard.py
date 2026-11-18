"""Checks made before a request body is read.

FastAPI reads the body (a whole upload, a whole JSON message) before running route dependencies,
so the token check in app.auth would come too late to stop a stranger sending gigabytes. This
middleware turns away requests without a valid token first, and caps how big a body may be.
"""

import hmac
import json

import anyio
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.auth import owner_session
from app.config import get_settings

PUBLIC = {"/health"}
SMALL_BODY = 2 * 1024 * 1024  # JSON messages, questions
UPLOAD_PATHS = {"/capture/file"}


def _header(scope: Scope, name: bytes) -> str:
    for key, value in scope.get("headers") or []:
        if key == name:
            return value.decode("latin-1")
    return ""


async def _allowed(authorization: str) -> bool:
    if not authorization.lower().startswith("bearer "):
        return False
    supplied = authorization[7:].strip()
    settings = get_settings()
    if supplied and hmac.compare_digest(supplied.encode(), settings.api_token.encode()):
        return True
    # May fetch Supabase's public keys (cached for an hour): keep it off the event loop.
    return bool(supplied) and await anyio.to_thread.run_sync(owner_session, supplied, settings)


async def _reply(send: Send, status: int, detail: str, headers: list[tuple[bytes, bytes]] | None = None) -> None:
    body = json.dumps({"detail": detail}).encode()
    await send(
        {
            "type": "http.response.start",
            "status": status,
            "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode()), *(headers or [])],
        }
    )
    await send({"type": "http.response.body", "body": body})


class Guard:
    def __init__(self, app: ASGIApp):
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["path"] in PUBLIC or scope["method"] == "OPTIONS":
            await self.app(scope, receive, send)
            return
        if not await _allowed(_header(scope, b"authorization")):
            await _reply(send, 401, "Not authenticated", [(b"www-authenticate", b"Bearer")])
            return

        limit = (get_settings().max_upload_mb + 1) * 1024 * 1024 if scope["path"] in UPLOAD_PATHS else SMALL_BODY
        declared = _header(scope, b"content-length")
        if declared.isdigit() and int(declared) > limit:
            await _reply(send, 413, "That is too big to send.")
            return

        received = 0
        refused = False

        async def capped() -> Message:
            # No Content-Length (a streamed body): count as it arrives. Past the cap, answer 413
            # ourselves and tell the app the client went away, so it stops reading.
            nonlocal received, refused
            if refused:
                return {"type": "http.disconnect"}
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > limit:
                    refused = True
                    await _reply(send, 413, "That is too big to send.")
                    return {"type": "http.disconnect"}
            return message

        async def guarded_send(message: Message) -> None:
            if not refused:
                await send(message)

        await self.app(scope, capped, guarded_send)
