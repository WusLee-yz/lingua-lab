"""Short-lived connections. No DB locks are held during source acquisition or analysis."""
import json
import os
import re
import secrets
import sqlite3
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from tempfile import NamedTemporaryFile

import httpx

ROOT = Path(__file__).resolve().parents[3]
_SAFE_MEDIA_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
GRAMMAR_KEY = "content/grammar-rules"
PROVIDERS = ("llm", "asr")
DEFAULT_PROVIDER_URL = "https://api.openai.com/v1"
DEFAULT_LLM_BASE_URLS = {
    "openai": "https://api.openai.com/v1",
    "anthropic": "https://api.anthropic.com",
    "gemini": "https://generativelanguage.googleapis.com/v1beta",
}
API_LLM_PROVIDERS = tuple(DEFAULT_LLM_BASE_URLS.keys())
CLI_LLM_PROVIDERS = ("codex", "claude")
PUBLICATIONS = {
    "ja": ("日本語ラボ", "日本語精読・精聴ジャーナル"),
    "de": ("Deutsch Lab", "SPRACHJOURNAL"),
    "en": ("English Lab", "LANGUAGE JOURNAL"),
    "fr": ("Français Lab", "JOURNAL DE LANGUE"),
    "es": ("Español Lab", "DIARIO DE IDIOMAS"),
}


def default_publication_identity(lang_code, profiles):
    if lang_code in PUBLICATIONS:
        title, subtitle = PUBLICATIONS[lang_code]
    else:
        name = profiles[lang_code].nativeName
        title, subtitle = f"{name} Lab", f"{name} Journal"
    return {"defaultTitle": title, "subtitle": subtitle}


def is_default_site_title(title, profiles):
    value = title.strip()
    return value in ("", "Lingua Lab") or any(
        value == default_publication_identity(code, profiles)["defaultTitle"] for code in profiles
    )


def normalize_origin(url: str) -> str:
    """Use the provider client's URL parser for both binding and comparison."""
    try:
        parsed = httpx.URL(url)
    except httpx.InvalidURL as exc:
        raise ValueError("invalid_origin") from exc
    if (parsed.scheme not in {"http", "https"} or not parsed.raw_host or parsed.userinfo
            or "\\" in url or any(c.isspace() for c in url)):
        raise ValueError("invalid_origin")
    host = parsed.raw_host.decode("ascii").lower()
    if ":" in host:
        host = f"[{host}]"
    port = parsed.port if parsed.port is not None else (443 if parsed.scheme == "https" else 80)
    if not 0 < port <= 65535:
        raise ValueError("invalid_origin")
    return f"{parsed.scheme}://{host}:{port}"


def _origin_or_empty(url):
    try:
        return normalize_origin(url)
    except ValueError:
        return ""


def grammar_rule_number(rule_id):
    # Only numeric IDs representable by SQLite INTEGER participate in the sequence.
    match = re.fullmatch(r"G-([0-9]{1,19})", str(rule_id))
    if match and (number := int(match[1])) < 2**63:
        return number
    return 0


def remember_grammar_ids(con, store):
    """Keep the high-water mark even if a lesson or the entire catalog is removed."""
    rules = store.get("rules") if isinstance(store, dict) else None
    highest = 0
    if isinstance(rules, list):
        for rule in rules:
            if isinstance(rule, dict):
                highest = max(highest, grammar_rule_number(rule.get("id")))
    con.execute(
        "INSERT INTO lesson_sequences(kind,last_id) VALUES ('grammar_rule',?) "
        "ON CONFLICT(kind) DO UPDATE SET last_id=max(last_id,excluded.last_id)",
        (highest,),
    )


def now():
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def track_pending_media(con, media_id: str, job_id: str):
    con.execute("INSERT INTO pending_media(media_id,job_id,created_at) VALUES (?,?,?)",
                (media_id, job_id, now()))


def enabled(name, default=False):
    return os.getenv(name, str(default)).lower() == "true"


def atomic_write(path: Path, data: bytes):
    with NamedTemporaryFile(dir=path.parent, delete=False) as fp:
        tmp = Path(fp.name)
        try:
            fp.write(data)
            fp.close()
            tmp.replace(path)
        finally:
            tmp.unlink(missing_ok=True)


