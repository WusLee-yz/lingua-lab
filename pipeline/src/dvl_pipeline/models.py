"""Public JSON models follow src/lib/types.ts. Intermediate data never goes to KV."""
from datetime import date, datetime
from typing import Annotated, Literal, Self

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
VideoID = Annotated[str, Field(pattern=r"^[a-zA-Z0-9_-]{11}$")]
ReadingID = Annotated[str, Field(pattern=r"^R-[0-9]{3,}$")]
EpisodeID = Annotated[str, Field(pattern=r"^EP-[0-9]{2,}$")]
LessonID = ReadingID | EpisodeID
LessonType = Literal["reading", "listening"]
GrammarCategory = Literal[
    "verbs_tenses", "syntax_clauses", "passive_alt", "subjunctive", "prepositions_case"
]
PositiveInt = Annotated[int, Field(gt=0)]
Count = Annotated[int, Field(ge=0)]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)


class Payload(StrictModel):
    """Optional TypeScript properties must be omitted, never serialized as null."""

    @model_validator(mode="before")
    @classmethod
    def check_optional(cls, values):
        if isinstance(values, dict):
            for name, value in values.items():
                if value is None:
                    raise ValueError(f"omit optional field {name} instead of null")
                if name == "schemaVersion" and type(value) is not int:
                    raise ValueError("schemaVersion must be an integer")
        return values

    def json_bytes(self) -> bytes:
        return self.model_dump_json(exclude_none=True).encode("utf-8")


class CurrentIssueMeta(Payload):
    number: PositiveInt
    date: Day
    readingId: ReadingID | None = None
    listeningId: EpisodeID | None = None


class LessonSummary(Payload):
    id: LessonID
    type: LessonType
    date: Day
    title: Text
    leadText: str
    searchText: str | None = None
    topic: Text
    sourceName: Text
    sourcePlatform: Literal["X", "YouTube"]
    wordCount: Count | None = None
    keywordCount: Count | None = None
    segmentCount: Count | None = None
    durationSec: Annotated[float, Field(ge=0)] | None = None
    isExample: bool | None = None

    @model_validator(mode="after")
    def match_source(self) -> Self:
        reading = self.type == "reading"
        if reading != self.id.startswith("R-"):
            raise ValueError("lesson id and type disagree")
        if not reading and self.sourcePlatform != "YouTube":
            raise ValueError("listening lesson must use YouTube platform")
        return self


class ContentIndex(Payload):
    schemaVersion: Literal[1]
    updatedAt: Timestamp
    currentIssue: CurrentIssueMeta | None = None
    lessons: list[LessonSummary]

    @model_validator(mode="after")
    def unique_lessons(self) -> Self:
        if len({s.id for s in self.lessons}) != len(self.lessons):
            raise ValueError("duplicate lesson id")
        return self


class Collocation(Payload):
    de: Text
    zh: Text


class LessonVocabItem(Payload):
    id: Text
    lemma: Text
    surfaceForms: list[Text] | None = None
    pos: Text
    morphology: str | None = None
    meaningZh: Text
    collocations: list[Collocation] | None = None


class LessonGrammarNote(Payload):
    ruleId: Text
    title: Text
    explanationZh: Text
    highlightSpan: Text | None = None
    clozeTarget: Text | None = None
    clozeHintZh: str | None = None


class ReadingLesson(Payload):
    schemaVersion: Literal[1]
    id: ReadingID
    type: Literal["reading"]
    kind: Literal["short", "article"] = "short"
    date: Day
    publishedAt: Timestamp | None = None
    sourceName: Text
    sourcePlatform: Literal["X", "YouTube"]
    sourceLabel: str | None = None
    sourceUrl: str | None = None
    topic: Text
    wordCount: Count
    textDe: Text
    translationZh: Text
    vocab: list[LessonVocabItem]
    grammarNotes: list[LessonGrammarNote] | None = None
    isExample: bool | None = None


class ListeningSegment(Payload):
    index: PositiveInt
    id: Annotated[str, Field(pattern=r"^EP-[0-9]{2,}#[0-9]{2,}$")]
    startSec: Annotated[float, Field(ge=0)]
    endSec: Annotated[float, Field(gt=0)]
    textDe: Text
    translationZh: Text
    skeletonWords: list[Text] | None = None
    vocab: list[LessonVocabItem] | None = None
    grammarNotes: list[LessonGrammarNote] | None = None

    @model_validator(mode="after")
    def valid_bounds(self) -> Self:
        if self.endSec <= self.startSec or not self.id.endswith(f"#{self.index:02d}"):
            raise ValueError("bad segment id or start/end seconds")
        return self


