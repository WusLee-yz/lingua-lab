"""End-to-end tests for Studio HTTP API, deterministic job execution, settings/cookies, and static dist routing."""
from __future__ import annotations

import os
import socket
import stat
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from conftest import api_client, make_test_wav_bytes
from lingualab_server.worker import process_job

STUDIO_SETTINGS_KEYS = {
    "settingsVersion",
    "llmKeyOriginUnknown",
    "asrKeyOriginUnknown",
    "siteTitle",
    "siteSubtitle",
    "defaultTargetLang",
    "defaultNativeLang",
    "defaultLevel",
    "publicRead",
    "allowRegistration",
    "llmProvider",
    "llmBaseUrl",
    "llmModel",
    "llmApiKeyMasked",
    "hasLlmApiKey",
    "asrProvider",
    "asrBaseUrl",
    "asrModel",
    "asrApiKeyMasked",
    "hasAsrApiKey",
    "ytdlpProxy",
    "hasCookies",
}


@pytest.mark.parametrize(("target", "title", "subtitle"), [
    ("ja", "日本語ラボ", "日本語精読・精聴ジャーナル"),
    ("de", "Deutsch Lab", "SPRACHJOURNAL"),
    ("en", "English Lab", "LANGUAGE JOURNAL"),
    ("fr", "Français Lab", "JOURNAL DE LANGUE"),
    ("es", "Español Lab", "DIARIO DE IDIOMAS"),
])
def test_setup_publication_follows_target_language(client, target, title, subtitle):
    result = client.post("/api/auth/setup", json={
        "username": "owner", "password": "owner-password",
        "setupToken": client.app.state.db.setup_token.read_text(),
        "defaultTargetLang": target, "defaultNativeLang": "zh-CN",
    })
    assert result.status_code == 201
    for cfg in (client.get("/api/config").json(), client.get("/api/studio/settings").json()["settings"]):
        assert cfg["defaultTargetLang"] == target
        assert cfg["defaultNativeLang"] == "zh-CN"
        assert cfg["siteTitle"] == title
        assert cfg["siteSubtitle"] == subtitle


def test_settings_switches_default_titles_and_keeps_custom_titles(owner_client):
    url = "/api/studio/settings"
    for old_title, lang, title, subtitle in [
        ("Lingua Lab", "ja", "日本語ラボ", "日本語精読・精聴ジャーナル"),
        ("Español Lab", "de", "Deutsch Lab", "SPRACHJOURNAL"),
    ]:
        assert owner_client.put(url, json={"siteTitle": old_title}).status_code == 200
        changed = owner_client.put(url, json={"defaultTargetLang": lang}).json()["settings"]
        assert changed["siteTitle"] == title
        assert changed["siteSubtitle"] == subtitle
        cfg = owner_client.get("/api/config").json()
        assert cfg["siteTitle"] == title and cfg["siteSubtitle"] == subtitle

    changed = owner_client.put(url, json={
        "defaultTargetLang": "fr", "siteTitle": "Morning Paper", "siteSubtitle": "Stale subtitle",
    }).json()["settings"]
    assert changed["siteTitle"] == "Morning Paper"
    assert changed["siteSubtitle"] == "JOURNAL DE LANGUE"
    changed = owner_client.put(url, json={"defaultTargetLang": "es"}).json()["settings"]
    assert changed["siteTitle"] == "Morning Paper"
    assert changed["siteSubtitle"] == "DIARIO DE IDIOMAS"
    assert owner_client.put(url, json={"siteSubtitle": "Override"}).json()["settings"]["siteSubtitle"] == "DIARIO DE IDIOMAS"


def test_settings_custom_profile_publication_round_trip(owner_client):
    profile = owner_client.get("/api/config").json()["profiles"][0]
    profile.update(code="pl", name="Polish", nativeName="Polski")
    assert owner_client.post("/api/studio/profiles", json=profile).status_code == 201
    url = "/api/studio/settings"
    custom = owner_client.put(url, json={"defaultTargetLang": "pl"}).json()["settings"]
    assert custom["siteTitle"] == "Polski Lab"
    assert custom["siteSubtitle"] == "Polski Journal"
    builtin = owner_client.put(url, json={"defaultTargetLang": "en"}).json()["settings"]
    assert builtin["siteTitle"] == "English Lab"
    assert builtin["siteSubtitle"] == "LANGUAGE JOURNAL"


