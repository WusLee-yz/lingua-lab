"""Regression coverage for setup, request guards, provider keys and network boundaries."""
import asyncio
import json
import socket
import stat
from concurrent.futures import ThreadPoolExecutor
from threading import Event

import httpx
import pytest
from fastapi.testclient import TestClient
from starlette.formparsers import MultiPartParser

from conftest import api_client
from lingualab_server import asr, auth, importers, llm, main
from lingualab_server.db import normalize_origin, settings
from lingualab_server.profiles import load_profiles


CREDS = {"username": "owner", "password": "password"}
STUDIO = "/api/studio"
UPLOAD = STUDIO + "/import/audio"
SETTINGS = STUDIO + "/settings"


def test_setup_token_persists_until_success(app_factory, caplog):
    app = app_factory()
    path = app.state.db.setup_token
    token = path.read_text()
    assert len(token) == 32
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert token not in caplog.text and ".setup_token" in caplog.text
    with api_client(app_factory()) as client:
        for route in ("/api/config", "/api/auth/me"):
            response = client.get(route)
            assert response.json()["setupRequiresToken"] is True
            assert token not in response.text
        bad = client.post("/api/auth/setup", json={**CREDS, "setupToken": "wrong"})
        assert bad.status_code == 403 and bad.json()["detail"] == "invalid_setup_token"
        malformed = client.post("/api/auth/setup", json={"setupToken": token})
        assert malformed.status_code == 422 and token not in malformed.text
        assert path.read_text() == token
        setup = client.post("/api/auth/setup", json={**CREDS, "setupToken": token, "defaultTargetLang": "ja"})
        assert setup.status_code == 201 and token not in setup.text
        assert not path.exists()
        assert client.get("/api/config").json()["defaultLevel"] == "N3-N2"
        assert client.get("/api/auth/me").json()["setupRequiresToken"] is False
        with app.state.db.connect() as con:
            assert "setupToken" not in settings(con)
    assert app_factory().state.setup_token is None and not path.exists()


def test_env_token_and_prechecks_before_hashing(app_factory, monkeypatch, caplog):
    monkeypatch.setenv("SETUP_TOKEN", "user-provided-token")
    monkeypatch.setenv("ADMIN_USERNAME", "partial-env")
    app = app_factory()
    assert "user-provided-token" not in caplog.text
    assert not app.state.db.setup_token.exists()
    original = auth.hash_password
    calls = []

    def counted(password):
        calls.append(password)
        return original(password)

    monkeypatch.setattr(auth, "hash_password", counted)
    with api_client(app) as client:
        data = {**CREDS, "setupToken": "user-provided-token"}
        assert client.post("/api/auth/register", json=CREDS).status_code == 409
        assert client.post("/api/auth/setup", json={**data, "setupToken": "×"}).status_code == 403
        short = client.post("/api/auth/setup", json={**data, "password": "1234567"})
        assert short.status_code == 400 and short.json()["detail"] == "password_too_short"
        assert not calls
        assert client.post("/api/auth/setup", json=data).status_code == 201
        assert client.post("/api/auth/setup", json=data).status_code == 409
        member = {"username": "member", "password": "password"}
        short = client.post("/api/auth/register", json={**member, "password": "short"})
        assert short.status_code == 400 and short.json()["detail"] == "password_too_short"
        assert client.post("/api/auth/register", json={**member, "inviteCode": "invalid"}).status_code == 403
        assert len(calls) == 1

        # Simulate a competing request consuming the invite while scrypt runs.
        code = client.post(STUDIO + "/invites").json()["invite"]["code"]

        def consume_invite(password):
            with app.state.db.connect(write=True) as con:
                con.execute("UPDATE invite_codes SET uses=1 WHERE code=?", (code,))
            return original(password)

        monkeypatch.setattr(auth, "hash_password", consume_invite)
        assert client.post("/api/auth/register", json={**member, "inviteCode": code}).status_code == 403
        assert client.get(STUDIO + "/invites").json()["invites"][0]["uses"] == 1


