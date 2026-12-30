"""Generate and manage the current user's launchd agent, only on explicit request."""
import os
import plistlib
import subprocess
import sys
from pathlib import Path

from .errors import PipelineError

LABEL = "top.deutschlab.pipeline"


def agent_path() -> Path:
    return Path.home() / "Library" / "LaunchAgents" / f"{LABEL}.plist"


def agent_config(interval_minutes: int = 120, max_items: int = 2) -> dict:
    if interval_minutes < 1:
        raise ValueError("interval must be positive")
    if max_items < 1:
        raise ValueError("max_items must be positive")
    logs = Path.home() / "Library" / "Logs" / "deutsch-video-lab"
    python = Path(sys.executable).absolute()
    paths = [str(python.parent), str(Path.home() / ".local/bin"), "/opt/homebrew/bin",
             "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"]
    return {
        "Label": LABEL,
        "ProgramArguments": [str(python), "-m", "dvl_pipeline.cli", "run",
                             "--max-items", str(max_items)],
        "WorkingDirectory": str(Path(__file__).resolve().parents[2]),
        "StartInterval": interval_minutes * 60,
        "EnvironmentVariables": {"PATH": ":".join(paths), **{
            k: os.environ[k] for k in ("DVL_STATE_DB", "DVL_TWITTERAPI_KEY_FILE",
                                       "DVL_MAX_DURATION_SEC", "DVL_MIN_DATE",
                                       "DVL_CHANNEL_ID", "DVL_X_HANDLE", "DVL_APP")
            if k in os.environ}},
        "StandardOutPath": str(logs / "pipeline.log"),
        "StandardErrorPath": str(logs / "pipeline-error.log"),
    }


def _unload(runner) -> None:
    domain = f"gui/{os.getuid()}/{LABEL}"
    if runner(["launchctl", "print", domain], capture_output=True).returncode == 0:
        if runner(["launchctl", "bootout", domain], capture_output=True).returncode:
            raise PipelineError(f"Cannot unload {LABEL}")


def install(interval_minutes: int = 120, runner=subprocess.run, max_items: int = 2) -> Path:
    config = agent_config(interval_minutes, max_items=max_items)
    path = agent_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    Path(config["StandardOutPath"]).parent.mkdir(parents=True, exist_ok=True)
    _unload(runner)
    path.write_bytes(plistlib.dumps(config))
    result = runner(["launchctl", "bootstrap", f"gui/{os.getuid()}", str(path)],
                    capture_output=True)
    if result.returncode:
        raise PipelineError(f"launchctl bootstrap failed for {path}")
    return path


def uninstall(runner=subprocess.run) -> None:
    _unload(runner)
    agent_path().unlink(missing_ok=True)
