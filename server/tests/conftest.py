"""Shared fixtures and deterministic mock LLM/ASR helpers for lingualab_server tests."""
from __future__ import annotations

import io
import math
import struct
import warnings
import wave
from pathlib import Path
from typing import Any

import pytest

with warnings.catch_warnings():
    warnings.filterwarnings(
        "ignore",
        message=r"Using `httpx` with `starlette\.testclient` is deprecated.*",
    )
    from fastapi.testclient import TestClient

from lingualab_server.main import create_app
from lingualab_server.models import (
    AnalysisGrammarNote,
    AnalysisVocab,
    Collocation,
    GrammarRulesStore,
    ListeningAnalysis,
    ListeningSegmentAnalysis,
    NewRuleMeta,
    RawListeningSource,
    RawReadingSource,
    ReadingAnalysis,
    TranscriptUnit,
)
from lingualab_server.profiles import LanguageProfile


def make_test_wav_bytes(duration_sec: float = 2.0, sample_rate: int = 8000) -> bytes:
    frames = int(duration_sec * sample_rate)
    pcm = bytearray(frames * 2)
    for i in range(frames):
        val = int(0.2 * 32767 * math.sin(2.0 * math.pi * 440.0 * i / sample_rate))
        struct.pack_into("<h", pcm, i * 2, val)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(bytes(pcm))
    return buf.getvalue()


class DeterministicMockAnalyzer:
    """Deterministic Analyzer that emits valid Schema v2 ReadingAnalysis / ListeningAnalysis."""

    def __init__(self, *, rule_title: str = "Mock Grammar Pattern"):
        self.rule_title = rule_title
        self.calls: list[dict[str, Any]] = []

    def analyze_reading(
        self,
        source: RawReadingSource,
        profile: LanguageProfile,
        catalog: GrammarRulesStore,
        feedback: str = "",
    ) -> ReadingAnalysis:
        self.calls.append({"kind": "reading", "lang": profile.code, "feedback": feedback})
        text = source.text
        if profile.wordSegmentation == "segmenter":
            surface = text[:2]
            span = text[: min(6, len(text))]
        else:
            words = [w.strip(".,!?;:\"'()") for w in text.split() if w.strip(".,!?;:\"'()")]
            surface = words[0] if words else text[:4]
            span = surface
        category = profile.grammarCategories[0].id
        return ReadingAnalysis(
            title=source.title or "Analyzed Reading",
            topic="Topic",
            text=text,
            translation=f"[{source.native_lang}] {text}",
            vocab=[
                AnalysisVocab(
                    id=f"{profile.code}-term-1",
                    lemma=surface,
                    reading="よみ" if profile.code == "ja" else None,
                    surfaceForms=[surface],
                    pos="noun",
                    meaning=f"meaning of {surface}",
                    collocations=[Collocation(target=surface, native=f"native {surface}")],
                )
            ],
            grammarNotes=[
                AnalysisGrammarNote(
                    ruleId="G-01",
                    title=f"{profile.code}: {self.rule_title}",
                    explanation=f"Explains {span}",
                    highlightSpan=span,
                    clozeTarget=span,
                    clozeHint="fill in",
                    newRule=NewRuleMeta(
                        category=category,
                        summary=f"Summary for {profile.code}",
                        formula="A + B",
                        points=["Point 1"],
                        pitfalls=["Pitfall 1"],
                    ),
                )
            ],
        )

    def analyze_listening(
        self,
        source: RawListeningSource,
        units: list[TranscriptUnit],
        profile: LanguageProfile,
        catalog: GrammarRulesStore,
        feedback: str = "",
    ) -> ListeningAnalysis:
        self.calls.append({"kind": "listening", "lang": profile.code, "units": len(units), "feedback": feedback})
        category = profile.grammarCategories[0].id
        segments: list[ListeningSegmentAnalysis] = []
        for idx, u in enumerate(units):
            text = u.text
            if profile.wordSegmentation == "segmenter":
                token = text[:2]
            else:
                words = [w.strip(".,!?;:") for w in text.split() if w.strip(".,!?;:")]
                token = words[0] if words else text[:4]
            notes = []
            if idx == 0:
                notes.append(
                    AnalysisGrammarNote(
                        ruleId="G-01",
                        title=f"{profile.code}: {self.rule_title}",
                        explanation=f"Explains {token}",
                        highlightSpan=token,
                        clozeTarget=token,
                        newRule=NewRuleMeta(
                            category=category,
                            summary=f"Summary for {profile.code}",
                            formula="X + Y",
                            points=["Point A"],
                            pitfalls=[],
                        ),
                    )
                )
            segments.append(
                ListeningSegmentAnalysis(
                    unit_ids=[u.unit_id],
                    text=text,
                    translation=f"[{source.native_lang}] {text}",
                    skeletonWords=[token],
                    vocab=[
                        AnalysisVocab(
                            id=f"{profile.code}-seg-{idx + 1}",
                            lemma=token,
                            surfaceForms=[token],
                            pos="word",
                            meaning=f"meaning {token}",
                        )
                    ],
                    grammarNotes=notes,
                )
            )
        return ListeningAnalysis(
            title=source.title,
            topic="Listening Topic",
            segments=segments,
        )