def test_short_bootstrap_password_rejected(app_factory, monkeypatch):
    monkeypatch.setenv("ADMIN_USERNAME", "admin")
    monkeypatch.setenv("ADMIN_PASSWORD", "1234567")
    with pytest.raises(ValueError, match="ADMIN_PASSWORD.*8"):
        app_factory()
    monkeypatch.setenv("ADMIN_PASSWORD", "12345678")
    with api_client(app_factory()) as client:
        assert client.post("/api/auth/login", json={"username": "admin", "password": "12345678"}).is_success


def test_throttle_reserves_slots_during_verification(owner_client, monkeypatch):
    client = owner_client
    client.app.state.auth_throttle = auth.AuthThrottle(limit=2)
    login = "/api/auth/login"
    assert client.post(login, json=CREDS).status_code == 401
    entered, release = Event(), Event()

    def verify(*args):
        entered.set()
        assert release.wait(5)
        return False

    monkeypatch.setattr(auth, "verify_password", verify)
    attempt = {"username": "admin", "password": "wrong"}
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(client.post, login, json=attempt)
        try:
            assert entered.wait(5)
            assert client.post(login, json=attempt).status_code == 429
        finally:
            release.set()
        assert pending.result().status_code == 401
    assert client.post(login, json=attempt).status_code == 429


def test_throttle_releases_success_and_counts_exceptions(owner_client, monkeypatch):
    owner_client.app.state.auth_throttle = auth.AuthThrottle(limit=1)
    login = "/api/auth/login"
    creds = {"username": "admin", "password": "strong-password-123"}
    assert owner_client.post(login, json=creds).status_code == 200

    def fail(*args):
        raise RuntimeError("verification failed")

    monkeypatch.setattr(auth, "verify_password", fail)
    with pytest.raises(RuntimeError, match="verification failed"):
        owner_client.post(login, json=creds)
    assert owner_client.post(login, json=creds).status_code == 429


def test_failed_auth_throttle(client, monkeypatch):
    client.app.state.auth_throttle = auth.AuthThrottle(limit=2)
    for _ in range(2):
        assert client.post("/api/auth/login", json=CREDS).status_code == 401
    assert client.post("/api/auth/login", json=CREDS).status_code == 429
    now = auth.monotonic()
    monkeypatch.setattr(auth, "monotonic", lambda: now + 61)
    assert client.post("/api/auth/login", json=CREDS).status_code == 401


def test_cli_proxy_trust(monkeypatch):
    options = {}
    monkeypatch.delenv("FORWARDED_ALLOW_IPS", raising=False)
    monkeypatch.setattr(main, "create_app", lambda: None)
    monkeypatch.setattr(main.uvicorn, "run", lambda app, **kw: options.update(kw))
    main.cli()
    assert options["forwarded_allow_ips"] == "127.0.0.1"
    monkeypatch.setenv("FORWARDED_ALLOW_IPS", "192.0.2.1")
    main.cli()
    assert options["forwarded_allow_ips"] == "192.0.2.1"


def test_csrf_headers_origin_scheme_and_referer(app_factory):
    with TestClient(app_factory()) as client:
        for method in ("POST", "PUT", "DELETE", "PATCH"):
            response = client.request(method, "/api/auth/logout")
            assert response.status_code == 403 and response.json() == {"detail": "csrf_check_failed"}
        client.headers["X-LinguaLab-Request"] = "1"
        for headers in (
            {"Origin": "http://testserver.bad"},
            {"Origin": "https://testserver"},
            {"Origin": "http://testserver:81"},
            {"Origin": "null", "Referer": "http://testserver/"},
            {"Referer": "http://bad.example/page"},
            {"X-LinguaLab-Request": "0"},
        ):
            response = client.post("/api/auth/logout", headers=headers)
            assert response.status_code == 403 and response.json()["detail"] == "csrf_check_failed"
        for headers in ({"Origin": "http://TESTSERVER:80"}, {"Referer": "http://testserver/account"}):
            assert client.post("/api/auth/logout", headers=headers).status_code == 200