SCHEMA = """
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS users(
 id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT COLLATE NOCASE NOT NULL UNIQUE,
 password_hash TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('owner','member')),
 createdAt TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(
 token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS invite_codes(
 code TEXT PRIMARY KEY, maxUses INTEGER, uses INTEGER NOT NULL DEFAULT 0, expiresAt TEXT,
 revoked INTEGER NOT NULL DEFAULT 0, note TEXT, createdAt TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS kv_app(
 key TEXT PRIMARY KEY, value_json TEXT NOT NULL, version INTEGER NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS kv_user(
 user_id INTEGER REFERENCES users(id) ON DELETE CASCADE, key TEXT NOT NULL,
 value_json TEXT NOT NULL, version INTEGER NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(user_id,key));
CREATE TABLE IF NOT EXISTS site_settings(key TEXT PRIMARY KEY, value_json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS lesson_sequences(kind TEXT PRIMARY KEY, last_id INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sources(
 id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, url TEXT NOT NULL,
 targetLang TEXT NOT NULL, nativeLang TEXT NOT NULL, level TEXT, maxDurationSec INTEGER,
 checkIntervalHours REAL NOT NULL, enabled INTEGER NOT NULL, lastCheckedAt TEXT,
 lastError TEXT, createdAt TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS jobs(
 id TEXT PRIMARY KEY, kind TEXT NOT NULL, status TEXT NOT NULL, progressMessage TEXT NOT NULL,
 targetLang TEXT NOT NULL, nativeLang TEXT NOT NULL, lessonIds TEXT NOT NULL DEFAULT '[]',
 error TEXT, createdAt TEXT NOT NULL, startedAt TEXT, finishedAt TEXT,
 payload TEXT NOT NULL, source_id TEXT);
CREATE INDEX IF NOT EXISTS jobs_queue ON jobs(status,createdAt);
CREATE UNIQUE INDEX IF NOT EXISTS active_source ON jobs(source_id)
 WHERE status IN ('queued','running');
CREATE TABLE IF NOT EXISTS pending_media(
 media_id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id), created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS processed_source_items(
 source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
 item_id TEXT NOT NULL, processed_at TEXT NOT NULL, PRIMARY KEY(source_id,item_id));
"""


class Database:
    def __init__(self, data_dir=None):
        self.root = Path(data_dir or os.getenv("DATA_DIR", "data")).resolve()
        self.path = self.root / "app.db"
        self.setup_token = self.root / ".setup_token"
        self.media = self.root / "media"
        self.cookies = self.root / "cookies.txt"
        self.custom = self.root / "profiles"
        self.builtins = Path(os.getenv("PROFILES_DIR", ROOT / "profiles"))

    def resolve_media_path(self, media_id: str) -> Path | None:
        """Only serve or reuse regular files directly under the media directory."""
        if not isinstance(media_id, str) or not _SAFE_MEDIA_ID.fullmatch(media_id) or ".." in media_id:
            return None
        path = self.media / media_id
        if not path.is_file(follow_symlinks=False):
            return None
        resolved = path.resolve()
        return resolved if resolved.parent == self.media.resolve() else None

    def initialize(self):
        for folder in (self.root, self.media, self.custom):
            folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        with self.connect() as con:
            con.executescript(SCHEMA)
        with self.connect(write=True) as con:
            con.executemany(
                "INSERT OR IGNORE INTO site_settings(key,value_json) VALUES (?,?)",
                [("instanceId", json.dumps(secrets.token_hex(8))), ("settingsVersion", "1")],
            )
            # Uploads queued by pre-upgrade servers already have the file ID in their payload.
            con.execute(
                "INSERT OR IGNORE INTO pending_media(media_id,job_id,created_at) "
                "SELECT json_extract(payload,'$.mediaId'),id,createdAt FROM jobs "
                "WHERE kind='import_audio' AND status IN ('queued','running') "
                "AND json_valid(payload) AND json_type(payload,'$.mediaId')='text'"
            )
            catalog = con.execute("SELECT value_json FROM kv_app WHERE key=?", (GRAMMAR_KEY,)).fetchone()
            remember_grammar_ids(con, json.loads(catalog[0]) if catalog else {})

    @contextmanager
    def connect(self, *, write=False):
        con = sqlite3.connect(self.path, isolation_level=None)
        con.row_factory = sqlite3.Row
        try:
            con.execute("PRAGMA busy_timeout=10000")
            con.execute("PRAGMA foreign_keys=ON")
            if write:
                con.execute("BEGIN IMMEDIATE")
            yield con
            con.commit()
        except BaseException:
            con.rollback()
            raise
        finally:
            con.close()


