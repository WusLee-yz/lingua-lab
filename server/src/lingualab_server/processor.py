"""Language-aware alignment, monotonic ID allocation, per-language grammar registry,
and atomic SQLite KV publishing & deletion."""
from __future__ import annotations

import re
import sqlite3
import unicodedata
from difflib import SequenceMatcher
from typing import Any

from . import kv
from .db import GRAMMAR_KEY, Database, grammar_rule_number, now
from .models import (
    Analysis,
    AnalysisGrammarNote,
    ContentIndex,
    CurrentIssueMeta,
    GrammarOccurrence,
    GrammarRule,
    GrammarRulesStore,
    LESSON,
    LessonContent,
    LessonSummary,
    LessonType,
    ListeningAnalysis,
    ListeningLesson,
    ListeningSegment,
    RawListeningSource,
    RawReadingSource,
    ReadingAnalysis,
    ReadingLesson,
    TranscriptUnit,
)
from .profiles import LanguageProfile

INDEX_KEY = "content/index"
OVERLAP_THRESHOLD = 0.85


def _whitespace_tokens(text: str) -> list[str]:
    return re.findall(r"\w+", unicodedata.normalize("NFC", text).casefold())


def _segmenter_chars(text: str) -> list[str]:
    norm = unicodedata.normalize("NFC", text).casefold()
    return [
        ch for ch in norm
        if not ch.isspace() and not unicodedata.category(ch).startswith(("P", "S", "C"))
    ]


def token_overlap(source: str, edited: str, word_segmentation: str = "whitespace") -> float:
    """Compute ordered overlap ratio against the longer text (whitespace words or CJK chars)."""
    if word_segmentation == "segmenter":
        a, b = _segmenter_chars(source), _segmenter_chars(edited)
    else:
        a, b = _whitespace_tokens(source), _whitespace_tokens(edited)
    if not a or not b:
        return float(source.strip() == edited.strip())
    if a == b:
        return 1.0
    matches = SequenceMatcher(None, a, b, autojunk=False).get_matching_blocks()
    return sum(m.size for m in matches) / max(len(a), len(b))


def count_words(text: str, word_segmentation: str = "whitespace") -> int:
    if word_segmentation == "segmenter":
        return len(_segmenter_chars(text))
    return len(text.split())


def validate_passage(passage: Any, word_segmentation: str = "whitespace") -> None:
    text: str = passage.text
    folded = text.casefold()
    for note in passage.grammarNotes or []:
        for field in ("highlightSpan", "clozeTarget"):
            val = getattr(note, field, None)
            if val is not None and val not in text:
                raise ValueError(f"{note.ruleId} {field} {val!r} absent from text")
    for item in passage.vocab or []:
        for form in item.surfaceForms or []:
            if word_segmentation == "segmenter":
                if form not in text and form.casefold() not in folded:
                    raise ValueError(f"{item.id} surfaceForms entry {form!r} absent from text")
            else:
                if re.match(r"^\w", form) and re.search(r"\w$", form):
                    if not re.search(r"(?<!\w)" + re.escape(form) + r"(?!\w)", text, re.I):
                        raise ValueError(f"{item.id} surfaceForms entry {form!r} absent from text")
                elif form.casefold() not in folded:
                    raise ValueError(f"{item.id} surfaceForms entry {form!r} absent from text")


