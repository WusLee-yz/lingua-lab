"""Tests for auth, env bootstrap, invites, RBAC, and scoped KV with optimistic locking."""
from __future__ import annotations

from fastapi.testclient import TestClient

from conftest import api_client, setup_owner


def test_setup_login_logout_and_config(client: TestClient):
    cfg = client.get("/api/config")
    assert cfg.status_code == 200
    body = cfg.json()
    assert body["mode"] == "selfhost"
    assert body["needsSetup"] is True
    assert body["publicRead"] is False
    assert body["allowRegistration"] is False
    assert len(body["profiles"]) == 5

    me = client.get("/api/auth/me").json()
    assert me == {"user": None, "role": "guest", "needsSetup": True, "setupRequiresToken": True, "publicRead": False}

    # Initial owner setup
    res = client.post(
        "/api/auth/setup",
        json={
            "username": "owner",
            "setupToken": client.app.state.db.setup_token.read_text(),
            "password": "owner-password",
            "siteTitle": "My Lingua Lab",
            "defaultTargetLang": "ja",
            "defaultNativeLang": "en",
        },
    )
    assert res.status_code == 201
    assert res.json()["user"]["role"] == "owner"

    # Second setup must fail with 409
    again = client.post("/api/auth/setup", json={"setupToken": "expired", "username": "other", "password": "password"})
    assert again.status_code == 409

    cfg2 = client.get("/api/config").json()
    assert cfg2["needsSetup"] is False
    assert cfg2["siteTitle"] == "My Lingua Lab"
    assert cfg2["defaultTargetLang"] == "ja"
    assert cfg2["defaultNativeLang"] == "en"

    # Logout and re-login
    assert client.post("/api/auth/logout").status_code == 200
    assert client.get("/api/auth/me").json()["role"] == "guest"

    bad = client.post("/api/auth/login", json={"username": "owner", "password": "wrong"})
    assert bad.status_code == 401

    good = client.post("/api/auth/login", json={"username": "owner", "password": "owner-password"})
    assert good.status_code == 200
    assert client.get("/api/auth/me").json()["role"] == "owner"


def test_env_bootstrap_owner(tmp_path, monkeypatch, app_factory):
    monkeypatch.setenv("ADMIN_USERNAME", "bootadmin")
    monkeypatch.setenv("ADMIN_PASSWORD", "bootsecret99")
    app = app_factory(data_dir=tmp_path / "boot_data")
    with api_client(app) as tc:
        assert tc.get("/api/config").json()["needsSetup"] is False
        r = tc.post("/api/auth/login", json={"username": "bootadmin", "password": "bootsecret99"})
        assert r.status_code == 200
        assert r.json()["user"]["role"] == "owner"


def test_invites_registration_and_rbac(app_factory, tmp_path):
    app = app_factory(data_dir=tmp_path / "rbac_data")
    with api_client(app) as owner_tc, api_client(app) as member_tc, api_client(app) as guest_tc:
        setup_owner(owner_tc)

        # Registration closed without invite
        r_closed = member_tc.post("/api/auth/register", json={"username": "alice", "password": "password2"})
        assert r_closed.status_code == 403

        # Create 1-use invite
        inv = owner_tc.post("/api/studio/invites", json={"maxUses": 1, "note": "For Alice"})
        assert inv.status_code == 201
        code = inv.json()["invite"]["code"]
        assert inv.json()["invite"]["revoked"] is False
        assert inv.json()["invite"]["uses"] == 0

        # List invites
        listed = owner_tc.get("/api/studio/invites").json()["invites"]
        assert len(listed) == 1 and listed[0]["code"] == code

        # Register Alice using invite
        r_ok = member_tc.post(
            "/api/auth/register",
            json={"username": "alice", "password": "password2", "inviteCode": code},
        )
        assert r_ok.status_code == 201
        assert r_ok.json()["user"]["role"] == "member"

        # Exhausted invite fails
        r_exhaust = guest_tc.post(
            "/api/auth/register",
            json={"username": "bob", "password": "password3", "inviteCode": code},
        )
        assert r_exhaust.status_code == 403

        # Revoked invite fails
        inv2 = owner_tc.post("/api/studio/invites", json={"maxUses": 5}).json()["invite"]["code"]
        assert owner_tc.delete(f"/api/studio/invites/{inv2}").status_code == 200
        assert guest_tc.post(
            "/api/auth/register", json={"username": "bob", "password": "password3", "inviteCode": inv2}
        ).status_code == 403

        # Users list (owner only)
        users = owner_tc.get("/api/studio/users")
        assert users.status_code == 200
        assert [u["username"] for u in users.json()["users"]] == ["owner", "alice"]

        # RBAC: member gets 403 on Studio, guest gets 401
        assert member_tc.get("/api/studio/settings").status_code == 403
        assert guest_tc.get("/api/studio/settings").status_code == 401


