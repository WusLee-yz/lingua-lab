"""End-to-end persistence and acquisition regressions with deterministic local providers."""
import asyncio
import io
import socket
import stat
import subprocess
from pathlib import Path

import httpx
import pytest

from conftest import api_client, make_test_wav_bytes
from lingualab_server import asr, importers, kv, llm, worker
from lingualab_server.db import Database, track_pending_media
from lingualab_server.models import TranscriptUnit
from lingualab_server.processor import GRAMMAR_KEY, delete_lesson, publish_reading
from lingualab_server.profiles import load_profiles


LANGS = {"targetLang": "en", "nativeLang": "de"}
FEED = "https://93.184.216.34/feed.xml"
GUID = "https://example.org/episodes/one"
LINK = "https://example.org/show"
ENCLOSURE = "https://example.org/audio.wav"
RSS = f"""<rss version="2.0"><channel><title>Podcast</title>
<item><title>One</title><guid isPermaLink="false">{GUID}</guid><link>{LINK}</link>
<enclosure url="{ENCLOSURE}" type="audio/wav"/></item></channel></rss>""".encode()


@pytest.fixture
def podcast(monkeypatch):
    audio = make_test_wav_bytes(2.0)

    def fetch(url, **kwargs):
        if url == FEED:
            return url, RSS, "application/rss+xml"
        assert url == ENCLOSURE
        return url, audio, "audio/wav"

    monkeypatch.setattr(importers, "safe_http_get", fetch)


def run_subscription(client, kind, **fields):
    url = "UC" + "1" * 22 if kind == "youtube_channel" else FEED
    source = client.post("/api/studio/sources", json={
        **LANGS, "name": "Subscription", "kind": kind, "url": url, **fields,
    }).json()["source"]
    return client.post(f"/api/studio/sources/{source['id']}/run").json()["job"]["id"]


def test_job_and_source_error_redaction(owner_client, monkeypatch):
    client = owner_client
    db = client.app.state.db
    credentials = {
        "llmModel": "test-model",
        "llmApiKey": "opaque-llm-token",
        "asrApiKey": "opaque-asr-token",
        "ytdlpProxy": "socks5://alice:proxy-password@proxy.example",
    }
    assert client.put("/api/studio/settings", json=credentials).status_code == 200

    def fail(source, db, cfg, **kw):
        raise RuntimeError(
            f"provider error: {cfg['llmApiKey']} {cfg['asrApiKey']} {cfg['ytdlpProxy']} "
            "alice:proxy-password@proxy.example Authorization: Bearer opaque-authorization "
            "and sk-proj-another_123"
        )

    monkeypatch.setattr(worker, "discover_source_items", fail)
    job_id = run_subscription(client, "rss_reading")
    job = worker.process_job(db, job_id)
    assert job["status"] == "failed"
    with db.connect() as con:
        error = con.execute("SELECT error FROM jobs WHERE id=?", (job_id,)).fetchone()[0]
        assert con.execute("SELECT lastError FROM sources").fetchone()[0] == error == job["error"]
    assert "provider error" in error
    for secret in (*credentials.values(), "alice", "proxy-password", "opaque-authorization", "sk-proj-another_123"):
        assert secret not in error


def test_provider_exceptions_do_not_embed_credentials(tmp_path, monkeypatch):
    key = "unique-sensitive-data"
    db = Database(tmp_path)
    path = tmp_path / "audio.wav"
    path.write_bytes(make_test_wav_bytes())

    def transport(request):
        raise httpx.ConnectError(f"unavailable {key}")

    with httpx.Client(transport=httpx.MockTransport(transport)) as client:
        params = dict(base_url="https://example.org", api_key=key, client=client)
        with pytest.raises(llm.AnalysisError) as err:
            llm.OpenAICompatibleAnalyzer(**params, model="model")._chat_completion("prompt", "test")
        assert key not in str(err.value)
        with pytest.raises(asr.AcquisitionError) as err:
            asr.OpenAICompatibleWhisperAsr(**params).transcribe(path, "en")
        assert key not in str(err.value)

    def timed_out(command, **kwargs):
        raise subprocess.TimeoutExpired(command, 30)

    monkeypatch.setattr(asr.subprocess, "run", timed_out)
    with pytest.raises(asr.AcquisitionError) as err:
        asr._run_yt_dlp(db, {"ytdlpProxy": f"http://user:{key}@example.org"})
    assert key not in str(err.value)


