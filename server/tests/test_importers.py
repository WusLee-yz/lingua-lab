"""YouTube inspection uses metadata and track listings only."""
import json
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from lingualab_server import importers
from lingualab_server.asr import AcquisitionError
from lingualab_server.db import Database
from lingualab_server.profiles import load_profiles

VIDEO_ID = "abcdefghijk"
URL = f"https://youtu.be/{VIDEO_ID}?t=42"


@pytest.fixture
def inspection(tmp_path, monkeypatch):
    db = Database(tmp_path)
    profile = load_profiles(db)["ja"]
    yt_dlp = Mock()
    fallback = Mock(return_value=[])
    monkeypatch.setattr(importers, "_run_yt_dlp", yt_dlp)
    monkeypatch.setattr(importers, "_match_caption_tracks", fallback)
    return db, profile, yt_dlp, fallback


def test_inspection_prefers_manual_base_match_and_uses_one_metadata_call(inspection):
    db, profile, yt_dlp, fallback = inspection
    yt_dlp.return_value = json.dumps({
        "title": "  おはよう  ", "channel": " Channel ", "uploader": "Other", "duration": "45.5",
        "subtitles": {"en": [], "JA-orig": []},
        "automatic_captions": {"ja": [], "en": []},
    })
    cfg = {"asrProvider": "faster_whisper"}
    assert importers.inspect_youtube_video(URL, profile, db, cfg) == {
        "videoId": VIDEO_ID, "title": "おはよう", "channel": "Channel", "durationSec": 45.5,
        "captionStatus": "manual", "matchedCaptionLang": "JA-orig",
        "availableCaptionLangs": ["JA-orig", "en", "ja"],
        "hasAsrConfigured": True, "recommendedMode": "captions", "warning": None,
    }
    yt_dlp.assert_called_once_with(
        db, cfg, "--skip-download", "--dump-single-json",
        f"https://www.youtube.com/watch?v={VIDEO_ID}", timeout=25,
    )
    fallback.assert_not_called()


def test_inspection_matches_auto_before_limiting_available_languages(inspection):
    db, profile, yt_dlp, fallback = inspection
    languages = [f"aa-{i:02d}" for i in range(25)]
    yt_dlp.return_value = json.dumps({
        "uploader": "Uploader", "duration": -1, "subtitles": {"en": []},
        "automatic_captions": dict.fromkeys(["ja-CA", "ja-jp", *reversed(languages)], []),
    })
    result = importers.inspect_youtube_video(URL, profile, db, {})
    assert result["captionStatus"] == "auto"
    assert result["matchedCaptionLang"] == "ja-jp"
    assert result["availableCaptionLangs"] == languages[:20]
    assert result["recommendedMode"] == "captions"
    assert result["channel"] == "Uploader"
    assert result["durationSec"] is None
    fallback.assert_not_called()


@pytest.mark.parametrize(("cfg", "mode"), [
    ({"asrProvider": "openai_whisper", "asrApiKey": "test-key"}, "asr"),
    ({"asrProvider": "none"}, "manual_subtitles"),
])
def test_inspection_without_captions(inspection, cfg, mode):
    db, profile, yt_dlp, fallback = inspection
    yt_dlp.return_value = '{"duration": "Infinity"}'
    result = importers.inspect_youtube_video(URL, profile, db, cfg)
    assert result["captionStatus"] == "none" and result["matchedCaptionLang"] is None
    assert result["availableCaptionLangs"] == []
    assert result["hasAsrConfigured"] is (mode == "asr")
    assert result["recommendedMode"] == mode
    assert result["title"] == VIDEO_ID and result["channel"] == "YouTube"
    assert result["durationSec"] is None and result["warning"] is None
    fallback.assert_called_once_with(VIDEO_ID, profile.captionLangs)


def test_inspection_unknown_key_origin_warns_without_exposing_settings(inspection):
    db, profile, yt_dlp, fallback = inspection
    yt_dlp.return_value = '{"automatic_captions":{"de":[]}, "duration":"unknown"}'
    result = importers.inspect_youtube_video(URL, profile, db, {
        "asrProvider": "openai_whisper", "asrKeyOriginUnknown": True,
        "asrApiKey": "secret-key", "ytdlpProxy": "https://user:secret-password@example.org",
    })
    assert result["hasAsrConfigured"] is False
    assert result["recommendedMode"] == "manual_subtitles"
    assert result["warning"] and "secret" not in json.dumps(result)
    assert result["availableCaptionLangs"] == ["de"]
    fallback.assert_not_called()


@pytest.mark.parametrize("manual", [True, False])
def test_inspection_falls_back_to_track_listing_only(inspection, manual):
    db, profile, yt_dlp, fallback = inspection
    yt_dlp.return_value = '{"subtitles":{}, "automatic_captions":null}'
    fallback.return_value = [SimpleNamespace(language_code="ja", is_generated=True)]
    if manual:
        fallback.return_value.append(SimpleNamespace(language_code="ja-JP", is_generated=False))
    result = importers.inspect_youtube_video(URL, profile, db, {})
    fallback.assert_called_once_with(VIDEO_ID, profile.captionLangs)
    assert result["captionStatus"] == ("manual" if manual else "auto")
    assert result["matchedCaptionLang"] == ("ja-JP" if manual else "ja")
    assert result["recommendedMode"] == "captions"


@pytest.mark.parametrize("response", ["not JSON with secret data", "[]", "null"])
def test_inspection_rejects_invalid_metadata(inspection, response):
    db, profile, yt_dlp, fallback = inspection
    yt_dlp.return_value = response
    with pytest.raises(AcquisitionError, match="^Invalid YouTube metadata$"):
        importers.inspect_youtube_video(URL, profile, db, {})
    fallback.assert_not_called()


def test_inspection_rejects_non_youtube_url_before_io(inspection):
    db, profile, yt_dlp, fallback = inspection
    with pytest.raises(ValueError):
        importers.inspect_youtube_video("https://example.org/watch?v=abcdefghijk", profile, db, {})
    yt_dlp.assert_not_called()
    fallback.assert_not_called()


def test_inspection_filters_auto_translated_tracks_when_orig_present(inspection):
    db, profile, yt_dlp, fallback = inspection
    yt_dlp.return_value = json.dumps({
        "title": "English video", "channel": "Demo", "duration": 120,
        "subtitles": {"live_chat": []},
        "automatic_captions": {"aa": [], "ab": [], "en": [], "en-orig": [], "ja": []},
    })
    res = importers.inspect_youtube_video(URL, profile, db, {})
    assert res["captionStatus"] == "none"
    assert res["matchedCaptionLang"] is None
    assert res["availableCaptionLangs"] == ["en"]

    yt_dlp.return_value = json.dumps({
        "title": "日本遺産", "channel": "文化庁", "duration": 99,
        "subtitles": {},
        "automatic_captions": {"aa": [], "ab": [], "en": [], "ja": [], "ja-orig": []},
    })
    res_ja = importers.inspect_youtube_video(URL, profile, db, {})
    assert res_ja["captionStatus"] == "auto"
    assert res_ja["matchedCaptionLang"] == "ja"
    assert res_ja["availableCaptionLangs"] == ["ja"]
    fallback.assert_not_called()


def test_json3_strips_non_speech_sfx_markers():
    from lingualab_server.asr import parse_json3
    data = {
        "events": [
            {"tStartMs": 0, "dDurationMs": 3000, "segs": [{"utf8": "[音楽]地域の活性[音楽]化につなげている"}]},
        ]
    }
    units = parse_json3(data, word_segmentation="segmenter")
    assert len(units) == 1
    assert units[0].text == "地域の活性化につなげている"
