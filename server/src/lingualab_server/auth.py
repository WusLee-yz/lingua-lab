import hashlib
import hmac
import logging
import os
import secrets
import sqlite3
import time
from collections import Counter, OrderedDict, deque
from datetime import UTC, datetime, timedelta
from threading import Lock
from time import monotonic

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import Field, field_validator

from .db import is_default_site_title, atomic_write, default_publication_identity, enabled, now, settings, update_settings
from .profiles import Code, StrictModel, Text, load_profiles

COOKIE = "lingualab_session"
TTL = 30 * 86400
router = APIRouter(prefix="/api/auth")


class Credentials(StrictModel):
    username: Text = Field(max_length=100)
    password: Text = Field(max_length=1024)

    @field_validator("username")
    @classmethod
    def trim(cls, name):
        return name.strip()


class NewAccount(Credentials):
    # Let the endpoints return password_too_short even for an empty string.
    password: str = Field(max_length=1024)

    def check_password(self):
        if len(self.password) < 8 or not self.password.strip():
            raise HTTPException(400, "password_too_short")


class Setup(NewAccount):
    setupToken: Text
    siteTitle: Text | None = None
    defaultTargetLang: Code | None = None
    defaultNativeLang: Text | None = None
    seedExamples: bool = False


class Registration(NewAccount):
    inviteCode: str | None = None


class Invite(StrictModel):
    maxUses: int | None = Field(1, gt=0, le=2**31 - 1)
    expiresInHours: float | None = Field(None, gt=0, le=876000)
    note: str | None = None


def hash_password(password, salt=None):
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, n=2**14, r=8, p=1)
    return salt.hex() + ":" + digest.hex()


def verify_password(password, encoded):
    return hmac.compare_digest(hash_password(password, bytes.fromhex(encoded.split(":")[0])), encoded)


def needs_setup(con):
    return con.execute("SELECT 1 FROM users LIMIT 1").fetchone() is None


def add_user(con, username, password_hash, role):
    try:
        row = con.execute(
            "INSERT INTO users(username,password_hash,role,createdAt) VALUES (?,?,?,?) "
            "RETURNING id,username,role", (username, password_hash, role, now())).fetchone()
    except sqlite3.IntegrityError as exc:
        raise HTTPException(409, "username_taken") from exc
    return dict(row)


def bootstrap(db):
    username, password = os.getenv("ADMIN_USERNAME"), os.getenv("ADMIN_PASSWORD")
    with db.connect(write=True) as con:
        if not needs_setup(con):
            return None
        if username and password:
            creds = NewAccount(username=username, password=password)
            try:
                creds.check_password()
            except HTTPException:
                raise ValueError("ADMIN_PASSWORD must be at least 8 characters and not blank") from None
            add_user(con, creds.username, hash_password(password), "owner")
        else:
            token = os.getenv("SETUP_TOKEN")
            if not token:
                # BEGIN IMMEDIATE serializes first boot across processes.
                if db.setup_token.is_file() and not db.setup_token.is_symlink():
                    token = db.setup_token.read_text().strip()
                if not token:
                    token = secrets.token_urlsafe(24)
                    atomic_write(db.setup_token, token.encode())
                db.setup_token.chmod(0o600)
                logging.getLogger(__name__).warning("Read the first-owner setup token from DATA_DIR/.setup_token.")
            else:
                logging.getLogger(__name__).info("First-owner setup uses the configured SETUP_TOKEN.")
            return token
    db.setup_token.unlink(missing_ok=True)
    return None


class AuthThrottle:
    """Bound memory and limit failed attempts per client and endpoint per minute."""

    def __init__(self, limit=10):
        self.limit = limit
        self.failures = OrderedDict()
        self.active = Counter()
        self.lock = Lock()

    def reserve(self, key):
        with self.lock:
            times = self.failures.get(key, deque())
            cutoff = monotonic() - 60
            while times and times[0] <= cutoff:
                times.popleft()
            if self.active[key] + len(times) >= self.limit:
                raise HTTPException(429, "too_many_attempts", headers={"Retry-After": "60"})
            self.active[key] += 1

    def finish(self, key, *, success):
        with self.lock:
            self.active[key] -= 1
            if not self.active[key]:
                del self.active[key]
            if success:
                return
            self.failures.setdefault(key, deque(maxlen=self.limit)).append(monotonic())
            self.failures.move_to_end(key)
            if len(self.failures) > 4096:
                self.failures.popitem(last=False)


