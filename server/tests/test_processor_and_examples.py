"""Tests for German/Japanese alignment, v1 backward compatibility, grammar registry, and starter examples."""
from __future__ import annotations

import re
import wave
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier

import pytest

from lingualab_server import examples, kv
from lingualab_server.db import Database
from lingualab_server.examples import EXAMPLE_AUDIO_FILENAME, clear_examples, seed_examples
from lingualab_server.models import (
    AnalysisGrammarNote,
    AnalysisVocab,
    Collocation,
    ListeningAnalysis,
    ListeningSegmentAnalysis,
    NewRuleMeta,
    RawReadingSource,
    ReadingAnalysis,
    TranscriptUnit,
)
from lingualab_server.processor import (
    GRAMMAR_KEY,
    INDEX_KEY,
    align_segments,
    delete_lesson,
    publish_reading,
    token_overlap,
)
from lingualab_server.profiles import load_profiles


def test_german_and_japanese_alignment(tmp_path: Path):
    db = Database(tmp_path / "align_data")
    db.initialize()
    profiles = load_profiles(db)

    # German whitespace alignment (>= 0.85 passes, small overlap <= 0.05s splits midpoint)
    de_units = [
        TranscriptUnit(unit_id="u001", start_sec=0.0, end_sec=2.04, text="Heute sprechen wir über Energie"),
        TranscriptUnit(unit_id="u002", start_sec=2.00, end_sec=4.00, text="und nachhaltige Städte in Europa"),
    ]
    de_analysis = ListeningAnalysis(
        title="Energie",
        topic="Energie",
        segments=[
            ListeningSegmentAnalysis(
                unit_ids=["u001"],
                text="Heute sprechen wir über Energie.",
                translation="今天我们谈论能源。",
                skeletonWords=["Energie"],
            ),
            ListeningSegmentAnalysis(
                unit_ids=["u002"],
                text="Und nachhaltige Städte in Europa!",
                translation="以及欧洲的可持续城市！",
                skeletonWords=["Städte"],
            ),
        ],
    )
    de_segs = align_segments("EP-01", de_units, de_analysis, profiles["de"])
    assert len(de_segs) == 2
    assert de_segs[0].endSec == de_segs[1].startSec == 2.02

    # Low overlap rejected
    bad_de = ListeningAnalysis(
        title="Bad",
        topic="Energie",
        segments=[
            ListeningSegmentAnalysis(
                unit_ids=["u001", "u002"],
                text="Völlig anderer Satz ohne Übereinstimmung.",
                translation="完全不同的句子。",
            )
        ],
    )
    with pytest.raises(ValueError, match="overlap"):
        align_segments("EP-01", de_units, bad_de, profiles["de"])

    # Japanese CJK segmenter alignment ignores punctuation & whitespace
    ja_units = [
        TranscriptUnit(unit_id="u001", start_sec=0.0, end_sec=2.5, text="朝の静かな喫茶店で"),
        TranscriptUnit(unit_id="u002", start_sec=2.5, end_sec=5.0, text="ノートに予定を書きます"),
    ]
    assert token_overlap(
        "朝の静かな喫茶店でノートに予定を書きます",
        "朝の静かな喫茶店で、ノートに予定を書きます。",
        "segmenter",
    ) == 1.0
    ja_analysis = ListeningAnalysis(
        title="朝の習慣",
        topic="暮らし",
        segments=[
            ListeningSegmentAnalysis(
                unit_ids=["u001", "u002"],
                text="朝の静かな喫茶店で、ノートに予定を書きます。",
                translation="在清晨安静的咖啡馆里把计划写进笔记本。",
                vocab=[
                    AnalysisVocab(
                        id="喫茶店",
                        lemma="喫茶店",
                        reading="きっさてん",
                        surfaceForms=["喫茶店"],
                        pos="名詞",
                        meaning="咖啡馆",
                    )
                ],
            )
        ],
    )
    ja_segs = align_segments("EP-02", ja_units, ja_analysis, profiles["ja"])
    assert len(ja_segs) == 1
    assert ja_segs[0].startSec == 0.0 and ja_segs[0].endSec == 5.0


