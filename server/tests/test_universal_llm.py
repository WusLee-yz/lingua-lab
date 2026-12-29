"""Tests for universal LLM providers (OpenAI-compatible, Anthropic, Gemini, Codex, Claude) and no-default-model enforcement."""
from __future__ import annotations

import json
import subprocess
from pathlib import Path
from unittest.mock import Mock

import httpx
import pytest
from fastapi.testclient import TestClient

from lingualab_server.config import redact_secrets
from lingualab_server.db import DEFAULT_LLM_BASE_URLS
from lingualab_server.llm import (
    AnalysisError,
    AnthropicAnalyzer,
    CodexCliAnalyzer,
    GeminiAnalyzer,
    OpenAICompatibleAnalyzer,
    build_analyzer,
)
from lingualab_server.models import GrammarRulesStore, RawReadingSource, ReadingAnalysis
from lingualab_server.profiles import load_profiles

READING = ReadingAnalysis(topic="Greetings", text="Good morning!", translation="早上好！")


@pytest.fixture
def reading_args():
    catalog = GrammarRulesStore(updatedAt="2026-01-01T00:00:00Z", rules=[])
    source = RawReadingSource(
        text=READING.text,
        source_name="Test",
        source_platform="Text",
        published="2026-01-01",
        target_lang="en",
        native_lang="zh-CN",
    )
    return source, load_profiles()["en"], catalog


def test_fresh_settings_have_no_default_models(owner_client: TestClient):
    s = owner_client.get("/api/studio/settings").json()["settings"]
    assert s["llmModel"] == ""
    assert s["asrModel"] == ""
    assert owner_client.get("/api/config").json()["hasLlmConfigured"] is False


@pytest.mark.parametrize("provider,expected_url", list(DEFAULT_LLM_BASE_URLS.items()))
def test_api_providers_require_explicit_model_and_credentials(
    owner_client: TestClient, provider: str, expected_url: str
):
    url = "/api/studio/settings"
    # Switching provider without a model leaves hasLlmConfigured False even with an API key.
    res = owner_client.put(
        url,
        json={"llmProvider": provider, "llmBaseUrl": expected_url, "llmApiKey": "sk-test-secret1234", "llmModel": ""},
    )
    assert res.status_code == 200
    assert res.json()["settings"]["llmProvider"] == provider
    assert res.json()["settings"]["llmBaseUrl"] == expected_url
    assert res.json()["settings"]["llmModel"] == ""
    assert owner_client.get("/api/config").json()["hasLlmConfigured"] is False

    # Adding an explicit user-chosen model marks the provider configured.
    res2 = owner_client.put(url, json={"llmModel": f"custom-{provider}-model"})
    assert res2.status_code == 200
    assert res2.json()["settings"]["llmModel"] == f"custom-{provider}-model"
    assert owner_client.get("/api/config").json()["hasLlmConfigured"] is True

    # Clearing key leaves official endpoint unconfigured even with a model.
    res3 = owner_client.put(url, json={"clearLlmApiKey": True})
    assert res3.status_code == 200
    assert owner_client.get("/api/config").json()["hasLlmConfigured"] is False


def test_build_analyzer_rejects_missing_model_and_dispatches_all_providers():
    for provider, base in DEFAULT_LLM_BASE_URLS.items():
        with pytest.raises(AnalysisError, match="LLM model is not configured"):
            build_analyzer({
                "llmProvider": provider,
                "llmBaseUrl": base,
                "llmApiKey": "sk-test",
                "llmModel": "",
                "hasLlmConfigured": True,
            })

    assert isinstance(
        build_analyzer({
            "llmProvider": "openai", "llmBaseUrl": "https://api.openai.com/v1",
            "llmApiKey": "sk-1", "llmModel": "my-openai-model", "hasLlmConfigured": True,
        }),
        OpenAICompatibleAnalyzer,
    )
    assert isinstance(
        build_analyzer({
            "llmProvider": "anthropic", "llmBaseUrl": "https://api.anthropic.com",
            "llmApiKey": "sk-ant-1", "llmModel": "my-claude-model", "hasLlmConfigured": True,
        }),
        AnthropicAnalyzer,
    )
    assert isinstance(
        build_analyzer({
            "llmProvider": "gemini", "llmBaseUrl": "https://generativelanguage.googleapis.com/v1beta",
            "llmApiKey": "AIzaSyTestKey1234567890", "llmModel": "my-gemini-model", "hasLlmConfigured": True,
        }),
        GeminiAnalyzer,
    )
    codex = build_analyzer({"llmProvider": "codex", "llmModel": "custom-codex"})
    assert isinstance(codex, CodexCliAnalyzer) and codex.model == "custom-codex"


