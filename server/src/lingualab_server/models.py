"""Schema v2 public JSON models (transparently reading legacy v1 German payloads)
plus internal source and LLM analysis models."""
from __future__ import annotations

from datetime import date, datetime
from typing import Annotated, Any, Literal, Self

from pydantic import (
    AfterValidator, BaseModel, ConfigDict, Field, TypeAdapter, model_validator,
)


def _date(value: str) -> str:
    if date.fromisoformat(value).isoformat() != value:
        raise ValueError("expected YYYY-MM-DD")
    return value


def _timestamp(value: str) -> str:
    if "T" not in value or datetime.fromisoformat(value).tzinfo is None:
        raise ValueError("expected ISO 8601 timestamp with timezone")
    return value


def _text(value: str) -> str:
    if not value.strip():
        raise ValueError("blank text")
    return value


Day = Annotated[str, AfterValidator(_date)]
Timestamp = Annotated[str, AfterValidator(_timestamp)]
Text = Annotated[str, AfterValidator(_text)]
ReadingID = Annotated[str, Field(pattern=r"^R-[0-9]{3,}$")]
EpisodeID = Annotated[str, Field(pattern=r"^EP-[0-9]{2,}$")]
LessonID = ReadingID | EpisodeID
LessonType = Literal["reading", "listening"]
SourcePlatform = Literal["X", "YouTube", "Web", "RSS", "Text", "Podcast", "Audio"]
PositiveInt = Annotated[int, Field(gt=0)]
Count = Annotated[int, Field(ge=0)]
NonNegFloat = Annotated[float, Field(ge=0)]
PosFloat = Annotated[float, Field(gt=0)]


def _normalize_v1_dict(
    values: Any,
    aliases: dict[str, str] | None = None,
    *,
    default_langs: bool = False,
) -> Any:
    if not isinstance(values, dict):
        return values
    data = dict(values)
    if aliases:
        for legacy_key, canonical_key in aliases.items():
            if legacy_key in data:
                legacy_val = data.pop(legacy_key)
                if canonical_key not in data or data[canonical_key] is None:
                    data[canonical_key] = legacy_val
    if default_langs:
        if not data.get("targetLang"):
            data["targetLang"] = "de"
        if not data.get("nativeLang"):
            data["nativeLang"] = "zh-CN"
    # Strip None values for optional fields so omitted TS properties round-trip cleanly.
    return {k: v for k, v in data.items() if v is not None}


