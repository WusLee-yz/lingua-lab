"""Convert validated source groups to contiguous, 1-based lesson segments."""
from urllib.parse import urlsplit
from .models import (
    Analysis, CodexListeningAnalysis, CodexReadingAnalysis, LessonContent, ListeningLesson,
    ListeningSegment, ReadingLesson, TranscriptUnit, Tweet, Video,
)
from .validator import token_overlap, validate_lesson


def align_segments(lesson_id: str, units: list[TranscriptUnit],
                   analysis: CodexListeningAnalysis) -> list[ListeningSegment]:
    expected = [u.unit_id for u in units]
    if not units or len(expected) != len(set(expected)):
        raise ValueError("missing or duplicate source unit ids")
    if any(b.start_sec < a.start_sec for a, b in zip(units, units[1:])):
        raise ValueError("source timestamps out of order")
    cursor = 0
    segments = []
    for n, group in enumerate(analysis.segments, 1):
        ids = group.unit_ids
        if not ids or ids != expected[cursor:cursor + len(ids)]:
            raise ValueError(f"segment {n} expected {expected[cursor:cursor+max(1,len(ids))]} "
                             f"in order, got {ids}")
        selected = units[cursor:cursor + len(ids)]
        cursor += len(ids)
        start = min(u.start_sec for u in selected)
        end = max(u.end_sec for u in selected)
        if segments and segments[-1].endSec > start:
            previous = segments[-1]
            if previous.endSec - start > 0.05 + 1e-9 or end <= previous.endSec:
                raise ValueError(f"segment {n} overlaps preceding segment "
                                 f"({previous.endSec}s vs {start}s), group those units together")
            # Divide only the shared interval. The union of both speech windows is unchanged.
            boundary = (previous.endSec + start) / 2
            previous.endSec = start = boundary
        source = " ".join(u.text for u in selected)
        overlap = token_overlap(source, group.textDe)
        if overlap < 0.92:
            raise ValueError(f"segment {n} ({ids[0]}..{ids[-1]}) German token overlap "
                             f"{overlap:.2%} < 92%, restore original words")
        segments.append(ListeningSegment(
            index=n, id=f"{lesson_id}#{n:02d}", startSec=start, endSec=end,
            textDe=group.textDe, translationZh=group.translationZh,
            skeletonWords=group.skeletonWords, vocab=[v.public() for v in group.vocab],
            grammarNotes=[note.public() for note in group.grammarNotes]))
    if cursor != len(units):
        raise ValueError(f"missing units {expected[cursor:]}")
    return segments


def build_lesson(lesson_id: str, source: Video | Tweet, units: list[TranscriptUnit],
                 analysis: Analysis) -> LessonContent:
    common = dict(schemaVersion=1, id=lesson_id, date=source.published[:10],
                  sourceName=("@" + urlsplit(source.url).path.split("/")[1]
                              if isinstance(source, Tweet) and source.source_platform == "X" else "YouTube"), topic=analysis.topic, isExample=False)
    if isinstance(source, Tweet) and isinstance(analysis, CodexReadingAnalysis):
        if source.text != analysis.textDe:
            raise ValueError("reading textDe must equal the original tweet exactly")
        if len(source.published) > 10:
            common["publishedAt"] = source.published
        lesson = ReadingLesson(
            **common, type="reading", kind="short", sourcePlatform=source.source_platform,
            sourceUrl=source.url,
            sourceLabel=source.source_label or ("X 引用推文" if source.is_quote else "X 原创推文"),
            textDe=source.text, translationZh=analysis.translationZh,
            wordCount=len(source.text.split()), vocab=[v.public() for v in analysis.vocab],
            grammarNotes=[n.public() for n in analysis.grammarNotes])
    elif isinstance(source, Video) and isinstance(analysis, CodexListeningAnalysis):
        if source.duration_sec is not None:
            common["durationSec"] = source.duration_sec
        lesson = ListeningLesson(
            **common, type="listening", sourcePlatform="YouTube",
            youtubeId=source.video_id, youtubeUrl=source.url, title=analysis.title,
            segments=align_segments(lesson_id, units, analysis))
    else:
        raise ValueError("analysis does not match source type")
    validate_lesson(lesson)
    return lesson
