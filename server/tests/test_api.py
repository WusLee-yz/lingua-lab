"""Offline API coverage for inspection, initial examples and failed job retries."""
import asyncio
import json
from unittest.mock import Mock

import pytest

from conftest import make_test_wav_bytes
from lingualab_server import examples, importers, worker
from lingualab_server.asr import AcquisitionError
from lingualab_server.db import track_pending_media
from lingualab_server.profiles import load_profiles, save_profile

INSPECT = "/api/studio/import/youtube/inspect"
VIDEO = {"url": "https://youtu.be/abcdefghijk", "targetLang": "ja"}
JOBS = "/api/studio/jobs"


def test_inspection_uses_settings_off_event_loop_without_queueing(owner_client, monkeypatch):
    def metadata(db, cfg, *args, **kwargs):
        with pytest.raises(RuntimeError, match="no running event loop"):
            asyncio.get_running_loop()
        assert cfg["asrProvider"] == "faster_whisper"
        return '{"title":"Test", "subtitles":{"fr":[]}}'

    monkeypatch.setattr(importers, "_run_yt_dlp", metadata)
    assert owner_client.put("/api/studio/settings", json={"asrProvider": "faster_whisper"}).is_success
    response = owner_client.post(INSPECT, json=VIDEO)
    assert response.status_code == 200
    result = response.json()["inspection"]
    assert result["videoId"] == "abcdefghijk" and result["title"] == "Test"
    assert result["recommendedMode"] == "asr"
    assert owner_client.get(JOBS).json()["jobs"] == []


def test_inspection_validates_before_io_and_returns_safe_errors(owner_client, monkeypatch):
    failure = AcquisitionError("cookie=secret-token https://user:secret-password@example.org")
    yt_dlp = Mock(side_effect=failure)
    monkeypatch.setattr(importers, "_run_yt_dlp", yt_dlp)
    for fields, status in [
        ({"url": "https://example.org/watch?v=abcdefghijk"}, 400),
        ({"targetLang": "xx"}, 400),
        ({"url": " "}, 422),
        ({"targetLang": ""}, 422),
        ({"nativeLang": "en"}, 422),
    ]:
        assert owner_client.post(INSPECT, json={**VIDEO, **fields}).status_code == status
    yt_dlp.assert_not_called()
    response = owner_client.post(INSPECT, json=VIDEO)
    assert response.status_code == 502
    assert response.json()["detail"] and "secret" not in response.text
    yt_dlp.assert_called_once()


def test_inspection_and_retry_require_owner(owner_client, monkeypatch):
    yt_dlp = Mock()
    monkeypatch.setattr(importers, "_run_yt_dlp", yt_dlp)
    invite = owner_client.post("/api/studio/invites", json={}).json()["invite"]
    owner_client.post("/api/auth/logout")
    assert owner_client.post(INSPECT, json=VIDEO).status_code == 401
    assert owner_client.post(f"{JOBS}/missing/retry").status_code == 401
    registered = owner_client.post("/api/auth/register", json={
        "username": "member", "password": "member-password", "inviteCode": invite["code"],
    })
    assert registered.status_code == 201
    assert owner_client.post(INSPECT, json=VIDEO).status_code == 403
    assert owner_client.post(f"{JOBS}/missing/retry").status_code == 403
    yt_dlp.assert_not_called()


@pytest.mark.parametrize(("language", "options", "expected"), [
    ("ja", {"seedExamples": True}, ["R-001"]),
    ("pl", {"seedExamples": True}, []),
    ("ja", {"seedExamples": False}, []),
    ("ja", {}, []),
])
def test_setup_starter_examples(client, language, options, expected):
    db = client.app.state.db
    if language == "pl":
        save_profile(db, load_profiles(db)["en"].model_copy(update={
            "code": "pl", "name": "Polish", "nativeName": "Polski",
        }))
    response = client.post("/api/auth/setup", json={
        "username": "owner", "password": "owner-password", "setupToken": db.setup_token.read_text(),
        "defaultTargetLang": language, **options,
    })
    assert response.status_code == 201
    assert "seedWarning" not in response.json()
    assert client.get("/api/auth/me").json()["role"] == "owner"
    assert client.app.state.setup_token is None and not db.setup_token.exists()
    assert client.get("/api/config").json()["defaultTargetLang"] == language
    if options.get("seedExamples"):
        assert response.json()["seededExamples"] == expected
    else:
        assert set(response.json()) == {"user"}
    index = client.get("/api/kv/app/content/index")
    if expected:
        assert [lesson["id"] for lesson in index.json()["value"]["lessons"]] == expected
        lesson = client.get("/api/kv/app/content/lesson/R-001").json()["value"]
        assert lesson["targetLang"] == "ja" and lesson["isExample"] is True
    else:
        assert index.status_code == 404