def test_feed_bytes_never_interpreted_as_a_path(tmp_path, monkeypatch):
    db = Database(tmp_path)
    path = tmp_path / "local-feed.xml"
    path.write_bytes(RSS)
    monkeypatch.setattr(importers, "safe_http_get", lambda url, **kw: (url, bytes(path), "text/plain"))
    parse = importers.feedparser.parse
    calls = []

    def parse_bytes(feed):
        assert isinstance(feed, io.BytesIO)
        calls.append(feed.getvalue())
        return parse(feed)

    monkeypatch.setattr(importers.feedparser, "parse", parse_bytes)
    for kind in ("podcast_rss", "rss_reading"):
        assert importers.discover_source_items({"kind": kind, "url": FEED}, db, {}) == []
    with pytest.raises(importers.ImportError_, match="no episodes"):
        importers.import_podcast(FEED, load_profiles(db)["en"], "de", db, {})
    assert calls == [bytes(path)] * 3


@pytest.mark.parametrize("selector", [
    {"episode_url": GUID}, {"episode_guid": LINK}, {"episode_guid": ENCLOSURE},
])
def test_podcast_url_and_guid_aliases(tmp_path, podcast, mock_asr, selector):
    db = Database(tmp_path)
    db.initialize()
    episode = importers.import_podcast(FEED, load_profiles(db)["en"], "de", db, {}, asr=mock_asr, **selector)
    assert episode.title == "One"


def test_exact_guid_beats_shared_enclosure(tmp_path, monkeypatch, mock_asr):
    db = Database(tmp_path)
    db.initialize()
    episode = RSS[RSS.index(b"<item>"):RSS.index(b"</channel>")]
    second = episode.replace(GUID.encode(), b"second-guid").replace(b"One", b"Two")
    feed = RSS.replace(episode, episode + second)

    def fetch(url, **kwargs):
        if url == FEED:
            return url, feed, "application/rss+xml"
        assert url == ENCLOSURE
        return url, make_test_wav_bytes(), "audio/wav"

    monkeypatch.setattr(importers, "safe_http_get", fetch)
    source = importers.import_podcast(
        FEED, load_profiles(db)["en"], "de", db, {}, asr=mock_asr,
        episode_guid="second-guid", episode_url=ENCLOSURE,
    )
    assert source.title == "Two"


@pytest.mark.parametrize("action", ["delete", "update"])
def test_yt_dlp_cookie_writeback_is_isolated(owner_client, monkeypatch, action):
    db = owner_client.app.state.db
    url = "/api/studio/cookies"
    cookie = "# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t0\ttest\t{}\n"
    assert owner_client.post(url, json={"content": cookie.format("original")}).is_success
    copies = []

    def run(command, **kwargs):
        assert command[command.index("--js-runtimes") + 1] == "node"
        path = Path(command[command.index("--cookies") + 1])
        copies.append(path)
        assert path != db.cookies and path.read_text() == cookie.format("original")
        assert stat.S_IMODE(path.stat().st_mode) == 0o600
        if action == "delete":
            assert owner_client.delete(url).is_success
        else:
            assert owner_client.post(url, json={"content": cookie.format("new")}).is_success
        path.write_text("stale cookie jar")
        if action == "update":
            raise subprocess.TimeoutExpired(command, 120)
        return subprocess.CompletedProcess(command, 0, stdout="ok")

    monkeypatch.setattr(asr.subprocess, "run", run)
    if action == "delete":
        assert asr._run_yt_dlp(db, {}) == "ok"
        assert not db.cookies.exists()
    else:
        with pytest.raises(asr.AcquisitionError, match="TimeoutExpired"):
            asr._run_yt_dlp(db, {})
        assert db.cookies.read_text() == cookie.format("new")
    assert len(copies) == 1 and not copies[0].exists()


