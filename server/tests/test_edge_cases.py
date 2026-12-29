"""Additional edge-case tests: async JobWorker, retries, upload limits, SSRF redirects, v1 listening, and empty POST bodies."""
from __future__ import annotations

import socket
import time
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from conftest import DeterministicMockAnalyzer, api_client, make_test_wav_bytes, setup_owner
from lingualab_server import kv
from lingualab_server.asr import acquire_youtube_transcript
from lingualab_server.config import mask_secret
from lingualab_server.db import Database
from lingualab_server.importers import safe_http_get
from lingualab_server.llm import AnalysisError
from lingualab_server.models import (
    AnalysisGrammarNote,
    LESSON,
    ListeningLesson,
    RawReadingSource,
    ReadingAnalysis,
    TranscriptUnit,
)
from lingualab_server.processor import delete_lesson
from lingualab_server.profiles import load_profiles
from lingualab_server.worker import process_job


def test_mask_secret_variants():
    assert mask_secret(None) == ""
    assert mask_secret("") == ""
    assert mask_secret("abc") == "****"
    assert mask_secret("abcd") == "****"
    assert mask_secret("12345678") == "12...78"
    assert mask_secret("sk-proj-abcdef1234") == "sk-...1234"


def test_ssrf_blocks_redirect_to_private_ip(monkeypatch, clean_env):
    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda host, port, type=0: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port))],
    )

    def redir_handler(req: httpx.Request) -> httpx.Response:
        return httpx.Response(302, headers={"location": "http://127.0.0.1:8080/internal"})

    client = httpx.Client(transport=httpx.MockTransport(redir_handler))
    with pytest.raises(ValueError, match="non-public"):
        safe_http_get("https://example.com/start", client=client)


def test_v1_listening_lesson_compat_and_delete(tmp_path: Path):
    db = Database(tmp_path / "v1_listen")
    db.initialize()
    legacy_ep = {
        "schemaVersion": 1,
        "id": "EP-01",
        "type": "listening",
        "date": "2025-11-10",
        "sourceName": "Legacy YT",
        "sourcePlatform": "YouTube",
        "youtubeId": "dQw4w9WgXcQ",
        "title": "Alte Episode",
        "topic": "Alltag",
        "durationSec": 10.0,
        "segments": [
            {
                "index": 1,
                "id": "EP-01#01",
                "startSec": 0.0,
                "endSec": 5.0,
                "textDe": "Willkommen zurück.",
                "translationZh": "欢迎回来。",
            }
        ],
    }
    parsed = LESSON.validate_python(legacy_ep)
    assert isinstance(parsed, ListeningLesson)
    assert parsed.targetLang == "de"
    assert parsed.media.kind == "youtube"
    assert parsed.media.youtubeId == "dQw4w9WgXcQ"
    assert parsed.segments[0].text == "Willkommen zurück."

    with db.connect(write=True) as con:
        kv.put(con, "content/lesson/EP-01", legacy_ep)
    assert delete_lesson(db, "EP-01") is True


def test_empty_body_seed_subset_and_invites(owner_client: TestClient):
    # POST /api/studio/invites with no body at all
    inv = owner_client.post("/api/studio/invites")
    assert inv.status_code == 201
    assert inv.json()["invite"]["maxUses"] == 1

    # POST /api/studio/examples/seed with subset languages
    s1 = owner_client.post("/api/studio/examples/seed", json={"languages": ["de", "ja"]})
    assert s1.status_code == 200
    assert len(s1.json()["seeded"]) == 2

    # POST /api/studio/examples/seed with NO body seeds remaining 3 readings + 1 EN listening = 4
    s2 = owner_client.post("/api/studio/examples/seed")
    assert s2.status_code == 200
    assert len(s2.json()["seeded"]) == 4


def test_audio_upload_limits_and_bad_format(owner_client: TestClient, monkeypatch):
    # Unsupported file extension & MIME -> 400
    bad = owner_client.post(
        "/api/studio/import/audio",
        data={"title": "Bad", "targetLang": "en", "nativeLang": "zh-CN"},
        files={"file": ("malware.exe", b"MZ\x90\x00", "application/octet-stream")},
    )
    assert bad.status_code == 400

    # File exceeding MAX_UPLOAD_BYTES -> 413
    monkeypatch.setenv("MAX_UPLOAD_BYTES", "100")
    big = owner_client.post(
        "/api/studio/import/audio",
        data={"title": "Big", "targetLang": "en", "nativeLang": "zh-CN"},
        files={"file": ("big.wav", make_test_wav_bytes(1.0), "audio/wav")},
    )
    assert big.status_code == 413