def test_setup_keeps_session_and_allows_seed_retry_if_audio_write_fails(client, monkeypatch, caplog):
    db = client.app.state.db
    credentials = {
        "username": "owner", "password": "owner-password", "setupToken": db.setup_token.read_text(),
        "defaultTargetLang": "en", "seedExamples": True,
    }
    with monkeypatch.context() as patch:
        patch.setattr(examples, "atomic_write", Mock(side_effect=OSError("private media path")))
        response = client.post("/api/auth/setup", json=credentials)
    assert response.status_code == 201
    assert response.json()["user"]["role"] == "owner"
    assert response.json()["seedWarning"] == "seed_examples_failed"
    assert response.json()["seededExamples"] == []
    assert "private media path" not in response.text + caplog.text
    assert client.get("/api/auth/me").json()["role"] == "owner"
    assert client.app.state.setup_token is None and not db.setup_token.exists()
    assert client.post("/api/auth/setup", json=credentials).status_code == 409
    for key in ("index", "grammar-rules", "lesson/R-001"):
        assert client.get(f"/api/kv/app/content/{key}").status_code == 404
    retry = client.post("/api/studio/examples/seed", json={"languages": ["en"]})
    assert retry.json()["seeded"] == ["R-001", "EP-01"]
    assert client.get(f"/api/media/{examples.EXAMPLE_AUDIO_FILENAME}").status_code == 200


def test_empty_starter_selection_is_a_noop(owner_client):
    path = "/api/studio/examples/seed"
    response = owner_client.post(path, json={"languages": []})
    assert response.status_code == 200 and response.json() == {"ok": True, "seeded": []}
    assert owner_client.get("/api/kv/app/content/index").status_code == 404
    assert len(owner_client.post(path, json={}).json()["seeded"]) == 6


def _failed_job(db, kind, payload, *, target="ja"):
    with db.connect(write=True) as con:
        job = worker.enqueue_job(con, kind=kind, target_lang=target, native_lang="en", payload=payload)
        con.execute("UPDATE jobs SET status='failed', error='offline' WHERE id=?", (job["id"],))
    return job["id"]


@pytest.mark.parametrize(("kind", "payload"), [
    ("import_youtube", {**VIDEO, "includeReading": True, "forceAsr": True}),
    ("import_web", {"url": "https://example.org/article", "title": "記事"}),
    ("import_text", {"text": "日本語の文章です。", "level": "N3"}),
    ("import_podcast", {"feedUrl": "https://example.org/feed", "episodeGuid": "episode-1"}),
])
def test_retry_copies_import_and_wakes_worker(owner_client, kind, payload):
    db = owner_client.app.state.db
    old_id = _failed_job(db, kind, payload)
    notifier = owner_client.app.state.worker = Mock()
    response = owner_client.post(f"{JOBS}/{old_id}/retry")
    assert response.status_code == 202
    notifier.notify.assert_called_once_with()
    job = response.json()["job"]
    assert job["id"] != old_id and job["kind"] == kind and job["status"] == "queued"
    assert job["targetLang"] == "ja" and job["nativeLang"] == "en"
    assert job["error"] is None and job["lessonIds"] == []
    assert "payload" not in job
    with db.connect() as con:
        stored = con.execute("SELECT payload FROM jobs WHERE id=?", (job["id"],)).fetchone()
        assert json.loads(stored["payload"]) == payload
        assert worker.get_job(con, old_id)["status"] == "failed"


def test_retry_requires_known_failed_job_and_existing_profile(owner_client):
    db = owner_client.app.state.db
    notifier = owner_client.app.state.worker = Mock()
    missing = owner_client.post(f"{JOBS}/missing/retry")
    assert missing.status_code == 404 and missing.json()["detail"] == "unknown_job"
    old_id = _failed_job(db, "import_text", {"text": "Text"}, target="xx")
    invalid = owner_client.post(f"{JOBS}/{old_id}/retry")
    assert invalid.status_code == 400 and "unknown_profile" in invalid.json()["detail"]
    for status in ("queued", "running", "succeeded"):
        with db.connect(write=True) as con:
            con.execute("UPDATE jobs SET status=? WHERE id=?", (status, old_id))
        response = owner_client.post(f"{JOBS}/{old_id}/retry")
        assert response.status_code == 409 and response.json()["detail"] == "job_not_retryable"
    notifier.notify.assert_not_called()
    assert len(owner_client.get(JOBS).json()["jobs"]) == 1


@pytest.mark.parametrize("payload", ["{", "null", "[]"])
def test_retry_rejects_corrupt_payload(owner_client, payload):
    db = owner_client.app.state.db
    old_id = _failed_job(db, "import_text", {})
    with db.connect(write=True) as con:
        con.execute("UPDATE jobs SET payload=? WHERE id=?", (payload, old_id))
    response = owner_client.post(f"{JOBS}/{old_id}/retry")
    assert response.status_code == 409 and response.json()["detail"] == "job_not_retryable"
    assert len(owner_client.get(JOBS).json()["jobs"]) == 1