def test_user_session_mismatch_all_kv_operations(owner_client):
    url = "/api/kv/user/state/review"
    user_id = owner_client.get("/api/auth/me").json()["user"]["id"]
    expected = {"X-Expected-User-Id": f" {user_id} "}
    assert owner_client.put(url, json={"value": 42}, headers=expected).status_code == 200
    for method in ("GET", "PUT", "DELETE"):
        headers = {"X-Expected-User-Id": str(user_id + 1)}
        data = {"json": {"value": 10}} if method == "PUT" else {}
        response = owner_client.request(method, url, headers=headers, **data)
        assert response.status_code == 401 and response.json()["detail"] == "session_user_mismatch"
    assert owner_client.get(url, headers=expected).json()["value"] == 42


@pytest.mark.parametrize("prefix", ["llm", "asr"])
def test_provider_origin_binding_and_explicit_clear(owner_client, monkeypatch, prefix):
    key, base = prefix + "ApiKey", prefix + "BaseUrl"
    clear = "clear" + prefix.capitalize() + "ApiKey"
    monkeypatch.setenv(prefix.upper() + "_API_KEY", "original")
    monkeypatch.setenv(prefix.upper() + "_BASE_URL", "https://provider.example/v1")
    assert normalize_origin("https://PROVIDER.example:443/other") == "https://provider.example:443"
    assert normalize_origin("http://[::1]/v1") == "http://[::1]:80"
    assert owner_client.put(SETTINGS, json={base: "https://PROVIDER.example:443/v2"}).status_code == 200
    new_url = "https://provider.example:8443/v3"
    for updates in ({base: new_url}, {base: new_url, key: ""}, {base: "http://provider.example"}):
        rejected = owner_client.put(SETTINGS, json=updates)
        assert rejected.status_code == 400
        assert rejected.json()["detail"] == f"{prefix}_origin_changed_key_required"
    for secret in (" leading", "trailing ", "one\r\ntwo", "foo\x00bar", "a\x7fb", " "):
        rejected = owner_client.put(SETTINGS, json={key: secret})
        assert rejected.status_code == 400 and rejected.json()["detail"] == "invalid_api_key"
    db = owner_client.app.state.db
    with db.connect() as con:
        assert settings(con)[key] == "original"
    assert owner_client.put(SETTINGS, json={base: new_url, key: "replacement"}).status_code == 200
    with db.connect() as con:
        assert settings(con)[key + "Origin"] == "https://provider.example:8443"
        assert settings(con)[key] == "replacement"
    result = owner_client.put(SETTINGS, json={base: "https://other.example", clear: True})
    assert result.status_code == 200
    assert result.json()["settings"]["has" + prefix.capitalize() + "ApiKey"] is False
    with db.connect() as con:
        stored = dict(con.execute("SELECT * FROM site_settings"))
        assert json.loads(stored[key]) == json.loads(stored[key + "Origin"]) == ""
        assert clear not in stored and settings(con)[key] == ""


@pytest.mark.parametrize("prefix,build,error", [
    ("llm", llm.build_analyzer, llm.AnalysisError),
    ("asr", asr.build_asr, asr.AcquisitionError),
])
def test_legacy_key_never_bound_to_changed_env_on_upgrade(owner_client, monkeypatch, prefix, build, error):
    db = owner_client.app.state.db
    key, flag = prefix + "ApiKey", prefix + "KeyOriginUnknown"
    env_url = prefix.upper() + "_BASE_URL"
    monkeypatch.setenv(env_url, "https://original.example")
    with db.connect(write=True) as con:
        con.execute("INSERT INTO site_settings VALUES (?, ?)", (key, json.dumps("legacy-secret")))
    monkeypatch.setenv(env_url, "https://replacement.example")
    monkeypatch.setenv(prefix.upper() + "_API_KEY", "fallback-secret")
    db.initialize()
    with db.connect() as con:
        cfg = settings(con)
        assert key + "Origin" not in dict(con.execute("SELECT * FROM site_settings"))
        assert cfg[key] == cfg[key + "Origin"] == ""
        assert cfg[flag] is True
    with pytest.raises(error, match="Re-enter or clear.*Studio Settings"):
        build(cfg)
    for result in (owner_client.get(SETTINGS), owner_client.put(SETTINGS, json={key: ""})):
        assert result.json()["settings"][flag] is True
        assert "legacy-secret" not in result.text and "fallback-secret" not in result.text
    result = owner_client.put(SETTINGS, json={key: "new-secret"})
    assert result.json()["settings"][flag] is False
    with db.connect() as con:
        assert settings(con)[key + "Origin"] == "https://replacement.example:443"
        assert settings(con)[key] == "new-secret"
    result = owner_client.put(SETTINGS, json={"clear" + prefix.capitalize() + "ApiKey": True})
    assert result.json()["settings"][flag] is False
    with db.connect() as con:
        assert settings(con)[key] == settings(con)[key + "Origin"] == ""