def test_v1_backward_compat_preserved_on_new_v2_publish(tmp_path: Path):
    db = Database(tmp_path / "compat_data")
    db.initialize()
    profiles = load_profiles(db)

    # Seed legacy v1 German payloads directly into kv_app
    legacy_lesson = {
        "schemaVersion": 1,
        "id": "R-001",
        "type": "reading",
        "kind": "short",
        "date": "2025-12-01",
        "sourceName": "Legacy Source",
        "sourcePlatform": "X",
        "topic": "Politik",
        "wordCount": 5,
        "textDe": "Das Gesetz wurde gestern verabschiedet.",
        "translationZh": "该法案于昨日通过。",
        "vocab": [
            {
                "id": "verabschieden",
                "lemma": "verabschieden",
                "surfaceForms": ["verabschiedet"],
                "pos": "Verb",
                "meaningZh": "通过（法案）",
                "collocations": [{"de": "ein Gesetz verabschieden", "zh": "通过一项法案"}],
            }
        ],
        "grammarNotes": [
            {
                "ruleId": "G-01",
                "title": "Vorgangspassiv Präteritum",
                "explanationZh": "过去时过程被动语态",
                "highlightSpan": "wurde gestern verabschiedet",
                "clozeTarget": "wurde",
                "clozeHintZh": "werden 过去时",
            }
        ],
        "isExample": False,
    }
    legacy_index = {
        "schemaVersion": 1,
        "updatedAt": "2025-12-01T10:00:00.000Z",
        "currentIssue": {"number": 1, "date": "2025-12-01", "readingId": "R-001"},
        "lessons": [
            {
                "id": "R-001",
                "type": "reading",
                "date": "2025-12-01",
                "title": "Das Gesetz wurde gestern verabschiedet.",
                "leadText": "Das Gesetz wurde gestern verabschiedet.",
                "topic": "Politik",
                "sourceName": "Legacy Source",
                "sourcePlatform": "X",
                "wordCount": 5,
                "keywordCount": 1,
                "isExample": False,
            }
        ],
    }
    legacy_grammar = {
        "schemaVersion": 1,
        "updatedAt": "2025-12-01T10:00:00.000Z",
        "rules": [
            {
                "id": "G-01",
                "title": "Vorgangspassiv Präteritum",
                "category": "passive_alt",
                "summaryZh": "过程被动过去时",
                "formula": "wurde + Partizip II",
                "pointsZh": ["强调过去发生的动作"],
                "pitfallsZh": ["不要与状态被动混淆"],
                "occurrences": [
                    {
                        "id": "occ-R-001-G-01",
                        "lessonId": "R-001",
                        "lessonType": "reading",
                        "sentenceDe": "Das Gesetz wurde gestern verabschiedet.",
                        "translationZh": "该法案于昨日通过。",
                        "highlightSpan": "wurde gestern verabschiedet",
                        "clozeTarget": "wurde",
                        "clozeHintZh": "werden 过去时",
                    }
                ],
                "isExample": False,
            }
        ],
    }
    with db.connect(write=True) as con:
        kv.put(con, "content/lesson/R-001", legacy_lesson)
        kv.put(con, INDEX_KEY, legacy_index)
        kv.put(con, GRAMMAR_KEY, legacy_grammar)

    # Publish a new v2 Japanese reading lesson whose LLM suggested "G-01" (must auto-allocate G-02!)
    ja_src = RawReadingSource(
        title="電車と読書",
        text="通勤電車の中で毎日少しずつ本を読むようにしている。",
        source_name="Manual",
        source_platform="Text",
        published="2026-01-16",
        target_lang="ja",
        native_lang="zh-CN",
    )
    ja_analysis = ReadingAnalysis(
        title="電車と読書",
        topic="習慣",
        text=ja_src.text,
        translation="我尽量每天在通勤电车上读一点书。",
        vocab=[
            AnalysisVocab(
                id="通勤電車",
                lemma="通勤電車",
                reading="つうきんでんしゃ",
                surfaceForms=["通勤電車"],
                pos="名詞",
                meaning="通勤电车",
                collocations=[Collocation(target="通勤電車に乗る", native="乘通勤电车")],
            )
        ],
        grammarNotes=[
            AnalysisGrammarNote(
                ruleId="G-01",
                title="〜ようにしている",
                explanation="表示有意识地坚持某种习惯。",
                highlightSpan="読むようにしている",
                clozeTarget="ようにしている",
                newRule=NewRuleMeta(
                    category="expressions_nuance",
                    summary="表达努力保持某种日常习惯。",
                    formula="V辞書形＋ようにしている",
                    points=["强调主观努力养成的习惯"],
                    pitfalls=[],
                ),
            )
        ],
    )
    published = publish_reading(db, ja_src, ja_analysis, profiles["ja"])
    assert published.id == "R-002"
    assert published.schemaVersion == 2
    assert published.targetLang == "ja"
    assert published.grammarNotes and published.grammarNotes[0].ruleId == "G-02"

    # Verify legacy R-001 lesson JSON is 100% untouched in SQLite
    with db.connect() as con:
        r1 = kv.get(con, "content/lesson/R-001")["value"]
        r2 = kv.get(con, "content/lesson/R-002")["value"]
        idx = kv.get(con, INDEX_KEY)["value"]
        gram = kv.get(con, GRAMMAR_KEY)["value"]

    assert r1 == legacy_lesson
    assert r2["schemaVersion"] == 2
    assert "text" in r2 and "textDe" not in r2
    assert r2["vocab"][0]["collocations"] == [{"target": "通勤電車に乗る", "native": "乘通勤电车"}]
    assert [l["id"] for l in idx["lessons"]] == ["R-002", "R-001"]
    assert idx["lessons"][1]["targetLang"] == "de"
    assert idx["lessons"][0]["targetLang"] == "ja"
    assert len(gram["rules"]) == 2
    assert {r["id"]: r["targetLang"] for r in gram["rules"]} == {"G-01": "de", "G-02": "ja"}

    # Publishing a 3rd Japanese lesson reusing the same grammar title reuses G-02!
    ja_src2 = RawReadingSource(
        title="朝の散歩",
        text="毎朝二十分歩くようにしている。",
        source_name="Manual",
        source_platform="Text",
        published="2026-01-17",
        target_lang="ja",
        native_lang="zh-CN",
    )
    ja_analysis2 = ReadingAnalysis(
        title="朝の散歩",
        topic="健康",
        text=ja_src2.text,
        translation="我尽量每天早上散步二十分钟。",
        vocab=[],
        grammarNotes=[
            AnalysisGrammarNote(
                ruleId="G-99",
                title="〜ようにしている",
                explanation="再次出现习惯表达。",
                highlightSpan="歩くようにしている",
                clozeTarget="ようにしている",
            )
        ],
    )
    published3 = publish_reading(db, ja_src2, ja_analysis2, profiles["ja"])
    assert published3.id == "R-003"
    assert published3.grammarNotes and published3.grammarNotes[0].ruleId == "G-02"

    with db.connect() as con:
        gram2 = kv.get(con, GRAMMAR_KEY)["value"]
    g2 = next(r for r in gram2["rules"] if r["id"] == "G-02")
    assert len(g2["occurrences"]) == 2

    # Deleting R-003 keeps G-02 (still used by R-002); deleting R-002 prunes G-02!
    assert delete_lesson(db, "R-003") is True
    assert delete_lesson(db, "R-002") is True
    with db.connect() as con:
        gram3 = kv.get(con, GRAMMAR_KEY)["value"]
    assert [r["id"] for r in gram3["rules"]] == ["G-01"]


