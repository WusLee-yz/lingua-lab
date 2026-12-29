"""Single-worker orchestration shared by interactive and scheduled runs."""
import hashlib
from collections.abc import Callable

from pydantic import ValidationError

from . import x_fetcher, youtube
from .alignment import build_lesson
from .codex_analyzer import CodexAnalyzer
from .config import Config, PROMPT_VERSION
from .errors import (
    AuthorizationRequiredError, PipelineError, ReviewRequiredError, SourceUnavailableError,
)
from .models import (
    LESSON, UNITS, CodexListeningAnalysis, CodexReadingAnalysis, Tweet, Video,
)
from .publisher import Publisher
from .state import Key, State, StateStore, TERMINAL


def _message(exc: Exception) -> str:
    if isinstance(exc, PipelineError):
        return str(exc)[:2000]
    if isinstance(exc, ValidationError):
        return str(exc.errors(include_input=False, include_url=False, include_context=False))[:2000]
    if isinstance(exc, ValueError):
        return str(exc)[:2000]
    return type(exc).__name__


def _abnormal(exc: Exception) -> State:
    if isinstance(exc, AuthorizationRequiredError):
        return State.AUTHORIZATION_REQUIRED
    if isinstance(exc, SourceUnavailableError):
        return State.SOURCE_UNAVAILABLE
    if isinstance(exc, (ReviewRequiredError, ValueError)):
        return State.NEEDS_REVIEW
    if isinstance(exc, (PipelineError, OSError)):
        return State.RETRY_PENDING
    return State.FAILED