def _stored_settings(con):
    return {key: json.loads(v) for key, v in con.execute("SELECT * FROM site_settings")}


def _provider_url(prefix, provider=None):
    default = DEFAULT_LLM_BASE_URLS.get(provider or "openai", DEFAULT_PROVIDER_URL) if prefix == "llm" else DEFAULT_PROVIDER_URL
    return os.getenv(prefix.upper() + "_BASE_URL", default)


def update_settings(con, values):
    values = dict(values)
    stored = _stored_settings(con)
    for prefix in PROVIDERS:
        key, base = prefix + "ApiKey", prefix + "BaseUrl"
        if key in values:
            provider = values.get("llmProvider") or stored.get("llmProvider") or os.getenv("LLM_PROVIDER", "openai") if prefix == "llm" else None
            url = values.get(base) or stored.get(base) or _provider_url(prefix, provider)
            values[key + "Origin"] = _origin_or_empty(url) if values[key] else ""
    con.executemany("INSERT OR REPLACE INTO site_settings VALUES (?,?)",
                    [(k, json.dumps(v)) for k, v in values.items()])


def settings(con):
    env = os.getenv
    target = env("DEFAULT_TARGET_LANG", "de")
    title, subtitle = PUBLICATIONS.get(target, ("Lingua Lab", "OPEN LANGUAGE JOURNAL"))
    stored = _stored_settings(con)
    llm_provider = stored.get("llmProvider") or env("LLM_PROVIDER", "openai")
    values = dict(
        siteTitle=env("SITE_TITLE", title), siteSubtitle=subtitle,
        defaultTargetLang=target,
        defaultNativeLang=env("DEFAULT_NATIVE_LANG", "zh-CN"),
        defaultLevel=env("DEFAULT_LEVEL", "B1-B2"), publicRead=enabled("PUBLIC_READ", False),
        allowRegistration=enabled("ALLOW_REGISTRATION"),
        llmProvider=llm_provider,
        llmBaseUrl=_provider_url("llm", llm_provider),
        llmApiKey=env("LLM_API_KEY", ""), llmModel=env("LLM_MODEL", ""),
        asrProvider=env("ASR_PROVIDER", "openai_whisper" if env("ASR_API_KEY") else "none"),
        asrBaseUrl=_provider_url("asr"),
        asrApiKey=env("ASR_API_KEY", ""), asrModel=env("ASR_MODEL", ""),
        ytdlpProxy=env("YTDLP_PROXY", ""))
    values.update(stored)
    for prefix in PROVIDERS:
        key, base = prefix + "ApiKey", prefix + "BaseUrl"
        # Only environment keys inherit the environment origin. A legacy DB key
        # has no trustworthy binding until the owner re-enters it.
        if key in stored:
            bound = stored.get(key + "Origin") or ""
        else:
            env_provider = env("LLM_PROVIDER", "openai") if prefix == "llm" else None
            bound = _origin_or_empty(_provider_url(prefix, env_provider)) if values[key] else ""
        values[key + "Origin"] = bound
        values[prefix + "KeyOriginUnknown"] = bool(stored.get(key) and not bound)
        # Never forward a key after configuration drift (including changed env defaults).
        if not bound or bound != _origin_or_empty(values[base]):
            values[key] = ""
    official_llm_urls = {url.rstrip("/") for url in DEFAULT_LLM_BASE_URLS.values()}
    values["hasLlmConfigured"] = values["llmProvider"] in CLI_LLM_PROVIDERS or (
        values["llmProvider"] in API_LLM_PROVIDERS
        and not values["llmKeyOriginUnknown"]
        and bool(str(values["llmModel"]).strip())
        and bool(str(values["llmBaseUrl"]).strip())
        and bool(values["llmApiKey"] or values["llmBaseUrl"].rstrip("/") not in official_llm_urls)
    )
    values["hasAsrConfigured"] = values["asrProvider"] == "faster_whisper" or (
        values["asrProvider"] == "openai_whisper" and not values["asrKeyOriginUnknown"]
        and bool(values["asrApiKey"] or values["asrBaseUrl"].rstrip("/") != DEFAULT_PROVIDER_URL)
    )
    return values