def test_seed_and_clear_examples_all_five_languages(tmp_path: Path):
    db = Database(tmp_path / "examples_data")
    db.initialize()
    profiles = load_profiles(db)

    # First publish a real lesson so we verify clear_examples preserves real lessons
    real_src = RawReadingSource(
        title="Real Lesson",
        text="Real content stays safe forever.",
        source_name="User",
        source_platform="Text",
        published="2026-01-20",
        target_lang="en",
        native_lang="zh-CN",
    )
    real_analysis = ReadingAnalysis(
        title="Real Lesson",
        topic="General",
        text=real_src.text,
        translation="真实内容永久保留。",
        vocab=[],
        grammarNotes=[],
    )
    real_lesson = publish_reading(db, real_src, real_analysis, profiles["en"])

    # Seed all 5 languages + 1 EN listening lesson with bundled speech
    seeded = seed_examples(db)
    assert len(seeded) == 6
    wav_path = db.media / EXAMPLE_AUDIO_FILENAME
    assert wav_path.is_file()
    with wave.open(str(wav_path), "rb") as wf:
        assert wf.getnchannels() == 1
        assert wf.getframerate() == 24000
        assert wf.getnframes() > 0

    with db.connect() as con:
        idx = kv.get(con, INDEX_KEY)["value"]
        example_rows = [l for l in idx["lessons"] if l.get("isExample")]
        assert {l["targetLang"] for l in example_rows if l["type"] == "reading"} == {"de", "en", "ja", "fr", "es"}
        listening_rows = [l for l in example_rows if l["type"] == "listening"]
        assert len(listening_rows) == 1
        ep_data = kv.get(con, f"content/lesson/{listening_rows[0]['id']}")["value"]
        assert ep_data["media"]["kind"] == "audio"
        assert ep_data["media"]["audioUrl"] == f"/api/media/{EXAMPLE_AUDIO_FILENAME}"
        assert ep_data["youtubeId"] == ""

        # Check the published vocab, including the English listening segments.
        gendered_nouns = {}
        kana_readings = {}
        for row in example_rows:
            code = row["targetLang"]
            gender = profiles[code].articleGender
            lesson = kv.get(con, f"content/lesson/{row['id']}")["value"]
            for passage in lesson.get("segments", [lesson]):
                assert passage["vocab"]
                for item in passage["vocab"]:
                    if code == "ja":
                        kana_readings[item["lemma"]] = item["reading"]
                        continue
                    assert "reading" not in item
                    if gender and item["pos"] in {"Nomen", "nom", "sustantivo"}:
                        matches = [rule.code for rule in gender.articles if re.match(rule.pattern, item["lemma"])]
                        gendered_nouns[item["id"]] = (item["lemma"], matches)
        assert kana_readings == {
            "書き出す": "かきだす", "向き合う": "むきあう", "整理する": "せいりする",
        }
        assert gendered_nouns == {
            "der-treffpunkt": ("der Treffpunkt", ["M"]),
            "la-convivialite": ("la convivialité", ["F"]),
            "le-quartier": ("le quartier", ["M"]),
            "la-rutina": ("la rutina", ["F"]),
        }

    # Second call is idempotent
    assert seed_examples(db) == []

    # Clear removes examples and WAV while keeping the real lesson intact
    removed = clear_examples(db)
    assert len(removed) == 6
    assert not wav_path.exists()
    with db.connect() as con:
        idx_after = kv.get(con, INDEX_KEY)["value"]
        assert [l["id"] for l in idx_after["lessons"]] == [real_lesson.id]
        gram_after = kv.get(con, GRAMMAR_KEY)["value"]
        assert gram_after["rules"] == []