def test_json3_tied_captions_follow_profile_spacing():
    data = {"events": [
        {"tStartMs": 0, "dDurationMs": 1000, "segs": [{"utf8": "今日"}]},
        {"tStartMs": 0, "dDurationMs": 2000, "segs": [{"utf8": "は晴れ"}]},
    ]}
    units = asr.parse_json3(data, word_segmentation="segmenter")
    assert len(units) == 1 and units[0].text == "今日は晴れ" and units[0].end_sec == 2
    assert asr.parse_json3(data, word_segmentation="whitespace")[0].text == "今日 は晴れ"


def test_episode_url_is_a_selector_even_without_dns(owner_client, podcast, mock_asr, mock_analyzer, monkeypatch):
    monkeypatch.setattr(socket, "getaddrinfo", lambda *_a, **_kw: pytest.fail("resolved an episode selector"))
    result = owner_client.post("/api/studio/import/podcast", json={**LANGS, "feedUrl": FEED, "episodeUrl": GUID})
    assert result.status_code == 202
    done = worker.process_job(
        owner_client.app.state.db, result.json()["job"]["id"],
        analyzer_factory=lambda _: mock_analyzer, asr_factory=lambda _: mock_asr,
    )
    assert done["status"] == "succeeded"


def test_whisper_word_spacing_uses_profile(tmp_path):
    data = {"words": [
        {"word": "お", "start": 0.0, "end": 0.4},
        {"word": " 茶", "start": 0.4, "end": 1.0},
    ]}
    assert asr._whisper_units(data, word_segmentation="segmenter")[0].text == "お茶"
    assert asr._whisper_units(data)[0].text == "お 茶"
    path = tmp_path / "clip.wav"
    path.write_bytes(make_test_wav_bytes())
    with httpx.Client(transport=httpx.MockTransport(lambda req: httpx.Response(200, json=data))) as client:
        provider = asr.OpenAICompatibleWhisperAsr(base_url="https://example.org", api_key="", client=client)
        profile = load_profiles(Database(tmp_path))["ja"]
        assert asr.transcribe_audio_file(path, profile, {}, asr=provider)[0].text == "お茶"


def test_grammar_sequence_survives_deletion_and_restart(tmp_path, mock_analyzer):
    db = Database(tmp_path)
    db.initialize()
    profile = load_profiles(db)["en"]
    source = importers.import_text("A sample sentence.", "Title", "en", "de")
    analysis = mock_analyzer.analyze_reading(source, profile, None)
    analysis.grammarNotes[0].ruleId = "G-42"
    first = publish_reading(db, source, analysis, profile)
    assert first.grammarNotes[0].ruleId == "G-42"
    # Simulate upgrading a pre-sequence catalog, then deleting its highest rule.
    with db.connect(write=True) as con:
        con.execute("DELETE FROM lesson_sequences WHERE kind='grammar_rule'")
    db.initialize()
    assert delete_lesson(db, first.id)
    db.initialize()
    with db.connect() as con:
        assert not kv.get(con, GRAMMAR_KEY)["value"]["rules"]
        assert con.execute("SELECT last_id FROM lesson_sequences WHERE kind='grammar_rule'").fetchone()[0] == 42
    # The model still suggests the deleted ID.
    second = publish_reading(db, source, analysis, profile)
    assert second.grammarNotes[0].ruleId == "G-43"
    assert delete_lesson(db, second.id)
    analysis.grammarNotes[0].ruleId = "G-01"
    third = publish_reading(db, source, analysis, profile)
    assert third.grammarNotes[0].ruleId == "G-44"


@pytest.mark.parametrize("kind", ["youtube_channel", "podcast_rss"])
def test_duration_rechecked_before_transcribing(
    kind, owner_client, podcast, mock_analyzer, mock_asr, monkeypatch,
):
    db = owner_client.app.state.db
    job_id = run_subscription(owner_client, kind, maxDurationSec=1)
    if kind == "youtube_channel":
        monkeypatch.setattr(worker, "discover_source_items", lambda *_a, **_kw: [
            {"item_id": "abcdefghijk", "url": "https://youtu.be/abcdefghijk", "title": "Video"}
        ])
        monkeypatch.setattr(importers, "fetch_youtube_metadata", lambda *_: {"duration_sec": 10.0})
        monkeypatch.setattr(importers, "acquire_youtube_transcript", lambda *_a, **_kw: pytest.fail("ASR ran"))
    done = worker.process_job(db, job_id, analyzer_factory=lambda _: mock_analyzer, asr_factory=lambda _: mock_asr)
    assert done["status"] == "succeeded" and done["lessonIds"] == []
    assert not mock_asr.calls and not mock_analyzer.calls
    assert not list(db.media.iterdir())
    assert owner_client.get("/api/studio/sources").json()["sources"][0]["lastError"] is None


