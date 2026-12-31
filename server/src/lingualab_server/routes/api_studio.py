"""Owner-only Studio endpoints: imports, jobs, lessons, examples, sources, settings, cookies, profiles."""
from __future__ import annotations

import asyncio
import json
import os
import re
import secrets
import sqlite3
from typing import Any, Literal
from urllib.parse import urlparse

from fastapi import APIRouter, Body, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator

from ..asr import AcquisitionError, parse_srt_vtt
from ..auth import database, owner
from ..config import mask_secret
from ..db import (
    DEFAULT_LLM_BASE_URLS, PROVIDERS, atomic_write, default_publication_identity, is_default_site_title,
    normalize_origin, now, settings, track_pending_media, update_settings,
)
from ..examples import clear_examples, seed_examples
from ..importers import (
    AudioTooLarge,
    extract_youtube_id,
    inspect_youtube_video,
    normalize_youtube_channel_url,
    resolve_audio_format,
    save_uploaded_audio,
    validate_external_url,
    validate_youtube_url,
)
from ..processor import delete_lesson
from ..profiles import (
    CODE,
    DEFAULTS,
    LanguageProfile,
    StrictModel,
    Text,
    delete_profile,
    load_profiles,
    save_profile,
)
from ..worker import enqueue_job, get_job, list_jobs

router = APIRouter(prefix="/api/studio", dependencies=[Depends(owner)])


def _wake_worker(request: Request) -> None:
    worker = getattr(request.app.state, "worker", None)
    if worker is not None:
        worker.notify()


def _require_profile(db, lang: str) -> LanguageProfile:
    profiles = load_profiles(db)
    if lang not in profiles:
        raise HTTPException(400, f"unknown_profile: {lang}")
    return profiles[lang]


# ---------------------------------------------------------------------------
# Request Schemas
# ---------------------------------------------------------------------------


StrictRequest = StrictModel
NonEmptyText = Text


class InspectYouTubeRequest(StrictRequest):
    url: NonEmptyText
    targetLang: NonEmptyText


class ImportYoutubeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    url: Text
    targetLang: Text
    nativeLang: Text
    level: str | None = None
    includeReading: bool = False
    includeListening: bool = True
    forceAsr: bool = False
    manualSubtitle: str | None = None


class ImportWebRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    url: Text
    targetLang: Text
    nativeLang: Text
    level: str | None = None
    title: str | None = None
    sourceName: str | None = None


class ImportTextRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: Text
    title: str | None = None
    sourceName: str | None = None
    sourceUrl: str | None = None
    targetLang: Text
    nativeLang: Text
    level: str | None = None
    topic: str | None = None
    kind: Literal["short", "article"] | None = None


class ImportPodcastRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    feedUrl: Text
    episodeGuid: str | None = None
    episodeUrl: str | None = None
    targetLang: Text
    nativeLang: Text
    level: str | None = None


class SeedExamplesRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    languages: list[str] | None = None


class SourceCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["youtube_channel", "rss_reading", "podcast_rss"]
    name: Text
    url: Text
    targetLang: Text
    nativeLang: Text
    level: str | None = None
    maxDurationSec: int | None = Field(default=None, gt=0, le=86400)
    checkIntervalHours: float = Field(default=6.0, gt=0, le=720.0)
    enabled: bool = True


class SourcePatchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Text | None = None
    url: Text | None = None
    targetLang: Text | None = None
    nativeLang: Text | None = None
    level: str | None = None
    maxDurationSec: int | None = Field(default=None, gt=0, le=86400)
    checkIntervalHours: float | None = Field(default=None, gt=0, le=720.0)
    enabled: bool | None = None

    @field_validator("name", "url", "targetLang", "nativeLang", "checkIntervalHours", "enabled")
    @classmethod
    def reject_null(cls, value):
        if value is None:
            raise ValueError("Field cannot be null")
        return value


class StudioSettingsUpdate(BaseModel):
    model_config = ConfigDict(extra="ignore")

    expectedVersion: int | None = None
    siteTitle: Text | None = None
    siteSubtitle: str | None = None
    defaultTargetLang: Text | None = None
    defaultNativeLang: Text | None = None
    defaultLevel: Text | None = None
    publicRead: bool | None = None
    allowRegistration: bool | None = None
    llmProvider: Literal["openai", "anthropic", "gemini", "codex", "claude"] | None = None
    llmBaseUrl: Text | None = None
    llmModel: str | None = None
    llmApiKey: str | None = None
    clearLlmApiKey: bool = False
    asrProvider: Literal["none", "openai_whisper", "faster_whisper"] | None = None
    asrBaseUrl: Text | None = None
    asrModel: str | None = None
    asrApiKey: str | None = None
    clearAsrApiKey: bool = False
    ytdlpProxy: str | None = None


