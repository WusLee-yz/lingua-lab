"""Tests for SSRF guard, SRT/VTT/JSON3 parsing, Whisper ASR, LLM retries/chunking, and importers."""
from __future__ import annotations

import json
import socket
from pathlib import Path

import httpx
import pytest

from conftest import make_test_wav_bytes
from lingualab_server.asr import (
    OpenAICompatibleWhisperAsr,
    parse_json3,
    parse_srt_vtt,
)
from lingualab_server.db import Database
from lingualab_server.importers import (
    discover_source_items,
    extract_webpage_text,
    extract_youtube_id,
    import_audio,
    import_podcast,
    import_text,
    import_web,
    import_youtube,
    validate_external_url,
)
from lingualab_server.llm import OpenAICompatibleAnalyzer, strip_json_fences
from lingualab_server.models import (
    GrammarRulesStore,
    MediaSource,
    RawListeningSource,
    RawReadingSource,
    TranscriptUnit,
)
from lingualab_server.profiles import load_profiles


@pytest.mark.parametrize(
    "bad_url",
    [
        "http://127.0.0.1/admin",
        "http://127.0.0.1:8080/api",
        "http://localhost/secret",
        "http://sub.localhost/secret",
        "http://service.local/x",
        "http://metadata.google.internal/computeMetadata/v1/",
        "http://169.254.169.254/latest/meta-data/",
        "http://10.0.0.1/internal",
        "http://172.16.0.5/internal",
        "http://192.168.1.10/router",
        "http://[::1]/loopback",
        "http://0.0.0.0/",
        "file:///etc/passwd",
        "ftp://example.com/file.mp3",
        "javascript:alert(1)",
    ],
)
def test_ssrf_blocks_private_and_non_http_urls(bad_url: str, clean_env):
    with pytest.raises(ValueError):
        validate_external_url(bad_url)


def test_ssrf_blocks_dns_rebinding_and_allows_public(monkeypatch, clean_env):
    def fake_getaddrinfo_private(host, port, type=0):
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", port))]

    monkeypatch.setattr(socket, "getaddrinfo", fake_getaddrinfo_private)
    with pytest.raises(ValueError):
        validate_external_url("https://rebind.example.com/article")

    def fake_getaddrinfo_public(host, port, type=0):
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port))]

    monkeypatch.setattr(socket, "getaddrinfo", fake_getaddrinfo_public)
    assert validate_external_url("https://example.com/article") == (httpx.URL("https://example.com/article"), ("93.184.216.34",))
    assert validate_external_url("https://93.184.216.34/page") == (httpx.URL("https://93.184.216.34/page"), ("93.184.216.34",))

    # Explicit opt-in for dev/test environments
    monkeypatch.setenv("ALLOW_PRIVATE_URLS", "true")
    assert validate_external_url("http://127.0.0.1:9999/feed.xml") == (httpx.URL("http://127.0.0.1:9999/feed.xml"), ("127.0.0.1",))


def test_parse_srt_and_vtt():
    srt = (
        "\ufeff1\r\n"
        "00:00:00,500 --> 00:00:02,800\r\n"
        "<i>Guten Morgen</i>,\r\nwie geht es dir?\r\n\r\n"
        "2\r\n"
        "00:00:02,500 --> 00:00:05,000\r\n"
        "{\\an8}Mir geht es gut &amp; danke!\r\n"
    )
    units = parse_srt_vtt(srt)
    assert len(units) == 2
    assert units[0].unit_id == "u001"
    assert units[0].start_sec == 0.5
    assert units[0].end_sec == 2.5  # Clipped to next start
    assert units[0].text == "Guten Morgen, wie geht es dir?"
    assert units[1].unit_id == "u002"
    assert units[1].text == "Mir geht es gut & danke!"

    vtt = (
        "WEBVTT\n\n"
        "NOTE intro comment\n\n"
        "00:01.000 --> 00:03.250 align:start position:0%\n"
        "<c>こんにちは</c><00:02.000><c>世界</c>\n\n"
        "00:03.500 --> 00:06.000\n"
        "今日もいい天気ですね。\n"
    )
    vtt_units = parse_srt_vtt(vtt)
    assert len(vtt_units) == 2
    assert vtt_units[0].text == "こんにちは世界"
    assert vtt_units[1].start_sec == 3.5

    with pytest.raises(ValueError):
        parse_srt_vtt("WEBVTT\n\nNOTE nothing here\n")