def test_stale_settings_version_preserves_newer_policy(owner_client):
    url = "/api/studio/settings"
    assert owner_client.get(url).json()["settings"]["settingsVersion"] == 1
    first = owner_client.put(url, json={
        "expectedVersion": 1, "publicRead": False, "allowRegistration": True,
    }).json()["settings"]
    assert first["settingsVersion"] == 2
    owner_client.app.state.db.initialize()
    stale = owner_client.put(url, json={
        "expectedVersion": 1, "publicRead": True, "allowRegistration": False, "siteTitle": "Old",
    })
    assert stale.status_code == 409
    assert stale.json() == {"detail": "settings_conflict", "currentVersion": 2}
    assert owner_client.get(url).json()["settings"] == first
    assert owner_client.put(url, json={}).json()["settings"]["settingsVersion"] == 3


def test_source_update_nulls_and_duration_bounds(owner_client):
    base = "/api/studio/sources"
    data = dict(kind="youtube_channel", name="Test", url="UC" + "A"*22,
                targetLang="en", nativeLang="de", level="B1", maxDurationSec=86400)
    assert owner_client.post(base, json={**data, "maxDurationSec": 86401}).status_code == 422
    src = owner_client.post(base, json=data).json()["source"]
    url = f"{base}/{src['id']}"
    for key in ("name", "url", "targetLang", "nativeLang", "checkIntervalHours", "enabled"):
        assert owner_client.patch(url, json={key: None}).status_code == 422
    assert owner_client.patch(url, json={"maxDurationSec": 10**20}).status_code == 422
    updated = owner_client.patch(url, json={"level": None, "maxDurationSec": None}).json()["source"]
    assert updated == {**src, "level": None, "maxDurationSec": None}


def test_studio_switches_cli_providers_without_api_key(owner_client: TestClient):
    url = "/api/studio/settings"
    base = owner_client.get(url).json()["settings"]["llmBaseUrl"]
    assert owner_client.get("/api/config").json()["hasLlmConfigured"] is False
    for provider in ("claude", "codex", "openai"):
        response = owner_client.put(url, json={
            "llmProvider": provider, "llmBaseUrl": base, "llmApiKey": "",
        })
        assert response.status_code == 200
        settings = response.json()["settings"]
        assert settings["llmProvider"] == provider
        assert settings["llmBaseUrl"] == base and settings["hasLlmApiKey"] is False
        assert owner_client.get("/api/config").json()["hasLlmConfigured"] is (provider != "openai")


def test_studio_switching_to_cli_preserves_saved_key(owner_client: TestClient):
    url = "/api/studio/settings"
    saved = owner_client.put(url, json={"llmApiKey": "sk-example-1234"}).json()["settings"]
    for provider in ("claude", "codex", "openai"):
        response = owner_client.put(url, json={
            "llmProvider": provider, "llmBaseUrl": saved["llmBaseUrl"], "llmApiKey": "",
        })
        assert response.status_code == 200
        assert response.json()["settings"]["llmApiKeyMasked"] == saved["llmApiKeyMasked"]
        assert "sk-example-1234" not in response.text


def test_studio_settings_masking_and_cookies(owner_client: TestClient):
    res = owner_client.get("/api/studio/settings")
    assert res.status_code == 200
    s = res.json()["settings"]
    assert set(s.keys()) == STUDIO_SETTINGS_KEYS
    assert s["llmApiKeyMasked"] == ""
    assert s["hasLlmApiKey"] is False
    assert s["asrApiKeyMasked"] == ""
    assert s["hasAsrApiKey"] is False
    assert s["hasCookies"] is False

    # Store secrets and verify masked output (never raw key)
    put1 = owner_client.put(
        "/api/studio/settings",
        json={
            "siteTitle": "Studio Lab",
            "llmProvider": "openai",
            "llmModel": "gpt-4o",
            "llmApiKey": "sk-proj-secretvalue1234",
            "asrProvider": "openai_whisper",
            "asrApiKey": "gsk_supersecret9876",
            "ytdlpProxy": "http://proxy.example.com:8080",
        },
    )
    assert put1.status_code == 200
    s1 = put1.json()["settings"]
    assert set(s1.keys()) == STUDIO_SETTINGS_KEYS
    assert s1["siteTitle"] == "Studio Lab"
    assert s1["llmApiKeyMasked"] == "sk-...1234"
    assert s1["hasLlmApiKey"] is True
    assert s1["asrApiKeyMasked"] == "gsk...9876"
    assert s1["hasAsrApiKey"] is True
    assert "sk-proj-secretvalue1234" not in put1.text
    assert "gsk_supersecret9876" not in put1.text

    # Sending empty string or omitting keys preserves existing secrets
    put2 = owner_client.put(
        "/api/studio/settings",
        json={"llmModel": "gpt-4o-mini", "llmApiKey": "", "asrApiKey": ""},
    )
    assert put2.status_code == 200
    s2 = put2.json()["settings"]
    assert s2["llmModel"] == "gpt-4o-mini"
    assert s2["llmApiKeyMasked"] == "sk-...1234"
    assert s2["asrApiKeyMasked"] == "gsk...9876"

    # Cookies upload (0o600 permissions) and delete
    up = owner_client.post("/api/studio/cookies", json={"content": "# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t0\ttest\tvalue\n"})
    assert up.status_code == 200
    assert up.json() == {"ok": True, "hasCookies": True}
    cookies_path = owner_client.app.state.db.cookies
    assert cookies_path.is_file()
    assert stat.S_IMODE(os.stat(cookies_path).st_mode) == 0o600
    assert owner_client.get("/api/studio/settings").json()["settings"]["hasCookies"] is True

    rm = owner_client.delete("/api/studio/cookies")
    assert rm.status_code == 200
    assert rm.json() == {"ok": True, "hasCookies": False}
    assert not cookies_path.exists()


