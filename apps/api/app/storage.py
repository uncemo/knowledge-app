"""Where the original files live (photos, audio, PDFs). The extracted text goes in the database.

Two backends with the same two methods:
  SupabaseStorage  a private bucket in Supabase Storage (hosted)
  LocalStorage     a folder on disk (development and tests)
"""

from pathlib import Path
from typing import Protocol

import httpx


class Storage(Protocol):
    async def put(self, path: str, data: bytes, content_type: str) -> None: ...
    async def get(self, path: str) -> bytes: ...


class LocalStorage:
    def __init__(self, root: str | Path):
        self._root = Path(root)

    def _file(self, path: str) -> Path:
        target = (self._root / path).resolve()
        if not target.is_relative_to(self._root.resolve()):
            raise ValueError("Path escapes the storage folder")
        return target

    async def put(self, path: str, data: bytes, content_type: str) -> None:
        target = self._file(path)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)

    async def get(self, path: str) -> bytes:
        return self._file(path).read_bytes()


class SupabaseStorage:
    def __init__(self, url: str, key: str, bucket: str, client: httpx.AsyncClient | None = None):
        self._base = f"{url.rstrip('/')}/storage/v1/object/{bucket}"
        self._headers = {"Authorization": f"Bearer {key}", "apikey": key}
        self._client = client or httpx.AsyncClient(timeout=60)

    async def put(self, path: str, data: bytes, content_type: str) -> None:
        response = await self._client.post(
            f"{self._base}/{path}",
            content=data,
            headers={**self._headers, "Content-Type": content_type, "x-upsert": "true"},
        )
        response.raise_for_status()

    async def get(self, path: str) -> bytes:
        response = await self._client.get(f"{self._base}/{path}", headers=self._headers)
        response.raise_for_status()
        return response.content
