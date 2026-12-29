"""Prepare a complete, size-checked publication, then expose the index last."""
import re
import subprocess
import time
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Protocol

from .config import APP, tool_env
from .errors import PublicationError
from .grammar import register_rules
from .models import (
    LESSON, Analysis, ContentIndex, CurrentIssueMeta,
    GrammarOccurrence, GrammarRulesStore, LessonContent,
    LessonSummary, LessonType, ReadingLesson,
)
from .validator import validate_lesson, validated_bytes

INDEX = "content/index"
GRAMMAR = "content/grammar-rules"


def _guard(key: str) -> None:
    if key not in {INDEX, GRAMMAR} and not re.fullmatch(
            r"content/lesson/(?:R-[0-9]{3,}|EP-[0-9]{2,})", key):
        raise ValueError("Key outside pipeline content allowlist")


class KV(Protocol):
    def get(self, key: str) -> bytes | None: ...
    def set(self, key: str, data: bytes) -> None: ...


class MoeKV:
    def __init__(self, app: str = APP, runner=subprocess.run, attempts: int = 5,
                 backoff_sec: float = 2.0):
        self.app = app
        self.runner = runner
        self.attempts = max(1, attempts)
        self.backoff_sec = backoff_sec

    def _run(self, op: str, key: str, data: bytes | None = None) -> bytes | None:
        _guard(key)
        args = ["moe", "kv", op, "--app", self.app, key]
        if data is not None:
            args.append("-")
        env = tool_env()
        # Cloudflare / Caddy HTTP/2 occasionally resets Go client streams; HTTP/1.1 is rock-solid.
        env.setdefault("GODEBUG", "http2client=0")
        last_error = ""
        for attempt in range(self.attempts):
            try:
                result = self.runner(args, input=data, capture_output=True, timeout=45, env=env)
            except (OSError, subprocess.TimeoutExpired) as exc:
                last_error = f"moe kv {op} {key} unavailable or timed out"
                if attempt + 1 < self.attempts:
                    time.sleep(self.backoff_sec * (attempt + 1))
                    continue
                raise PublicationError(last_error) from exc
            if result.returncode:
                raw_err = result.stderr.decode(errors="replace").strip()
                error = raw_err.lower()
                if op == "get" and re.search(
                        r"moe:\s*not_found\b|\(http 404\)|(?:key|kv entry)[^\n]*(?:not found|does not exist)|no such key",
                        error):
                    return None
                transient = bool(re.search(
                    r"timeout|tls handshake|connection reset|eof|temporary failure|protocol_error|stream error|\(http 5\d\d\)|502|503|504",
                    error))
                detail = raw_err.splitlines()[-1][:160] if raw_err else f"exited with {result.returncode}"
                last_error = f"moe kv {op} {key}: {detail}"
                if transient and attempt + 1 < self.attempts:
                    time.sleep(self.backoff_sec * (attempt + 1))
                    continue
                raise PublicationError(last_error)
            if op == "get":
                if result.stdout.strip() == b"null":
                    return None
                if not result.stdout.strip():
                    raise PublicationError(f"Empty response for {key}, cannot verify existence")
            return result.stdout
        raise PublicationError(last_error or f"moe kv {op} {key} failed")

    def get(self, key: str) -> bytes | None:
        return self._run("get", key)

    def set(self, key: str, data: bytes) -> None:
        self._run("set", key, data)


class DirectoryKV:
    """Read-through dry-run overlay. No write operation is forwarded upstream."""
    def __init__(self, root: Path, upstream: KV | None = None):
        self.root = root
        self.upstream = upstream

    def _path(self, key: str) -> Path:
        _guard(key)
        return self.root / f"{key}.json"

    def get(self, key: str) -> bytes | None:
        path = self._path(key)
        if path.exists():
            return path.read_bytes()
        return self.upstream.get(key) if self.upstream else None

    def set(self, key: str, data: bytes) -> None:
        path = self._path(key)
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_bytes(data)
        tmp.replace(path)


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def summarize(lesson: LessonContent) -> LessonSummary:
    counts = {}
    if isinstance(lesson, ReadingLesson):
        search = lesson.textDe
        title = re.split(r"(?<=[.!?])\s+|\n", search.strip(), maxsplit=1)[0][:160]
        lead = search
        counts.update(wordCount=lesson.wordCount, keywordCount=len(lesson.vocab))
    else:
        search = " ".join(segment.textDe for segment in lesson.segments)
        lead = lesson.segments[0].textDe
        title = lesson.title
        counts["segmentCount"] = len(lesson.segments)
        if lesson.durationSec is not None:
            counts["durationSec"] = lesson.durationSec
    lead = " ".join(lead.split())
    return LessonSummary(
        id=lesson.id, type=lesson.type, date=lesson.date, title=title,
        leadText=lead[:119] + "…" if len(lead) > 120 else lead, searchText=search,
        topic=lesson.topic, sourceName=lesson.sourceName, sourcePlatform=lesson.sourcePlatform,
        isExample=bool(lesson.isExample), **counts)


def merge_index(index: ContentIndex, lesson: LessonContent, now: str,
                drop_example: bool) -> ContentIndex:
    lessons = [row for row in index.lessons if not (drop_example and row.isExample)]
    summary = summarize(lesson)
    for n, row in enumerate(lessons):
        if row.id == lesson.id:
            lessons[n] = summary
            break
    else:
        lessons.insert(0, summary)
    lessons.sort(key=lambda s: s.date, reverse=True)
    date = lessons[0].date
    previous = index.currentIssue
    number = previous.number + int(date > previous.date) if previous else 1
    ids = {}
    for row in lessons:
        ids.setdefault(row.type + "Id", row.id)
    issue = CurrentIssueMeta(number=number, date=date, **ids)
    return ContentIndex(schemaVersion=1, updatedAt=now, currentIssue=issue, lessons=lessons)