def test_studio_import_jobs_and_sources_deterministic(
    owner_client: TestClient, monkeypatch, mock_analyzer, mock_asr
):
    app = owner_client.app
    db = app.state.db

    def run(job_id: str) -> dict:
        return process_job(
            db,
            job_id,
            analyzer_factory=lambda _cfg: mock_analyzer,
            asr_factory=lambda _cfg: mock_asr,
        )

    # 1) Text import
    r_txt = owner_client.post(
        "/api/studio/import/text",
        json={
            "text": "Die Sonne scheint über den Dächern der Stadt.",
            "title": "Sonniger Morgen",
            "targetLang": "de",
            "nativeLang": "zh-CN",
            "level": "B1",
        },
    )
    assert r_txt.status_code == 202
    txt_job = r_txt.json()["job"]
    assert txt_job["status"] == "queued"
    done_txt = run(txt_job["id"])
    assert done_txt["status"] == "succeeded"
    assert len(done_txt["lessonIds"]) == 1
    r_id = done_txt["lessonIds"][0]
    assert owner_client.get(f"/api/studio/jobs/{txt_job['id']}").json()["job"]["status"] == "succeeded"
    lesson_doc = owner_client.get(f"/api/kv/app/content/lesson/{r_id}").json()["value"]
    assert lesson_doc["schemaVersion"] == 2
    assert lesson_doc["targetLang"] == "de"

    # 2) Web import SSRF guard + mocked public webpage
    assert owner_client.post(
        "/api/studio/import/web",
        json={"url": "http://127.0.0.1/internal", "targetLang": "en", "nativeLang": "zh-CN"},
    ).status_code == 400

    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda host, port, type=0: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port))],
    )
    html = (
        "<html><head><title>Ocean Currents</title></head><body><article>"
        "<p>Warm ocean currents carry heat across thousands of kilometers every season.</p>"
        "</article></body></html>"
    ).encode()
    monkeypatch.setattr(
        "lingualab_server.importers.safe_http_get",
        lambda url, **kw: (url, html, "text/html") if not url.endswith(".wav") else (url, make_test_wav_bytes(1.5), "audio/wav"),
    )
    r_web = owner_client.post(
        "/api/studio/import/web",
        json={"url": "https://example.com/oceans", "targetLang": "en", "nativeLang": "zh-CN"},
    )
    assert r_web.status_code == 202
    done_web = run(r_web.json()["job"]["id"])
    assert done_web["status"] == "succeeded"

    # 3) Audio upload + SRT -> playable via 206 Range
    wav_bytes = make_test_wav_bytes(2.0)
    srt = "1\n00:00:00,000 --> 00:00:01,000\nMorning coffee tastes great.\n\n2\n00:00:01,000 --> 00:00:02,000\nLet us begin today.\n"
    r_aud = owner_client.post(
        "/api/studio/import/audio",
        data={"title": "Morning Clip", "targetLang": "en", "nativeLang": "zh-CN", "subtitle": srt},
        files={"file": ("morning.wav", wav_bytes, "audio/wav")},
    )
    assert r_aud.status_code == 202
    done_aud = run(r_aud.json()["job"]["id"])
    assert done_aud["status"] == "succeeded"
    ep_id = done_aud["lessonIds"][0]
    ep_doc = owner_client.get(f"/api/kv/app/content/lesson/{ep_id}").json()["value"]
    assert ep_doc["media"]["kind"] == "audio"
    assert ep_doc["youtubeId"] == ""
    audio_url = ep_doc["media"]["audioUrl"]
    r_range = owner_client.get(audio_url, headers={"Range": "bytes=0-43"})
    assert r_range.status_code == 206
    assert len(r_range.content) == 44

    # 4) Podcast import (SSRF blocked + mocked RSS & WAV)
    assert owner_client.post(
        "/api/studio/import/podcast",
        json={"feedUrl": "http://169.254.169.254/latest", "targetLang": "en", "nativeLang": "zh-CN"},
    ).status_code == 400

    rss_bytes = """<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0"><channel><title>Test Pod</title>
      <item><title>Pod Ep 1</title><guid>pod-1</guid>
      <enclosure url="https://cdn.example.com/ep1.wav" type="audio/wav"/></item>
    </channel></rss>""".encode()
    monkeypatch.setattr(
        "lingualab_server.importers.safe_http_get",
        lambda url, **kw: (url, rss_bytes, "application/rss+xml") if "feed.xml" in url else (url, wav_bytes, "audio/wav"),
    )
    r_pod = owner_client.post(
        "/api/studio/import/podcast",
        json={"feedUrl": "https://example.com/feed.xml", "targetLang": "en", "nativeLang": "zh-CN"},
    )
    assert r_pod.status_code == 202
    done_pod = run(r_pod.json()["job"]["id"])
    assert done_pod["status"] == "succeeded"

    # 5) YouTube import with manual SRT + mocked metadata
    monkeypatch.setattr(
        "lingualab_server.importers.fetch_youtube_metadata",
        lambda vid, _db, _cfg: {
            "video_id": vid,
            "title": "YT Lesson",
            "published": "2026-01-18T09:00:00Z",
            "url": f"https://www.youtube.com/watch?v={vid}",
            "duration_sec": 2.0,
            "description": "",
            "channel": "Demo YT",
        },
    )
    r_yt = owner_client.post(
        "/api/studio/import/youtube",
        json={
            "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "targetLang": "en",
            "nativeLang": "zh-CN",
            "manualSubtitle": srt,
        },
    )
    assert r_yt.status_code == 202
    done_yt = run(r_yt.json()["job"]["id"])
    assert done_yt["status"] == "succeeded"
    yt_ep = owner_client.get(f"/api/kv/app/content/lesson/{done_yt['lessonIds'][0]}").json()["value"]
    assert yt_ep["media"] == {"kind": "youtube", "youtubeId": "dQw4w9WgXcQ"}
    assert yt_ep["youtubeId"] == "dQw4w9WgXcQ"

    # 6) Sources CRUD + run + deduplication + 409 active guard
    src_create = owner_client.post(
        "/api/studio/sources",
        json={
            "kind": "podcast_rss",
            "name": "My Pod Feed",
            "url": "https://example.com/feed.xml",
            "targetLang": "en",
            "nativeLang": "zh-CN",
            "checkIntervalHours": 12,
        },
    )
    assert src_create.status_code == 201
    src_id = src_create.json()["source"]["id"]
    assert len(owner_client.get("/api/studio/sources").json()["sources"]) == 1

    patched = owner_client.patch(f"/api/studio/sources/{src_id}", json={"name": "Renamed Feed", "enabled": False})
    assert patched.status_code == 200
    assert patched.json()["source"]["name"] == "Renamed Feed"
    assert patched.json()["source"]["enabled"] is False

    run1 = owner_client.post(f"/api/studio/sources/{src_id}/run")
    assert run1.status_code == 202
    # Second concurrent trigger while first is queued -> 409
    assert owner_client.post(f"/api/studio/sources/{src_id}/run").status_code == 409

    res1 = run(run1.json()["job"]["id"])
    assert res1["status"] == "succeeded"
    assert len(res1["lessonIds"]) == 1

    # Second run sees episode already processed -> creates 0 duplicate lessons
    run2 = owner_client.post(f"/api/studio/sources/{src_id}/run")
    assert run2.status_code == 202
    res2 = run(run2.json()["job"]["id"])
    assert res2["status"] == "succeeded"
    assert res2["lessonIds"] == []

    assert owner_client.delete(f"/api/studio/sources/{src_id}").status_code == 200

    # 7) Jobs list, Examples seed/clear, and Lesson delete via HTTP
    jobs_list = owner_client.get("/api/studio/jobs").json()["jobs"]
    assert len(jobs_list) >= 7

    seeded = owner_client.post("/api/studio/examples/seed", json={})
    assert seeded.status_code == 200
    assert seeded.json()["ok"] is True
    assert len(seeded.json()["seeded"]) == 6

    cleared = owner_client.post("/api/studio/examples/clear")
    assert cleared.status_code == 200
    assert cleared.json() == {"ok": True}

    assert owner_client.delete(f"/api/studio/lessons/{ep_id}").status_code == 200
    assert owner_client.delete(f"/api/studio/lessons/{ep_id}").status_code == 404
    # Owned uploaded audio file was deleted with the lesson
    assert owner_client.get(audio_url).status_code == 404