@pytest.mark.parametrize("base_url,expected_path", [
    ("https://api.anthropic.com", "/v1/messages"),
    ("https://relay.example/v1", "/v1/messages"),
])
def test_anthropic_analyzer_request_and_response(reading_args, base_url: str, expected_path: str):
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["path"] = request.url.path
        seen["api_key"] = request.headers.get("x-api-key")
        seen["version"] = request.headers.get("anthropic-version")
        seen["body"] = json.loads(request.content.decode("utf-8"))
        return httpx.Response(200, json={
            "content": [{"type": "text", "text": f"```json\n{READING.model_dump_json()}\n```"}]
        })

    client = httpx.Client(transport=httpx.MockTransport(handler))
    analyzer = AnthropicAnalyzer(
        base_url=base_url, api_key="sk-ant-secret", model="claude-custom", client=client,
    )
    assert analyzer.analyze_reading(*reading_args) == READING
    assert seen["path"] == expected_path
    assert seen["api_key"] == "sk-ant-secret"
    assert seen["version"] == "2023-06-01"
    assert seen["body"]["model"] == "claude-custom"
    assert seen["body"]["system"] and seen["body"]["messages"][0]["role"] == "user"


def test_anthropic_analyzer_error_hides_response_body(reading_args):
    client = httpx.Client(transport=httpx.MockTransport(
        lambda _req: httpx.Response(401, text="secret-error-details")
    ))
    analyzer = AnthropicAnalyzer(
        base_url="https://api.anthropic.com", api_key="sk-ant-secret", model="claude-custom", client=client,
    )
    with pytest.raises(AnalysisError, match="Anthropic returned HTTP 401") as err:
        analyzer.analyze_reading(*reading_args)
    assert "secret-error-details" not in str(err.value)


def test_gemini_analyzer_request_and_mime_fallback(reading_args):
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        calls.append((request.url.path, request.headers.get("x-goog-api-key"), body))
        if len(calls) == 1:
            return httpx.Response(400, text="Unsupported field responseMimeType")
        return httpx.Response(200, json={
            "candidates": [{"content": {"parts": [{"text": READING.model_dump_json()}]}}]
        })

    client = httpx.Client(transport=httpx.MockTransport(handler))
    analyzer = GeminiAnalyzer(
        base_url="https://generativelanguage.googleapis.com/v1beta",
        api_key="AIzaSyFakeSecretKey1234567890",
        model="models/gemini-custom",
        client=client,
    )
    assert analyzer.analyze_reading(*reading_args) == READING
    assert len(calls) == 2
    assert calls[0][0] == "/v1beta/models/gemini-custom:generateContent"
    assert calls[0][1] == "AIzaSyFakeSecretKey1234567890"
    assert calls[0][2]["generationConfig"]["responseMimeType"] == "application/json"
    assert "responseMimeType" not in calls[1][2]["generationConfig"]


def test_gemini_analyzer_rejects_malformed_model(reading_args):
    analyzer = GeminiAnalyzer(
        base_url="https://generativelanguage.googleapis.com/v1beta",
        api_key="AIzaSyFakeSecretKey1234567890",
        model="../evil?key=1",
    )
    with pytest.raises(AnalysisError, match="Invalid Gemini model name"):
        analyzer.analyze_reading(*reading_args)


def test_codex_cli_passes_optional_model_only_when_specified(reading_args):
    cmds = []

    def runner(cmd, **kwargs):
        cmds.append(cmd)
        Path(cmd[cmd.index("-o") + 1]).write_text(READING.model_dump_json(), encoding="utf-8")
        return subprocess.CompletedProcess(cmd, 0, stdout="")

    assert CodexCliAnalyzer(runner=runner).analyze_reading(*reading_args) == READING
    assert "--model" not in cmds[0]

    assert CodexCliAnalyzer(model="my-codex-model", runner=runner).analyze_reading(*reading_args) == READING
    assert cmds[1][cmds[1].index("--model") + 1] == "my-codex-model"


def test_redact_secrets_masks_anthropic_and_gemini_keys():
    msg = "x-api-key: sk-ant-secret123 x-goog-api-key: AIzaSyAbCdEfGhIjKlMnOpQrStUv"
    redacted = redact_secrets(msg)
    assert "sk-ant-secret123" not in redacted
    assert "AIzaSyAbCdEfGhIjKlMnOpQrStUv" not in redacted