def test_kv_public_read_optimistic_locking_and_user_isolation(app_factory, tmp_path):
    app = app_factory(data_dir=tmp_path / "kv_data")
    with api_client(app) as owner_tc, api_client(app) as member_tc, api_client(app) as guest_tc:
        setup_owner(owner_tc)
        inv = owner_tc.post("/api/studio/invites", json={"maxUses": 2}).json()["invite"]["code"]
        member_tc.post("/api/auth/register", json={"username": "alice", "password": "password2", "inviteCode": inv})

        # Owner writes app KV
        w1 = owner_tc.put("/api/kv/app/content/index", json={"value": {"hello": 1}, "onlyIfAbsent": True})
        assert w1.status_code == 200
        assert w1.json()["version"] == "1"

        # onlyIfAbsent fails with 412 when already present
        w_dup = owner_tc.put("/api/kv/app/content/index", json={"value": {"hello": 2}, "onlyIfAbsent": True})
        assert w_dup.status_code == 412
        assert w_dup.json()["current_version"] == "1"

        # If-Match wrong version -> 412
        w_bad_etag = owner_tc.put(
            "/api/kv/app/content/index",
            headers={"If-Match": '"99"'},
            json={"value": {"hello": 3}},
        )
        assert w_bad_etag.status_code == 412
        assert w_bad_etag.json()["current_version"] == "1"

        # If-Match right version -> 200, version increments to 2
        w2 = owner_tc.put(
            "/api/kv/app/content/index",
            headers={"If-Match": '"1"'},
            json={"value": {"hello": 4}},
        )
        assert w2.status_code == 200
        assert w2.json()["version"] == "2"

        assert guest_tc.get("/api/kv/app/content/index").status_code == 401
        assert owner_tc.put("/api/studio/settings", json={"publicRead": True}).is_success
        # Guest can read app KV when publicRead=True
        assert guest_tc.get("/api/kv/app/content/index").status_code == 200
        assert guest_tc.get("/api/kv/app/content/index").json()["value"] == {"hello": 4}
        # Member cannot write app KV
        assert member_tc.put("/api/kv/app/content/index", json={"value": {"hack": True}}).status_code == 403

        # Switch publicRead=False -> guest gets 401 on app KV, member still gets 200
        assert owner_tc.put("/api/studio/settings", json={"publicRead": False}).status_code == 200
        assert guest_tc.get("/api/kv/app/content/index").status_code == 401
        assert member_tc.get("/api/kv/app/content/index").status_code == 200

        # User KV strict isolation
        assert owner_tc.put("/api/kv/user/state/progress", json={"value": {"user": "owner"}}).status_code == 200
        assert member_tc.put("/api/kv/user/state/progress", json={"value": {"user": "alice"}}).status_code == 200
        assert owner_tc.get("/api/kv/user/state/progress").json()["value"] == {"user": "owner"}
        assert member_tc.get("/api/kv/user/state/progress").json()["value"] == {"user": "alice"}
        assert guest_tc.get("/api/kv/user/state/progress").status_code == 401

        # Delete with stale version -> 412, then matching version -> 200
        assert owner_tc.delete("/api/kv/app/content/index?ifVersion=1").status_code == 412
        assert owner_tc.delete("/api/kv/app/content/index?ifVersion=2").status_code == 200
        assert owner_tc.get("/api/kv/app/content/index").status_code == 404
