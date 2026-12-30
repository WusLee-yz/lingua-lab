"""Tests for language profiles CRUD and HTTP Range-capable media streaming."""
from __future__ import annotations

import json
import re
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from conftest import api_client, make_test_wav_bytes, setup_owner
from lingualab_server.db import Database
from lingualab_server.profiles import DEFAULTS, LanguageProfile, load_profiles


def _korean_profile() -> dict:
    return {
        "code": "ko",
        "name": "Korean",
        "nativeName": "한국어",
        "direction": "ltr",
        "wordSegmentation": "whitespace",
        "caseSensitiveDictation": False,
        "specialChars": {"lower": [], "upper": []},
        "fontFamily": "serif-cjk",
        "defaultLevel": "TOPIK 3",
        "levels": ["TOPIK 2", "TOPIK 3", "TOPIK 4"],
        "captionLangs": ["ko", "ko-KR"],
        "whisperLang": "ko",
        "stripArticlePattern": "",
        "grammarCategories": [
            {"id": "particles", "label": {"zh": "助词", "en": "Particles"}},
            {"id": "endings", "label": {"zh": "词尾", "en": "Endings"}},
        ],
        "promptHints": "Provide dictionary verb forms ending in -다.",
    }


@pytest.mark.parametrize(("code", "dictionaries", "genders"), [
    ("de", ["dwds", "duden", "wiktionary", "forvo"], ["M", "F", "N"]),
    ("en", ["cambridge", "merriam-webster", "forvo"], []),
    ("ja", ["jisho", "weblio", "forvo"], []),
    ("fr", ["larousse", "wordreference", "forvo"], ["M", "F", "M/F"]),
    ("es", ["rae", "wordreference", "forvo"], ["M", "F"]),
])
def test_builtin_profiles_match_embedded_defaults(code, dictionaries, genders):
    path = Path(__file__).resolve().parents[2] / "profiles" / f"{code}.json"
    data = json.loads(path.read_bytes())
    assert data == DEFAULTS[code]
    profile = LanguageProfile.model_validate(data)
    assert profile.code == code
    assert "speechLocales" not in data
    if code == "ja":
        assert profile.readingAid.display == "ruby"
        assert set(profile.readingAid.label) == {"zh", "en", "ja", "fr", "es", "de"}
        assert "kana readings" in profile.promptHints
    else:
        assert "readingAid" not in data
        assert profile.readingAid is None
        assert not re.search(r"\b(IPA|phonetic transcription)\b", profile.promptHints, re.I)
    assert [link.id for link in profile.dictionaries] == dictionaries
    assert profile.diacriticHint is (code in {"fr", "es"})
    if genders:
        assert profile.articleGender.maskOnFlashcard
        assert [rule.code for rule in profile.articleGender.articles] == genders
    else:
        assert profile.articleGender is None


def test_legacy_custom_profile_loads_without_study_options(tmp_path):
    db = Database(tmp_path)
    db.custom.mkdir()
    legacy = _korean_profile()
    (db.custom / "ko.json").write_text(json.dumps(legacy), encoding="utf-8")
    profile = load_profiles(db)["ko"]
    assert profile.model_dump(exclude_unset=True) == legacy
    assert profile.readingAid is None
    assert profile.articleGender is None
    assert "speechLocales" not in profile.model_dump()
    assert profile.dictionaries is None
    assert profile.diacriticHint is False


@pytest.mark.parametrize("template", [
    "javascript:{q}", "http://example.com/{q}", "https://example.com/search",
    "https://example.com/a b/{q}", "https://example.com/{q}\n",
    "https://example.com/\x00{q}", "https://example.com/{q}\x7f",
])
def test_profile_rejects_invalid_dictionary_template(template):
    data = _korean_profile()
    data["dictionaries"] = [{"id": "test", "label": "Test", "urlTemplate": template}]
    with pytest.raises(ValidationError) as error:
        LanguageProfile.model_validate(data)
    assert error.value.errors()[0]["loc"] == ("dictionaries", 0, "urlTemplate")


def test_profile_validates_each_article_regex_and_defaults_to_masking():
    data = _korean_profile()
    rule = {"pattern": r"^the\s+", "code": "N", "label": {"en": "Neut."}}
    data["articleGender"] = {"articles": [rule]}
    assert LanguageProfile.model_validate(data).articleGender.maskOnFlashcard is True
    data["articleGender"]["articles"].append({**rule, "pattern": "^(broken"})
    with pytest.raises(ValidationError) as error:
        LanguageProfile.model_validate(data)
    assert error.value.errors()[0]["loc"] == ("articleGender", "articles", 1, "pattern")


@pytest.mark.parametrize("options", [
    {"speechLocales": [{"code": "en-US", "label": "US"}]},
    {"readingAid": {"display": "ruby", "label": {}}},
    {"readingAid": {"display": "inline", "label": {"en": "IPA"}}},
    {"diacriticHint": "true"},
])
def test_profile_rejects_invalid_study_options(options):
    with pytest.raises(ValidationError):
        LanguageProfile.model_validate({**_korean_profile(), **options})


