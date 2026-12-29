import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

from dvl_pipeline.alignment import build_lesson
from dvl_pipeline.errors import PublicationError
from dvl_pipeline.models import ContentIndex, GrammarRulesStore
from dvl_pipeline.publisher import INDEX, GRAMMAR, DirectoryKV, MoeKV, Publisher
from tests.fixtures import LISTEN, POST, READ, TEXT, UNITS, VIDEO


class MemoryKV:
    def __init__(self):
        self.data = {}
        self.writes = []
        self.fail = None

    def get(self, key):
        return self.data.get(key)

    def set(self, key, data):
        self.writes.append(key)
        if key == self.fail:
            raise PublicationError("interrupted write")
        self.data[key] = data


class PublishingTests(unittest.TestCase):
    def setUp(self):
        self.kv = MemoryKV()
        self.publisher = Publisher(self.kv)
        self.reading = build_lesson("R-001", POST, [], READ)
        self.listening = build_lesson("EP-01", VIDEO, UNITS, LISTEN)

    def publish(self, lesson, analysis):
        self.publisher.publish(self.publisher.prepare(self.publisher.read(), lesson, analysis))

    def test_allowlist_and_exact_moe_commands(self):
        run = Mock(return_value=SimpleNamespace(returncode=0, stdout=b"{}"))
        kv = MoeKV(runner=run)
        kv.set(INDEX, b'{"a":1}')
        self.assertEqual(run.call_args.args[0], ["moe", "kv", "set", "--app", "deutschlab", INDEX, "-"])
        self.assertEqual(run.call_args.kwargs["input"], b'{"a":1}')
        kv.get(GRAMMAR)
        self.assertEqual(run.call_args.args[0], ["moe", "kv", "get", "--app", "deutschlab", GRAMMAR])
        for key in ("state/progress", "state/grammar", "state/vocab", "content/lesson/../index",
                    "content/lesson/EP-01/abc", "content/other"):
            with self.assertRaises(ValueError):
                kv.get(key)
            with self.assertRaises(ValueError):
                kv.set(key, b"data")
        self.assertEqual(run.call_count, 2)

    def test_failed_get_is_never_mistaken_for_empty(self):
        run = Mock(return_value=SimpleNamespace(returncode=1, stderr=b"app not found"))
        kv = MoeKV(runner=run)
        with self.assertRaises(PublicationError):
            kv.get(INDEX)
        run.return_value.stderr = b"key not found"
        self.assertIsNone(kv.get(INDEX))
        run.return_value.stderr = b"moe: not_found (HTTP 404)\n"
        self.assertIsNone(kv.get(INDEX))
        flaky = Mock(side_effect=[
            SimpleNamespace(returncode=1, stderr=b"net/http: TLS handshake timeout\n", stdout=b""),
            SimpleNamespace(returncode=0, stderr=b"", stdout=b'{"ok":true}'),
        ])
        self.assertEqual(MoeKV(runner=flaky, attempts=3, backoff_sec=0).get(INDEX), b'{"ok":true}')
        self.assertEqual(flaky.call_count, 2)
        self.kv.data[GRAMMAR] = b"broken"
        with self.assertRaises(PublicationError):
            self.publisher.read()

    def test_order_verify_and_idempotence(self):
        self.publish(self.reading, READ)
        self.assertEqual(self.kv.writes, ["content/lesson/R-001", GRAMMAR, INDEX])
        self.publish(self.listening, LISTEN)
        self.publish(self.listening, LISTEN)
        rule, = GrammarRulesStore.model_validate_json(self.kv.get(GRAMMAR)).rules
        self.assertEqual([o.id for o in rule.occurrences], ["occ-R-001-G-01", "occ-EP-01-1-G-01"])
        self.assertEqual(rule.occurrences[1].segmentIndex, 1)
        index = ContentIndex.model_validate_json(self.kv.get(INDEX))
        self.assertEqual([r.id for r in index.lessons], ["EP-01", "R-001"])
        self.assertEqual(index.lessons[0].searchText, TEXT + " Es geht.")
        self.assertEqual(index.lessons[1].searchText, TEXT)
        self.assertEqual(index.currentIssue.readingId, "R-001")
        self.assertEqual(index.currentIssue.listeningId, "EP-01")
        self.assertEqual(index.currentIssue.number, 1)
        self.assertNotIn("newRule", self.kv.get("content/lesson/R-001").decode())

    def test_backfill_date_and_issue_increment(self):
        self.publish(self.reading, READ)
        self.listening.date = "2026-12-10"
        self.publish(self.listening, LISTEN)
        index = self.publisher.read().index
        self.assertEqual(index.lessons[0].id, "R-001")
        self.assertEqual(index.currentIssue.date, self.reading.date)
        new = build_lesson("EP-02", VIDEO.model_copy(update={"published": "2026-12-17"}),
                           UNITS, LISTEN)
        self.publish(new, LISTEN)
        self.assertEqual(self.publisher.read().index.currentIssue.number, 2)

    def test_non_colliding_id_drop_examples_and_promote_reused_rules(self):
        self.reading.isExample = True
        self.publish(self.reading, READ)
        catalog = self.publisher.read().catalog
        rule = catalog.rules[0]
        rule.isExample = True
        catalog.rules.append(rule.model_copy(update={"id": "G-02", "title": "Other"}))
        self.kv.data[GRAMMAR] = catalog.json_bytes()
        self.kv.data["content/lesson/R-002"] = b"orphan"
        self.publisher.drop_example = True
        snapshot = self.publisher.read()
        self.assertEqual(self.publisher.allocate("reading", snapshot.index), "R-003")
        self.assertEqual(self.publisher.allocate("listening", snapshot.index), "EP-01")
        self.publish(self.listening, LISTEN)
        result = self.publisher.read()
        self.assertEqual([l.id for l in result.index.lessons], ["EP-01"])
        self.assertIsNone(result.index.currentIssue.readingId)
        promoted, = result.catalog.rules
        self.assertFalse(promoted.isExample)
        self.assertEqual([o.lessonId for o in promoted.occurrences], ["EP-01"])
        self.assertEqual(self.kv.get("content/lesson/R-002"), b"orphan")

    def test_matching_title_conflict_and_duplicate_spans(self):
        self.publish(self.reading, READ)
        modified = LISTEN.model_copy(deep=True)
        note = modified.segments[0].grammarNotes[0]
        note.ruleId = "G-02"
        with self.assertRaisesRegex(ValueError, "use G-01"):
            self.publisher.prepare(self.publisher.read(), self.listening, modified)
        note.ruleId = "G-01"
        note.title = "Other"
        with self.assertRaisesRegex(ValueError, "already"):
            self.publisher.prepare(self.publisher.read(), self.listening, modified)
        self.listening.segments[0].grammarNotes *= 2
        self.publish(self.listening, LISTEN)
        self.assertEqual(len(self.publisher.read().catalog.rules[0].occurrences), 2)

    def test_preflight_guard_and_no_collision_overwrite(self):
        self.publish(self.reading, READ)
        self.reading.translationZh = "不同"
        with self.assertRaisesRegex(PublicationError, "overwrite"):
            self.publish(self.reading, READ)
        self.listening.title = "字" * 400_000
        with self.assertRaisesRegex(ValueError, "UTF-8"):
            self.publish(self.listening, LISTEN)
        self.assertEqual(len(self.kv.writes), 3)

    def test_readback_mismatch_never_exposes_index(self):
        prepared = self.publisher.prepare(self.publisher.read(), self.reading, READ)
        self.kv.get = lambda key: None
        with self.assertRaisesRegex(PublicationError, "mismatch"):
            self.publisher.publish(prepared)
        self.assertEqual(self.kv.writes, ["content/lesson/R-001"])

    def test_dry_run_overlay_preserves_upstream(self):
        self.publish(self.reading, READ)
        snapshot = self.kv.data.copy()
        with tempfile.TemporaryDirectory() as folder:
            local = DirectoryKV(Path(folder), self.kv)
            self.publisher = Publisher(local)
            self.publish(self.listening, LISTEN)
            for key in ("content/lesson/EP-01", INDEX, GRAMMAR):
                self.assertTrue((Path(folder) / (key + ".json")).exists())
            self.assertEqual(len(json.loads(local.get(INDEX))["lessons"]), 2)
            self.assertEqual(self.kv.data, snapshot)
            self.assertEqual(len(self.kv.writes), 3)