def test_static_astro_dist_route_resolution(tmp_path: Path, app_factory):
    dist = tmp_path / "dist"
    (dist / "_astro").mkdir(parents=True)
    (dist / "index.html").write_text("<h1>Home</h1>", encoding="utf-8")
    (dist / "_astro" / "app.js").write_text("console.log('ok');", encoding="utf-8")
    # Mix of directory/index.html and <route>.html Astro build styles
    for route in ("reading", "listening", "vocabulary", "grammar"):
        (dist / route).mkdir()
        (dist / route / "index.html").write_text(f"<h1>{route}</h1>", encoding="utf-8")
    for route in ("archive", "login", "studio"):
        (dist / f"{route}.html").write_text(f"<h1>{route}</h1>", encoding="utf-8")

    (dist / "404.html").write_text("<h1>404</h1>", encoding="utf-8")
    (dist / "manifest.webmanifest").write_text("{}", encoding="utf-8")
    (dist / "icons").mkdir()
    (dist / "icons" / "icon.svg").write_text("<svg/>", encoding="utf-8")

    app = app_factory(data_dir=tmp_path / "static_data", static_dir=dist)
    with api_client(app) as tc:
        home = tc.get("/")
        assert home.text == "<h1>Home</h1>"
        assert home.headers.get("cache-control") == "no-cache"
        for route in ("reading", "listening", "vocabulary", "grammar", "archive", "login", "studio"):
            r = tc.get(f"/{route}")
            assert r.status_code == 200, f"failed route /{route}"
            assert f"<h1>{route}</h1>" in r.text
            assert r.headers.get("cache-control") == "no-cache"
            head = tc.head(f"/{route}")
            assert head.status_code == 200, f"failed HEAD /{route}"
            assert head.headers.get("cache-control") == "no-cache"

        manifest = tc.get("/manifest.webmanifest")
        assert manifest.status_code == 200
        assert manifest.headers.get("cache-control") == "no-cache"

        asset = tc.get("/_astro/app.js")
        assert asset.status_code == 200
        assert "console.log" in asset.text
        assert asset.headers.get("cache-control") == "public, max-age=31536000, immutable"

        icon = tc.get("/icons/icon.svg")
        assert icon.status_code == 200
        assert icon.headers.get("cache-control") == "public, max-age=3600"

        # Unknown /api/* route MUST return 404 JSON, never HTML
        api_404 = tc.get("/api/does-not-exist")
        assert api_404.status_code == 404
        assert api_404.headers["content-type"].startswith("application/json")

        # Unknown static path returns 404 HTML with no-cache
        missing = tc.get("/nonexistent-page")
        assert missing.status_code == 404
        assert missing.headers.get("cache-control") == "no-cache"