def test_retry_rejects_deleted_or_unsafe_uploads(owner_client):
    db = owner_client.app.state.db
    notifier = owner_client.app.state.worker = Mock()
    outside = db.root / "private.wav"
    outside.write_bytes(b"private")
    (db.media / "link.wav").symlink_to(outside)
    media_ids = ["deleted.wav", "../private.wav", str(outside), "link.wav", "..", None]
    for media_id in media_ids:
        old_id = _failed_job(db, "import_audio", {"mediaId": media_id})
        response = owner_client.post(f"{JOBS}/{old_id}/retry")
        assert response.status_code == 409 and response.json()["detail"] == "audio_file_expired"
    assert len(owner_client.get(JOBS).json()["jobs"]) == len(media_ids)
    notifier.notify.assert_not_called()


@pytest.mark.parametrize("still_tracked", [True, False])
def test_retry_reclaims_upload_and_protects_it_from_cleanup(owner_client, still_tracked):
    db = owner_client.app.state.db
    path = db.media / "sample.wav"
    path.write_bytes(make_test_wav_bytes())
    old_id = _failed_job(db, "import_audio", {
        "mediaId": path.name, "mimeType": "audio/wav", "title": "Sample",
    })
    if still_tracked:
        with db.connect(write=True) as con:
            track_pending_media(con, path.name, old_id)
    response = owner_client.post(f"{JOBS}/{old_id}/retry")
    assert response.status_code == 202
    new_id = response.json()["job"]["id"]
    # A second click cannot steal the queued job's file or create a duplicate job.
    assert owner_client.post(f"{JOBS}/{old_id}/retry").status_code == 409
    worker._cleanup_pending_media(db)
    assert path.is_file()
    with db.connect() as con:
        assert len(worker.list_jobs(con)) == 2
        assert con.execute("SELECT job_id FROM pending_media WHERE media_id=?", (path.name,)).fetchone()[0] == new_id

    failed = worker.process_job(db, new_id, analyzer_factory=Mock(side_effect=ValueError("offline")))
    assert failed["status"] == "failed"
    assert not path.exists()
    expired = owner_client.post(f"{JOBS}/{new_id}/retry")
    assert expired.status_code == 409 and expired.json()["detail"] == "audio_file_expired"


def test_youtube_subscription_rejects_video_and_duplicate_channel(owner_client, monkeypatch):
    monkeypatch.setattr("lingualab_server.routes.api_studio.validate_external_url", lambda *_: None)
    path = "/api/studio/sources"
    data = {
        "kind": "youtube_channel", "name": "Channel", "url": "@Example",
        "targetLang": "en", "nativeLang": "zh-CN",
    }
    created = owner_client.post(path, json=data).json()["source"]
    assert created["url"] == "https://www.youtube.com/@Example/videos"
    duplicate = owner_client.post(path, json={**data, "url": "https://m.youtube.com/@example/videos/?si=share"})
    assert duplicate.status_code == 409 and duplicate.json()["detail"] == "duplicate_youtube_source"
    invalid = owner_client.post(path, json={**data, "url": "https://youtube.com/watch?v=abcdefghijk"})
    assert invalid.status_code == 400 and invalid.json()["detail"] == "invalid_youtube_source"
    other = owner_client.post(path, json={**data, "targetLang": "ja"}).json()["source"]
    assert owner_client.patch(f"{path}/{other['id']}", json={"targetLang": "en"}).status_code == 409
    assert owner_client.patch(f"{path}/{created['id']}", json={"url": "@Example"}).status_code == 200
    assert owner_client.patch(f"{path}/{other['id']}", json={"enabled": False}).status_code == 200


def test_retry_source_checks_existence_and_active_run(owner_client):
    db = owner_client.app.state.db
    source = owner_client.post("/api/studio/sources", json={
        "kind": "youtube_channel", "name": "Channel", "url": "UC" + "1" * 22,
        "targetLang": "ja", "nativeLang": "en",
    }).json()["source"]
    source_path = f"/api/studio/sources/{source['id']}"
    old_id = owner_client.post(f"{source_path}/run").json()["job"]["id"]
    with db.connect(write=True) as con:
        con.execute("UPDATE jobs SET status='failed' WHERE id=?", (old_id,))
    notifier = owner_client.app.state.worker = Mock()
    retry = f"{JOBS}/{old_id}/retry"
    response = owner_client.post(retry)
    assert response.status_code == 202
    new_id = response.json()["job"]["id"]
    with db.connect() as con:
        assert con.execute("SELECT source_id FROM jobs WHERE id=?", (new_id,)).fetchone()[0] == source["id"]
    duplicate = owner_client.post(retry)
    assert duplicate.status_code == 409 and duplicate.json()["detail"] == "source_already_running"
    assert owner_client.delete(source_path).status_code == 200
    deleted = owner_client.post(retry)
    assert deleted.status_code == 404 and deleted.json()["detail"] == "unknown_source"
    notifier.notify.assert_called_once_with()