def test_parse_json3_timed_and_cjk():
    payload = {
        "events": [
            {
                "tStartMs": 1000,
                "dDurationMs": 2000,
                "segs": [
                    {"utf8": "Heute", "tOffsetMs": 0},
                    {"utf8": " scheint", "tOffsetMs": 400},
                    {"utf8": " die Sonne.", "tOffsetMs": 900},
                ],
            },
            {
                "tStartMs": 4000,
                "dDurationMs": 1500,
                "segs": [{"utf8": "Wir gehen raus.", "tOffsetMs": 0}],
            },
        ]
    }
    units = parse_json3(payload)
    assert len(units) == 2
    assert units[0].text == "Heute scheint die Sonne."
    assert units[1].text == "Wir gehen raus."


def test_json3_rolling_captions_preserve_punctuation_tail_and_unmarked_pause():
    payload = {"events": [
        {"tStartMs": 6800, "dDurationMs": 6700, "segs": [
            {"utf8": "です"},
            {"utf8": "。", "tOffsetMs": 320},
        ]},
        {"tStartMs": 8200, "dDurationMs": 6000, "segs": [
            {"utf8": "それぞれ"},
            # No punctuation here. Only the 700 ms pause should split the clause.
            {"utf8": "次", "tOffsetMs": 1420},
        ]},
    ]}
    units = parse_json3(payload, word_segmentation="segmenter")
    assert [(u.text, u.start_sec, u.end_sec) for u in units] == [
        ("です。", 6.8, 7.24),
        ("それぞれ", 8.2, 8.92),
        ("次", 9.62, 9.92),
    ]


def test_json3_timed_speech_clips_to_next_start_and_event_end():
    payload = {"events": [
        {"tStartMs": 2000, "dDurationMs": 401, "segs": [
            {"utf8": "Go!"},
            {"utf8": " Now", "tOffsetMs": 200},
            {"utf8": "!", "tOffsetMs": 400},
            {"utf8": "outside", "tOffsetMs": 401},
        ]},
    ]}
    units = parse_json3(payload)
    assert [(u.text, u.start_sec, u.end_sec) for u in units] == [
        ("Go!", 2.0, 2.2),
        ("Now!", 2.2, 2.401),
    ]


@pytest.mark.parametrize(("token", "end"), [
    ("  word  ", 0.44),
    (" ？！", 0.12),
    ("+♪", 0.12),
    ("extraordinarily", 1.1),
])
def test_json3_timed_token_durations(token, end):
    event = {"tStartMs": 0, "dDurationMs": 6500, "segs": [{"utf8": token, "tOffsetMs": 0}]}
    assert parse_json3({"events": [event]})[0].end_sec == end


def test_json3_untimed_rolling_captions_keep_cue_duration_until_next_start():
    payload = {"events": [
        {"tStartMs": 1000, "dDurationMs": 6500, "segs": [{"utf8": "First"}]},
        {"tStartMs": 3000, "dDurationMs": 6000, "segs": [{"utf8": "Second"}]},
    ]}
    units = parse_json3(payload)
    assert [(u.start_sec, u.end_sec) for u in units] == [(1.0, 3.0), (3.0, 9.0)]


