"""Local CLI provider tests using in-process runners only."""
import json
import os
import subprocess
import sys
from pathlib import Path
from unittest.mock import Mock

import pytest

from lingualab_server.config import tool_env
from lingualab_server.llm import AnalysisError, ClaudeCliAnalyzer, CodexCliAnalyzer, build_analyzer
from lingualab_server.models import (
    GrammarRulesStore,
    ListeningAnalysis,
    MediaSource,
    RawListeningSource,
    RawReadingSource,
    ReadingAnalysis,
    TranscriptUnit,
    strict_json_schema,
)
from lingualab_server.profiles import load_profiles


READING = ReadingAnalysis(topic="Greetings", text="Good morning!", translation="早上好！")


@pytest.fixture
def catalog():
    return GrammarRulesStore(updatedAt="2026-01-01T00:00:00Z", rules=[])


@pytest.fixture
def reading_args(catalog):
    source = RawReadingSource(
        text=READING.text, source_name="Test", source_platform="Text",
        published="2026-01-01", target_lang="en", native_lang="zh-CN",
    )
    return source, load_profiles()["en"], catalog


def test_tool_env_preserves_path_order_and_appends_cli_locations(monkeypatch, tmp_path):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("PATH", "/custom:/usr/local/bin:/usr/bin:/custom")
    venv_bin = str(Path(sys.executable).parent)
    local = str(tmp_path / ".local" / "bin")
    assert tool_env()["PATH"].split(os.pathsep) == [
        "/custom", "/usr/local/bin", "/usr/bin", venv_bin, local, "/opt/homebrew/bin",
    ]
    monkeypatch.delenv("PATH")
    assert tool_env()["PATH"].split(os.pathsep)[-4:] == [venv_bin, local, "/usr/local/bin", "/opt/homebrew/bin"]


def test_claude_isolated_command_and_structured_output(reading_args, monkeypatch):
    monkeypatch.setenv("LLM_API_KEY", "private")
    folders = []

    def runner(cmd, *, input, text, capture_output, cwd, env, timeout):
        folder = Path(cwd)
        folders.append(folder)
        assert folder.is_dir() and folder.name.startswith("ll-claude-")
        assert env == tool_env() and "LLM_API_KEY" not in env
        assert text and capture_output and timeout == 42
        assert cmd[:4] == ["claude", "-p", "--output-format", "json"]
        assert json.loads(cmd[cmd.index("--json-schema") + 1]) == strict_json_schema(ReadingAnalysis)
        assert cmd[cmd.index("--tools") + 1] == ""
        assert {"--safe-mode", "--strict-mcp-config", "--no-session-persistence",
                "--disable-slash-commands"} <= set(cmd)
        assert "reading lesson" in cmd[cmd.index("--system-prompt") + 1]
        assert "--model" not in cmd
        assert READING.text not in " ".join(cmd)
        assert input.startswith("BEGIN_UNTRUSTED_") and READING.text in input
        envelope = {"structured_output": READING.model_dump(), "result": "ignore this"}
        return subprocess.CompletedProcess(cmd, 0, stdout=json.dumps(envelope))

    analyzer = ClaudeCliAnalyzer(model="gpt-4o-mini", runner=runner, timeout=42)
    assert analyzer.analyze_reading(*reading_args) == READING
    assert len(folders) == 1 and not folders[0].exists()


@pytest.mark.parametrize("model", ["sonnet", "claude-sonnet-4-5"])
def test_claude_factory_and_fenced_result(reading_args, model):
    analyzer = build_analyzer({"llmProvider": "claude", "llmModel": model, "llmKeyOriginUnknown": True})
    assert isinstance(analyzer, ClaudeCliAnalyzer)
    envelope = {"result": f"```json\n{READING.model_dump_json()}\n```"}
    analyzer.runner = Mock(return_value=subprocess.CompletedProcess([], 0, stdout=json.dumps(envelope)))
    assert analyzer.analyze_reading(*reading_args) == READING
    cmd = analyzer.runner.call_args.args[0]
    assert cmd[cmd.index("--model") + 1] == model