@pytest.mark.parametrize("kind", ["youtube_channel", "podcast_rss"])
@pytest.mark.parametrize("unknown", [False, True])
def test_subscription_skips_underreported_and_unknown_duration(
    kind, unknown, owner_client, podcast, mock_analyzer, mock_asr, monkeypatch,
):
    db = owner_client.app.state.db
    job_id = run_subscription(owner_client, kind, maxDurationSec=10)
    mock_asr.units = [TranscriptUnit(unit_id="u001", start_sec=0, end_sec=23, text="Long clip.")]
    if kind == "youtube_channel":
        monkeypatch.setattr(worker, "discover_source_items", lambda *_a, **_kw: [
            {"item_id": "abcdefghijk", "url": "https://youtu.be/abcdefghijk", "title": "Video"}
        ])
        monkeypatch.setattr(importers, "fetch_youtube_metadata", lambda *_: {
            "duration_sec": None if unknown else 2, "title": "Video", "channel": "Channel",
            "description": "", "url": "https://youtu.be/abcdefghijk", "published": "2026-01-01",
        })

        def transcript(*args, **kwargs):
            assert not unknown
            return mock_asr.units

        monkeypatch.setattr(importers, "acquire_youtube_transcript", transcript)
    elif unknown:
        monkeypatch.setattr(importers, "probe_audio_duration", lambda path: None)
    done = worker.process_job(db, job_id, analyzer_factory=lambda _: mock_analyzer, asr_factory=lambda _: mock_asr)
    assert done["status"] == "succeeded" and not done["lessonIds"]
    assert not mock_analyzer.calls and not list(db.media.iterdir())
    assert bool(mock_asr.calls) == (kind == "podcast_rss" and not unknown)
    with db.connect() as con:
        assert con.execute("SELECT count(*) FROM processed_source_items").fetchone()[0] == 1
        assert not con.execute("SELECT * FROM pending_media").fetchall()


def test_scheduled_youtube_recovers_captions_and_skips_published_items(
    owner_client, mock_analyzer, monkeypatch,
):
    db = owner_client.app.state.db
    scheduler = worker.JobWorker(db)
    source = owner_client.post("/api/studio/sources", json={
        **LANGS, "name": "Weather", "kind": "youtube_channel", "url": "UC" + "1" * 22,
        "checkIntervalHours": 2,
    }).json()["source"]
    ids = ["testvideo0" + str(i) for i in range(4)]
    candidates = [
        {"item_id": vid, "url": f"https://youtu.be/{vid}", "title": "Video"}
        for vid in [*ids, ids[-1]]
    ]
    monkeypatch.setattr(worker, "discover_source_items", lambda *a, **kw: candidates)
    monkeypatch.setattr(importers, "fetch_youtube_metadata", lambda video_id, *_: {
        "duration_sec": 2, "title": "Weather", "channel": "Channel", "description": "",
        "url": f"https://youtu.be/{video_id}", "published": "2026-01-01",
    })
    missing = set(ids[:3])
    visits = []

    def transcript(video_id, *args, **kwargs):
        visits.append(video_id)
        if video_id in missing:
            raise asr.MissingCaptions("Unavailable")
        return [TranscriptUnit(unit_id="u001", start_sec=0, end_sec=2, text="Bright sky.")]

    def scheduled_check():
        with db.connect(write=True) as con:
            con.execute("UPDATE sources SET lastCheckedAt='2020-01-01T00:00:00Z'")
        assert scheduler._enqueue_due_sources() == 1
        assert scheduler._enqueue_due_sources() == 0
        job_id = scheduler._next_queued_job_id()
        result = worker.process_job(db, job_id, analyzer_factory=lambda _: mock_analyzer)
        assert result["sourceId"] == source["id"]
        assert scheduler._enqueue_due_sources() == 0
        return result

    monkeypatch.setattr(importers, "acquire_youtube_transcript", transcript)
    partial = scheduled_check()
    assert visits == ids
    assert partial["status"] == "failed" and all(vid in partial["error"] for vid in missing)
    assert len(partial["lessonIds"]) == 1
    with db.connect() as con:
        assert [r[0] for r in con.execute("SELECT item_id FROM processed_source_items")] == ids[-1:]
        assert con.execute("SELECT lastError FROM sources").fetchone()[0] == partial["error"]

    missing.clear()
    recovered = scheduled_check()
    assert recovered["status"] == "succeeded" and len(recovered["lessonIds"]) == 3
    assert len(set(partial["lessonIds"] + recovered["lessonIds"])) == 4
    assert not scheduled_check()["lessonIds"]
    assert visits == ids + ids[:3]
    with db.connect(write=True) as con:
        assert con.execute("SELECT lastError FROM sources").fetchone()[0] is None
        con.execute("UPDATE sources SET enabled=0, lastCheckedAt=NULL")
    assert scheduler._enqueue_due_sources() == 0