def align_segments(
    lesson_id: str,
    units: list[TranscriptUnit],
    analysis: ListeningAnalysis,
    profile: LanguageProfile,
) -> list[ListeningSegment]:
    expected = [u.unit_id for u in units]
    if not units or len(expected) != len(set(expected)):
        raise ValueError("missing or duplicate source unit ids")
    if any(b.start_sec < a.start_sec for a, b in zip(units, units[1:])):
        raise ValueError("source timestamps out of order")

    cursor = 0
    segments: list[ListeningSegment] = []
    joiner = "" if profile.wordSegmentation == "segmenter" else " "
    for n, group in enumerate(analysis.segments, 1):
        ids = group.unit_ids
        if not ids or ids != expected[cursor:cursor + len(ids)]:
            raise ValueError(
                f"segment {n} expected {expected[cursor:cursor + max(1, len(ids))]} "
                f"in order, got {ids}"
            )
        selected = units[cursor:cursor + len(ids)]
        cursor += len(ids)
        start = min(u.start_sec for u in selected)
        end = max(u.end_sec for u in selected)
        if segments and segments[-1].endSec > start:
            previous = segments[-1]
            if previous.endSec - start > 0.05 + 1e-9 or end <= previous.endSec:
                raise ValueError(
                    f"segment {n} overlaps preceding segment "
                    f"({previous.endSec}s vs {start}s), group those units together"
                )
            boundary = round((previous.endSec + start) / 2.0, 3)
            previous.endSec = start = boundary
        if end <= start:
            end = round(start + 0.05, 3)

        source_text = joiner.join(u.text for u in selected)
        overlap = token_overlap(source_text, group.text, profile.wordSegmentation)
        if overlap < OVERLAP_THRESHOLD:
            raise ValueError(
                f"segment {n} ({ids[0]}..{ids[-1]}) overlap {overlap:.2%} < "
                f"{OVERLAP_THRESHOLD:.0%}; restore original wording"
            )

        segment = ListeningSegment(
            index=n,
            id=f"{lesson_id}#{n:02d}",
            startSec=round(start, 3),
            endSec=round(end, 3),
            text=group.text,
            translation=group.translation,
            skeletonWords=group.skeletonWords or None,
            vocab=[v.public() for v in group.vocab] or None,
            grammarNotes=[note.public() for note in group.grammarNotes] or None,
        )
        validate_passage(segment, profile.wordSegmentation)
        segments.append(segment)

    if cursor != len(units):
        raise ValueError(f"missing units {expected[cursor:]}")
    return segments


def _canonical_title(title: str) -> str:
    return "".join(title.casefold().split()).replace("…", "...")


def _last_rule_id(con) -> int:
    row = con.execute("SELECT last_id FROM lesson_sequences WHERE kind='grammar_rule'").fetchone()
    return row[0] if row else 0


def resolve_and_register_rules(
    catalog: GrammarRulesStore,
    analysis: Analysis,
    profile: LanguageProfile,
    native_lang: str,
    *,
    is_example: bool = False,
    last_rule_id: int = 0,
) -> tuple[dict[str, GrammarRule], Analysis]:
    """Resolve grammar rule IDs per (targetLang, canonical_title) and register new rules.

    Returns (updated_rules_map, analysis_copy_with_resolved_rule_ids).
    """
    rules = {r.id: r.model_copy(deep=True) for r in catalog.rules}
    for rule_id in rules:
        last_rule_id = max(last_rule_id, grammar_rule_number(rule_id))
    lang_title_to_id = {
        (r.targetLang, _canonical_title(r.title)): r.id for r in rules.values()
    }
    valid_categories = {c.id for c in profile.grammarCategories}
    default_category = profile.grammarCategories[0].id
    target_lang = profile.code

    cloned = analysis.model_copy(deep=True)
    passages = [cloned] if isinstance(cloned, ReadingAnalysis) else cloned.segments
    local_remap: dict[str, str] = {}

    for passage in passages:
        for note in passage.grammarNotes:
            if note.ruleId in local_remap:
                note.ruleId = local_remap[note.ruleId]

            canon = _canonical_title(note.title)
            lang_key = (target_lang, canon)

            if lang_key in lang_title_to_id:
                existing_id = lang_title_to_id[lang_key]
                if note.ruleId != existing_id:
                    local_remap[note.ruleId] = existing_id
                    note.ruleId = existing_id
                if not is_example:
                    rules[existing_id].isExample = False
                continue

            if note.ruleId in rules and rules[note.ruleId].targetLang == target_lang and note.newRule is None:
                if _canonical_title(rules[note.ruleId].title) != canon:
                    raise ValueError(
                        f"{note.ruleId} is already {rules[note.ruleId].title!r} for {target_lang}"
                    )
                if not is_example:
                    rules[note.ruleId].isExample = False
                continue

            if note.newRule is None:
                raise ValueError(
                    f"unknown rule {note.ruleId} ({note.title!r}); provide newRule metadata"
                )

            # Model proposals below the sequence may refer to deleted rules.
            raw_id = note.ruleId
            if last_rule_id >= 2**63 - 1:
                raise ValueError("Grammar rule ID sequence exhausted")
            proposal = grammar_rule_number(raw_id)
            last_rule_id = max(last_rule_id + 1, proposal if proposal < 10**18 else 0)
            final_id = f"G-{last_rule_id:02d}"
            if final_id != raw_id:
                local_remap[raw_id] = final_id
                note.ruleId = final_id

            category = note.newRule.category if note.newRule.category in valid_categories else default_category
            rules[final_id] = GrammarRule(
                id=final_id,
                targetLang=target_lang,
                nativeLang=native_lang,
                title=note.title,
                category=category,
                summary=note.newRule.summary,
                formula=note.newRule.formula,
                points=list(note.newRule.points),
                pitfalls=list(note.newRule.pitfalls) if note.newRule.pitfalls else None,
                occurrences=[],
                isExample=True if is_example else False,
            )
            lang_title_to_id[lang_key] = final_id

    return rules, cloned


