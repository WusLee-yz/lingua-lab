"""Deterministic synchronous job processor and async background JobWorker."""
from __future__ import annotations

import asyncio
import json
import logging
import secrets
import sqlite3
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Callable

from .asr import AcquisitionError, AsrProvider, MissingCaptions, build_asr
from .config import redact_secrets, subscription_poll_seconds
from .db import Database, now, settings
from .importers import (
    DurationExceeded,
    check_duration,
    discover_source_items,
    import_audio,
    import_podcast,
    import_text,
    import_web,
    import_youtube,
)
from .llm import AnalysisError, Analyzer, build_analyzer
from .models import (
    GrammarRulesStore,
    ListeningAnalysis,
    RawListeningSource,
    RawReadingSource,
    ReadingAnalysis,
)
from .processor import (
    align_segments,
    publish_listening_in_tx,
    publish_reading_in_tx,
    read_grammar_store,
    validate_passage,
)
from .profiles import LanguageProfile, load_profiles

AnalyzerFactory = Callable[[dict[str, Any]], Analyzer]
AsrFactory = Callable[[dict[str, Any]], AsrProvider | None]
logger = logging.getLogger(__name__)


def row_to_job(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    data = dict(row)
    raw_ids = data.get("lessonIds", "[]")
    lesson_ids = json.loads(raw_ids) if isinstance(raw_ids, str) else list(raw_ids)
    return {
        "id": data["id"],
        "kind": data["kind"],
        **({"sourceId": data["source_id"]} if data.get("source_id") else {}),
        "status": data["status"],
        "progressMessage": data["progressMessage"],
        "targetLang": data["targetLang"],
        "nativeLang": data["nativeLang"],
        "lessonIds": lesson_ids,
        "error": data["error"],
        "createdAt": data["createdAt"],
        "startedAt": data["startedAt"],
        "finishedAt": data["finishedAt"],
    }


def enqueue_job(
    con,
    *,
    kind: str,
    target_lang: str,
    native_lang: str,
    payload: dict[str, Any],
    source_id: str | None = None,
    progress_message: str = "Queued",
) -> dict[str, Any]:
    job_id = f"job_{secrets.token_hex(8)}"
    stamp = now()
    row = con.execute(
        "INSERT INTO jobs(id, kind, status, progressMessage, targetLang, nativeLang, "
        "lessonIds, error, createdAt, startedAt, finishedAt, payload, source_id) "
        "VALUES (?, ?, 'queued', ?, ?, ?, '[]', NULL, ?, NULL, NULL, ?, ?) RETURNING *",
        (
            job_id,
            kind,
            progress_message,
            target_lang,
            native_lang,
            stamp,
            json.dumps(payload, ensure_ascii=False),
            source_id,
        ),
    ).fetchone()
    return row_to_job(row)


def get_job(con, job_id: str) -> dict[str, Any] | None:
    row = con.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()
    return row_to_job(row) if row else None


def list_jobs(con, limit: int = 100) -> list[dict[str, Any]]:
    rows = con.execute(
        "SELECT * FROM jobs ORDER BY createdAt DESC, rowid DESC LIMIT ?", (limit,)
    ).fetchall()
    return [row_to_job(r) for r in rows]


def _set_progress(db: Database, job_id: str, message: str) -> None:
    with db.connect(write=True) as con:
        con.execute("UPDATE jobs SET progressMessage=? WHERE id=?", (message, job_id))


def _load_catalog(db: Database) -> GrammarRulesStore:
    with db.connect() as con:
        return read_grammar_store(con)


def _record_source_item(con: sqlite3.Connection, item: tuple[str, str] | None) -> None:
    # Commit the deduplication marker and its lesson together, even across restarts.
    if item is not None:
        con.execute(
            "INSERT INTO processed_source_items(source_id, item_id, processed_at) VALUES (?, ?, ?)",
            (*item, now()),
        )


def _analyze_and_publish_reading(
    db: Database,
    source: RawReadingSource,
    profile: LanguageProfile,
    analyzer: Analyzer,
    *,
    job_id: str,
    source_item: tuple[str, str] | None = None,
    max_retries: int = 2,
) -> None:
    feedback = ""
    last_exc: Exception | None = None
    for _ in range(max_retries + 1):
        catalog = _load_catalog(db)
        analysis: ReadingAnalysis = analyzer.analyze_reading(source, profile, catalog, feedback)
        try:
            # Verify vocab/grammar spans against the original text before touching SQLite.
            check_copy = analysis.model_copy(update={"text": source.text})
            validate_passage(check_copy, profile.wordSegmentation)
            with db.connect(write=True) as con:
                publish_reading_in_tx(con, source, analysis, profile, is_example=False, job_id=job_id)
                _record_source_item(con, source_item)
            return
        except ValueError as exc:
            last_exc = exc
            feedback = f"Validation error to fix: {exc}"
    raise ValueError(f"Reading analysis failed validation: {last_exc}")


def _analyze_and_publish_listening(
    db: Database,
    source: RawListeningSource,
    profile: LanguageProfile,
    analyzer: Analyzer,
    *,
    job_id: str,
    source_item: tuple[str, str] | None = None,
    max_retries: int = 2,
) -> None:
    feedback = ""
    last_exc: Exception | None = None
    for _ in range(max_retries + 1):
        catalog = _load_catalog(db)
        analysis: ListeningAnalysis = analyzer.analyze_listening(
            source, source.units, profile, catalog, feedback
        )
        try:
            align_segments("EP-00", source.units, analysis, profile)
            with db.connect(write=True) as con:
                publish_listening_in_tx(
                    con, source, source.units, analysis, profile, is_example=False, job_id=job_id,
                )
                _record_source_item(con, source_item)
            return
        except ValueError as exc:
            last_exc = exc
            feedback = f"Alignment/validation error to fix: {exc}"
    raise ValueError(f"Listening analysis failed validation: {last_exc}")


def _cleanup_pending_media(db: Database) -> None:
    """Never unlink an active upload or a file referenced by a published lesson."""
    with db.connect(write=True) as con:
        rows = con.execute(
            "SELECT media_id FROM pending_media JOIN jobs ON jobs.id=pending_media.job_id "
            "WHERE jobs.status IN ('failed','succeeded')"
        ).fetchall()
        for row in rows:
            media_id = row["media_id"]
            referenced = con.execute(
                "SELECT 1 FROM kv_app WHERE key GLOB 'content/lesson/*' "
                "AND json_extract(value_json, '$.media.audioUrl')=? LIMIT 1",
                (f"/api/media/{media_id}",),
            ).fetchone()
            if not referenced and media_id not in {"", ".", ".."} and Path(media_id).name == media_id:
                try:
                    (db.media / media_id).unlink(missing_ok=True)
                except OSError:
                    logger.exception("Could not remove pending media, will retry")
                    continue
            con.execute("DELETE FROM pending_media WHERE media_id=?", (media_id,))


def _run_source_job(
    db: Database,
    job_id: str,
    source_id: str,
    cfg: dict[str, Any],
    profile: LanguageProfile,
    analyzer: Analyzer,
    asr: AsrProvider | None,
) -> None:
    with db.connect() as con:
        src_row = con.execute("SELECT * FROM sources WHERE id=?", (source_id,)).fetchone()
        if not src_row:
            raise ValueError(f"Subscription source {source_id} not found")
        source = dict(src_row)
        seen = {
            r["item_id"]
            for r in con.execute(
                "SELECT item_id FROM processed_source_items WHERE source_id=?", (source_id,)
            )
        }

    _set_progress(db, job_id, f"Checking subscription {source['name']}...")
    candidates = discover_source_items(source, db, cfg, limit=5)
    new_items = []
    for item in candidates:
        if item["item_id"] not in seen:
            seen.add(item["item_id"])
            new_items.append(item)

    missing_captions: list[str] = []
    failures: list[str] = []
    # Limit potentially billable transcription/analysis to three items per check.
    remaining = 3
    kind = source["kind"]
    for idx, item in enumerate(new_items, 1):
        if not remaining:
            break
        remaining -= 1
        marker = (source_id, item["item_id"])
        detail = f"{idx}/{len(new_items)}: {item['title'][:60]}"
        _set_progress(db, job_id, f"Importing item {detail}")
        limit = source["maxDurationSec"]
        if kind in {"youtube_channel", "podcast_rss"}:
            try:
                check_duration(item.get("duration_sec"), limit, allow_unknown=True)
                if kind == "youtube_channel":
                    _, listening = import_youtube(
                        item["url"], profile, source["nativeLang"], source["level"], db, cfg,
                        max_duration_sec=limit, asr=asr,
                    )
                else:
                    listening = import_podcast(
                        source["url"], profile, source["nativeLang"], db, cfg,
                        episode_guid=item.get("guid"), episode_url=item.get("audio_url"),
                        level=source["level"], max_duration_sec=limit, asr=asr, job_id=job_id,
                    )
                if listening is not None:
                    check_duration(listening.duration_sec, limit, units=listening.units)
                    _set_progress(db, job_id, f"Analyzing item {detail}")
                    _analyze_and_publish_listening(
                        db, listening, profile, analyzer, job_id=job_id, source_item=marker,
                    )
            except DurationExceeded:
                with db.connect(write=True) as con:
                    _record_source_item(con, marker)
            except MissingCaptions:
                # No ASR or analysis ran. Keep looking within the five recent uploads.
                missing_captions.append(item["item_id"])
                remaining += 1
            except AcquisitionError as exc:
                if kind != "youtube_channel":
                    raise
                failures.append(f"{item['item_id']}: {exc}")
            except AnalysisError as exc:
                if kind != "youtube_channel":
                    raise
                # Stop calling a failing model, but keep earlier acquisition errors visible.
                failures.append(f"{item['item_id']}: {exc}")
                break
        elif kind == "rss_reading":
            if item.get("url"):
                try:
                    raw = import_web(
                        item["url"],
                        profile.code,
                        source["nativeLang"],
                        level=source["level"],
                        title=item.get("title"),
                        source_name=source["name"],
                    )
                    raw.source_platform = "RSS"
                except Exception:
                    if not item.get("summary"):
                        raise
                    raw = import_text(
                        item["summary"],
                        item["title"],
                        profile.code,
                        source["nativeLang"],
                        source_name=source["name"],
                        source_url=item.get("url"),
                        level=source["level"],
                    )
                    raw.source_platform = "RSS"
            else:
                raw = import_text(
                    item["summary"],
                    item["title"],
                    profile.code,
                    source["nativeLang"],
                    source_name=source["name"],
                    level=source["level"],
                )
                raw.source_platform = "RSS"
            _analyze_and_publish_reading(db, raw, profile, analyzer, job_id=job_id, source_item=marker)

    # Keep failed videos eligible for retry and report partial results with their lesson IDs.
    if missing_captions:
        failures.append(
            "No usable YouTube captions. Configure speech recognition or retry later. "
            + ", ".join(missing_captions)
        )
    if failures:
        raise AcquisitionError("\n".join(failures))

    with db.connect(write=True) as con:
        con.execute(
            "UPDATE sources SET lastCheckedAt=?, lastError=NULL WHERE id=?",
            (now(), source_id),
        )


def process_job(
    db: Database,
    job_id: str,
    *,
    analyzer_factory: AnalyzerFactory | None = None,
    asr_factory: AsrFactory | None = None,
) -> dict[str, Any]:
    """Synchronously execute a single queued job and return its final JobRecord."""
    with db.connect(write=True) as con:
        row = con.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()
        if not row:
            raise KeyError(f"Job {job_id} not found")
        job_row = dict(row)
        con.execute(
            "UPDATE jobs SET status='running', startedAt=?, progressMessage=?, error=NULL WHERE id=?",
            (now(), "Starting job...", job_id),
        )
        cfg = settings(con)

    payload: dict[str, Any] = json.loads(job_row["payload"])
    kind: str = job_row["kind"]
    target_lang: str = job_row["targetLang"]
    native_lang: str = job_row["nativeLang"]
    source_id: str | None = job_row.get("source_id")

    try:
        if kind == "import_audio":
            media_id = payload["mediaId"]
            if Path(media_id).name != media_id or media_id in {"", ".", ".."}:
                raise ValueError("Invalid uploaded media ID")
        profiles = load_profiles(db)
        if target_lang not in profiles:
            raise ValueError(f"Unknown language profile: {target_lang}")
        profile = profiles[target_lang]
        analyzer = analyzer_factory(cfg) if analyzer_factory is not None else build_analyzer(cfg)
        # Reuse the local model across subscription items. Resolve remote ASR only
        # when transcription is needed so a legacy key cannot block text or captions.
        asr = asr_factory(cfg) if asr_factory is not None else None
        if asr_factory is None and cfg["asrProvider"] == "faster_whisper":
            asr = build_asr(cfg)

        if kind == "import_text":
            _set_progress(db, job_id, "Analyzing text...")
            raw = import_text(
                payload["text"],
                payload.get("title") or "",
                target_lang,
                native_lang,
                source_name=payload.get("sourceName"),
                source_url=payload.get("sourceUrl"),
                level=payload.get("level"),
                topic=payload.get("topic"),
                kind=payload.get("kind"),
            )
            _analyze_and_publish_reading(db, raw, profile, analyzer, job_id=job_id)

        elif kind == "import_web":
            _set_progress(db, job_id, "Fetching webpage...")
            raw = import_web(
                payload["url"],
                target_lang,
                native_lang,
                level=payload.get("level"),
                title=payload.get("title"),
                source_name=payload.get("sourceName"),
            )
            _set_progress(db, job_id, "Analyzing article...")
            _analyze_and_publish_reading(db, raw, profile, analyzer, job_id=job_id)

        elif kind == "import_audio":
            _set_progress(db, job_id, "Transcribing audio...")
            raw_audio = import_audio(
                media_id,
                db.media / media_id,
                payload["mimeType"],
                payload["title"],
                profile,
                native_lang,
                cfg,
                source_name=payload.get("sourceName"),
                level=payload.get("level"),
                subtitle=payload.get("subtitle"),
                duration_sec=payload.get("durationSec"),
                asr=asr,
            )
            _set_progress(db, job_id, "Analyzing transcript...")
            _analyze_and_publish_listening(db, raw_audio, profile, analyzer, job_id=job_id)

        elif kind == "import_podcast":
            _set_progress(db, job_id, "Fetching podcast episode...")
            raw_pod = import_podcast(
                payload["feedUrl"],
                profile,
                native_lang,
                db,
                cfg,
                episode_guid=payload.get("episodeGuid"),
                episode_url=payload.get("episodeUrl"),
                level=payload.get("level"),
                asr=asr,
                job_id=job_id,
            )
            _set_progress(db, job_id, "Analyzing podcast transcript...")
            _analyze_and_publish_listening(db, raw_pod, profile, analyzer, job_id=job_id)

        elif kind == "import_youtube":
            _set_progress(db, job_id, "Fetching YouTube metadata and transcript...")
            reading, listening = import_youtube(
                payload["url"],
                profile,
                native_lang,
                payload.get("level"),
                db,
                cfg,
                include_reading=bool(payload.get("includeReading", False)),
                include_listening=bool(payload.get("includeListening", True)),
                force_asr=bool(payload.get("forceAsr", False)),
                manual_subtitle=payload.get("manualSubtitle"),
                asr=asr,
            )
            if listening is not None:
                _set_progress(db, job_id, "Analyzing YouTube listening lesson...")
                _analyze_and_publish_listening(db, listening, profile, analyzer, job_id=job_id)
            if reading is not None:
                _set_progress(db, job_id, "Analyzing YouTube reading lesson...")
                _analyze_and_publish_reading(db, reading, profile, analyzer, job_id=job_id)

        elif kind == "source_run":
            if not source_id:
                raise ValueError("source_run job missing source_id")
            _run_source_job(db, job_id, source_id, cfg, profile, analyzer, asr)

        else:
            raise ValueError(f"Unsupported job kind: {kind}")

        with db.connect(write=True) as con:
            row = con.execute(
                "UPDATE jobs SET status='succeeded', progressMessage='Completed', "
                "error=NULL, finishedAt=? WHERE id=? RETURNING *",
                (now(), job_id),
            ).fetchone()
            return row_to_job(row)

    except Exception as exc:
        err_msg = redact_secrets(
            str(exc) or exc.__class__.__name__,
            (cfg["llmApiKey"], cfg["asrApiKey"], cfg["ytdlpProxy"]),
        )
        with db.connect(write=True) as con:
            if source_id:
                con.execute(
                    "UPDATE sources SET lastCheckedAt=?, lastError=? WHERE id=?",
                    (now(), err_msg, source_id),
                )
            row = con.execute(
                "UPDATE jobs SET status='failed', progressMessage='Failed', "
                "error=?, finishedAt=? WHERE id=? RETURNING *",
                (err_msg, now(), job_id),
            ).fetchone()
            return row_to_job(row)
    finally:
        _cleanup_pending_media(db)


class JobWorker:
    """Async background worker that processes queued jobs in threads and polls due subscriptions."""

    def __init__(
        self,
        db: Database,
        *,
        analyzer_factory: AnalyzerFactory | None = None,
        asr_factory: AsrFactory | None = None,
        poll_interval_sec: float | None = None,
    ):
        self.db = db
        self.analyzer_factory = analyzer_factory
        self.asr_factory = asr_factory
        self.poll_interval_sec = poll_interval_sec
        self._stop = asyncio.Event()
        self._wake = asyncio.Event()
        self._loop: asyncio.AbstractEventLoop | None = None
        self._task: asyncio.Task[None] | None = None
        self._last_poll = 0.0

    def notify(self) -> None:
        loop = self._loop
        if loop is None or loop.is_closed():
            return
        try:
            loop.call_soon_threadsafe(self._wake.set)
        except RuntimeError:
            # Shutdown can close the loop after is_closed() returns.
            if not loop.is_closed():
                raise

    def is_alive(self) -> bool:
        return self._task is not None and not self._task.done()

    async def start(self) -> None:
        if self.is_alive():
            return
        self._loop = asyncio.get_running_loop()
        with self.db.connect(write=True) as con:
            con.execute(
                "UPDATE jobs SET status='failed', progressMessage='Interrupted by restart', "
                "error='Server restarted while job was running', finishedAt=? WHERE status='running'",
                (now(),),
            )
        await asyncio.to_thread(_cleanup_pending_media, self.db)
        self._stop.clear()
        self._task = asyncio.create_task(self._run_loop(), name="lingualab-job-worker")

    async def stop(self) -> None:
        self._stop.set()
        self._wake.set()
        if self._task is not None:
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None
        self._loop = None

    def _next_queued_job_id(self) -> str | None:
        with self.db.connect() as con:
            row = con.execute(
                "SELECT id FROM jobs WHERE status='queued' ORDER BY createdAt ASC, rowid ASC LIMIT 1"
            ).fetchone()
            return str(row["id"]) if row else None

    def _enqueue_due_sources(self) -> int:
        count = 0
        current = datetime.now(UTC)
        with self.db.connect(write=True) as con:
            rows = con.execute("SELECT * FROM sources WHERE enabled=1").fetchall()
            for row in rows:
                last_checked = row["lastCheckedAt"]
                interval = timedelta(hours=float(row["checkIntervalHours"]))
                due = True
                if last_checked:
                    try:
                        prev = datetime.fromisoformat(last_checked.replace("Z", "+00:00"))
                        due = (current - prev) >= interval
                    except ValueError:
                        due = True
                if not due:
                    continue
                try:
                    enqueue_job(
                        con,
                        kind="source_run",
                        target_lang=row["targetLang"],
                        native_lang=row["nativeLang"],
                        payload={"sourceId": row["id"]},
                        source_id=row["id"],
                        progress_message="Scheduled check queued",
                    )
                    count += 1
                except sqlite3.IntegrityError:
                    # Source already has a queued or running job.
                    continue
        return count

    async def _run_loop(self) -> None:
        while not self._stop.is_set():
            try:
                await self._run_once()
            except Exception:
                logger.exception("Job worker iteration failed, retrying in 2 seconds")
                try:
                    await asyncio.wait_for(self._stop.wait(), timeout=2.0)
                except TimeoutError:
                    pass

    async def _run_once(self) -> None:
        # Clear before checking the queue so a wake during the query is retained.
        self._wake.clear()
        poll_every = (
            self.poll_interval_sec
            if self.poll_interval_sec is not None
            else subscription_poll_seconds()
        )
        now_mono = time.monotonic()
        if now_mono - self._last_poll >= poll_every:
            await asyncio.to_thread(self._enqueue_due_sources)
            self._last_poll = now_mono

        job_id = await asyncio.to_thread(self._next_queued_job_id)
        if job_id is not None:
            await asyncio.to_thread(
                process_job,
                self.db,
                job_id,
                analyzer_factory=self.analyzer_factory,
                asr_factory=self.asr_factory,
            )
            return

        try:
            await asyncio.wait_for(self._wake.wait(), timeout=min(5.0, max(0.2, poll_every)))
        except TimeoutError:
            pass