def test_openai_whisper_asr_client(tmp_path: Path):
    wav_path = tmp_path / "sample.wav"
    wav_path.write_bytes(make_test_wav_bytes(1.5))

    seen_req: dict[str, str] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen_req["url"] = str(request.url)
        seen_req["auth"] = request.headers.get("authorization", "")
        return httpx.Response(
            200,
            json={
                "segments": [
                    {"start": 0.0, "end": 0.8, "text": " First sentence. "},
                    {"start": 0.8, "end": 1.5, "text": " Second sentence. "},
                ]
            },
        )

    client = httpx.Client(transport=httpx.MockTransport(handler))
    asr = OpenAICompatibleWhisperAsr(
        base_url="https://api.groq.com/openai/v1",
        api_key="gsk_test_1234",
        model="whisper-large-v3-turbo",
        client=client,
    )
    units = asr.transcribe(wav_path, "en")
    assert seen_req["url"] == "https://api.groq.com/openai/v1/audio/transcriptions"
    assert seen_req["auth"] == "Bearer gsk_test_1234"
    assert [u.text for u in units] == ["First sentence.", "Second sentence."]


def test_openai_analyzer_retries_fences_and_chunking(tmp_path: Path):
    assert strip_json_fences("```json\n{\"a\": 1}\n```") == '{"a": 1}'

    db = Database(tmp_path / "data")
    db.initialize()
    profiles = load_profiles(db)
    catalog = GrammarRulesStore(schemaVersion=2, updatedAt="2026-01-01T00:00:00.000Z", rules=[])

    # 1) Retry loop: first response invalid JSON, second valid fenced JSON
    reading_calls = 0

    def reading_handler(request: httpx.Request) -> httpx.Response:
        nonlocal reading_calls
        reading_calls += 1
        if reading_calls == 1:
            return httpx.Response(200, json={"choices": [{"message": {"content": "{not valid json"}}]})
        body = json.loads(request.content.decode())
        assert "Previous response failed validation" in body["messages"][1]["content"]
        valid = {
            "title": "Test Title",
            "topic": " Alltag ",
            "text": "Heute lernen wir Deutsch.",
            "translation": "今天我们学习德语。",
            "vocab": [],
            "grammarNotes": [],
        }
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": f"```json\n{json.dumps(valid)}\n```"}}]},
        )

    analyzer = OpenAICompatibleAnalyzer(
        base_url="https://api.openai.com/v1",
        api_key="sk-test",
        model="gpt-4o-mini",
        client=httpx.Client(transport=httpx.MockTransport(reading_handler)),
    )
    src = RawReadingSource(
        title="Test",
        text="Heute lernen wir Deutsch.",
        source_name="Manual",
        source_platform="Text",
        published="2026-01-15",
        target_lang="de",
        native_lang="zh-CN",
    )
    result = analyzer.analyze_reading(src, profiles["de"], catalog)
    assert reading_calls == 2
    assert result.translation == "今天我们学习德语。"

    # 2) Chunking > 60 units (75 units -> 2 chunks: 60 + 15)
    chunk_calls: list[int] = []

    def chunk_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode())
        user_msg = body["messages"][1]["content"]
        # Extract JSON block between BEGIN_UNTRUSTED and END_UNTRUSTED
        inner = user_msg.split("\n", 1)[1].rsplit("\n", 1)[0]
        parsed_req = json.loads(inner)
        chunk_units = parsed_req["units"]
        chunk_calls.append(len(chunk_units))
        segs = []
        for raw_line in chunk_units:
            uid = raw_line.split("]")[0].lstrip("[")
            text = raw_line.split(") ", 1)[1]
            segs.append({
                "unit_ids": [uid],
                "text": text,
                "translation": f"译:{text}",
                "skeletonWords": [text.split()[0]],
                "vocab": [],
                "grammarNotes": [],
            })
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": json.dumps({
                "title": "Long Episode",
                "topic": "Podcast",
                "segments": segs,
            })}}]},
        )

    long_units = [
        TranscriptUnit(unit_id=f"u{i:03d}", start_sec=float(i - 1), end_sec=float(i), text=f"Word{i} spoken here.")
        for i in range(1, 76)
    ]
    chunk_analyzer = OpenAICompatibleAnalyzer(
        base_url="https://api.openai.com/v1",
        api_key="sk-test",
        model="gpt-4o-mini",
        max_units_per_chunk=60,
        client=httpx.Client(transport=httpx.MockTransport(chunk_handler)),
    )
    listening_src = RawListeningSource(
        title="Long Episode",
        source_name="Pod",
        source_platform="Podcast",
        media=MediaSource(kind="audio", audioUrl="/api/media/x.wav", mimeType="audio/wav"),
        published="2026-01-15",
        target_lang="en",
        native_lang="zh-CN",
        units=long_units,
    )
    long_analysis = chunk_analyzer.analyze_listening(listening_src, long_units, profiles["en"], catalog)
    assert chunk_calls == [60, 15]
    assert len(long_analysis.segments) == 75