def throttle(request: Request):
    limiter = request.app.state.auth_throttle
    key = (request.client.host if request.client else "", request.scope["path"])
    limiter.reserve(key)
    success = False
    try:
        yield
        success = True
    finally:
        limiter.finish(key, success=success)


def token_hash(token):
    return hashlib.sha256(token.encode()).hexdigest()


def login_user(con, request, response, user):
    token = secrets.token_urlsafe(32)
    con.execute("DELETE FROM sessions WHERE expires<=? OR token_hash=?",
                (int(time.time()), token_hash(request.cookies.get(COOKIE, ""))))
    con.execute("INSERT INTO sessions VALUES (?,?,?)",
                (token_hash(token), user["id"], int(time.time()) + TTL))
    response.set_cookie(COOKIE, token, max_age=TTL, httponly=True, samesite="lax",
                        secure=enabled("COOKIE_SECURE") or request.url.scheme == "https")
    return {"user": user}


def database(request: Request):
    return request.app.state.db


def current_user(request: Request, db=Depends(database)):
    token = request.cookies.get(COOKIE)
    if token:
        with db.connect() as con:
            row = con.execute("SELECT id,username,role FROM users JOIN sessions ON users.id=user_id "
                              "WHERE token_hash=? AND expires>?", (token_hash(token), int(time.time()))).fetchone()
            if row:
                return dict(row)
    return None


def authenticated(user=Depends(current_user)):
    if not user:
        raise HTTPException(401, "login_required")
    return user


def owner(user=Depends(authenticated)):
    if user["role"] != "owner":
        raise HTTPException(403, "owner_required")
    return user


def read_headers(con, user):
    public = settings(con)["publicRead"]
    headers = {"X-LinguaLab-Public-Read": "1" if public else "0"}
    if not public:
        headers["Cache-Control"] = "private, no-store"
        if not user:
            raise HTTPException(401, "login_required", headers=headers)
    return headers


@router.get("/me")
def me(db=Depends(database), user=Depends(current_user)):
    with db.connect() as con:
        pending = needs_setup(con)
        return dict(user=user, role=user["role"] if user else "guest",
                    needsSetup=pending, setupRequiresToken=pending, publicRead=settings(con)["publicRead"])


@router.post("/setup", status_code=201, dependencies=[Depends(throttle)])
def setup(data: Setup, request: Request, response: Response, db=Depends(database)):
    with db.connect() as con:
        if not needs_setup(con):
            raise HTTPException(409, "already_configured")
        expected = request.app.state.setup_token
        if not expected or not hmac.compare_digest(data.setupToken.encode(), expected.encode()):
            raise HTTPException(403, "invalid_setup_token")
        data.check_password()
        cfg = settings(con)
        lang = data.defaultTargetLang or cfg["defaultTargetLang"]
    profiles = load_profiles(db)
    profile = profiles.get(lang)
    if not profile:
        raise HTTPException(400, "unknown_profile")
    publication = default_publication_identity(lang, profiles)
    level = cfg["defaultLevel"] if lang == cfg["defaultTargetLang"] and cfg["defaultLevel"] in profile.levels else profile.defaultLevel
    title = cfg["siteTitle"]
    if is_default_site_title(title, profiles):
        title = publication["defaultTitle"]
    digest = hash_password(data.password)
    with db.connect(write=True) as con:
        if not needs_setup(con):
            raise HTTPException(409, "already_configured")
        user = add_user(con, data.username, digest, "owner")
        updates = data.model_dump(include={"defaultTargetLang", "defaultNativeLang"}, exclude_none=True)
        update_settings(con, {
            **updates,
            "defaultLevel": level,
            "siteTitle": data.siteTitle or title,
            "siteSubtitle": publication["subtitle"],
        })
        result = login_user(con, request, response, user)
    request.app.state.setup_token = None
    db.setup_token.unlink(missing_ok=True)
    if data.seedExamples:
        # examples depends on kv, which imports the authentication dependencies above.
        from .examples import seed_examples

        try:
            result["seededExamples"] = seed_examples(db, languages=[lang])
        except Exception as exc:
            # Owner and session are committed. Keep the login cookie and allow a Studio retry.
            logging.getLogger(__name__).warning("Starter lessons failed after setup (%s).", type(exc).__name__)
            result.update(seededExamples=[], seedWarning="seed_examples_failed")
    return result