def merge_grammar(catalog: GrammarRulesStore, lesson: LessonContent, analysis: Analysis,
                  examples: set[str], now: str) -> GrammarRulesStore:
    """Keep existing definitions/drills, promote reused examples, replace occurrences by source."""
    rules = {r.id: r.model_copy(deep=True) for r in catalog.rules}
    for rule in rules.values():
        retained = {}
        for occurrence in rule.occurrences:
            if occurrence.lessonId == lesson.id or occurrence.lessonId in examples:
                continue
            key = (occurrence.lessonId, occurrence.segmentIndex, occurrence.sentenceDe,
                   occurrence.highlightSpan, occurrence.clozeTarget)
            retained.setdefault(key, occurrence)
        rule.occurrences = list(retained.values())
    register_rules(rules, analysis)

    passages = [lesson] if isinstance(lesson, ReadingLesson) else lesson.segments
    for passage in passages:
        pos = {} if isinstance(lesson, ReadingLesson) else {"segmentIndex": passage.index}
        suffix = "" if not pos else f"-{passage.index}"
        seen = set()
        for note in passage.grammarNotes or []:
            if note.ruleId not in rules:
                raise ValueError(f"missing definition for {note.ruleId}")
            span = note.highlightSpan or note.clozeTarget
            if not span:
                continue  # Both are optional on a lesson note, mandatory on an occurrence.
            target = note.clozeTarget or span
            key = (note.ruleId, span, target)
            if key in seen:
                continue
            ordinal = 1 + sum(k[0] == note.ruleId for k in seen)
            seen.add(key)
            occ_id = f"occ-{lesson.id}{suffix}-{note.ruleId}"
            extras = {"clozeHintZh": note.clozeHintZh} if note.clozeHintZh else {}
            rules[note.ruleId].occurrences.append(GrammarOccurrence(
                id=occ_id if ordinal == 1 else f"{occ_id}-{ordinal}", lessonId=lesson.id,
                lessonType=lesson.type, sentenceDe=passage.textDe, translationZh=passage.translationZh,
                highlightSpan=span, clozeTarget=target, **pos, **extras))
    return GrammarRulesStore(schemaVersion=1, updatedAt=now, rules=list(rules.values()))


@dataclass
class Snapshot:
    index: ContentIndex
    catalog: GrammarRulesStore


class Publisher:
    def __init__(self, kv: KV, drop_example: bool = False):
        self.kv = kv
        self.drop_example = drop_example

    def read(self) -> Snapshot:
        index = self.kv.get(INDEX)
        catalog = self.kv.get(GRAMMAR)
        now = _now()
        try:
            return Snapshot(
                ContentIndex.model_validate_json(index) if index is not None else
                ContentIndex(schemaVersion=1, updatedAt=now, lessons=[]),
                GrammarRulesStore.model_validate_json(catalog) if catalog is not None else
                GrammarRulesStore(schemaVersion=1, updatedAt=now, rules=[]))
        except ValueError as exc:
            raise PublicationError("Existing KV content is invalid. Refusing to overwrite.") from exc

    def allocate(self, kind: LessonType, index: ContentIndex,
                 reserved: set[str] | None = None) -> str:
        # Include examples in the high-water mark even when hiding them from the new index.
        prefix, width = ("R-", 3) if kind == "reading" else ("EP-", 2)
        number = max((int(r.id[len(prefix):]) for r in index.lessons if r.type == kind),
                     default=0)
        while True:
            number += 1
            candidate = f"{prefix}{number:0{width}d}"
            if reserved and candidate in reserved:
                continue
            if self.kv.get(f"content/lesson/{candidate}") is None:
                return candidate

    def prepare(self, snapshot: Snapshot, lesson: LessonContent,
                analysis: Analysis) -> dict[str, bytes]:
        validate_lesson(lesson)
        now = _now()
        examples = {r.id for r in snapshot.index.lessons if self.drop_example and r.isExample}
        index = merge_index(snapshot.index, lesson, now, self.drop_example)
        grammar = merge_grammar(snapshot.catalog, lesson, analysis, examples, now)
        if self.drop_example:
            real_ids = {row.id for row in index.lessons}
            for rule in grammar.rules:
                if rule.isExample and any(o.lessonId in real_ids for o in rule.occurrences):
                    rule.isExample = False
            grammar.rules = [r for r in grammar.rules if not r.isExample]
        return {f"content/lesson/{lesson.id}": validated_bytes(lesson),
                GRAMMAR: validated_bytes(grammar), INDEX: validated_bytes(index)}

    def publish(self, payloads: dict[str, bytes]) -> None:
        lesson_key, *rest = payloads
        _guard(lesson_key)
        if rest != [GRAMMAR, INDEX] or not lesson_key.startswith("content/lesson/"):
            raise ValueError("invalid publication order")
        old = self.kv.get(lesson_key)
        if old is not None:
            try:
                if LESSON.validate_json(old) != LESSON.validate_json(payloads[lesson_key]):
                    raise PublicationError(f"Existing {lesson_key} differs. Refusing overwrite.")
            except ValueError as exc:
                raise PublicationError(f"Invalid existing {lesson_key}") from exc
        validators = {lesson_key: LESSON.validate_json, GRAMMAR: GrammarRulesStore.model_validate_json,
                      INDEX: ContentIndex.model_validate_json}
        for key, data in payloads.items():
            self.kv.set(key, data)
            actual = self.kv.get(key)
            try:
                if actual is None or validators[key](actual) != validators[key](data):
                    raise PublicationError(f"Read-back mismatch for {key}")
            except ValueError as exc:
                raise PublicationError(f"Invalid JSON on read-back for {key}") from exc