class CookiesUploadRequest(StrictModel):
    content: Text = Field(max_length=262144)

    @field_validator("content")
    @classmethod
    def youtube_only(cls, content: str) -> str:
        lines = content.splitlines()
        if not lines or lines[0] not in {"# Netscape HTTP Cookie File", "# HTTP Cookie File"}:
            raise ValueError("invalid_cookie_file")
        rows = []
        for line in lines[1:]:
            if not line.strip() or (line.startswith("#") and not line.startswith("#HttpOnly_")):
                continue
            parts = line.removeprefix("#HttpOnly_").split("\t")
            if (len(parts) != 7 or parts[1] not in {"TRUE", "FALSE"} or not parts[2].startswith("/")
                    or parts[3] not in {"TRUE", "FALSE"} or not re.fullmatch(r"[0-9]*", parts[4])
                    or not parts[5] or "\x00" in line):
                raise ValueError("invalid_cookie_file")
            if not re.fullmatch(r"\.?([a-z0-9-]+\.)*youtube\.com", parts[0].lower()):
                raise ValueError("unrelated_cookie_domain")
            rows.append(line)
        if not rows:
            raise ValueError("empty_cookie_file")
        return "\n".join(["# Netscape HTTP Cookie File", *rows, ""])


# ---------------------------------------------------------------------------
# Import Routes
# ---------------------------------------------------------------------------


@router.post("/import/youtube/inspect")
async def studio_inspect_youtube(data: InspectYouTubeRequest, db=Depends(database)):
    def prepare():
        profile = _require_profile(db, data.targetLang)
        extract_youtube_id(data.url)
        with db.connect() as con:
            return profile, settings(con)

    try:
        profile, cfg = await asyncio.to_thread(prepare)
        result = await asyncio.to_thread(inspect_youtube_video, data.url, profile, db, cfg)
    except ValueError as exc:
        raise HTTPException(400, "Invalid YouTube URL or video ID") from exc
    except AcquisitionError as exc:
        raise HTTPException(502, "Could not retrieve YouTube video metadata") from exc
    return {"inspection": result}


@router.post("/import/youtube", status_code=202)
def studio_import_youtube(data: ImportYoutubeRequest, request: Request, db=Depends(database)):
    _require_profile(db, data.targetLang)
    if not data.includeReading and not data.includeListening:
        raise HTTPException(400, "select_at_least_one_mode")
    try:
        extract_youtube_id(data.url)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    if data.manualSubtitle and data.manualSubtitle.strip():
        try:
            parse_srt_vtt(data.manualSubtitle)
        except ValueError as exc:
            raise HTTPException(400, f"invalid_subtitle: {exc}") from exc

    with db.connect(write=True) as con:
        job = enqueue_job(
            con,
            kind="import_youtube",
            target_lang=data.targetLang,
            native_lang=data.nativeLang,
            payload=data.model_dump(),
        )
    _wake_worker(request)
    return {"job": job}


@router.post("/import/web", status_code=202)
def studio_import_web(data: ImportWebRequest, request: Request, db=Depends(database)):
    _require_profile(db, data.targetLang)
    try:
        validate_external_url(data.url)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc

    with db.connect(write=True) as con:
        job = enqueue_job(
            con,
            kind="import_web",
            target_lang=data.targetLang,
            native_lang=data.nativeLang,
            payload=data.model_dump(),
        )
    _wake_worker(request)
    return {"job": job}


@router.post("/import/text", status_code=202)
def studio_import_text(data: ImportTextRequest, request: Request, db=Depends(database)):
    _require_profile(db, data.targetLang)
    if data.sourceUrl:
        parsed = urlparse(data.sourceUrl.strip())
        if parsed.scheme not in ("http", "https") or not parsed.hostname:
            raise HTTPException(400, "invalid_source_url")

    payload = data.model_dump()
    if not (payload.get("title") or "").strip():
        first_line = next((ln.strip().lstrip("# ").strip() for ln in data.text.splitlines() if ln.strip()), "")
        payload["title"] = (first_line[:80] or "Untitled Text").strip()

    with db.connect(write=True) as con:
        job = enqueue_job(
            con,
            kind="import_text",
            target_lang=data.targetLang,
            native_lang=data.nativeLang,
            payload=payload,
        )
    _wake_worker(request)
    return {"job": job}