def test_web_text_audio_podcast_youtube_importers_and_discovery(tmp_path: Path, monkeypatch, clean_env, mock_asr):
    db = Database(tmp_path / "imp_data")
    db.initialize()
    profiles = load_profiles(db)

    # Allow public DNS resolution in offline test
    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda host, port, type=0: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port))],
    )

    # 1) Webpage extraction (trafilatura + <p> fallback)
    html_article = (
        "<html><head><title>City Gardens</title></head><body><article>"
        "<p>Neighborhood gardens bring people together across generations every spring.</p>"
        "<p>Volunteers share seeds, water plants, and host weekend workshops in the shade.</p>"
        "</article></body></html>"
    )
    title, text = extract_webpage_text(html_article, "https://example.com/gardens")
    assert title == "City Gardens"
    assert "Neighborhood gardens" in text

    web_client = httpx.Client(
        transport=httpx.MockTransport(
            lambda req: httpx.Response(200, content=html_article.encode(), headers={"content-type": "text/html"})
        )
    )
    web_src = import_web("https://example.com/gardens", "en", "zh-CN", client=web_client)
    assert web_src.source_platform == "Web"
    assert web_src.title == "City Gardens"

    # 2) Raw text importer
    txt_src = import_text("Short sample paragraph.", "Sample", "en", "zh-CN")
    assert txt_src.source_platform == "Text"
    assert txt_src.kind == "short"

    # 3) Audio importer with SRT and with ASR
    wav_bytes = make_test_wav_bytes(2.0)
    audio_path = db.media / "med_test.wav"
    audio_path.write_bytes(wav_bytes)
    srt = "1\n00:00:00,000 --> 00:00:01,500\nHello audio world.\n"
    aud_srt = import_audio("med_test.wav", audio_path, "audio/wav", "Clip", profiles["en"], "zh-CN", {}, subtitle=srt)
    assert len(aud_srt.units) == 1
    assert aud_srt.media.audioUrl == "/api/media/med_test.wav"

    aud_asr = import_audio("med_test.wav", audio_path, "audio/wav", "Clip", profiles["en"], "zh-CN", {}, asr=mock_asr)
    assert len(aud_asr.units) == 2

    # 4) Podcast RSS importer + discovery
    rss_xml = """<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
      <channel>
        <title>Daily English Pod</title>
        <item>
          <title>Episode One</title>
          <guid>ep-guid-1</guid>
          <link>https://example.com/pod/ep1</link>
          <enclosure url="https://cdn.example.com/ep1.wav" type="audio/wav" length="1234" />
          <itunes:duration>00:02</itunes:duration>
        </item>
      </channel>
    </rss>"""

    def pod_handler(req: httpx.Request) -> httpx.Response:
        if str(req.url).endswith("feed.xml"):
            return httpx.Response(200, content=rss_xml.encode(), headers={"content-type": "application/rss+xml"})
        return httpx.Response(200, content=wav_bytes, headers={"content-type": "audio/wav"})

    pod_client = httpx.Client(transport=httpx.MockTransport(pod_handler))
    pod_src = import_podcast(
        "https://example.com/feed.xml", profiles["en"], "zh-CN", db, {}, asr=mock_asr, client=pod_client
    )
    assert pod_src.source_platform == "Podcast"
    assert pod_src.source_name == "Daily English Pod"
    assert pod_src.media.kind == "audio"
    assert pod_src.media.audioUrl and pod_src.media.audioUrl.startswith("/api/media/med_")

    discovered_pod = discover_source_items(
        {"kind": "podcast_rss", "url": "https://example.com/feed.xml", "maxDurationSec": 300},
        db, {}, client=pod_client,
    )
    assert len(discovered_pod) == 1 and discovered_pod[0]["guid"] == "ep-guid-1"

    # 5) YouTube ID parsing + importer + Atom discovery
    assert extract_youtube_id("https://youtu.be/dQw4w9WgXcQ") == "dQw4w9WgXcQ"
    assert extract_youtube_id("https://www.youtube.com/shorts/dQw4w9WgXcQ") == "dQw4w9WgXcQ"
    monkeypatch.setattr(
        "lingualab_server.importers.fetch_youtube_metadata",
        lambda vid, _db, _cfg: {
            "video_id": vid,
            "title": "German Clip",
            "published": "2026-01-15T10:00:00Z",
            "url": f"https://www.youtube.com/watch?v={vid}",
            "duration_sec": 12.0,
            "description": "Dies ist eine ausführliche Beschreibung des kurzen deutschen Videos für Lernende.",
            "channel": "Demo Channel",
        },
    )
    yt_read, yt_listen = import_youtube(
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        profiles["de"], "zh-CN", "B1-B2", db, {},
        include_reading=True, include_listening=True, manual_subtitle=srt,
    )
    assert yt_read is not None and yt_listen is not None
    assert yt_listen.media.kind == "youtube" and yt_listen.media.youtubeId == "dQw4w9WgXcQ"

    atom_xml = """<?xml version="1.0" encoding="UTF-8"?>
    <feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015">
      <entry>
        <yt:videoId>dQw4w9WgXcQ</yt:videoId>
        <title>Latest Talk</title>
        <link rel="alternate" href="https://www.youtube.com/watch?v=dQw4w9WgXcQ"/>
        <published>2026-01-15T08:00:00+00:00</published>
      </entry>
    </feed>"""
    yt_client = httpx.Client(transport=httpx.MockTransport(lambda req: httpx.Response(200, content=atom_xml.encode())))
    yt_items = discover_source_items(
        {"kind": "youtube_channel", "url": "UC1234567890123456789012", "maxDurationSec": None},
        db, {}, client=yt_client,
    )
    assert len(yt_items) == 1 and yt_items[0]["item_id"] == "dQw4w9WgXcQ"


