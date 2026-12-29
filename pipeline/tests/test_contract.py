import json
import re
import unittest
from pathlib import Path

from pydantic import ValidationError

from dvl_pipeline import models as m
from dvl_pipeline.alignment import align_segments, build_lesson
from dvl_pipeline.publisher import summarize
from dvl_pipeline.validator import KV_LIMIT, token_overlap, validated_bytes
from tests.fixtures import LISTEN, NOW, POST, READ, TEXT, UNITS, VIDEO

ROOT = Path(__file__).resolve().parents[2]


class ContractTests(unittest.TestCase):
    def test_documented_examples_round_trip(self):
        all_examples = re.findall(r"```json\s*([\s\S]*?)```", (ROOT / "SCHEMA.md").read_text())
        examples = [
            ex for ex in all_examples
            if json.loads(ex).get("schemaVersion") == 1
        ]
        models = [m.ContentIndex, m.ReadingLesson, m.ListeningLesson, m.GrammarRulesStore]
        self.assertGreaterEqual(len(examples), len(models))
        for model, example in zip(models, examples):
            payload = model.model_validate_json(example)
            self.assertEqual(json.loads(payload.json_bytes()), json.loads(example))

    def test_frontend_fields_and_optionality(self):
        ts = (ROOT / "src/lib/types.ts").read_text()
        for model in (m.ContentIndex, m.CurrentIssueMeta, m.LessonSummary, m.ReadingLesson,
                      m.ListeningLesson, m.ListeningSegment, m.LessonVocabItem,
                      m.LessonGrammarNote, m.GrammarRulesStore, m.GrammarRule,
                      m.GrammarOccurrence, m.GrammarCustomDrill):
            match = re.search(
                r"interface " + model.__name__ + r"(?:\s+extends\s+[^{]+)?\s*\{([^\n]*[\s\S]*?)\n\}",
                ts,
            )
            self.assertIsNotNone(match, f"Missing TS interface {model.__name__}")
            flags = {key: not optional for key, optional in
                     re.findall(r"^  (\w+)(\??):", match[1], re.M)}
            expected = {k: f.is_required() for k, f in model.model_fields.items()}
            for key, is_req in expected.items():
                self.assertIn(key, flags, f"{model.__name__}.{key} missing from src/lib/types.ts")
                self.assertEqual(
                    flags[key],
                    is_req,
                    f"{model.__name__}.{key} optionality mismatch in src/lib/types.ts",
                )

    def test_strict_recursive_output_schema(self):
        def check(value):
            if isinstance(value, dict):
                self.assertNotIn("default", value)
                if value.get("type") == "object":
                    self.assertIs(value["additionalProperties"], False)
                    self.assertEqual(value["required"], list(value["properties"]))
                for child in value.values():
                    check(child)
            elif isinstance(value, list):
                for child in value:
                    check(child)

        for model in (m.CodexListeningAnalysis, m.CodexReadingAnalysis):
            schema = m.strict_json_schema(model)
            check(schema)
            self.assertNotIn("startSec", json.dumps(schema))
            self.assertNotIn("endSec", json.dumps(schema))

    def test_strict_no_extras_nulls_or_coercion(self):
        lesson = build_lesson("R-007", POST, [], READ)
        data = json.loads(lesson.json_bytes())
        self.assertNotIn("newRule", data["grammarNotes"][0])
        self.assertNotIn("morphology", data["vocab"][0])
        for invalid in (dict(exercises=[]), dict(wordCount="4"), dict(sourceLabel=None),
                        dict(schemaVersion=True), dict(date="2026-02-30"), dict(id="EP-01")):
            with self.subTest(invalid=invalid), self.assertRaises(ValidationError):
                m.ReadingLesson.model_validate(data | invalid)
        with self.assertRaises(ValidationError):
            m.NewRule(**(READ.grammarNotes[0].newRule.model_dump() | {"category": "other"}))

    def test_utf8_limit_is_exclusive(self):
        summary = summarize(build_lesson("R-001", POST, [], READ))
        index = m.ContentIndex(schemaVersion=1, updatedAt=NOW, lessons=[summary])
        summary.searchText = "汉字"
        summary.searchText += "x" * (KV_LIMIT - len(index.json_bytes()) - 1)
        self.assertEqual(len(validated_bytes(index)), KV_LIMIT-1)
        summary.searchText += "!"
        with self.assertRaisesRegex(ValueError, "1048576"):
            validated_bytes(index)

    def test_valid_reading_without_notes_or_timestamp(self):
        analysis = READ.model_copy(update={"grammarNotes": []})
        post = POST.model_copy(update={"published": "2026-01-01"})
        lesson = build_lesson("R-001", post, [], analysis)
        self.assertEqual(lesson.kind, "short")
        self.assertEqual(lesson.wordCount, 4)
        self.assertEqual(summarize(lesson).searchText, TEXT)
        self.assertNotIn("publishedAt", json.loads(lesson.json_bytes()))

    def test_tweet_must_be_exact(self):
        with self.assertRaisesRegex(ValueError, "exactly"):
            build_lesson("R-001", POST, [], READ.model_copy(update={"textDe": TEXT + " "}))

    def test_spans_and_forms(self):
        for key in ["highlightSpan", "clozeTarget", "surfaceForms"]:
            analysis = READ.model_copy(deep=True)
            if key == "surfaceForms":
                analysis.vocab[0].surfaceForms = ["änder"]
            else:
                setattr(analysis.grammarNotes[0], key, "Erfindung")
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, key):
                build_lesson("R-001", POST, [], analysis)