@router.post("/import/audio", status_code=202)
async def studio_import_audio(
    request: Request,
    file: UploadFile = File(...),
    title: str = Form(...),
    sourceName: str | None = Form(None),
    targetLang: str = Form(...),
    nativeLang: str = Form(...),
    level: str | None = Form(None),
    subtitle: str | None = Form(None),
    db=Depends(database),
):
    _require_profile(db, targetLang)
    if not title.strip():
        raise HTTPException(400, "blank_title")
    try:
        resolve_audio_format(file.filename, file.content_type)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    if subtitle and subtitle.strip():
        try:
            parse_srt_vtt(subtitle)
        except ValueError as exc:
            raise HTTPException(400, f"invalid_subtitle: {exc}") from exc

    try:
        # The bounded file copy and ffprobe both run outside the event loop.
        media_id, path, mime_type, duration_sec = await asyncio.to_thread(
            save_uploaded_audio, db, file.filename, file.content_type, file.file
        )
    except AudioTooLarge as exc:
        raise HTTPException(413, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc

    payload = {
        "mediaId": media_id,
        "mimeType": mime_type,
        "durationSec": duration_sec,
        "title": title.strip(),
        "sourceName": sourceName.strip() if sourceName and sourceName.strip() else None,
        "level": level.strip() if level and level.strip() else None,
        "subtitle": subtitle if subtitle and subtitle.strip() else None,
    }
    try:
        with db.connect(write=True) as con:
            job = enqueue_job(
                con,
                kind="import_audio",
                target_lang=targetLang,
                native_lang=nativeLang,
                payload=payload,
            )
            track_pending_media(con, media_id, job["id"])
    except Exception:
        path.unlink(missing_ok=True)
        raise
    _wake_worker(request)
    return {"job": job}


@router.post("/import/podcast", status_code=202)
def studio_import_podcast(data: ImportPodcastRequest, request: Request, db=Depends(database)):
    _require_profile(db, data.targetLang)
    # episodeUrl is only a selector and can be a GUID with no live DNS entry.
    # The selected enclosure is validated independently at download time.
    try:
        validate_external_url(data.feedUrl)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc

    with db.connect(write=True) as con:
        job = enqueue_job(
            con,
            kind="import_podcast",
            target_lang=data.targetLang,
            native_lang=data.nativeLang,
            payload=data.model_dump(),
        )
    _wake_worker(request)
    return {"job": job}


# ---------------------------------------------------------------------------
# Jobs & Lessons
# ---------------------------------------------------------------------------


@router.get("/jobs")
def studio_list_jobs(db=Depends(database)):
    with db.connect() as con:
        return {"jobs": list_jobs(con)}


@router.get("/jobs/{job_id}")
def studio_get_job(job_id: str, db=Depends(database)):
    with db.connect() as con:
        job = get_job(con, job_id)
    if not job:
        raise HTTPException(404, "unknown_job")
    return {"job": job}


@router.post("/jobs/{job_id}/retry", status_code=202)
def studio_retry_job(job_id: str, request: Request, db=Depends(database)):
    with db.connect(write=True) as con:
        job = con.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()
        if not job:
            raise HTTPException(404, "unknown_job")
        if job["status"] != "failed":
            raise HTTPException(409, "job_not_retryable")
        try:
            payload = json.loads(job["payload"])
        except (ValueError, TypeError, RecursionError) as exc:
            raise HTTPException(409, "job_not_retryable") from exc
        if not isinstance(payload, dict):
            raise HTTPException(409, "job_not_retryable")

        kind = job["kind"]
        if kind == "source_run":
            new_job = _enqueue_source_run(con, job["source_id"])
        elif kind in {"import_youtube", "import_web", "import_text", "import_podcast", "import_audio"}:
            _require_profile(db, job["targetLang"])
            if kind == "import_audio":
                media_id = payload.get("mediaId")
                if db.resolve_media_path(media_id) is None:
                    raise HTTPException(409, "audio_file_expired")
            new_job = enqueue_job(
                con,
                kind=kind,
                target_lang=job["targetLang"],
                native_lang=job["nativeLang"],
                payload=payload,
            )
            if kind == "import_audio":
                # Cleanup may not yet have run. Only transfer this failed job's upload.
                con.execute("DELETE FROM pending_media WHERE media_id=? AND job_id=?", (media_id, job_id))
                try:
                    track_pending_media(con, media_id, new_job["id"])
                except sqlite3.IntegrityError as exc:
                    # Another retry already owns the upload. Roll back the new job.
                    raise HTTPException(409, "job_not_retryable") from exc
        else:
            raise HTTPException(409, "job_not_retryable")
    _wake_worker(request)
    return {"job": new_job}


@router.delete("/lessons/{lesson_id}")
def studio_delete_lesson(lesson_id: str, db=Depends(database)):
    if not delete_lesson(db, lesson_id):
        raise HTTPException(404, "unknown_lesson")
    return {"ok": True}


# ---------------------------------------------------------------------------
# Starter Examples
# ---------------------------------------------------------------------------


@router.post("/examples/seed")
def studio_seed_examples(
    data: SeedExamplesRequest = Body(default_factory=SeedExamplesRequest),
    db=Depends(database),
):
    seeded = seed_examples(db, languages=data.languages)
    return {"ok": True, "seeded": seeded}


@router.post("/examples/clear")
def studio_clear_examples(db=Depends(database)):
    clear_examples(db)
    return {"ok": True}


# ---------------------------------------------------------------------------
# Subscriptions / Sources
# ---------------------------------------------------------------------------


def _row_to_source(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    d = dict(row)
    return {
        "id": d["id"],
        "kind": d["kind"],
        "name": d["name"],
        "url": d["url"],
        "targetLang": d["targetLang"],
        "nativeLang": d["nativeLang"],
        "level": d["level"],
        "maxDurationSec": d["maxDurationSec"],
        "checkIntervalHours": d["checkIntervalHours"],
        "enabled": bool(d["enabled"]),
        "lastCheckedAt": d["lastCheckedAt"],
        "lastError": d["lastError"],
        "createdAt": d["createdAt"],
    }


def _validate_source_url(kind: str, url: str) -> str:
    cleaned = url.strip()
    try:
        if kind == "youtube_channel":
            try:
                normalized = normalize_youtube_channel_url(cleaned)
            except ValueError:
                raise HTTPException(400, "invalid_youtube_source") from None
            if re.fullmatch(r"UC[A-Za-z0-9_-]{20,}", normalized):
                return normalized
            validate_youtube_url(normalized)
            validate_external_url(normalized)
            return normalized
        validate_external_url(cleaned)
        return cleaned
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


def _ensure_unique_channel(con, url: str, target: str, *, exclude_id: str = "") -> None:
    # Run within the same write transaction as the insert/update. Preserve old subscriptions.
    def key(value: str) -> str:
        normalized = normalize_youtube_channel_url(value)
        return normalized.casefold() if "/@" in normalized else normalized

    try:
        requested = key(url)
    except ValueError:
        raise HTTPException(400, "invalid_youtube_source") from None
    existing = con.execute(
        "SELECT url FROM sources WHERE kind='youtube_channel' AND targetLang=? AND id<>?",
        (target, exclude_id),
    )
    for row in existing:
        try:
            if key(row["url"]) == requested:
                raise HTTPException(409, "duplicate_youtube_source")
        except ValueError:
            continue  # Legacy non-channel URLs should not block valid subscriptions.


@router.get("/sources")
def studio_list_sources(db=Depends(database)):
    with db.connect() as con:
        rows = con.execute("SELECT * FROM sources ORDER BY createdAt DESC, rowid DESC").fetchall()
    return {"sources": [_row_to_source(r) for r in rows]}


@router.post("/sources", status_code=201)
def studio_create_source(data: SourceCreateRequest, db=Depends(database)):
    _require_profile(db, data.targetLang)
    normalized_url = _validate_source_url(data.kind, data.url)
    source_id = f"src_{secrets.token_hex(8)}"
    with db.connect(write=True) as con:
        if data.kind == "youtube_channel":
            _ensure_unique_channel(con, normalized_url, data.targetLang)
        row = con.execute(
            "INSERT INTO sources(id, kind, name, url, targetLang, nativeLang, level, "
            "maxDurationSec, checkIntervalHours, enabled, lastCheckedAt, lastError, createdAt) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?) RETURNING *",
            (
                source_id,
                data.kind,
                data.name.strip(),
                normalized_url,
                data.targetLang,
                data.nativeLang,
                data.level,
                data.maxDurationSec,
                data.checkIntervalHours,
                1 if data.enabled else 0,
                now(),
            ),
        ).fetchone()
    return {"source": _row_to_source(row)}


@router.patch("/sources/{source_id}")
def studio_patch_source(source_id: str, data: SourcePatchRequest, db=Depends(database)):
    updates = data.model_dump(exclude_unset=True)
    if "targetLang" in updates:
        _require_profile(db, updates["targetLang"])
    with db.connect(write=True) as con:
        existing = con.execute("SELECT * FROM sources WHERE id=?", (source_id,)).fetchone()
        if not existing:
            raise HTTPException(404, "unknown_source")
        if "url" in updates:
            updates["url"] = _validate_source_url(existing["kind"], updates["url"])
        if existing["kind"] == "youtube_channel" and ("url" in updates or "targetLang" in updates):
            _ensure_unique_channel(
                con, updates.get("url", existing["url"]), updates.get("targetLang", existing["targetLang"]),
                exclude_id=source_id,
            )
        if updates:
            cols = []
            params = []
            for key, val in updates.items():
                if key == "enabled":
                    val = 1 if val else 0
                elif isinstance(val, str):
                    val = val.strip()
                cols.append(f"{key}=?")
                params.append(val)
            params.append(source_id)
            row = con.execute(
                f"UPDATE sources SET {', '.join(cols)} WHERE id=? RETURNING *", params
            ).fetchone()
        else:
            row = existing
    return {"source": _row_to_source(row)}


@router.delete("/sources/{source_id}")
def studio_delete_source(source_id: str, db=Depends(database)):
    with db.connect(write=True) as con:
        deleted = con.execute("DELETE FROM sources WHERE id=?", (source_id,)).rowcount
    if not deleted:
        raise HTTPException(404, "unknown_source")
    return {"ok": True}


def _enqueue_source_run(con, source_id: str) -> dict[str, Any]:
    src = con.execute("SELECT * FROM sources WHERE id=?", (source_id,)).fetchone()
    if not src:
        raise HTTPException(404, "unknown_source")
    try:
        return enqueue_job(
            con,
            kind="source_run",
            target_lang=src["targetLang"],
            native_lang=src["nativeLang"],
            payload={"sourceId": source_id},
            source_id=source_id,
            progress_message="Queued subscription check",
        )
    except sqlite3.IntegrityError as exc:
        raise HTTPException(409, "source_already_running") from exc


@router.post("/sources/{source_id}/run", status_code=202)
def studio_run_source(source_id: str, request: Request, db=Depends(database)):
    with db.connect(write=True) as con:
        job = _enqueue_source_run(con, source_id)
    _wake_worker(request)
    return {"job": job}


# ---------------------------------------------------------------------------
# Settings & Cookies
# ---------------------------------------------------------------------------


def _format_studio_settings(db, cfg: dict[str, Any]) -> dict[str, Any]:
    llm_key = cfg.get("llmApiKey") or ""
    asr_key = cfg.get("asrApiKey") or ""
    return {
        "settingsVersion": cfg["settingsVersion"],
        "siteTitle": cfg["siteTitle"],
        "siteSubtitle": cfg["siteSubtitle"],
        "defaultTargetLang": cfg["defaultTargetLang"],
        "defaultNativeLang": cfg["defaultNativeLang"],
        "defaultLevel": cfg["defaultLevel"],
        "publicRead": bool(cfg["publicRead"]),
        "allowRegistration": bool(cfg["allowRegistration"]),
        "llmProvider": cfg["llmProvider"],
        "llmBaseUrl": cfg["llmBaseUrl"],
        "llmModel": cfg["llmModel"],
        "llmApiKeyMasked": mask_secret(llm_key),
        "hasLlmApiKey": bool(llm_key) or cfg["llmKeyOriginUnknown"],
        "llmKeyOriginUnknown": cfg["llmKeyOriginUnknown"],
        "asrProvider": cfg["asrProvider"],
        "asrBaseUrl": cfg["asrBaseUrl"],
        "asrModel": cfg["asrModel"],
        "asrApiKeyMasked": mask_secret(asr_key),
        "hasAsrApiKey": bool(asr_key) or cfg["asrKeyOriginUnknown"],
        "asrKeyOriginUnknown": cfg["asrKeyOriginUnknown"],
        "ytdlpProxy": cfg["ytdlpProxy"],
        "hasCookies": db.cookies.is_file(),
    }


@router.get("/settings")
def studio_get_settings(db=Depends(database)):
    with db.connect() as con:
        cfg = settings(con)
    return {"settings": _format_studio_settings(db, cfg)}


@router.put("/settings")
def studio_put_settings(data: StudioSettingsUpdate, db=Depends(database)):
    updates = data.model_dump(
        exclude_none=True, exclude={"expectedVersion", "clearLlmApiKey", "clearAsrApiKey"}
    )
    with db.connect(write=True) as con:
        cfg = settings(con)
        version = cfg["settingsVersion"]
        if data.expectedVersion is not None and data.expectedVersion != version:
            return JSONResponse(
                {"detail": "settings_conflict", "currentVersion": version}, status_code=409
            )
        if "defaultTargetLang" in updates or "siteSubtitle" in updates:
            lang = updates.get("defaultTargetLang", cfg["defaultTargetLang"])
            profiles = load_profiles(db)
            if lang not in profiles:
                raise HTTPException(400, f"unknown_profile: {lang}")
            publication = default_publication_identity(lang, profiles)
            updates["siteSubtitle"] = publication["subtitle"]
            if lang != cfg["defaultTargetLang"] and updates.get("defaultLevel") not in profiles[lang].levels:
                updates["defaultLevel"] = profiles[lang].defaultLevel
            if (lang != cfg["defaultTargetLang"] and "siteTitle" not in updates
                    and is_default_site_title(cfg["siteTitle"], profiles)):
                updates["siteTitle"] = publication["defaultTitle"]
        if "llmModel" in updates:
            updates["llmModel"] = updates["llmModel"].strip()
        if "asrModel" in updates:
            updates["asrModel"] = updates["asrModel"].strip()
        if "llmProvider" in updates and "llmBaseUrl" not in updates:
            new_provider = updates["llmProvider"]
            if new_provider in DEFAULT_LLM_BASE_URLS:
                current_base = str(cfg["llmBaseUrl"] or "").rstrip("/")
                official_urls = {url.rstrip("/") for url in DEFAULT_LLM_BASE_URLS.values()}
                if not current_base or current_base in official_urls:
                    updates["llmBaseUrl"] = DEFAULT_LLM_BASE_URLS[new_provider]
        updates["settingsVersion"] = version + 1
        for prefix in PROVIDERS:
            key, base = prefix + "ApiKey", prefix + "BaseUrl"
            submitted = updates.pop(key, "")
            if submitted != submitted.strip() or not submitted.isprintable():
                raise HTTPException(400, "invalid_api_key")
            clear = getattr(data, "clear" + prefix.capitalize() + "ApiKey")
            if base in updates or (submitted and not clear):
                try:
                    origin = normalize_origin(updates.get(base, cfg[base]))
                except ValueError as exc:
                    raise HTTPException(400, "invalid_base_url") from exc
                if cfg[key] and not (clear or submitted) and origin != cfg[key + "Origin"]:
                    raise HTTPException(400, f"{prefix}_origin_changed_key_required")
            if clear or submitted:
                updates[key] = "" if clear else submitted
        update_settings(con, updates)
        cfg = settings(con)
    return {"settings": _format_studio_settings(db, cfg)}


@router.post("/cookies")
def studio_upload_cookies(data: CookiesUploadRequest, db=Depends(database)):
    atomic_write(db.cookies, data.content.encode("utf-8"))
    os.chmod(db.cookies, 0o600)
    return {"ok": True, "hasCookies": True}


@router.delete("/cookies")
def studio_delete_cookies(db=Depends(database)):
    db.cookies.unlink(missing_ok=True)
    return {"ok": True, "hasCookies": False}


# ---------------------------------------------------------------------------
# Language Profiles
# ---------------------------------------------------------------------------


@router.post("/profiles", status_code=201)
def studio_create_profile(profile: LanguageProfile, db=Depends(database)):
    if profile.code in DEFAULTS:
        raise HTTPException(400, "cannot_overwrite_builtin_profile")
    try:
        save_profile(db, profile)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return {"profile": profile.model_dump()}


@router.delete("/profiles/{code}")
def studio_delete_profile(code: str, db=Depends(database)):
    if code in DEFAULTS:
        raise HTTPException(400, "cannot_delete_builtin_profile")
    if not re.fullmatch(CODE, code):
        raise HTTPException(400, "invalid_profile_code")
    custom_path = db.custom / f"{code}.json"
    if not custom_path.is_file():
        raise HTTPException(404, "unknown_profile")
    try:
        delete_profile(db, code)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return {"ok": True}