def test_clear_provider_key_directly_overrides_environment(owner_client, monkeypatch):
    monkeypatch.setenv("LLM_API_KEY", "from-env")
    assert owner_client.get(SETTINGS).json()["settings"]["hasLlmApiKey"]
    response = owner_client.put(SETTINGS, json={"clearLlmApiKey": True})
    assert not response.json()["settings"]["hasLlmApiKey"]
    monkeypatch.setenv("LLM_API_KEY", "changed-env")
    with owner_client.app.state.db.connect() as con:
        assert settings(con)["llmApiKey"] == ""


def test_no_key_leak_when_provider_env_changes(owner_client, monkeypatch):
    monkeypatch.setenv("LLM_API_KEY", "private-key")
    assert owner_client.put(SETTINGS, json={"llmBaseUrl": "https://api.openai.com/v2"}).status_code == 200
    monkeypatch.setenv("LLM_BASE_URL", "https://other.example")
    with owner_client.app.state.db.connect() as con:
        assert settings(con)["llmApiKey"] == ""


def _asgi_post(app, url, *, cookie="", length=None, chunks=()):
    """An unexpected receive, including one after the limit is reached, fails the test."""
    headers = [(b"host", b"testserver"), (b"x-lingualab-request", b"1"),
               (b"content-type", b"multipart/form-data; boundary=xyz" if url == UPLOAD else b"application/json")]
    if cookie:
        headers.append((b"cookie", cookie.encode()))
    if length is not None:
        headers.append((b"content-length", str(length).encode()))
    scope = {"type": "http", "method": "POST", "path": url, "headers": headers,
             "query_string": b"", "scheme": "http", "http_version": "1.1"}
    messages = []
    chunks = iter(chunks)

    async def receive():
        chunk = next(chunks, None)
        assert chunk is not None, "middleware read the request after it should have rejected it"
        return {"type": "http.request", "body": chunk, "more_body": True}

    async def send(message):
        messages.append(message)

    asyncio.run(app(scope, receive, send))
    return messages[0]["status"]


def test_auth_and_size_before_multipart(owner_client, monkeypatch):
    app = owner_client.app
    owner = f"{auth.COOKIE}={owner_client.cookies[auth.COOKIE]}"
    invite = owner_client.post(STUDIO + "/invites").json()["invite"]
    with api_client(app) as other:
        assert other.post("/api/auth/register", json={**CREDS, "inviteCode": invite["code"]}).status_code == 201
        member = f"{auth.COOKIE}={other.cookies[auth.COOKIE]}"
    monkeypatch.setattr(MultiPartParser, "parse", lambda *_: pytest.fail("multipart parsed too early"))
    monkeypatch.setenv("MAX_UPLOAD_BYTES", "64")
    assert _asgi_post(app, UPLOAD) == 401
    assert _asgi_post(app, UPLOAD, cookie=member) == 403
    limit = 2 * 1024 * 1024 + 64
    assert _asgi_post(app, UPLOAD, cookie=owner, length=limit + 1) == 413
    for declared_length in (None, 1):
        assert _asgi_post(app, UPLOAD, cookie=owner, length=declared_length,
                          chunks=(b"a" * limit, b"b")) == 413
    assert _asgi_post(app, "/api/auth/login", length=16 * 1024 * 1024 + 1) == 413
    assert _asgi_post(app, "/api/auth/login", chunks=(b"a" * 1024 * 1024,) * 17) == 413


