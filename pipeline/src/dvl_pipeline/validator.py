"""Publication checks that cannot be expressed by the TypeScript shape alone."""
import re
import unicodedata
from difflib import SequenceMatcher

from .models import LESSON, ContentIndex, LessonContent, Payload, ReadingLesson

KV_LIMIT = 1_048_576


def _tokens(text: str) -> list[str]:
    return re.findall(r"\w+", unicodedata.normalize("NFC", text).casefold())


def token_overlap(source: str, edited: str) -> float:
    """Count ordered token matches against the longer text to penalize either kind of loss."""
    a, b = _tokens(source), _tokens(edited)
    if not a or not b:
        return float(source.strip() == edited.strip())
    if a == b:
        return 1.0
    matches = SequenceMatcher(None, a, b, autojunk=False).get_matching_blocks()
    return sum(m.size for m in matches) / max(len(a), len(b))


def validate_passage(passage) -> None:
    text = passage.textDe
    for note in passage.grammarNotes or []:
        for field in ("highlightSpan", "clozeTarget"):
            value = getattr(note, field)
            if value is not None and value not in text:
                raise ValueError(f"{note.ruleId} {field} {value!r} absent from textDe")
    for item in passage.vocab or []:
        for form in item.surfaceForms or []:
            if not re.search(r"(?<!\w)" + re.escape(form) + r"(?!\w)", text, re.I):
                raise ValueError(f"{item.id} surfaceForms entry {form!r} absent from textDe")


def validate_lesson(lesson: LessonContent) -> None:
    LESSON.validate_json(lesson.json_bytes())
    passages = [lesson] if isinstance(lesson, ReadingLesson) else lesson.segments
    for passage in passages:
        validate_passage(passage)


def validated_bytes(payload: Payload) -> bytes:
    data = payload.json_bytes()
    type(payload).model_validate_json(data)
    if len(data) >= KV_LIMIT:
        name = "content/index" if isinstance(payload, ContentIndex) else type(payload).__name__
        raise ValueError(f"{name} is {len(data)} UTF-8 bytes, must be < {KV_LIMIT}")
    return data