def _append_occurrences(
    rules: dict[str, GrammarRule],
    lesson: LessonContent,
) -> None:
    for rule in rules.values():
        rule.occurrences = [o for o in rule.occurrences if o.lessonId != lesson.id]

    passages = [lesson] if isinstance(lesson, ReadingLesson) else lesson.segments
    for passage in passages:
        is_reading = isinstance(lesson, ReadingLesson)
        pos: dict[str, Any] = {} if is_reading else {"segmentIndex": passage.index}
        suffix = "" if is_reading else f"-{passage.index}"
        seen: set[tuple[str, str, str]] = set()
        for note in passage.grammarNotes or []:
            if note.ruleId not in rules:
                raise ValueError(f"missing definition for {note.ruleId}")
            span = note.highlightSpan or note.clozeTarget
            if not span:
                continue
            target = note.clozeTarget or span
            key = (note.ruleId, span, target)
            if key in seen:
                continue
            ordinal = 1 + sum(1 for k in seen if k[0] == note.ruleId)
            seen.add(key)
            occ_id = f"occ-{lesson.id}{suffix}-{note.ruleId}"
            if ordinal > 1:
                occ_id = f"{occ_id}-{ordinal}"
            extras = {"clozeHint": note.clozeHint} if note.clozeHint else {}
            rules[note.ruleId].occurrences.append(
                GrammarOccurrence(
                    id=occ_id,
                    lessonId=lesson.id,
                    lessonType=lesson.type,
                    sentence=passage.text,
                    translation=passage.translation,
                    highlightSpan=span,
                    clozeTarget=target,
                    **pos,
                    **extras,
                )
            )


def summarize_lesson(lesson: LessonContent) -> LessonSummary:
    extras: dict[str, Any] = {}
    if isinstance(lesson, ReadingLesson):
        search = lesson.text
        title = lesson.title or re.split(r"(?<=[.!?。！？])\s+|\n", search.strip(), maxsplit=1)[0][:160]
        lead = search
        extras.update(wordCount=lesson.wordCount, keywordCount=len(lesson.vocab))
    else:
        sep = "" if lesson.targetLang == "ja" else " "
        search = sep.join(seg.text for seg in lesson.segments)
        lead = lesson.segments[0].text
        title = lesson.title
        extras["segmentCount"] = len(lesson.segments)
        extras["mediaKind"] = lesson.media.kind
        if lesson.durationSec is not None:
            extras["durationSec"] = lesson.durationSec
    lead = " ".join(lead.split())
    return LessonSummary(
        id=lesson.id,
        type=lesson.type,
        date=lesson.date,
        targetLang=lesson.targetLang,
        nativeLang=lesson.nativeLang,
        title=title,
        leadText=lead[:119] + "…" if len(lead) > 120 else lead,
        searchText=search,
        topic=lesson.topic,
        sourceName=lesson.sourceName,
        sourcePlatform=lesson.sourcePlatform,
        isExample=bool(lesson.isExample) if lesson.isExample is not None else False,
        **extras,
    )