def test_normalize_youtube_channel_handle_and_url():
    from lingualab_server.importers import normalize_youtube_channel_url

    assert normalize_youtube_channel_url("@akane_japanese") == "https://www.youtube.com/@akane_japanese/videos"
    assert (
        normalize_youtube_channel_url("https://www.youtube.com/@akane_japanese")
        == "https://www.youtube.com/@akane_japanese/videos"
    )
    assert normalize_youtube_channel_url("UC1234567890123456789012") == "UC1234567890123456789012"
    base = "https://www.youtube.com"
    channel = "UC1234567890123456789012"
    assert normalize_youtube_channel_url(f"{base}/channel/{channel}/videos?si=share") == channel
    assert normalize_youtube_channel_url(f"{base}/feeds/videos.xml?channel_id={channel}") == channel
    assert normalize_youtube_channel_url(f"{base}/@%E6%97%A5%E8%AA%9E") == f"{base}/@日語/videos"
    assert normalize_youtube_channel_url(f"{base}/@Example/shorts/") == f"{base}/@Example/shorts"
    assert normalize_youtube_channel_url(f"{base}/playlist?si=share&list=PL_0") == f"{base}/playlist?list=PL_0"
    for bad in ("", "https://evil.example/@creator", "@bad/path", "https://youtu.be/dQw4w9WgXcQ",
                f"{base}/watch?v=abcdefghijk", f"{base}/shorts/abcdefghijk", f"{base}/playlist"):
        with pytest.raises(ValueError):
            normalize_youtube_channel_url(bad)
