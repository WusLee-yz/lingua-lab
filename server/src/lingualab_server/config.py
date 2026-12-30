"""Environment configuration and secret-masking helpers."""
from __future__ import annotations

import os
import re
import sys
from collections.abc import Iterable
from pathlib import Path
from urllib.parse import unquote

from .db import ROOT, enabled


def data_dir() -> Path:
    return Path(os.getenv("DATA_DIR", "data")).resolve()


def static_dir() -> Path:
    return Path(os.getenv("STATIC_DIR", str(ROOT / "dist"))).resolve()


def profiles_dir() -> Path:
    return Path(os.getenv("PROFILES_DIR", str(ROOT / "profiles"))).resolve()


def host() -> str:
    return os.getenv("HOST", "127.0.0.1")


def port() -> int:
    return int(os.getenv("PORT", "8080"))


def enable_worker() -> bool:
    return enabled("ENABLE_WORKER", True)


def allow_private_urls() -> bool:
    return enabled("ALLOW_PRIVATE_URLS", False)


def max_upload_bytes() -> int:
    return int(os.getenv("MAX_UPLOAD_BYTES", str(200 * 1024 * 1024)))


def subscription_poll_seconds() -> float:
    return float(os.getenv("SUBSCRIPTION_POLL_SECONDS", "300"))


def mask_secret(secret: str | None) -> str:
    """Return an empty string if unset, or a masked preview such as 'sk-...1234'."""
    if not secret:
        return ""
    if len(secret) <= 4:
        return "****"
    if len(secret) <= 8:
        return f"{secret[:2]}...{secret[-2:]}"
    return f"{secret[:3]}...{secret[-4:]}"


def redact_secrets(message: str, secrets_to_hide: Iterable[str] = ()) -> str:
    """Sanitize diagnostics before they leave the worker."""
    secrets = {s for s in secrets_to_hide if s}
    for name in ("LLM_API_KEY", "ASR_API_KEY", "YTDLP_PROXY"):
        if value := os.getenv(name):
            secrets.add(value)
    for value in tuple(secrets):
        if "@" in value:
            credentials = value.rsplit("@", 1)[0].split("://", 1)[-1]
            if ":" in credentials:
                secrets.update((credentials, unquote(credentials)))
    for value in sorted(secrets, key=len, reverse=True):
        message = message.replace(value, "[redacted]")
    message = re.sub(r"(?i)\bBearer[ \t]+\S+", "Bearer [redacted]", message)
    message = re.sub(r"(?i)\b(x-(?:goog-)?api-key)[ \t]*:[ \t]*\S+", r"\1: [redacted]", message)
    message = re.sub(r"(?i)sk-[a-z0-9_.-]+", "[redacted]", message)
    message = re.sub(r"\bAIza[0-9A-Za-z_-]{16,}", "[redacted]", message)
    message = re.sub(r"(://)[^/\s@]+@", r"\1[redacted]@", message)
    return re.sub(r"(?<![\w.-])[\w.-]+:[^/\s@]+@", "[redacted]@", message)


def tool_env() -> dict[str, str]:
    """Minimal environment for subprocess tools (yt-dlp, ffprobe, codex, claude)."""
    keep = {
        "PATH", "HOME", "USER", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "TEMP", "TMP",
        "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY",
        "http_proxy", "https_proxy", "all_proxy", "no_proxy",
        "SSL_CERT_FILE", "SSL_CERT_DIR", "REQUESTS_CA_BUNDLE",
    }
    env = {k: v for k, v in os.environ.items() if k in keep}
    paths = [p for p in (env.get("PATH") or os.defpath).split(os.pathsep) if p]
    paths.extend([
        str(Path(sys.executable).parent),
        str(Path.home() / ".local" / "bin"),
        "/usr/local/bin",
        "/opt/homebrew/bin",
    ])
    env["PATH"] = os.pathsep.join(dict.fromkeys(paths))
    return env