def test_seed_examples_deduplicates_concurrent_requests(tmp_path):
    # Make both requests reach their first write together, even on a fast runner.
    ready = Barrier(2, timeout=10)

    class SynchronizedDatabase(Database):
        first_write = True

        def connect(self, *, write=False):
            if write and self.first_write:
                self.first_write = False
                ready.wait()
            return super().connect(write=write)

    db = Database(tmp_path)
    db.initialize()
    with ThreadPoolExecutor(max_workers=2) as pool:
        calls = [pool.submit(seed_examples, SynchronizedDatabase(tmp_path), ["en", "en"]) for _ in range(2)]
        assert sorted(call.result() for call in calls) == [[], ["R-001", "EP-01"]]
    with db.connect() as con:
        assert len(kv.get(con, INDEX_KEY)["value"]["lessons"]) == 2
        assert all(len(rule["occurrences"]) == 1 for rule in kv.get(con, GRAMMAR_KEY)["value"]["rules"])
    assert (db.media / EXAMPLE_AUDIO_FILENAME).is_file()


def test_clear_examples_preserves_unrelated_and_reused_real_rules(tmp_path):
    db = Database(tmp_path)
    db.initialize()
    seed_examples(db, ["de"])
    with db.connect(write=True) as con:
        grammar = kv.get(con, GRAMMAR_KEY)["value"]
        reused = grammar["rules"][0]
        reused["isExample"] = False
        unrelated = {**reused, "id": "G-77", "title": "Standalone rule", "occurrences": []}
        grammar["rules"].extend([unrelated, {**unrelated, "id": "G-78", "isExample": True}])
        kv.put(con, GRAMMAR_KEY, grammar)
    assert clear_examples(db) == ["R-001"]
    with db.connect() as con:
        remaining = kv.get(con, GRAMMAR_KEY)["value"]["rules"]
        assert remaining == [{**reused, "occurrences": []}, unrelated]


def test_clear_examples_rechecks_wav_if_reseeded_after_commit(tmp_path, monkeypatch):
    db = Database(tmp_path)
    db.initialize()
    original = seed_examples(db, ["en"])
    unlink = examples.unlink_unused_media

    def reseed_before_unlink(db, candidates):
        assert len(seed_examples(db, ["en"])) == 2
        unlink(db, candidates)

    monkeypatch.setattr(examples, "unlink_unused_media", reseed_before_unlink)
    assert set(clear_examples(db)) == set(original)
    assert (db.media / EXAMPLE_AUDIO_FILENAME).is_file()
    assert seed_examples(db, ["en"]) == []


def test_starter_locales_and_narration(tmp_path, monkeypatch):
    for native, expected in [("fr-FR", "fr"), ("ja", "ja"), ("de", "de"), ("es", "es"), ("en", "en"), ("ko", "en")]:
        monkeypatch.setenv("DEFAULT_NATIVE_LANG", native)
        db = Database(tmp_path / native)
        db.initialize()
        assert len(seed_examples(db)) == 6
        with db.connect() as con:
            for row in kv.get(con, INDEX_KEY)["value"]["lessons"]:
                lesson = kv.get(con, f"content/lesson/{row['id']}")["value"]
                assert lesson["nativeLang"] == expected
                if row["type"] == "listening":
                    assert lesson["durationSec"] == 19
                    assert [s["endSec"] for s in lesson["segments"]] == [5.8, 12.6, 19]
                    if expected == "fr":
                        assert lesson["segments"][0]["translation"].startswith("Réserver")
