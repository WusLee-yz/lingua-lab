"""YouTube subtitle display windows can outlast the video itself."""
from pathlib import Path

import pytest

from lingualab_server import importers
from lingualab_server.models import TranscriptUnit
from lingualab_server.profiles import load_profiles


def video_track(seconds):
    return {"url": f"https://example.org/media?dur={seconds}", "vcodec": "vp9", "acodec": "none"}


@pytest.fixture
def clip(app_factory, monkeypatch):
    db = app_factory().state.db
    profile = load_profiles(db)["en"]
    info = {
        "duration": 56,
        "formats": [
            video_track(55.855),
            {"url": "https://example.org/audio?dur=56.006", "vcodec": "none", "acodec": "aac"},
        ],
    }
    units = [
        TranscriptUnit(unit_id="u001", start_sec=49.111, end_sec=51.762, text="First sentence."),
        TranscriptUnit(unit_id="u002", start_sec=51.762, end_sec=59.595, text="A complete final sentence."),
    ]
    monkeypatch.setattr(importers, "_youtube_info", lambda *a, **kw: info)
    monkeypatch.setattr(importers, "acquire_youtube_transcript", lambda *a, **kw: units)

    def run(limit=56, **kwargs):
        return importers.import_youtube(
            "abcdefghijk", profile, "zh-CN", None, db, {}, max_duration_sec=limit, **kwargs,
        )[1]

    return info, units, run


@pytest.mark.parametrize("limit", [None, 56])
def test_last_caption_display_time_is_clipped_without_dropping_words(clip, limit):
    info, units, run = clip
    info["formats"].append(video_track(55.8))
    lesson = run(limit)
    assert lesson.duration_sec == 56
    assert lesson.units == [units[0], units[1].model_copy(update={"end_sec": 55.855})]
    assert units[1].end_sec == 59.595


def test_rounded_down_metadata_does_not_shorten_speech_or_evade_limit(clip):
    info, units, run = clip
    info["formats"] = [video_track(56.45)]
    units[-1].end_sec = 56.4
    assert run(57).units == units
    with pytest.raises(importers.DurationExceeded):
        run(56)


@pytest.mark.parametrize("formats", [[], [video_track("bad")], [video_track(55.855), video_track(33)]])
def test_unconfirmed_video_boundary_keeps_transcript_duration(clip, formats):
    info, units, run = clip
    info["formats"] = formats
    assert run(None).duration_sec == units[-1].end_sec
    with pytest.raises(importers.DurationExceeded):
        run()


@pytest.mark.parametrize("start,end", [(56.1, 58), (51.762, 90)])
def test_speech_after_video_or_large_discrepancy_still_counts(clip, start, end):
    _, units, run = clip
    units[-1].start_sec, units[-1].end_sec = start, end
    with pytest.raises(importers.DurationExceeded):
        run()


def test_uploaded_subtitles_and_asr_do_not_get_caption_allowance(clip, monkeypatch):
    _, units, run = clip
    with pytest.raises(importers.DurationExceeded):
        run(manual_subtitle="00:00:51.762 --> 00:00:59.595\nSome text.")
    with pytest.raises(importers.DurationExceeded):
        run(force_asr=True)

    def fallback(*args, before_asr, **kwargs):
        before_asr(Path("audio.mp3"))
        return units

    monkeypatch.setattr(importers, "acquire_youtube_transcript", fallback)
    monkeypatch.setattr(importers, "probe_audio_duration", lambda _: 55.9)
    assert run(None).units == units
    with pytest.raises(importers.DurationExceeded):
        run()