class ListeningLesson(Payload):
    schemaVersion: Literal[1]
    id: EpisodeID
    type: Literal["listening"]
    date: Day
    sourceName: Text
    sourcePlatform: Literal["YouTube"]
    youtubeId: VideoID
    youtubeUrl: str | None = None
    title: Text
    topic: Text
    durationSec: Annotated[float, Field(gt=0)] | None = None
    segments: list[ListeningSegment] = Field(min_length=1)
    isExample: bool | None = None

    @model_validator(mode="after")
    def ordered(self) -> Self:
        previous_end = 0.0
        for n, seg in enumerate(self.segments, 1):
            if seg.index != n or seg.id != f"{self.id}#{n:02d}":
                raise ValueError(f"expected segment {self.id}#{n:02d}")
            if previous_end > seg.startSec:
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
    sentenceDe: Text
    translationZh: Text
    highlightSpan: Text
    clozeTarget: Text
    clozeHintZh: str | None = None


class GrammarCustomDrill(Payload):
    id: Text
    promptBefore: str
    promptAfter: str
    answerDe: Text
    translationZh: Text
    hintZh: str | None = None


class GrammarRule(Payload):
    id: Text
    title: Text
    category: GrammarCategory
    summaryZh: str
    formula: str
    pointsZh: list[str]
    pitfallsZh: list[str] | None = None
    occurrences: list[GrammarOccurrence]
    drills: list[GrammarCustomDrill] | None = None
    isExample: bool | None = None


class GrammarRulesStore(Payload):
    schemaVersion: Literal[1]
    updatedAt: Timestamp
    rules: list[GrammarRule]

    @model_validator(mode="after")
    def unique_rules(self) -> Self:
        if len({r.id for r in self.rules}) != len(self.rules):
            raise ValueError("duplicate rule id")
        return self


# Private source data and structured analysis.
class Video(StrictModel):
    video_id: VideoID
    title: Text
    published: Timestamp | Day
    url: Text
    is_short: bool = False
    duration_sec: Annotated[float, Field(gt=0)] | None = None
    description: str = ""


class Tweet(StrictModel):
    id: Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]+$")]
    url: Text
    published: Timestamp | Day
    text: Text
    is_quote: bool = False
    source_platform: Literal["X", "YouTube"] = "X"
    source_label: str | None = None
    duration_sec: Annotated[float, Field(gt=0)] | None = None


class TranscriptUnit(StrictModel):
    unit_id: Annotated[str, Field(pattern=r"^u[0-9]{3,}$")]
    start_sec: Annotated[float, Field(ge=0)]
    end_sec: Annotated[float, Field(gt=0)]
    text: Text

    @model_validator(mode="after")
    def positive_duration(self) -> Self:
        if self.end_sec <= self.start_sec:
            raise ValueError(f"{self.unit_id} has no positive duration")
        return self


UNITS = TypeAdapter(list[TranscriptUnit])


class NewRule(StrictModel):
    category: GrammarCategory
    summaryZh: Text
    formula: Text
    pointsZh: list[Text]
    pitfallsZh: list[Text]


class CodexGrammarNote(StrictModel):
    ruleId: Text
    title: Text
    explanationZh: Text
    highlightSpan: Text | None = None
    clozeTarget: Text | None = None
    clozeHintZh: str | None = None
    newRule: NewRule | None = None

    def public(self) -> LessonGrammarNote:
        return LessonGrammarNote(**self.model_dump(exclude={"newRule"}, exclude_none=True))


class CodexVocab(StrictModel):
    id: Text
    lemma: Text
    surfaceForms: list[Text] | None = None
    pos: Text
    morphology: str | None = None
    meaningZh: Text
    collocations: list[Collocation] | None = None

    def public(self) -> LessonVocabItem:
        return LessonVocabItem(**self.model_dump(exclude_none=True))


class CodexPassage(StrictModel):
    textDe: Text
    translationZh: Text
    vocab: list[CodexVocab]
    grammarNotes: list[CodexGrammarNote] = Field(default_factory=list)


class CodexSegment(CodexPassage):
    unit_ids: list[str]
    skeletonWords: list[Text]


class CodexListeningAnalysis(StrictModel):
    title: Text
    topic: Text
    segments: list[CodexSegment]


class CodexReadingAnalysis(CodexPassage):
    topic: Text


Analysis = CodexReadingAnalysis | CodexListeningAnalysis


def strict_json_schema(model: type[StrictModel]) -> dict:
    """All object members required, optional values represented by nullable unions."""
    schema = model.model_json_schema()

    def visit(node):
        if isinstance(node, dict):
            node.pop("default", None)
            if node.get("type") == "object":
                node["additionalProperties"] = False
                node["required"] = list(node["properties"])
            for value in node.values():
                visit(value)
        elif isinstance(node, list):
            for value in node:
                visit(value)

    visit(schema)
    return schema