def _compute_current_issue(
    lessons: list[LessonSummary],
    previous: CurrentIssueMeta | None,
) -> CurrentIssueMeta | None:
    if not lessons:
        return None
    ordered = sorted(lessons, key=lambda s: (s.date, s.id), reverse=True)
    latest_date = ordered[0].date
    number = previous.number + int(latest_date > previous.date) if previous else 1
    ids: dict[str, Any] = {}
    for row in ordered:
        ids.setdefault(row.type + "Id", row.id)
    return CurrentIssueMeta(number=number, date=latest_date, **ids)


def read_content_index(con) -> ContentIndex:
    raw = kv.get(con, INDEX_KEY)
    if raw is None:
        return ContentIndex(schemaVersion=2, updatedAt=now(), lessons=[])
    return ContentIndex.model_validate(raw["value"])


def read_grammar_store(con) -> GrammarRulesStore:
    raw = kv.get(con, GRAMMAR_KEY)
    if raw is None:
        return GrammarRulesStore(schemaVersion=2, updatedAt=now(), rules=[])
    return GrammarRulesStore.model_validate(raw["value"])


def allocate_lesson_id(
    con,
    kind: LessonType,
    existing_index: ContentIndex | None = None,
) -> str:
    prefix, width = ("R-", 3) if kind == "reading" else ("EP-", 2)
    row = con.execute("SELECT last_id FROM lesson_sequences WHERE kind=?", (kind,)).fetchone()
    last_id = int(row["last_id"]) if row else 0
    if existing_index is not None:
        for item in existing_index.lessons:
            if item.type == kind and item.id.startswith(prefix):
                suffix = item.id[len(prefix):]
                if suffix.isdigit():
                    last_id = max(last_id, int(suffix))
    candidate_num = last_id + 1
    while True:
        candidate = f"{prefix}{candidate_num:0{width}d}"
        if kv.get(con, f"content/lesson/{candidate}") is None:
            break
        candidate_num += 1
    con.execute(
        "INSERT OR REPLACE INTO lesson_sequences(kind, last_id) VALUES (?, ?)",
        (kind, candidate_num),
    )
    return candidate


def build_reading_lesson(
    lesson_id: str,
    source: RawReadingSource,
    analysis: ReadingAnalysis,
    profile: LanguageProfile,
    *,
    is_example: bool = False,
) -> ReadingLesson:
    extras: dict[str, Any] = {}
    if len(source.published) > 10:
        extras["publishedAt"] = source.published
    if source.source_label:
        extras["sourceLabel"] = source.source_label
    if source.source_url:
        extras["sourceUrl"] = source.source_url
    resolved_title = source.title or analysis.title
    if resolved_title:
        extras["title"] = resolved_title

    lesson = ReadingLesson(
        schemaVersion=2,
        id=lesson_id,
        type="reading",
        kind=source.kind,
        date=source.published[:10],
        targetLang=profile.code,
        nativeLang=source.native_lang,
        sourceName=source.source_name,
        sourcePlatform=source.source_platform,
        topic=source.topic or analysis.topic,
        wordCount=count_words(source.text, profile.wordSegmentation),
        text=source.text,
        translation=analysis.translation,
        vocab=[v.public() for v in analysis.vocab],
        grammarNotes=[n.public() for n in analysis.grammarNotes] if analysis.grammarNotes else None,
        isExample=is_example,
        **extras,
    )
    validate_passage(lesson, profile.wordSegmentation)
    LESSON.validate_python(lesson.to_dict())
    return lesson


def build_listening_lesson(
    lesson_id: str,
    source: RawListeningSource,
    units: list[TranscriptUnit],
    analysis: ListeningAnalysis,
    profile: LanguageProfile,
    *,
    is_example: bool = False,
) -> ListeningLesson:
    segments = align_segments(lesson_id, units, analysis, profile)
    extras: dict[str, Any] = {}
    if source.youtube_url:
        extras["youtubeUrl"] = source.youtube_url
    duration = source.duration_sec or (segments[-1].endSec if segments else None)
    if duration is not None:
        extras["durationSec"] = round(float(duration), 3)

    lesson = ListeningLesson(
        schemaVersion=2,
        id=lesson_id,
        type="listening",
        date=source.published[:10],
        targetLang=profile.code,
        nativeLang=source.native_lang,
        sourceName=source.source_name,
        sourcePlatform=source.source_platform,
        media=source.media,
        youtubeId=source.media.youtubeId if source.media.kind == "youtube" and source.media.youtubeId else "",
        title=analysis.title or source.title,
        topic=analysis.topic,
        segments=segments,
        isExample=is_example,
        **extras,
    )
    LESSON.validate_python(lesson.to_dict())
    return lesson