class Payload(BaseModel):
    """Canonical public payload stored in KV. Serializes clean v2 JSON with omitted optionals."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    def to_dict(self) -> dict[str, Any]:
        return self.model_dump(mode="json", exclude_none=True)

    def json_bytes(self) -> bytes:
        return self.model_dump_json(exclude_none=True).encode("utf-8")


class MediaSource(Payload):
    kind: Literal["youtube", "audio"]
    youtubeId: str | None = None
    audioUrl: str | None = None
    mimeType: str | None = None

    @model_validator(mode="before")
    @classmethod
    def _clean(cls, values: Any) -> Any:
        return _normalize_v1_dict(values)

    @model_validator(mode="after")
    def _valid_media(self) -> Self:
        if self.kind == "youtube" and not (self.youtubeId and self.youtubeId.strip()):
            raise ValueError("youtube media requires youtubeId")
        if self.kind == "audio" and not (self.audioUrl and self.audioUrl.strip()):
            raise ValueError("audio media requires audioUrl")
        return self


class Collocation(Payload):
    target: Text
    native: Text

    @model_validator(mode="before")
    @classmethod
    def _compat(cls, values: Any) -> Any:
        return _normalize_v1_dict(values, {"de": "target", "zh": "native"})


class LessonVocabItem(Payload):
    id: Text
    lemma: Text
    reading: str | None = None
    surfaceForms: list[Text] | None = None
    pos: Text
    morphology: str | None = None
    meaning: Text
    collocations: list[Collocation] | None = None

    @model_validator(mode="before")
    @classmethod
    def _compat(cls, values: Any) -> Any:
        return _normalize_v1_dict(values, {"meaningZh": "meaning"})


class LessonGrammarNote(Payload):
    ruleId: Text
    title: Text
    explanation: Text
    highlightSpan: Text | None = None
    clozeTarget: Text | None = None
    clozeHint: str | None = None

    @model_validator(mode="before")
    @classmethod
    def _compat(cls, values: Any) -> Any:
        return _normalize_v1_dict(
            values,
            {"explanationZh": "explanation", "clozeHintZh": "clozeHint"},
        )


class CurrentIssueMeta(Payload):
    number: PositiveInt
    date: Day
    readingId: ReadingID | None = None
    listeningId: EpisodeID | None = None

    @model_validator(mode="before")
    @classmethod
    def _clean(cls, values: Any) -> Any:
        return _normalize_v1_dict(values)


class LessonSummary(Payload):
    id: LessonID
    type: LessonType
    date: Day
    targetLang: str = "de"
    nativeLang: str = "zh-CN"
    title: Text
    leadText: str
    searchText: str | None = None
    topic: Text
    sourceName: Text
    sourcePlatform: SourcePlatform
    mediaKind: Literal["youtube", "audio"] | None = None
    wordCount: Count | None = None
    keywordCount: Count | None = None
    segmentCount: Count | None = None
    durationSec: NonNegFloat | None = None
    isExample: bool | None = None

    @model_validator(mode="before")
    @classmethod
    def _compat(cls, values: Any) -> Any:
        return _normalize_v1_dict(values, default_langs=True)

    @model_validator(mode="after")
    def _match_type(self) -> Self:
        reading = self.type == "reading"
        if reading != self.id.startswith("R-"):
            raise ValueError("lesson id and type disagree")
        return self


class ContentIndex(Payload):
    schemaVersion: Literal[1, 2] = 2
    updatedAt: Timestamp
    currentIssue: CurrentIssueMeta | None = None
    lessons: list[LessonSummary]

    @model_validator(mode="before")
    @classmethod
    def _clean(cls, values: Any) -> Any:
        return _normalize_v1_dict(values)

    @model_validator(mode="after")
    def _unique_lessons(self) -> Self:
        if len({s.id for s in self.lessons}) != len(self.lessons):
            raise ValueError("duplicate lesson id")
        return self


class ReadingLesson(Payload):
    schemaVersion: Literal[1, 2] = 2
    id: ReadingID
    type: Literal["reading"] = "reading"
    kind: Literal["short", "article"] = "short"
    date: Day
    publishedAt: Timestamp | None = None
    targetLang: str = "de"
    nativeLang: str = "zh-CN"
    sourceName: Text
    sourcePlatform: SourcePlatform
    sourceLabel: str | None = None
    sourceUrl: str | None = None
    title: Text | None = None
    topic: Text
    wordCount: Count
    text: Text
    translation: Text
    vocab: list[LessonVocabItem]
    grammarNotes: list[LessonGrammarNote] | None = None
    isExample: bool | None = None

    @model_validator(mode="before")
    @classmethod
    def _compat(cls, values: Any) -> Any:
        return _normalize_v1_dict(
            values,
            {"textDe": "text", "translationZh": "translation"},
            default_langs=True,
        )


class ListeningSegment(Payload):
    index: PositiveInt
    id: Annotated[str, Field(pattern=r"^EP-[0-9]{2,}#[0-9]{2,}$")]
    startSec: NonNegFloat
    endSec: PosFloat
    text: Text
    translation: Text
    skeletonWords: list[Text] | None = None
    vocab: list[LessonVocabItem] | None = None
    grammarNotes: list[LessonGrammarNote] | None = None

    @model_validator(mode="before")
    @classmethod
    def _compat(cls, values: Any) -> Any:
        return _normalize_v1_dict(
            values,
            {"textDe": "text", "translationZh": "translation"},
        )

    @model_validator(mode="after")
    def _valid_bounds(self) -> Self:
        if self.endSec <= self.startSec or not self.id.endswith(f"#{self.index:02d}"):
            raise ValueError("bad segment id or start/end seconds")
        return self


class ListeningLesson(Payload):
    schemaVersion: Literal[1, 2] = 2
    id: EpisodeID
    type: Literal["listening"] = "listening"
    date: Day
    targetLang: str = "de"
    nativeLang: str = "zh-CN"
    sourceName: Text
    sourcePlatform: SourcePlatform
    media: MediaSource
    youtubeId: str = ""
    youtubeUrl: str | None = None
    title: Text
    topic: Text
    durationSec: PosFloat | None = None
    segments: list[ListeningSegment] = Field(min_length=1)
    isExample: bool | None = None

    @model_validator(mode="before")
    @classmethod
    def _compat(cls, values: Any) -> Any:
        if not isinstance(values, dict):
            return values
        data = _normalize_v1_dict(values, default_langs=True)
        yt_id = data.get("youtubeId") or ""
        media = data.get("media")
        if media is None and yt_id:
            data["media"] = {"kind": "youtube", "youtubeId": yt_id}
        elif isinstance(media, dict):
            if media.get("kind") == "youtube":
                if not yt_id and media.get("youtubeId"):
                    data["youtubeId"] = media["youtubeId"]
                elif yt_id and not media.get("youtubeId"):
                    media = {**media, "youtubeId": yt_id}
                    data["media"] = media
            elif media.get("kind") == "audio":
                data["youtubeId"] = ""
        data.setdefault("youtubeId", "")
        return data

    @model_validator(mode="after")
    def _ordered_and_media(self) -> Self:
        if self.media.kind == "youtube":
            self.youtubeId = self.media.youtubeId or self.youtubeId
        else:
            self.youtubeId = ""
        previous_end = 0.0
        for n, seg in enumerate(self.segments, 1):
            if seg.index != n or seg.id != f"{self.id}#{n:02d}":
                raise ValueError(f"expected segment {self.id}#{n:02d}")
            if previous_end > seg.startSec + 1e-6:
                raise ValueError(f"overlap before {seg.id}")
            previous_end = seg.endSec
        return self


LessonContent = Annotated[ReadingLesson | ListeningLesson, Field(discriminator="type")]
LESSON = TypeAdapter(LessonContent)


class GrammarOccurrence(Payload):
    id: Text
    lessonId: LessonID
    lessonType: LessonType
    segmentIndex: PositiveInt | None = None
    sentence: Text
    translation: Text
    highlightSpan: Text
    clozeTarget: Text
    clozeHint: str | None = None

    @model_validator(mode="before")
    @classmethod
    def _compat(cls, values: Any) -> Any:
        return _normalize_v1_dict(
            values,
            {
                "sentenceDe": "sentence",
                "translationZh": "translation",
                "clozeHintZh": "clozeHint",
            },
        )


class GrammarCustomDrill(Payload):
    id: Text
    promptBefore: str
    promptAfter: str
    answer: Text
    translation: Text
    hint: str | None = None

    @model_validator(mode="before")
    @classmethod
    def _compat(cls, values: Any) -> Any:
        return _normalize_v1_dict(
            values,
            {
                "answerDe": "answer",
                "translationZh": "translation",
                "hintZh": "hint",
            },
        )


class GrammarRule(Payload):
    id: Text
    targetLang: str = "de"
    nativeLang: str = "zh-CN"
    title: Text
    category: Text
    summary: str
    formula: str
    points: list[str]
    pitfalls: list[str] | None = None
    occurrences: list[GrammarOccurrence]
    drills: list[GrammarCustomDrill] | None = None
    isExample: bool | None = None

    @model_validator(mode="before")
    @classmethod
    def _compat(cls, values: Any) -> Any:
        return _normalize_v1_dict(
            values,
            {
                "summaryZh": "summary",
                "pointsZh": "points",
                "pitfallsZh": "pitfalls",
            },
            default_langs=True,
        )


class GrammarRulesStore(Payload):
    schemaVersion: Literal[1, 2] = 2
    updatedAt: Timestamp
    rules: list[GrammarRule]

    @model_validator(mode="before")
    @classmethod
    def _clean(cls, values: Any) -> Any:
        return _normalize_v1_dict(values)

    @model_validator(mode="after")
    def _unique_rules(self) -> Self:
        if len({r.id for r in self.rules}) != len(self.rules):
            raise ValueError("duplicate rule id")
        return self


# ---------------------------------------------------------------------------
# Internal source & LLM analysis models
# ---------------------------------------------------------------------------


class TranscriptUnit(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    unit_id: Annotated[str, Field(pattern=r"^u[0-9]{3,}$")]
    start_sec: NonNegFloat
    end_sec: PosFloat
    text: Text

    @model_validator(mode="after")
    def _positive_duration(self) -> Self:
        if self.end_sec <= self.start_sec:
            raise ValueError(f"{self.unit_id} has no positive duration")
        return self


UNITS = TypeAdapter(list[TranscriptUnit])


class RawReadingSource(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    title: str | None = None
    text: Text
    source_name: Text
    source_platform: SourcePlatform
    source_url: str | None = None
    source_label: str | None = None
    published: str
    kind: Literal["short", "article"] = "article"
    topic: str | None = None
    target_lang: str
    native_lang: str
    level: str | None = None


class RawListeningSource(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    title: Text
    source_name: Text
    source_platform: SourcePlatform
    media: MediaSource
    youtube_url: str | None = None
    published: str
    duration_sec: PosFloat | None = None
    target_lang: str
    native_lang: str
    level: str | None = None
    description: str = ""
    units: list[TranscriptUnit] = Field(default_factory=list)


class NewRuleMeta(BaseModel):
    model_config = ConfigDict(extra="ignore", allow_inf_nan=False)

    category: Text
    summary: Text
    formula: Text
    points: list[Text] = Field(min_length=1)
    pitfalls: list[Text] = Field(default_factory=list)

    @model_validator(mode="before")
    @classmethod
    def _compat(cls, values: Any) -> Any:
        if not isinstance(values, dict):
            return values
        data = dict(values)
        for old, new in (("summaryZh", "summary"), ("pointsZh", "points"), ("pitfallsZh", "pitfalls")):
            if old in data and not data.get(new):
                data[new] = data.pop(old)
        if data.get("pitfalls") is None:
            data["pitfalls"] = []
        return data


class AnalysisGrammarNote(BaseModel):
    model_config = ConfigDict(extra="ignore", allow_inf_nan=False)

    ruleId: Text
    title: Text
    explanation: Text
    highlightSpan: Text | None = None
    clozeTarget: Text | None = None
    clozeHint: str | None = None
    newRule: NewRuleMeta | None = None

    @model_validator(mode="before")
    @classmethod
    def _compat(cls, values: Any) -> Any:
        if not isinstance(values, dict):
            return values
        data = dict(values)
        for old, new in (("explanationZh", "explanation"), ("clozeHintZh", "clozeHint")):
            if old in data and not data.get(new):
                data[new] = data.pop(old)
        for opt in ("highlightSpan", "clozeTarget", "clozeHint"):
            if isinstance(data.get(opt), str) and not data[opt].strip():
                data[opt] = None
        return data

    def public(self) -> LessonGrammarNote:
        return LessonGrammarNote(**self.model_dump(exclude={"newRule"}, exclude_none=True))


class AnalysisVocab(BaseModel):
    model_config = ConfigDict(extra="ignore", allow_inf_nan=False)

    id: Text
    lemma: Text
    reading: str | None = None
    surfaceForms: list[Text] | None = None
    pos: Text
    morphology: str | None = None
    meaning: Text
    collocations: list[Collocation] | None = None

    @model_validator(mode="before")
    @classmethod
    def _compat(cls, values: Any) -> Any:
        if not isinstance(values, dict):
            return values
        data = dict(values)
        if "meaningZh" in data and not data.get("meaning"):
            data["meaning"] = data.pop("meaningZh")
        for opt in ("reading", "morphology"):
            if isinstance(data.get(opt), str) and not data[opt].strip():
                data[opt] = None
        return data

    def public(self) -> LessonVocabItem:
        return LessonVocabItem(**self.model_dump(exclude_none=True))


class ReadingAnalysis(BaseModel):
    model_config = ConfigDict(extra="ignore", allow_inf_nan=False)

    title: Text | None = None
    topic: Text
    text: Text
    translation: Text
    vocab: list[AnalysisVocab] = Field(default_factory=list)
    grammarNotes: list[AnalysisGrammarNote] = Field(default_factory=list)

    @model_validator(mode="before")
    @classmethod
    def _compat(cls, values: Any) -> Any:
        if not isinstance(values, dict):
            return values
        data = dict(values)
        for old, new in (("textDe", "text"), ("translationZh", "translation")):
            if old in data and not data.get(new):
                data[new] = data.pop(old)
        if isinstance(data.get("title"), str) and not data["title"].strip():
            data["title"] = None
        if data.get("grammarNotes") is None:
            data["grammarNotes"] = []
        if data.get("vocab") is None:
            data["vocab"] = []
        return data


class ListeningSegmentAnalysis(BaseModel):
    model_config = ConfigDict(extra="ignore", allow_inf_nan=False)

    unit_ids: list[str] = Field(min_length=1)
    text: Text
    translation: Text
    skeletonWords: list[Text] = Field(default_factory=list)
    vocab: list[AnalysisVocab] = Field(default_factory=list)
    grammarNotes: list[AnalysisGrammarNote] = Field(default_factory=list)

    @model_validator(mode="before")
    @classmethod
    def _compat(cls, values: Any) -> Any:
        if not isinstance(values, dict):
            return values
        data = dict(values)
        for old, new in (("textDe", "text"), ("translationZh", "translation")):
            if old in data and not data.get(new):
                data[new] = data.pop(old)
        for list_field in ("skeletonWords", "vocab", "grammarNotes"):
            if data.get(list_field) is None:
                data[list_field] = []
        return data


class ListeningAnalysis(BaseModel):
    model_config = ConfigDict(extra="ignore", allow_inf_nan=False)

    title: Text
    topic: Text
    segments: list[ListeningSegmentAnalysis] = Field(min_length=1)


Analysis = ReadingAnalysis | ListeningAnalysis


def strict_json_schema(model: type[BaseModel]) -> dict[str, Any]:
    """Generate a strict JSON schema for Codex/structured output endpoints."""
    schema = model.model_json_schema()

    def visit(node: Any) -> None:
        if isinstance(node, dict):
            node.pop("default", None)
            if node.get("type") == "object" and "properties" in node:
                node["additionalProperties"] = False
                node["required"] = list(node["properties"])
            for value in node.values():
                visit(value)
        elif isinstance(node, list):
            for value in node:
                visit(value)

    visit(schema)
    return schema