class AlignmentTests(unittest.TestCase):
    def test_seconds_and_one_based_ids(self):
        lesson = build_lesson("EP-09", VIDEO, UNITS, LISTEN)
        self.assertEqual([(s.index, s.id, s.startSec, s.endSec) for s in lesson.segments],
                         [(1, "EP-09#01", 0, 4.75), (2, "EP-09#02", 5, 7.25)])
        self.assertEqual(summarize(lesson).searchText, TEXT + " Es geht.")
        for invalid in ({"index": 0}, {"id": "EP-09#02"}, {"endSec": 0},
                        {"startSec": 10}, {"startSec": float("nan")}):
            data = json.loads(lesson.segments[0].json_bytes())
            with self.assertRaises(ValidationError):
                m.ListeningSegment.model_validate(data | invalid)

    def test_coverage_rejects_reordering_duplicates_unknown_and_gaps(self):
        for ids in ([], ["u001", "u001"], ["u002", "u001"], ["u001", "xx"], ["u002"]):
            analysis = LISTEN.model_copy(deep=True)
            analysis.segments[0].unit_ids = ids
            with self.subTest(ids=ids), self.assertRaisesRegex(ValueError, "expected"):
                align_segments("EP-01", UNITS, analysis)
        truncated = LISTEN.model_copy(update={"segments": LISTEN.segments[:1]})
        with self.assertRaisesRegex(ValueError, "missing units"):
            align_segments("EP-01", UNITS, truncated)
        with self.assertRaisesRegex(ValueError, "duplicate"):
            align_segments("EP-01", UNITS + UNITS[:1], LISTEN)
        with self.assertRaisesRegex(ValueError, "out of order"):
            align_segments("EP-01", UNITS[::-1], LISTEN)

    def test_small_overlap_clamped_and_large_rejected(self):
        shifted = [*UNITS[:2], UNITS[2].model_copy(update={"start_sec": 4.70})]
        first, second = align_segments("EP-01", shifted, LISTEN)
        self.assertEqual(first.endSec, second.startSec)
        self.assertEqual((first.startSec, second.endSec), (0, 7.25))
        shifted[2].start_sec = 4.69
        with self.assertRaisesRegex(ValueError, "overlap"):
            align_segments("EP-01", shifted, LISTEN)

    def test_token_faithfulness(self):
        self.assertEqual(token_overlap("Ändern wir's!", "ändern wir s"), 1.0)
        for text in ("Das lässt.", "Das lässt sich ganz und gar nicht ändern.", "Fantasie"):
            analysis = LISTEN.model_copy(deep=True)
            analysis.segments[0].textDe = text
            with self.assertRaisesRegex(ValueError, "token overlap"):
                align_segments("EP-01", UNITS, analysis)