class DeterministicMockAsr:
    """Deterministic ASR provider returning fixed TranscriptUnits."""

    def __init__(self, units: list[TranscriptUnit] | None = None):
        self.units = units or [
            TranscriptUnit(unit_id="u001", start_sec=0.0, end_sec=1.0, text="Hello from mocked ASR."),
            TranscriptUnit(unit_id="u002", start_sec=1.0, end_sec=2.0, text="This second sentence works cleanly."),
        ]
        self.calls: list[tuple[str, str]] = []

    def transcribe(self, audio_path: Path, language: str) -> list[TranscriptUnit]:
        self.calls.append((audio_path.name, language))
        return list(self.units)


@pytest.fixture
def clean_env(monkeypatch):
    for var in (
        "ADMIN_USERNAME", "ADMIN_PASSWORD", "SETUP_TOKEN", "DATA_DIR", "STATIC_DIR",
        "PUBLIC_READ", "ALLOW_REGISTRATION", "LLM_PROVIDER", "LLM_BASE_URL",
        "LLM_API_KEY", "LLM_MODEL", "ASR_PROVIDER", "ASR_BASE_URL",
        "ASR_API_KEY", "ASR_MODEL", "YTDLP_PROXY", "ALLOW_PRIVATE_URLS",
        "ENABLE_WORKER", "MAX_UPLOAD_BYTES", "COOKIE_SECURE",
        "DEFAULT_TARGET_LANG", "DEFAULT_NATIVE_LANG", "DEFAULT_LEVEL",
    ):
        monkeypatch.delenv(var, raising=False)


@pytest.fixture
def mock_analyzer():
    return DeterministicMockAnalyzer()


@pytest.fixture
def mock_asr():
    return DeterministicMockAsr()


@pytest.fixture
def app_factory(tmp_path: Path, clean_env, mock_analyzer, mock_asr):
    def _make(
        *,
        data_dir: Path | None = None,
        static_dir: Path | None = None,
        enable_worker: bool = False,
        analyzer=None,
        asr=None,
    ):
        a = analyzer or mock_analyzer
        s = asr or mock_asr
        return create_app(
            data_dir=data_dir or (tmp_path / "data"),
            static_dir=static_dir or (tmp_path / "dist"),
            enable_worker=enable_worker,
            analyzer_factory=lambda _cfg: a,
            asr_factory=lambda _cfg: s,
        )

    return _make


def api_client(app):
    return TestClient(app, headers={"X-LinguaLab-Request": "1"})


def setup_owner(client, username="owner", password="password1"):
    result = client.post(
        "/api/auth/setup",
        json={"username": username, "password": password,
              "setupToken": client.app.state.db.setup_token.read_text()},
    )
    assert result.status_code == 201


@pytest.fixture
def client(app_factory):
    app = app_factory()
    with api_client(app) as tc:
        yield tc


@pytest.fixture
def owner_client(app_factory):
    app = app_factory()
    with api_client(app) as tc:
        setup_owner(tc, "admin", "strong-password-123")
        yield tc