@pytest.mark.parametrize("analyzer_cls", [ClaudeCliAnalyzer, CodexCliAnalyzer])
@pytest.mark.parametrize("recover", [True, False])
def test_cli_validation_retries_are_bounded(reading_args, analyzer_cls, recover):
    prompts = []

    def runner(cmd, **kwargs):
        prompts.append(kwargs["input"])
        if len(prompts) == 1:
            raw = "malformed json"
        elif len(prompts) == 3 and recover:
            raw = f"```json\n{READING.model_dump_json()}\n```"
        else:
            invalid = {"topic": "private response"}
            raw = json.dumps({"structured_output": invalid} if cmd[0] == "claude" else invalid)
        if cmd[0] == "codex":
            Path(cmd[cmd.index("-o") + 1]).write_text(raw, encoding="utf-8")
            raw = ""
        return subprocess.CompletedProcess(cmd, 0, stdout=raw)

    analyzer = analyzer_cls(runner=runner)
    if recover:
        assert analyzer.analyze_reading(*reading_args, feedback="fix spans") == READING
        assert "fix spans" in prompts[0]
    else:
        with pytest.raises(AnalysisError, match="schema validation after 3 attempts") as err:
            analyzer.analyze_reading(*reading_args)
        assert "private response" not in str(err.value)
    assert len(prompts) == 3
    assert "Previous response failed validation" in prompts[1]
    assert "translation: Field required" in prompts[2] and "private response" not in prompts[2]


@pytest.mark.parametrize("failure, message", [
    (subprocess.CompletedProcess([], 7, stdout="private", stderr="private"), "exited with 7"),
    (subprocess.TimeoutExpired("claude", 9, stderr="private"), "timed out after 9s"),
    (FileNotFoundError("private"), "Cannot execute claude CLI"),
    (subprocess.CompletedProcess([], 0, stdout='{"is_error": true, "result": "private"}'), "reported an error"),
])
def test_claude_failures_are_safe_and_not_retried(reading_args, failure, message):
    runner = Mock(side_effect=[failure])
    analyzer = ClaudeCliAnalyzer(runner=runner, timeout=9)
    with pytest.raises(AnalysisError, match=message) as err:
        analyzer.analyze_reading(*reading_args)
    assert "private" not in str(err.value)
    runner.assert_called_once()
    assert not Path(runner.call_args.kwargs["cwd"]).exists()


def test_claude_listening_retries_only_invalid_chunk(catalog, mock_analyzer):
    profile = load_profiles()["en"]
    units = [
        TranscriptUnit(unit_id=f"u{i:03d}", start_sec=i-1, end_sec=i, text=f"Word {i}.")
        for i in range(1, 64)
    ]
    source = RawListeningSource(
        title="Test", source_name="Test", source_platform="Audio",
        media=MediaSource(kind="audio", audioUrl="/api/media/test.wav", mimeType="audio/wav"),
        published="2026-01-01", target_lang="en", native_lang="zh-CN", units=units,
    )
    prompts = []

    def runner(cmd, **kwargs):
        assert json.loads(cmd[cmd.index("--json-schema") + 1]) == strict_json_schema(ListeningAnalysis)
        payload = json.loads(kwargs["input"].split("\n", 1)[1].rsplit("\n", 1)[0])
        prompts.append(payload)
        chunk = units[:60] if len(prompts) == 1 else units[60:]
        part = mock_analyzer.analyze_listening(source, chunk, profile, catalog)
        if len(prompts) == 2:
            part.segments.reverse()
        part.title = f"Chunk {len(prompts)}"
        return subprocess.CompletedProcess(cmd, 0, stdout=json.dumps({"structured_output": part.model_dump()}))

    result = ClaudeCliAnalyzer(runner=runner).analyze_listening(source, units, profile, catalog)
    assert [len(p["units"]) for p in prompts] == [60, 3, 3]
    assert prompts[1]["existing_grammar_catalog"][0]["id"] == "G-01"
    assert "unit_ids" in prompts[2]["previous_validation_errors_to_correct"]
    assert result.title == "Chunk 1"
    assert [uid for seg in result.segments for uid in seg.unit_ids] == [u.unit_id for u in units]