def test_missing_captions_are_still_reported_if_model_goes_offline(owner_client, mock_analyzer, monkeypatch):
    db = owner_client.app.state.db
    job_id = run_subscription(owner_client, "youtube_channel")
    candidates = [
        {"item_id": vid, "url": f"https://youtu.be/{vid}", "title": "Video"}
        for vid in ("missing0001", "analyze0002", "pending0003")
    ]
    monkeypatch.setattr(worker, "discover_source_items", lambda *a, **kw: candidates)
    called = []

    def import_one(url, *args, **kwargs):
        called.append(url)
        if len(called) == 1:
            raise asr.MissingCaptions("Unavailable")
        raise llm.AnalysisError("Service unavailable")

    monkeypatch.setattr(worker, "import_youtube", import_one)
    result = worker.process_job(db, job_id, analyzer_factory=lambda _: mock_analyzer)
    assert result["status"] == "failed" and not result["lessonIds"]
    assert "missing0001" in result["error"] and "analyze0002: Service unavailable" in result["error"]
    assert len(called) == 2


def test_failed_subscription_marker_rolls_back_publication(owner_client, mock_analyzer, monkeypatch):
    db = owner_client.app.state.db
    job_id = run_subscription(owner_client, "rss_reading")
    monkeypatch.setattr(worker, "discover_source_items", lambda *a, **kw: [
        {"title": "One", "item_id": "one", "summary": "The sky is blue."},
    ])

    def simulate_interruption(*args):
        raise RuntimeError("interrupted before recording the item")

    monkeypatch.setattr(worker, "_record_source_item", simulate_interruption)
    result = worker.process_job(db, job_id, analyzer_factory=lambda _: mock_analyzer)
    assert result["status"] == "failed" and "interrupted" in result["error"]
    assert result["lessonIds"] == []
    with db.connect() as con:
        assert not con.execute("SELECT 1 FROM processed_source_items").fetchone()
        assert not con.execute("SELECT 1 FROM kv_app WHERE key LIKE 'content/lesson/%'").fetchone()


def test_youtube_download_exceeds_cap_before_asr(owner_client, monkeypatch, mock_asr):
    db = owner_client.app.state.db
    monkeypatch.setattr(importers, "fetch_youtube_metadata", lambda *_: {"duration_sec": 2})
    monkeypatch.setattr(importers, "probe_audio_duration", lambda path: 23)

    def download(db, cfg, *args, **kwargs):
        Path(args[args.index("-o") + 1].replace("%(ext)s", "mp3")).write_bytes(b"audio")

    monkeypatch.setattr(asr, "_run_yt_dlp", download)
    with pytest.raises(importers.DurationExceeded):
        importers.import_youtube(
            "https://youtu.be/abcdefghijk", load_profiles(db)["en"], "de", None,
            db, {}, max_duration_sec=10, force_asr=True, asr=mock_asr,
        )
    assert not mock_asr.calls