def test_cookie_scope_preserves_existing_jar(owner_client):
    url = "/api/studio/cookies"
    row = ".youtube.com\tTRUE\t/\tTRUE\t0\tsample\tdemo\n"
    good = "# Netscape HTTP Cookie File\n#HttpOnly_" + row
    assert owner_client.post(url, json={"content": good}).is_success
    for bad in ("malformed", "# Netscape HTTP Cookie File\n", good + row.replace(".youtube.com", ".notyoutube.com"),
                good + "#HttpOnly_" + row.replace(".youtube.com", ".youtube.com.example")):
        response = owner_client.post(url, json={"content": bad})
        assert response.status_code == 422
        assert "demo" not in response.text
        assert owner_client.app.state.db.cookies.read_text() == good


def test_respect_configured_level_and_title(monkeypatch, app_factory):
    monkeypatch.setenv("DEFAULT_TARGET_LANG", "en")
    monkeypatch.setenv("DEFAULT_LEVEL", "A1")
    monkeypatch.setenv("SITE_TITLE", "My local journal")
    app = app_factory()
    with TestClient(app, headers={"X-LinguaLab-Request": "1"}) as client:
        response = client.post("/api/auth/setup", json={
            "username": "demo", "password": "test-only",
            "setupToken": app.state.db.setup_token.read_text(),
        })
        assert response.status_code == 201
        cfg = client.get("/api/config").json()
        assert cfg["defaultLevel"] == "A1" and cfg["siteTitle"] == "My local journal"