@router.post("/login", dependencies=[Depends(throttle)])
def login(data: Credentials, request: Request, response: Response, db=Depends(database)):
    with db.connect() as con:
        row = con.execute("SELECT id,username,role,password_hash FROM users WHERE username=?",
                          (data.username,)).fetchone()
    if not row or not verify_password(data.password, row["password_hash"]):
        raise HTTPException(401, "invalid_credentials")
    with db.connect(write=True) as con:
        return login_user(con, request, response, {k: row[k] for k in ("id", "username", "role")})


_INVITE_ELIGIBLE = ("code=? AND revoked=0 AND (maxUses IS NULL OR uses<maxUses) "
                    "AND (expiresAt IS NULL OR expiresAt>?)")


@router.post("/register", status_code=201, dependencies=[Depends(throttle)])
def register(data: Registration, request: Request, response: Response, db=Depends(database)):
    with db.connect() as con:
        if needs_setup(con):
            raise HTTPException(409, "setup_required")
        data.check_password()
        if data.inviteCode or not settings(con)["allowRegistration"]:
            if not con.execute(f"SELECT 1 FROM invite_codes WHERE {_INVITE_ELIGIBLE}",
                               (data.inviteCode, now())).fetchone():
                raise HTTPException(403, "invalid_invite")
    digest = hash_password(data.password)
    with db.connect(write=True) as con:
        if needs_setup(con):
            raise HTTPException(409, "setup_required")
        if data.inviteCode or not settings(con)["allowRegistration"]:
            changed = con.execute(
                f"UPDATE invite_codes SET uses=uses+1 WHERE {_INVITE_ELIGIBLE}",
                (data.inviteCode, now())).rowcount
            if not changed:
                raise HTTPException(403, "invalid_invite")
        user = add_user(con, data.username, digest, "member")
        return login_user(con, request, response, user)


@router.post("/logout")
def logout(request: Request, response: Response, db=Depends(database)):
    with db.connect(write=True) as con:
        con.execute("DELETE FROM sessions WHERE token_hash=?", (token_hash(request.cookies.get(COOKIE, "")),))
    response.delete_cookie(COOKIE, httponly=True, samesite="lax",
                           secure=enabled("COOKIE_SECURE") or request.url.scheme == "https")
    return {"ok": True}


admin = APIRouter(prefix="/api/studio", dependencies=[Depends(owner)])


def invite_record(row):
    return {**row, "revoked": bool(row["revoked"])}


@admin.post("/invites", status_code=201)
def invite(data: Invite = Invite(), db=Depends(database)):
    expires = None
    if data.expiresInHours:
        expires = (datetime.now(UTC) + timedelta(hours=data.expiresInHours)).isoformat(
            timespec="milliseconds").replace("+00:00", "Z")
    with db.connect(write=True) as con:
        row = con.execute(
            "INSERT INTO invite_codes(code,maxUses,expiresAt,note,createdAt) VALUES (?,?,?,?,?) RETURNING *",
            (secrets.token_urlsafe(18), data.maxUses, expires, data.note, now())).fetchone()
        return {"invite": invite_record(row)}


@admin.get("/invites")
def invites(db=Depends(database)):
    with db.connect() as con:
        return {"invites": [invite_record(r) for r in con.execute("SELECT * FROM invite_codes ORDER BY rowid DESC")]}


@admin.delete("/invites/{code}")
def revoke(code: str, db=Depends(database)):
    with db.connect(write=True) as con:
        if not con.execute("UPDATE invite_codes SET revoked=1 WHERE code=?", (code,)).rowcount:
            raise HTTPException(404, "unknown_invite")
    return {"ok": True}


@admin.get("/users")
def users(db=Depends(database)):
    with db.connect() as con:
        return {"users": [dict(r) for r in con.execute("SELECT id,username,role,createdAt FROM users ORDER BY id")]}