def test_worker_validation_retry_and_failure_recording(owner_client: TestClient):
    db = owner_client.app.state.db

    class FlakySpanAnalyzer(DeterministicMockAnalyzer):
        def __init__(self):
            super().__init__()
            self.attempts = 0

        def analyze_reading(self, source: RawReadingSource, profile, catalog, feedback=""):
            self.attempts += 1
            if self.attempts == 1:
                return ReadingAnalysis(
                    title=source.title,
                    topic="Test",
                    text=source.text,
                    translation="翻译",
                    vocab=[],
                    grammarNotes=[
                        AnalysisGrammarNote(
                            ruleId="G-01",
                            title="Bad Span Rule",
                            explanation="Oops",
                            highlightSpan="NOT_IN_TEXT",
                            clozeTarget="NOT_IN_TEXT",
                        )
                    ],
                )
            assert "NOT_IN_TEXT" in feedback
            return super().analyze_reading(source, profile, catalog, feedback)

    flaky = FlakySpanAnalyzer()
    r = owner_client.post(
        "/api/studio/import/text",
        json={"text": "Simple test sentence.", "title": "Retry", "targetLang": "en", "nativeLang": "zh-CN"},
    )
    assert r.status_code == 202
    done = process_job(db, r.json()["job"]["id"], analyzer_factory=lambda _cfg: flaky)
    assert done["status"] == "succeeded"
    assert flaky.attempts == 2

    # Failing analyzer records status='failed' and error string cleanly
    class BrokenAnalyzer:
        def analyze_reading(self, *args, **kwargs):
            raise AnalysisError("API quota exceeded")

    r2 = owner_client.post(
        "/api/studio/import/text",
        json={"text": "Another test sentence.", "title": "Fail", "targetLang": "en", "nativeLang": "zh-CN"},
    )
    failed = process_job(db, r2.json()["job"]["id"], analyzer_factory=lambda _cfg: BrokenAnalyzer())
    assert failed["status"] == "failed"
    assert "API quota exceeded" in (failed["error"] or "")
    assert failed["finishedAt"] is not None


def test_async_job_worker_end_to_end(app_factory, tmp_path: Path):
    app = app_factory(data_dir=tmp_path / "live_worker_data", enable_worker=True)
    with api_client(app) as tc:
        setup_owner(tc, "admin")
        r = tc.post(
            "/api/studio/import/text",
            json={"text": "Async worker handles this cleanly.", "title": "Async", "targetLang": "en", "nativeLang": "zh-CN"},
        )
        assert r.status_code == 202
        job_id = r.json()["job"]["id"]

        deadline = time.monotonic() + 5.0
        final = None
        while time.monotonic() < deadline:
            cur = tc.get(f"/api/studio/jobs/{job_id}").json()["job"]
            if cur["status"] in ("succeeded", "failed"):
                final = cur
                break
            time.sleep(0.05)

        assert final is not None
        assert final["status"] == "succeeded"
        assert len(final["lessonIds"]) == 1


def test_youtube_transcript_fallback_chain(tmp_path: Path, monkeypatch, mock_asr):
    db = Database(tmp_path / "yt_chain")
    db.initialize()
    profile = load_profiles(db)["en"]

    # 1) Manual subtitle wins immediately
    u1 = acquire_youtube_transcript(
        "dQw4w9WgXcQ", profile, db, {},
        manual_subtitle="1\n00:00:00,000 --> 00:00:01,500\nManual line.\n",
    )
    assert [u.text for u in u1] == ["Manual line."]

    # 2) Falls back to json3 when transcript API has no manual tracks
    monkeypatch.setattr("lingualab_server.asr._match_caption_tracks", lambda vid, langs: [])
    monkeypatch.setattr(
        "lingualab_server.asr._fetch_json3_subtitles",
        lambda vid, prof, _db, _cfg: [TranscriptUnit(unit_id="u001", start_sec=0.0, end_sec=1.0, text="From json3.")],
    )
    u2 = acquire_youtube_transcript("dQw4w9WgXcQ", profile, db, {})
    assert [u.text for u in u2] == ["From json3."]

    # 3) force_asr bypasses captions and uses audio+ASR
    monkeypatch.setattr(
        "lingualab_server.asr._download_youtube_audio_and_transcribe",
        lambda vid, prof, _db, _cfg, asr=None, before_asr=None: [
            TranscriptUnit(unit_id="u001", start_sec=0.0, end_sec=1.0, text="From ASR.")
        ],
    )
    u3 = acquire_youtube_transcript("dQw4w9WgXcQ", profile, db, {}, force_asr=True, asr=mock_asr)
    assert [u.text for u in u3] == ["From ASR."]
