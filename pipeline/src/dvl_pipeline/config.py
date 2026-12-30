"""Local configuration. Credentials are read only by the X adapter."""
import os
import sys
from dataclasses import dataclass, field
from pathlib import Path

PROMPT_VERSION = "v1"
APP = "lingualab"


def tool_env() -> dict[str, str]:
    """Resolve CLI tools from a venv or a minimal macOS PATH without leaking X credentials."""
    env = {k: v for k, v in os.environ.items()
           if not k.startswith(("DVL_X_", "DVL_TWITTERAPI_"))}
    paths = [str(Path(sys.executable).parent), *env.get("PATH", "").split(os.pathsep),
             str(Path.home() / ".local/bin"), "/opt/homebrew/bin", *os.defpath.split(os.pathsep)]
    env["PATH"] = os.pathsep.join(dict.fromkeys(p for p in paths if os.path.isabs(p)))
    return env


def _path(name: str, default: str) -> Path:
    return Path(os.getenv(name) or default).expanduser().resolve()


def _int_env(name: str, default: int) -> int:
    raw = os.getenv(name)
    return int(raw) if raw else default


@dataclass(frozen=True)
class Config:
    state_db: Path = field(default_factory=lambda: _path(
        "DVL_STATE_DB", "~/.local/share/deutsch-video-lab/state.sqlite"))
    twitterapi_key_file: Path = field(default_factory=lambda: _path(
        "DVL_TWITTERAPI_KEY_FILE", "~/.config/deutsch-video-lab/twitterapi_key"))
    output_dir: Path = field(default_factory=lambda: _path("DVL_OUTPUT_DIR", "output"))
    channel_id: str = field(default_factory=lambda: os.getenv("DVL_CHANNEL_ID", "").strip())
    x_handle: str = field(default_factory=lambda: os.getenv("DVL_X_HANDLE", "").strip().lstrip("@"))
    app: str = field(default_factory=lambda: os.getenv("DVL_APP", APP))
    max_duration_sec: int = field(default_factory=lambda: _int_env("DVL_MAX_DURATION_SEC", 360))
    min_date: str = field(default_factory=lambda: os.getenv("DVL_MIN_DATE") or "2026-12-01")


AUTH_HELP = """Use a TwitterAPI.io API key (no personal X login or cookies required).
Save your API key as plain text (or JSON {"api_key":"..."}) at
~/.config/deutsch-video-lab/twitterapi_key (chmod 600), or point
DVL_TWITTERAPI_KEY_FILE to that file. Alternatively set DVL_TWITTERAPI_KEY.
Never commit API keys."""