def test_symlinked_404_outside_static_refused(app_factory, tmp_path):
    static = tmp_path / "static"
    static.mkdir()
    secret = tmp_path / "private.html"
    secret.write_text("private data")
    (static / "404.html").symlink_to(secret)
    with api_client(app_factory(static_dir=static)) as client:
        for url in ("/no-page", "/404.html"):
            response = client.get(url)
            assert response.status_code == 404 and "private data" not in response.text


def test_validated_address_is_transport_target_at_every_redirect(clean_env, monkeypatch):
    destinations = {"first.example": "93.184.216.34", "last.example": "2606:4700:4700::1111"}
    queries = []
    connections = []

    def resolve(host, port, type):
        address = "127.0.0.1" if host in queries else destinations[host]
        queries.append(host)
        return [(socket.AF_INET6 if ":" in address else socket.AF_INET, type, 6, "", (address, port))]

    def transport(request):
        connections.append((request.url.host, request.url.port, request.headers["host"],
                            request.extensions["sni_hostname"]))
        if len(connections) == 1:
            return httpx.Response(302, headers={"Location": "https://last.example:8443/path"})
        return httpx.Response(200, content=b"ok")

    monkeypatch.setattr(socket, "getaddrinfo", resolve)
    with httpx.Client(transport=httpx.MockTransport(transport)) as client:
        result = importers.safe_http_get("https://first.example/start", client=client)
    assert result[:2] == ("https://last.example:8443/path", b"ok")
    assert queries == list(destinations)
    assert connections == [
        ("93.184.216.34", None, "first.example", "first.example"),
        ("2606:4700:4700::1111", 8443, "last.example:8443", "last.example"),
    ]


def test_cgnat_and_mixed_public_private_answers_rejected(clean_env, monkeypatch):
    for host in ("100.64.0.1", "[::ffff:100.64.0.1]", "224.0.0.1"):
        with pytest.raises(ValueError, match="non-public"):
            importers.validate_external_url(f"http://{host}/")
    monkeypatch.setattr(socket, "getaddrinfo", lambda host, port, type: [
        (socket.AF_INET, type, 6, "", (ip, port)) for ip in ("93.184.216.34", "100.64.0.1")
    ])
    with pytest.raises(ValueError, match="non-public"):
        importers.validate_external_url("https://mixed.example/")


def test_youtube_hosts_enforced_before_subprocess(owner_client, monkeypatch):
    db = owner_client.app.state.db
    monkeypatch.setattr(importers, "_run_yt_dlp", lambda *_a, **_kw: pytest.fail("unexpected yt-dlp"))
    source = dict(kind="youtube_channel", name="Feed", targetLang="en", nativeLang="de")
    created = owner_client.post(STUDIO + "/sources", json={**source, "url": "UC" + "1" * 22})
    source_id = created.json()["source"]["id"]
    for origin in ("https://notyoutube.com", "http://youtube.com.example", "ftp://youtube.com",
                   "https://youtube-nocookie.com", "https://other.example@youtube.com"):
        url = origin + "/watch?v=abcdefghijk"
        video = dict(url=url, targetLang="en", nativeLang="de")
        assert owner_client.post(STUDIO + "/import/youtube", json=video).status_code == 400
        assert owner_client.post(STUDIO + "/sources", json={**source, "url": url}).status_code == 400
        assert owner_client.patch(f"{STUDIO}/sources/{source_id}", json={"url": url}).status_code == 400
        with pytest.raises(ValueError):
            importers.discover_source_items({**source, "url": url}, db, {})
        with pytest.raises(ValueError):
            importers.import_youtube(url, load_profiles(db)["en"], "de", None, db, {})