def _commit_lesson_in_tx(
    con,
    lesson: LessonContent,
    rules: dict[str, GrammarRule],
    existing_index: ContentIndex,
    job_id: str | None,
) -> None:
    stamp = now()
    _append_occurrences(rules, lesson)
    updated_grammar = GrammarRulesStore(
        schemaVersion=2,
        updatedAt=stamp,
        rules=list(rules.values()),
    )
    lessons = [row for row in existing_index.lessons if row.id != lesson.id]
    lessons.insert(0, summarize_lesson(lesson))
    lessons.sort(key=lambda s: (s.date, s.id), reverse=True)
    updated_index = ContentIndex(
        schemaVersion=2,
        updatedAt=stamp,
        currentIssue=_compute_current_issue(lessons, existing_index.currentIssue),
        lessons=lessons,
    )

    kv.put(con, f"content/lesson/{lesson.id}", lesson.to_dict())
    kv.put(con, GRAMMAR_KEY, updated_grammar.to_dict())
    kv.put(con, INDEX_KEY, updated_index.to_dict())
    if job_id is not None:
        # A partially completed job must reflect exactly the committed lessons.
        con.execute("UPDATE jobs SET lessonIds=json_insert(lessonIds, '$[#]', ?) WHERE id=?",
                    (lesson.id, job_id))
        if isinstance(lesson, ListeningLesson) and lesson.media.kind == "audio":
            con.execute("DELETE FROM pending_media WHERE job_id=? AND '/api/media/' || media_id=?",
                        (job_id, lesson.media.audioUrl))


def publish_reading(
    db: Database,
    source: RawReadingSource,
    analysis: ReadingAnalysis,
    profile: LanguageProfile,
    *,
    is_example: bool = False,
    job_id: str | None = None,
) -> ReadingLesson:
    """Validate and atomically publish a ReadingLesson, grammar rules, and index in one SQLite TX."""
    with db.connect(write=True) as con:
        return publish_reading_in_tx(con, source, analysis, profile, is_example=is_example, job_id=job_id)


def publish_reading_in_tx(
    con: sqlite3.Connection, source: RawReadingSource, analysis: ReadingAnalysis, profile: LanguageProfile,
    *, is_example: bool, job_id: str | None = None,
) -> ReadingLesson:
    existing_index = read_content_index(con)
    existing_grammar = read_grammar_store(con)
    rules, resolved = resolve_and_register_rules(
        existing_grammar, analysis, profile, source.native_lang, is_example=is_example,
        last_rule_id=_last_rule_id(con),
    )
    assert isinstance(resolved, ReadingAnalysis)
    lesson_id = allocate_lesson_id(con, "reading", existing_index)
    lesson = build_reading_lesson(lesson_id, source, resolved, profile, is_example=is_example)
    _commit_lesson_in_tx(con, lesson, rules, existing_index, job_id)
    return lesson


def publish_listening(
    db: Database,
    source: RawListeningSource,
    units: list[TranscriptUnit],
    analysis: ListeningAnalysis,
    profile: LanguageProfile,
    *,
    is_example: bool = False,
    job_id: str | None = None,
) -> ListeningLesson:
    """Validate and atomically publish a ListeningLesson, grammar rules, and index in one SQLite TX."""
    with db.connect(write=True) as con:
        return publish_listening_in_tx(con, source, units, analysis, profile, is_example=is_example, job_id=job_id)


