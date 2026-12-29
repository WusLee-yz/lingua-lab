"""Public endpoints: /api/config, /api/profiles, and Range-capable /api/media/{media_id}."""
from __future__ import annotations

import mimetypes
import re
import sqlite3
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import StreamingResponse

from ..auth import current_user, database, needs_setup, read_headers
from ..db import settings
from ..profiles import load_profiles

router = APIRouter(prefix="/api")

_RANGE_RE = re.compile(r"^bytes=(\d*)-(\d*)$")

_MIME_OVERRIDES: dict[str, str] = {
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
    ".mp4": "audio/mp4",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".opus": "audio/opus",
    ".webm": "audio/webm",
    ".flac": "audio/flac",
}


@router.get("/health")
def health(request: Request, response: Response, db=Depends(database)):
    try:
        with db.connect() as con:
            db_status = "ok" if con.execute("SELECT 1").fetchone()[0] == 1 else "error"
    except (sqlite3.Error, OSError):
        db_status = "error"
    worker_status = "disabled"
    if request.app.state.worker_enabled:
        worker = request.app.state.worker
        worker_status = "ok" if worker is not None and worker.is_alive() else "stopped"
    ok = db_status == "ok" and worker_status != "stopped"
    if not ok:
        response.status_code = 503
    return {"ok": ok, "db": db_status, "worker": worker_status}


@router.get("/config")
def get_config(db=Depends(database)):
    profiles = [p.model_dump() for p in load_profiles(db).values()]
    with db.connect() as con:
        cfg = settings(con)
        setup_needed = needs_setup(con)
    return {
        "mode": "selfhost",
        "instanceId": cfg["instanceId"],
        "siteTitle": cfg["siteTitle"],
        "siteSubtitle": cfg["siteSubtitle"],
        "defaultTargetLang": cfg["defaultTargetLang"],
        "defaultNativeLang": cfg["defaultNativeLang"],
        "defaultLevel": cfg["defaultLevel"],
        "publicRead": cfg["publicRead"],
        "needsSetup": setup_needed,
        "setupRequiresToken": setup_needed,
        "allowRegistration": cfg["allowRegistration"],
        "hasLlmConfigured": cfg["hasLlmConfigured"],
        "hasAsrConfigured": cfg["hasAsrConfigured"],
        "profiles": profiles,
    }


@router.get("/profiles")
def get_profiles(db=Depends(database)):
    return {"profiles": [p.model_dump() for p in load_profiles(db).values()]}


def _guess_content_type(path: Path) -> str:
    ext = path.suffix.lower()
    if ext in _MIME_OVERRIDES:
        return _MIME_OVERRIDES[ext]
    guessed, _ = mimetypes.guess_type(path.name)
    return guessed or "application/octet-stream"


def _parse_range_header(header: str, file_size: int) -> tuple[int, int]:
    match = _RANGE_RE.fullmatch(header.strip())
    if not match:
        raise ValueError("malformed range")
    start_s, end_s = match.group(1), match.group(2)
    if not start_s and not end_s:
        raise ValueError("empty range")
    if file_size <= 0:
        raise ValueError("empty file")
    if not start_s:
        suffix = int(end_s)
        if suffix <= 0:
            raise ValueError("zero suffix")
        start = max(0, file_size - suffix)
        end = file_size - 1
    else:
        start = int(start_s)
        end = int(end_s) if end_s else file_size - 1
        if start >= file_size:
            raise ValueError("range start past EOF")
        end = min(end, file_size - 1)
        if end < start:
            raise ValueError("range end before start")
    return start, end


def _stream_file_range(path: Path, start: int, end: int, chunk_size: int = 65536):
    remaining = end - start + 1
    with path.open("rb") as fh:
        fh.seek(start)
        while remaining > 0:
            chunk = fh.read(min(chunk_size, remaining))
            if not chunk:
                break
            remaining -= len(chunk)
            yield chunk


@router.head("/media/{media_id}")
@router.get("/media/{media_id}")
def get_media(media_id: str, request: Request, db=Depends(database), user=Depends(current_user)):
    with db.connect() as con:
        headers = read_headers(con, user)
    path = db.resolve_media_path(media_id)
    if path is None:
        raise HTTPException(404, "media_not_found", headers=headers)
    headers["Accept-Ranges"] = "bytes"
    file_size = path.stat().st_size
    content_type = _guess_content_type(path)
    if request.method == "HEAD":
        return Response(media_type=content_type, headers={**headers, "Content-Length": str(file_size)})
    range_header = request.headers.get("range")

    if not range_header:
        return StreamingResponse(
            _stream_file_range(path, 0, file_size - 1) if file_size > 0 else iter(()),
            status_code=200,
            media_type=content_type,
            headers={**headers, "Content-Length": str(file_size)},
        )

    try:
        start, end = _parse_range_header(range_header, file_size)
    except ValueError:
        return Response(
            status_code=416,
            headers={**headers, "Content-Range": f"bytes */{file_size}"},
        )

    length = end - start + 1
    return StreamingResponse(
        _stream_file_range(path, start, end),
        status_code=206,
        media_type=content_type,
        headers={
            **headers,
            "Content-Range": f"bytes {start}-{end}/{file_size}",
            "Content-Length": str(length),
        },
    )