def test_failed_uploaded_audio_cleanup_and_probe_off_event_loop(owner_client, monkeypatch, mock_analyzer):
    db = owner_client.app.state.db
    probed = []

    def probe(path):
        with pytest.raises(RuntimeError, match="no running event loop"):
            asyncio.get_running_loop()
        probed.append(path.stat().st_size)
        return 2.0

    monkeypatch.setattr(importers, "probe_audio_duration", probe)
    audio = make_test_wav_bytes() + bytes(1024 * 1024)  # exercise the disk-backed upload path
    submitted = owner_client.post(
        "/api/studio/import/audio", data={**LANGS, "title": "Sample"},
        files={"file": ("clip.wav", audio, "audio/wav")},
    )
    assert submitted.status_code == 202 and probed == [len(audio)]
    assert len(list(db.media.iterdir())) == 1
    job = worker.process_job(db, submitted.json()["job"]["id"], analyzer_factory=lambda _: mock_analyzer)
    assert job["status"] == "failed" and "No ASR provider" in job["error"]
    assert not list(db.media.iterdir())
    with db.connect() as con:
        assert not con.execute("SELECT * FROM pending_media").fetchall()


def test_failed_podcast_transcription_cleanup(owner_client, podcast, mock_analyzer):
    db = owner_client.app.state.db
    response = owner_client.post("/api/studio/import/podcast", json={**LANGS, "feedUrl": FEED})
    job = worker.process_job(db, response.json()["job"]["id"], analyzer_factory=lambda _: mock_analyzer)
    assert job["status"] == "failed" and "No ASR provider" in job["error"]
    assert not list(db.media.iterdir())


def test_partial_subscription_failure_preserves_lesson_and_only_published_media(
    owner_client, podcast, mock_asr, mock_analyzer, monkeypatch,
):
    db = owner_client.app.state.db
    job_id = run_subscription(owner_client, "podcast_rss")
    monkeypatch.setattr(worker, "discover_source_items", lambda *_a, **_kw: [
        {"item_id": n, "title": n, "guid": GUID} for n in ("one", "two")
    ])
    original = mock_analyzer.analyze_listening

    def analyze(*args):
        with db.connect() as con:
            pending = con.execute("SELECT media_id FROM pending_media WHERE job_id=?", (job_id,)).fetchall()
            assert [r["media_id"] for r in pending] == [Path(args[0].media.audioUrl).name]
        if mock_analyzer.calls:
            with db.connect() as con:
                partial = worker.get_job(con, job_id)
                assert partial["status"] == "running" and partial["lessonIds"] == ["EP-01"]
            raise RuntimeError("Second item failed")
        return original(*args)

    monkeypatch.setattr(mock_analyzer, "analyze_listening", analyze)
    result = worker.process_job(db, job_id, analyzer_factory=lambda _: mock_analyzer, asr_factory=lambda _: mock_asr)
    assert result["status"] == "failed" and result["error"] == "Second item failed"
    assert result["lessonIds"] == ["EP-01"]
    with db.connect() as con:
        lesson = kv.get(con, "content/lesson/EP-01")["value"]
        assert not con.execute("SELECT * FROM pending_media").fetchall()
    assert [f"/api/media/{p.name}" for p in db.media.iterdir()] == [lesson["media"]["audioUrl"]]


def test_unknown_asr_key_allows_text_and_blocks_transcription(owner_client, mock_analyzer):
    db = owner_client.app.state.db
    with db.connect(write=True) as con:
        con.executemany("INSERT INTO site_settings VALUES (?,?)", [
            ("asrApiKey", '"legacy"'), ("asrProvider", '"openai_whisper"'),
        ])
    result = owner_client.post("/api/studio/import/text", json={**LANGS, "text": "Some short text."})
    done = worker.process_job(db, result.json()["job"]["id"], analyzer_factory=lambda _: mock_analyzer)
    assert done["status"] == "succeeded"
    result = owner_client.post(
        "/api/studio/import/audio", data={**LANGS, "title": "Clip"},
        files={"file": ("clip.wav", make_test_wav_bytes(), "audio/wav")},
    )
    done = worker.process_job(db, result.json()["job"]["id"], analyzer_factory=lambda _: mock_analyzer)
    assert done["status"] == "failed" and "Re-enter or clear the ASR API key" in done["error"]
    assert not list(db.media.iterdir())