def publish_listening_in_tx(
    con: sqlite3.Connection, source: RawListeningSource, units: list[TranscriptUnit],
    analysis: ListeningAnalysis, profile: LanguageProfile, *, is_example: bool, job_id: str | None = None,
) -> ListeningLesson:
    existing_index = read_content_index(con)
    existing_grammar = read_grammar_store(con)
    rules, resolved = resolve_and_register_rules(
        existing_grammar, analysis, profile, source.native_lang, is_example=is_example,
        last_rule_id=_last_rule_id(con),
    )
    assert isinstance(resolved, ListeningAnalysis)
    lesson_id = allocate_lesson_id(con, "listening", existing_index)
    lesson = build_listening_lesson(
        lesson_id, source, units, resolved, profile, is_example=is_example
    )
    _commit_lesson_in_tx(con, lesson, rules, existing_index, job_id)
    return lesson


def _extract_owned_media_name(raw_lesson: dict[str, Any] | None) -> str | None:
    if not raw_lesson or raw_lesson.get("type") != "listening":
        return None
    media = raw_lesson.get("media")
    if not isinstance(media, dict) or media.get("kind") != "audio":
        return None
    audio_url = media.get("audioUrl") or ""
    if not isinstance(audio_url, str) or not audio_url.startswith("/api/media/"):
        return None
    name = audio_url[len("/api/media/"):]
    if "/" in name or "\\" in name or ".." in name or not name:
        return None
    return name


def delete_lesson(db: Database, lesson_id: str) -> bool:
    """Remove one lesson and clean up orphaned rules and media."""
    with db.connect(write=True) as con:
        index = read_content_index(con)
        row = next((item for item in index.lessons if item.id == lesson_id), None)
        if row is None and kv.get(con, f"content/lesson/{lesson_id}") is None:
            return False
        media = delete_lessons_in_tx(con, index, {lesson_id}, examples_only=bool(row and row.isExample))
    unlink_unused_media(db, media)
    return True


def delete_lessons_in_tx(
    con: sqlite3.Connection, index: ContentIndex, lesson_ids: set[str], *, examples_only: bool,
) -> set[str]:
    """Remove lessons from the caller's locked index and return media candidates."""
    media: set[str] = set()
    stamp = now()
    for lesson_id in lesson_ids:
        key = f"content/lesson/{lesson_id}"
        raw = kv.get(con, key)
        if raw and (name := _extract_owned_media_name(raw["value"])):
            media.add(name)
        kv.remove(con, key)

    if lesson_ids:
        remaining = [item for item in index.lessons if item.id not in lesson_ids]
        updated_index = ContentIndex(
            schemaVersion=2,
            updatedAt=stamp,
            currentIssue=_compute_current_issue(remaining, index.currentIssue),
            lessons=remaining,
        )
        kv.put(con, INDEX_KEY, updated_index.to_dict())

    grammar = read_grammar_store(con)
    kept: list[GrammarRule] = []
    for rule in grammar.rules:
        before = len(rule.occurrences)
        rule.occurrences = [o for o in rule.occurrences if o.lessonId not in lesson_ids]
        if not rule.occurrences:
            # Starter lessons can reuse an existing real rule. Never prune it on example cleanup.
            if examples_only and rule.isExample:
                continue
            if not examples_only and before and (rule.isExample or not rule.drills):
                continue
        kept.append(rule)
    if lesson_ids or len(kept) != len(grammar.rules):
        updated_grammar = GrammarRulesStore(schemaVersion=2, updatedAt=stamp, rules=kept)
        kv.put(con, GRAMMAR_KEY, updated_grammar.to_dict())
    return media


def unlink_unused_media(db: Database, candidates: set[str]) -> None:
    """After commit, recheck under the writer lock so a concurrent seed cannot lose its WAV."""
    if not candidates:
        return
    with db.connect(write=True) as con:
        unused = {f"/api/media/{name}": name for name in candidates}
        for row in read_content_index(con).lessons:
            if row.type != "listening":
                continue
            raw = kv.get(con, f"content/lesson/{row.id}")
            if raw:
                url = (raw["value"].get("media") or {}).get("audioUrl")
                if isinstance(url, str):
                    unused.pop(url, None)
        for name in unused.values():
            path = db.resolve_media_path(name)
            if path is not None:
                path.unlink(missing_ok=True)