class Pipeline:
    def __init__(self, config: Config, store: StateStore, publisher: Publisher,
                 analyzer: CodexAnalyzer | None = None, max_retries: int = 2,
                 log: Callable = print):
        self.config = config
        self.store = store
        self.publisher = publisher
        self.analyzer = analyzer or CodexAnalyzer(chunk_cache=store)
        self.max_retries = max_retries
        self.log = log

    def run(self, platforms: set[str], max_items: int | None = None) -> bool:
        ok = True
        want_yt = bool(platforms & {"youtube", "youtube_reading"})
        if want_yt:
            try:
                videos = youtube.discover(self.config.channel_id)
                for video in videos:
                    if self.config.min_date and video.published[:10] < self.config.min_date:
                        continue
                    if (video.duration_sec is not None
                            and video.duration_sec > self.config.max_duration_sec):
                        continue
                    if "youtube" in platforms:
                        self.store.discover(("youtube", video.video_id), video.model_dump_json())
                    if "youtube_reading" in platforms:
                        post = youtube.description_to_post(video)
                        if post is not None:
                            self.store.discover(("youtube_reading", video.video_id), post.model_dump_json())
                self.store.feed("youtube", State.COMPLETED)
            except Exception as exc:
                state = _abnormal(exc)
                self.store.feed("youtube", state, _message(exc))
                self.log(f"youtube feed {state} {_message(exc)}")
                ok = False
        if "x" in platforms:
            try:
                for source in x_fetcher.discover(self.config):
                    self.store.discover(("x", source.id), source.model_dump_json())
                self.store.feed("x", State.COMPLETED)
            except Exception as exc:
                state = _abnormal(exc)
                self.store.feed("x", state, _message(exc))
                self.log(f"x feed {state} {_message(exc)}")
                ok = False
        for key in self.store.pending(platforms)[:max_items]:
            if self.process(key) != State.COMPLETED:
                ok = False
        return ok

    def process(self, key: Key, force_asr: bool = False, explicit: bool = False) -> State:
        row = self.store.get(key)
        previous = State(row["state"])
        if previous == State.COMPLETED or (previous in TERMINAL and not explicit):
            self.log(f"{key[0]} {key[1]} {previous} {row['lesson_id'] or ''}")
            return previous
        try:
            if previous not in {State.PUBLISHED, State.CLEANING, State.CLEANUP_PENDING}:
                self._produce(key, row, force_asr, previous)
            self.store.checkpoint(key, State.CLEANING)
            # Media is already removed by the acquisition finally block. Preserve JSON caches.
            self.store.checkpoint(key, State.COMPLETED, last_error=None)
            result = State.COMPLETED
        except Exception as exc:
            row = self.store.get(key)
            result = _abnormal(exc)
            if row["state"] in {State.CLEANING, State.PUBLISHED}:
                result = State.CLEANUP_PENDING
            self.store.checkpoint(key, result, last_error=_message(exc),
                                  retry_count=row["retry_count"] + 1)
        row = self.store.get(key)
        self.log(f"{key[0]} {key[1]} {result} {row['lesson_id'] or ''} "
                 f"{row['last_error'] or ''}".rstrip())
        return result

    def _produce(self, key: Key, row, force_asr: bool, previous: State):
        save = self.store.checkpoint
        video = key[0] == "youtube"
        kind = "listening" if video else "reading"
        model = CodexListeningAnalysis if video else CodexReadingAnalysis
        # Retain the exact prepared lesson across partial KV writes.
        if force_asr and video and not row["lesson_json"]:
            save(key, State.QUEUED, transcript_units_json=None, analysis_json=None)
        elif previous == State.NEEDS_REVIEW or (
                row["prompt_version"] != PROMPT_VERSION and not row["lesson_json"]):
            save(key, State.QUEUED, analysis_json=None, lesson_json=None)
        else:
            save(key, State.QUEUED)
        row = self.store.get(key)
        save(key, State.ACQUIRING)
        if key[0] in {"youtube", "youtube_reading"}:
            if video:
                meta = Video.model_validate_json(row["raw_source_json"]) if row["raw_source_json"] else None
                if meta is None or meta.duration_sec is None:
                    meta = youtube.fetch_metadata(key[1])
                pub_date, dur = meta.published[:10], meta.duration_sec
                if self.config.min_date and pub_date < self.config.min_date:
                    raise SourceUnavailableError(f"Skipped: published {pub_date} before {self.config.min_date}")
                if dur is not None and dur > self.config.max_duration_sec:
                    raise SourceUnavailableError(
                        f"Skipped: duration {dur:.0f}s exceeds {self.config.max_duration_sec}s limit")
                source = meta
                save(key, State.ACQUIRING, raw_source_json=source.model_dump_json())
            else:
                post = Tweet.model_validate_json(row["raw_source_json"]) if row["raw_source_json"] else None
                if post is None or post.duration_sec is None:
                    meta = youtube.fetch_metadata(key[1])
                    if self.config.min_date and meta.published[:10] < self.config.min_date:
                        raise SourceUnavailableError(
                            f"Skipped: published {meta.published[:10]} before {self.config.min_date}")
                    if meta.duration_sec is not None and meta.duration_sec > self.config.max_duration_sec:
                        raise SourceUnavailableError(
                            f"Skipped: duration {meta.duration_sec:.0f}s exceeds {self.config.max_duration_sec}s limit")
                    if post is None:
                        post = youtube.description_to_post(meta)
                        if post is None:
                            raise SourceUnavailableError("YouTube description has no substantive German text")
                    else:
                        post = post.model_copy(update={"duration_sec": meta.duration_sec})
                else:
                    if self.config.min_date and post.published[:10] < self.config.min_date:
                        raise SourceUnavailableError(
                            f"Skipped: published {post.published[:10]} before {self.config.min_date}")
                    if post.duration_sec > self.config.max_duration_sec:
                        raise SourceUnavailableError(
                            f"Skipped: duration {post.duration_sec:.0f}s exceeds {self.config.max_duration_sec}s limit")
                source = post
                save(key, State.ACQUIRING, raw_source_json=source.model_dump_json())
        elif row["raw_source_json"]:
            source = Tweet.model_validate_json(row["raw_source_json"])
        else:
            raise SourceUnavailableError("Missing X post payload")
        units = []
        if video:
            save(key, State.TRANSCRIBING)
            if row["transcript_units_json"]:
                units = UNITS.validate_json(row["transcript_units_json"])
            else:
                units = youtube.acquire(key[1], force_asr=force_asr)
            content = UNITS.dump_json(units)
            save(key, State.SEGMENTING, transcript_units_json=content.decode())
        else:
            content = source.text.encode("utf-8")
        save(key, State.ANALYZING, content_hash=hashlib.sha256(content).hexdigest(),
             prompt_version=PROMPT_VERSION, model_info="codex exec (default)")
        feedback = ""
        cached = row["analysis_json"]
        for attempt in range(self.max_retries + 1):
            try:
                if cached:
                    analysis = model.model_validate_json(cached)
                else:
                    catalog = self.publisher.read().catalog
                    analysis = self.analyzer.analyze(source, units, catalog, feedback)
                save(key, State.VALIDATING, analysis_json=analysis.model_dump_json())
                if video:
                    # The complete analysis now supersedes the temporary chunk checkpoints.
                    self.store.clear_chunks(key[1])
                # Re-read after inference, since a long-running model may outlive the snapshot.
                snapshot = self.publisher.read()
                if cached and row["lesson_json"]:
                    lesson = LESSON.validate_json(row["lesson_json"])
                else:
                    lesson_id = self.publisher.allocate(kind, snapshot.index,
                                                        self.store.reserved_ids())
                    lesson = build_lesson(lesson_id, source, units, analysis)
                payloads = self.publisher.prepare(snapshot, lesson, analysis)
                break
            except ValueError as exc:
                feedback = _message(exc)
                if attempt >= self.max_retries:
                    raise ReviewRequiredError(feedback) from exc
                cached = None
                save(key, State.ANALYZING, analysis_json=None, lesson_json=None,
                     last_error=feedback, retry_count=self.store.get(key)["retry_count"] + 1)
        save(key, State.PUBLISHING, lesson_json=lesson.json_bytes().decode(),
             lesson_id=lesson.id)
        self.publisher.publish(payloads)
        save(key, State.PUBLISHED, last_error=None)