def test_restart_reclaims_only_unpublished_terminal_media(owner_client):
    db = owner_client.app.state.db

    def upload():
        response = owner_client.post(
            "/api/studio/import/audio", data={**LANGS, "title": "Clip"},
            files={"file": ("clip.wav", make_test_wav_bytes(), "audio/wav")},
        )
        job_id = response.json()["job"]["id"]
        with db.connect() as con:
            name = con.execute("SELECT media_id FROM pending_media WHERE job_id=?", (job_id,)).fetchone()[0]
        assert (db.media / name).is_file()
        return job_id, name

    crashed, orphan = upload()
    succeeded, unused = upload()
    queued, waiting = upload()
    published = db.media / "published.wav"
    published.write_bytes(make_test_wav_bytes())
    with db.connect(write=True) as con:
        con.execute("UPDATE jobs SET status='running' WHERE id=?", (crashed,))
        con.execute("UPDATE jobs SET status='succeeded' WHERE id=?", (succeeded,))
        # A queued audio upload created before this schema upgrade has no pending row.
        con.execute("DELETE FROM pending_media WHERE job_id=?", (queued,))
        track_pending_media(con, published.name, crashed)
        kv.put(con, "content/lesson/EP-01", {
            "type": "listening", "media": {"kind": "audio", "audioUrl": "/api/media/published.wav"},
        })

    async def restart():
        service = worker.JobWorker(db)
        await service.start()
        await service.stop()

    db.initialize()
    asyncio.run(restart())
    with db.connect() as con:
        assert worker.get_job(con, crashed)["status"] == "failed"
        assert worker.get_job(con, queued)["status"] == "queued"
        assert [r[0] for r in con.execute("SELECT media_id FROM pending_media")] == [waiting]
    assert not (db.media / orphan).exists() and not (db.media / unused).exists()
    assert published.is_file() and (db.media / waiting).is_file()


def test_cross_thread_notify_wakes_debug_loop(client):
    service = worker.JobWorker(client.app.state.db)
    service.notify()  # safe before start

    async def exercise():
        waiting = asyncio.Event()
        woken = asyncio.Event()

        class ObservedEvent(asyncio.Event):
            async def wait(self):
                waiting.set()
                await super().wait()
                woken.set()
                return True

        service._wake = ObservedEvent()
        await service.start()
        try:
            await asyncio.wait_for(waiting.wait(), timeout=2)
            await asyncio.to_thread(service.notify)
            await asyncio.wait_for(woken.wait(), timeout=2)
            assert service.is_alive()
        finally:
            await service.stop()

    asyncio.run(exercise(), debug=True)
    service.notify()  # safe after shutdown


def test_worker_retries_after_unexpected_iteration_error(client, monkeypatch, caplog):
    service = worker.JobWorker(client.app.state.db)

    async def exercise():
        loop = asyncio.get_running_loop()
        recovered = asyncio.Event()
        calls = 0

        def query():
            nonlocal calls
            calls += 1
            if calls == 1:
                raise RuntimeError("transient queue error")
            loop.call_soon_threadsafe(recovered.set)

        monkeypatch.setattr(service, "_next_queued_job_id", query)
        await service.start()
        try:
            await asyncio.wait_for(recovered.wait(), timeout=5)
            assert service.is_alive()
        finally:
            await service.stop()

    asyncio.run(exercise())
    assert "transient queue error" in caplog.text


def test_health_checks_sqlite_and_worker_liveness(app_factory, monkeypatch):
    with api_client(app_factory(enable_worker=True)) as client:
        result = client.get("/api/health")
        assert result.status_code == 200 and result.json() == {"ok": True, "db": "ok", "worker": "ok"}
        client.portal.call(client.app.state.worker.stop)
        result = client.get("/api/health")
        assert result.status_code == 503 and result.json() == {"ok": False, "db": "ok", "worker": "stopped"}
    with api_client(app_factory(enable_worker=False)) as client:
        result = client.get("/api/health")
        assert result.status_code == 200 and result.json() == {"ok": True, "db": "ok", "worker": "disabled"}
        db = client.app.state.db
        monkeypatch.setattr(db, "path", db.root)  # directory cannot be opened as a SQLite database
        result = client.get("/api/health")
        assert result.status_code == 503 and result.json() == {"ok": False, "db": "error", "worker": "disabled"}