def test_profiles_crud_and_builtin_protection(owner_client: TestClient):
    res = owner_client.get("/api/profiles")
    assert res.status_code == 200
    codes = [p["code"] for p in res.json()["profiles"]]
    assert set(["de", "en", "ja", "fr", "es"]).issubset(set(codes))

    # Create custom Korean profile
    created = owner_client.post("/api/studio/profiles", json=_korean_profile())
    assert created.status_code == 201
    assert created.json()["profile"]["code"] == "ko"

    codes_after = [p["code"] for p in owner_client.get("/api/profiles").json()["profiles"]]
    assert "ko" in codes_after

    # Cannot overwrite built-in profile
    builtin = _korean_profile()
    builtin["code"] = "de"
    assert owner_client.post("/api/studio/profiles", json=builtin).status_code == 400

    # Cannot delete built-in profile
    assert owner_client.delete("/api/studio/profiles/de").status_code == 400

    # Delete custom profile
    assert owner_client.delete("/api/studio/profiles/ko").status_code == 200
    assert owner_client.delete("/api/studio/profiles/ko").status_code == 404


def test_config_instance_id_persists_per_database(app_factory, tmp_path):
    with api_client(app_factory()) as client:
        instance = client.get("/api/config").json()["instanceId"]
        assert re.fullmatch("[0-9a-f]{16}", instance)
    with api_client(app_factory()) as client:
        assert client.get("/api/config").json()["instanceId"] == instance
    with api_client(app_factory(data_dir=tmp_path / "other")) as client:
        assert client.get("/api/config").json()["instanceId"] != instance


def test_read_policy_headers_cover_private_content_and_errors(owner_client):
    media, key = "/api/media/sample.wav", "/api/kv/app/content/index"
    (owner_client.app.state.db.media / "sample.wav").write_bytes(make_test_wav_bytes())
    assert owner_client.put(key, json={"value": {}}).is_success
    for public in (True, False):
        assert owner_client.put("/api/studio/settings", json={"publicRead": public}).is_success
        for response, status in (
            (owner_client.get(key), 200), (owner_client.get(key + "-missing"), 404),
            (owner_client.get(media), 200), (owner_client.head(media), 200),
            (owner_client.get(media, headers={"Range": "bytes=0-2"}), 206),
            (owner_client.get(media, headers={"Range": "bytes=-0"}), 416),
            (owner_client.head(media + ".missing"), 404),
        ):
            assert response.status_code == status
            assert response.headers["X-LinguaLab-Public-Read"] == str(int(public))
            if not public:
                assert response.headers["Cache-Control"] == "private, no-store"
    owner_client.post("/api/auth/logout")
    for response in (owner_client.get(key), owner_client.get(media), owner_client.head(media)):
        assert response.status_code == 401
        assert response.headers["X-LinguaLab-Public-Read"] == "0"
        assert response.headers["Cache-Control"] == "private, no-store"


def test_media_range_streaming_auth_and_traversal(app_factory, tmp_path):
    app = app_factory(data_dir=tmp_path / "media_data")
    wav_bytes = make_test_wav_bytes(duration_sec=1.0)
    media_file = app.state.db.media / "clip_01.wav"
    media_file.write_bytes(wav_bytes)
    total = len(wav_bytes)

    # Create a secret file outside media dir & a symlink inside media dir
    secret = app.state.db.root / "secret.txt"
    secret.write_text("top-secret", encoding="utf-8")
    symlink = app.state.db.media / "escape.wav"
    symlink.symlink_to(secret)

    with api_client(app) as owner_tc, api_client(app) as guest_tc:
        setup_owner(owner_tc)

        assert guest_tc.get("/api/media/clip_01.wav").status_code == 401
        assert owner_tc.put("/api/studio/settings", json={"publicRead": True}).is_success
        # Full GET (200)
        full = guest_tc.get("/api/media/clip_01.wav")
        assert full.status_code == 200
        assert full.headers["accept-ranges"] == "bytes"
        assert full.headers["content-type"] == "audio/wav"
        assert int(full.headers["content-length"]) == total
        assert full.content == wav_bytes

        # HEAD
        head = guest_tc.head("/api/media/clip_01.wav")
        assert head.status_code == 200
        assert int(head.headers["content-length"]) == total

        # Partial range: bytes=0-99
        part1 = guest_tc.get("/api/media/clip_01.wav", headers={"Range": "bytes=0-99"})
        assert part1.status_code == 206
        assert part1.headers["content-range"] == f"bytes 0-99/{total}"
        assert int(part1.headers["content-length"]) == 100
        assert part1.headers["accept-ranges"] == "bytes"
        assert part1.content == wav_bytes[:100]

        # Open-ended range: bytes=100-
        part2 = guest_tc.get("/api/media/clip_01.wav", headers={"Range": "bytes=100-"})
        assert part2.status_code == 206
        assert part2.headers["content-range"] == f"bytes 100-{total - 1}/{total}"
        assert part2.content == wav_bytes[100:]

        # Suffix range: bytes=-64
        part3 = guest_tc.get("/api/media/clip_01.wav", headers={"Range": "bytes=-64"})
        assert part3.status_code == 206
        assert part3.content == wav_bytes[-64:]

        # Invalid/unsatisfiable range -> 416
        bad_range = guest_tc.get("/api/media/clip_01.wav", headers={"Range": f"bytes={total + 10}-"})
        assert bad_range.status_code == 416

        # Path traversal & symlink escapes -> 404
        assert guest_tc.get("/api/media/escape.wav").status_code == 404
        assert guest_tc.get("/api/media/..%2Fsecret.txt").status_code == 404
        assert guest_tc.get("/api/media/nonexistent.wav").status_code == 404

        # Private site: guest gets 401, owner gets 206
        owner_tc.put("/api/studio/settings", json={"publicRead": False})
        assert guest_tc.get("/api/media/clip_01.wav").status_code == 401
        assert owner_tc.get("/api/media/clip_01.wav", headers={"Range": "bytes=0-15"}).status_code == 206
