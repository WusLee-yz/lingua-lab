"""Durable checkpoints with a single local worker and independent feed health."""
import fcntl
import sqlite3
from contextlib import closing
from enum import StrEnum
from pathlib import Path

from .config import PROMPT_VERSION
from .errors import PipelineError


class State(StrEnum):
    DISCOVERED = "discovered"
    QUEUED = "queued"
    ACQUIRING = "acquiring"
    TRANSCRIBING = "transcribing"
    SEGMENTING = "segmenting"
    ANALYZING = "analyzing"
    VALIDATING = "validating"
    PUBLISHING = "publishing"
    PUBLISHED = "published"
    CLEANING = "cleaning"
    COMPLETED = "completed"
    RETRY_PENDING = "retry_pending"
    SOURCE_UNAVAILABLE = "source_unavailable"
    AUTHORIZATION_REQUIRED = "authorization_required"
    NEEDS_REVIEW = "needs_review"
    CLEANUP_PENDING = "cleanup_pending"
    FAILED = "failed"


TERMINAL = {State.COMPLETED, State.SOURCE_UNAVAILABLE, State.NEEDS_REVIEW, State.FAILED}
ARTIFACTS = {"raw_source_json", "transcript_units_json", "analysis_json", "lesson_json"}
COLUMNS = ARTIFACTS | {"content_hash", "lesson_id", "model_info", "prompt_version",
                       "last_error", "retry_count"}
Key = tuple[str, str]


class StateStore:
    def __init__(self, path: Path):
        self.path = path

    def __enter__(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.lock = self.path.with_suffix(self.path.suffix + ".lock").open("a")
        try:
            fcntl.flock(self.lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            self.lock.close()
            raise PipelineError("A pipeline worker already holds the state lock") from None
        self.db = sqlite3.connect(self.path, autocommit=True)
        self.db.row_factory = sqlite3.Row
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS jobs (
                platform TEXT NOT NULL, source_id TEXT NOT NULL, state TEXT NOT NULL,
                content_hash TEXT, lesson_id TEXT, prompt_version TEXT, model_info TEXT,
                retry_count INTEGER NOT NULL DEFAULT 0, last_error TEXT,
                raw_source_json TEXT, transcript_units_json TEXT, analysis_json TEXT,
                lesson_json TEXT, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY(platform, source_id)
            );
            CREATE TABLE IF NOT EXISTS feeds (
                platform TEXT PRIMARY KEY, state TEXT NOT NULL, last_error TEXT,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS video_chunks (
                video_id TEXT NOT NULL, first_unit TEXT NOT NULL,
                input_hash TEXT NOT NULL, analysis_json TEXT NOT NULL,
                PRIMARY KEY(video_id, first_unit)
            );
        """)
        return self

    def __exit__(self, *args):
        self.db.close()
        self.lock.close()

    def discover(self, key: Key, raw: str | None = None) -> None:
        self.db.execute("""
            INSERT INTO jobs(platform, source_id, state, prompt_version, raw_source_json)
            VALUES (?, ?, ?, ?, ?) ON CONFLICT(platform, source_id) DO NOTHING
        """, (*key, State.DISCOVERED, PROMPT_VERSION, raw))

    def get(self, key: Key) -> sqlite3.Row:
        row = self.db.execute("SELECT * FROM jobs WHERE platform=? AND source_id=?", key).fetchone()
        if row is None:
            raise KeyError(key)
        return row

    def checkpoint(self, key: Key, state: State, **values) -> None:
        if values.keys() - COLUMNS:
            raise ValueError("unknown checkpoint field")
        fields = "".join(f", {field}=?" for field in values)
        self.db.execute(
            f"UPDATE jobs SET state=?, updated_at=CURRENT_TIMESTAMP{fields} "
            "WHERE platform=? AND source_id=?", (State(state), *values.values(), *key))

    def pending(self, platforms: set[str]) -> list[Key]:
        rows = self.db.execute("""
            SELECT platform, source_id, state FROM jobs
            ORDER BY updated_at, rowid
        """)
        return [(r[0], r[1]) for r in rows if r[0] in platforms and r[2] not in TERMINAL]

    def reserved_ids(self) -> set[str]:
        """A job can crash after reserving an ID but before writing its first KV key."""
        return {r[0] for r in self.db.execute(
            "SELECT lesson_id FROM jobs WHERE lesson_id IS NOT NULL AND state != ?",
            (State.COMPLETED,))}

    def load_chunk(self, video_id: str, first_unit: str, input_hash: str) -> str | None:
        row = self.db.execute("""
            SELECT analysis_json FROM video_chunks
            WHERE video_id=? AND first_unit=? AND input_hash=?
        """, (video_id, first_unit, input_hash)).fetchone()
        return row[0] if row else None

    def save_chunk(self, video_id: str, first_unit: str, input_hash: str, data: str) -> None:
        self.db.execute("""
            INSERT OR REPLACE INTO video_chunks(video_id, first_unit, input_hash, analysis_json)
            VALUES (?, ?, ?, ?)
        """, (video_id, first_unit, input_hash, data))

    def clear_chunks(self, video_id: str) -> None:
        self.db.execute("DELETE FROM video_chunks WHERE video_id=?", (video_id,))

    def feed(self, platform: str, state: State, error: str | None = None):
        self.db.execute("""
            INSERT OR REPLACE INTO feeds(platform, state, last_error) VALUES (?,?,?)
        """, (platform, state, error))


def status(path: Path) -> str:
    if not path.exists():
        return "No jobs yet."
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
        lines = [f"{platform} feed {state} {err or ''}".rstrip()
                 for platform, state, err in db.execute(
                     "SELECT platform, state, last_error FROM feeds ORDER BY platform")]
        lines += [f"{state} {count}" for state, count in db.execute(
            "SELECT state, count(*) FROM jobs GROUP BY state ORDER BY state")]
        lines += [" ".join(str(v) for v in row if v is not None)
                  for row in db.execute("""
                     SELECT platform, source_id, state, lesson_id, last_error
                     FROM jobs ORDER BY updated_at DESC, rowid DESC LIMIT 20
                  """)]
    return "\n".join(lines) or "No jobs yet."
