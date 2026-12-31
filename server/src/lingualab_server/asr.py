"""Subtitle parsing (SRT/VTT/JSON3), YouTube transcript acquisition, and ASR providers."""
from __future__ import annotations

import html
import json
import math
import mimetypes
import re
import subprocess
import tempfile
import unicodedata
from pathlib import Path
from typing import Any, Callable, Iterable, Protocol

import httpx

from .config import tool_env
from .db import Database
from .models import TranscriptUnit
from .profiles import LanguageProfile


class AcquisitionError(RuntimeError):
    """Raised when timed speech or captions cannot be obtained."""


class MissingCaptions(AcquisitionError):
    """No usable captions and no transcription provider for this video."""


class AsrProvider(Protocol):
    def transcribe(self, audio_path: Path, language: str) -> list[TranscriptUnit]: ...


_TIMESTAMP_RE = re.compile(
    r"(?:(?P<h>\d{1,2}):)?(?P<m>\d{2}):(?P<s>\d{2})[.,](?P<ms>\d{1,3})"
)
_CUE_TIMING_RE = re.compile(
    r"(?P<start>(?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{1,3})\s*-->\s*"
    r"(?P<end>(?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{1,3})"
)
_TAG_RE = re.compile(r"<[^>]+>|\{\\[^}]+\}")
_SFX_RE = re.compile(
    r"\[(?:音楽|拍手|笑|笑い|BGM|Music|Applause|Laughter|Musik|Applaus|Gelächter|Musique|Rires|Música|Aplausos|Risas)\]",
    re.IGNORECASE,
)
_ABBREVIATION = re.compile(
    r"(?:[a-zäöü]\.)+|(?:dr|prof|mr|mrs|ms|st|nr|bzw|ca|usw|etc|vgl|sog|abs|art|mio|mrd|str|hr|fr)\.",
    re.IGNORECASE,
)


def _parse_timestamp(raw: str) -> float:
    match = _TIMESTAMP_RE.fullmatch(raw.strip())
    if not match:
        raise ValueError(f"Invalid subtitle timestamp: {raw!r}")
    hours = int(match.group("h") or 0)
    minutes = int(match.group("m"))
    seconds = int(match.group("s"))
    ms_raw = match.group("ms").ljust(3, "0")[:3]
    return hours * 3600.0 + minutes * 60.0 + seconds + int(ms_raw) / 1000.0


def _strip_sfx(raw: str, *, segmenter: bool = False) -> str:
    cleaned = _SFX_RE.sub("" if segmenter else " ", raw)
    return cleaned if segmenter else re.sub(r"[ \t]{2,}", " ", cleaned)


def _clean_cue_text(raw: str) -> str:
    stripped = _TAG_RE.sub("", raw)
    unescaped = html.unescape(stripped)
    lines = [line.strip() for line in unescaped.splitlines() if line.strip()]
    return re.sub(r"\s+", " ", _SFX_RE.sub(" ", " ".join(lines))).strip()


def _units(rows: Iterable[tuple[float, float, str]]) -> list[TranscriptUnit]:
    result: list[TranscriptUnit] = []
    for start, end, text in rows:
        clean = text.strip()
        if not clean:
            continue
        if not (math.isfinite(start) and math.isfinite(end) and 0 <= start < end):
            raise ValueError(f"Invalid timing window: {start}..{end}")
        unit = TranscriptUnit(
            unit_id=f"u{len(result) + 1:03d}",
            start_sec=round(start, 3),
            end_sec=round(end, 3),
            text=clean,
        )
        if result and unit.start_sec < result[-1].start_sec:
            raise ValueError("Source timestamps are not in order")
        result.append(unit)
    return result


def _caption_windows(rows: Iterable[tuple[float, float, str]], word_segmentation: str = "whitespace"):
    """Clip rolling display times to the next start and merge identical start ties."""
    separator = "" if word_segmentation == "segmenter" else " "
    pending: tuple[float, float, str] | None = None
    for start, end, text in rows:
        clean = text.strip()
        if not clean:
            continue
        if not (math.isfinite(start) and math.isfinite(end) and 0 <= start < end):
            raise ValueError(f"Invalid caption timing: {start}..{end}")
        if pending is not None:
            prev_start, prev_end, prev_text = pending
            if start < prev_start:
                raise ValueError("Caption starts out of order")
            if abs(start - prev_start) < 1e-9:
                merged = prev_text if clean == prev_text else prev_text + separator + clean
                pending = (prev_start, max(prev_end, end), merged)
                continue
            clipped_end = min(prev_end, start)
            if clipped_end <= prev_start:
                clipped_end = prev_start + 0.01
            yield prev_start, clipped_end, prev_text
        pending = (start, end, clean)
    if pending is not None:
        yield pending


def parse_srt_vtt(text: str, *, word_segmentation: str = "whitespace") -> list[TranscriptUnit]:
    """Parse SubRip (.srt) or WebVTT (.vtt) text into ordered TranscriptUnits."""
    if not text or not text.strip():
        raise ValueError("Subtitle content is empty")
    normalized = text.lstrip("\ufeff").replace("\r\n", "\n").replace("\r", "\n")
    blocks = re.split(r"\n{2,}", normalized.strip())
    rows: list[tuple[float, float, str]] = []
    for block in blocks:
        lines = [line.rstrip() for line in block.split("\n")]
        if not lines:
            continue
        header = lines[0].strip()
        if (
            header.startswith("WEBVTT")
            or header.startswith("NOTE")
            or header.startswith("STYLE")
            or header.startswith("REGION")
        ):
            continue
        timing_idx = -1
        match = None
        for idx, line in enumerate(lines):
            match = _CUE_TIMING_RE.search(line)
            if match:
                timing_idx = idx
                break
        if timing_idx < 0 or match is None:
            continue
        start = _parse_timestamp(match.group("start"))
        end = _parse_timestamp(match.group("end"))
        body = _clean_cue_text("\n".join(lines[timing_idx + 1:]))
        if not body or end <= start:
            continue
        rows.append((start, end, body))

    if not rows:
        raise ValueError("No valid subtitle cues found")
    rows.sort(key=lambda r: r[0])
    return _units(_caption_windows(rows, word_segmentation))


def _sentence_end(text: str, following: str) -> bool:
    stripped = text.strip()
    if not stripped:
        return False
    if stripped.endswith(("。", "！", "？")):
        return True
    token = stripped.split()[-1].rstrip('"”’»«“)]}')
    if token.endswith(("!", "?")):
        return True
    if not token.endswith(".") or _ABBREVIATION.fullmatch(token):
        return False
    if token[:-1].isdigit() and following[:1].isupper():
        return False
    return True


def _clauses(words: list[tuple[float, float, str]], *, segmenter: bool = False):
    parts: list[str] = []
    count = 0
    first = 0.0
    for i, (start, end, text) in enumerate(words):
        if not parts:
            first = start
        parts.append(text)
        count += len(text) if segmenter else len(text.split())
        following = words[i + 1] if i + 1 < len(words) else None
        limit = 36 if segmenter else 16
        if (
            not following
            or count >= limit
            or following[0] - end >= 0.7 - 1e-9
            or _sentence_end(text, following[2])
        ):
            joined = "".join(parts) if segmenter else re.sub(r"\s+([.,!?;:])", r"\1", " ".join(parts))
            yield first, end, joined.strip()
            parts = []
            count = 0


def _estimate_token_duration(token: str, *, segmenter: bool) -> float:
    """Estimate speech duration in seconds, independent of the rolling caption's display time."""
    clean = token.strip()
    if all(unicodedata.category(char)[0] in "PS" for char in clean):
        return 0.12
    if segmenter:
        return min(1.1, max(0.22, 0.14 * len(clean) + 0.16))
    return min(1.1, max(0.24, 0.065 * len(clean) + 0.18))


def parse_json3(data: dict[str, Any], *, word_segmentation: str = "whitespace") -> list[TranscriptUnit]:
    """Parse YouTube json3 timed-text payload into TranscriptUnits."""
    rows: list[tuple[float, float, str]] = []
    timed = False
    segmenter = word_segmentation == "segmenter"
    for event in data.get("events", []):
        segs = event.get("segs", [])
        text = _strip_sfx("".join(s.get("utf8", "") for s in segs), segmenter=segmenter)
        if not text.strip():
            continue
        start = event["tStartMs"]
        dur = event.get("dDurationMs", 0)
        if dur <= 0:
            continue
        ev_end = (start + dur) / 1000.0
        if any("tOffsetMs" in s for s in segs):
            timed = True
            for seg in segs:
                word = _strip_sfx(seg.get("utf8", ""), segmenter=segmenter)
                if word.strip():
                    w_start = (start + seg.get("tOffsetMs", 0)) / 1000.0
                    if w_start < ev_end:
                        w_end = min(ev_end, w_start + _estimate_token_duration(word, segmenter=segmenter))
                        rows.append((w_start, w_end, word))
        else:
            rows.append((start / 1000.0, ev_end, text))

    rows.sort(key=lambda row: row[0])
    windows = list(_caption_windows(rows, word_segmentation))
    if timed:
        return _units(_clauses(windows, segmenter=segmenter))
    return _units(windows)


def _whisper_units(data: dict[str, Any], word_segmentation: str = "whitespace") -> list[TranscriptUnit]:
    segments = data.get("segments") or []
    rows: list[tuple[float, float, str]] = []
    for seg in segments:
        text = str(seg.get("text", "")).strip()
        if not text:
            continue
        start = float(seg.get("start", 0.0))
        end = float(seg.get("end", 0.0))
        if end <= start:
            end = start + 0.1
        rows.append((max(0.0, start), end, text))
    if not rows:
        words = data.get("words") or []
        word_rows = []
        for w in words:
            wt = str(w.get("word", "")).strip()
            if not wt:
                continue
            ws = max(0.0, float(w.get("start", 0.0)))
            we = float(w.get("end", ws + 0.1))
            if we <= ws:
                we = ws + 0.05
            word_rows.append((ws, we, wt))
        if word_rows:
            rows = list(_clauses(word_rows, segmenter=word_segmentation == "segmenter"))
    if not rows and str(data.get("text", "")).strip():
        duration = float(data.get("duration") or 1.0)
        rows = [(0.0, max(0.5, duration), str(data["text"]).strip())]
    if not rows:
        raise AcquisitionError("ASR returned no timed speech segments")
    rows.sort(key=lambda r: r[0])
    return _units(_caption_windows(rows, word_segmentation))


class OpenAICompatibleWhisperAsr:
    """OpenAI / Groq / self-hosted Whisper-compatible /audio/transcriptions client."""

    def __init__(
        self,
        *,
        base_url: str,
        api_key: str,
        model: str = "whisper-1",
        timeout: float = 300.0,
        client: httpx.Client | None = None,
    ):
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.model = model
        self.timeout = timeout
        self._client = client

    def transcribe(
        self, audio_path: Path, language: str, *, word_segmentation: str = "whitespace"
    ) -> list[TranscriptUnit]:
        mime = mimetypes.guess_type(audio_path.name)[0] or "application/octet-stream"
        headers: dict[str, str] = {}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        url = f"{self.base_url}/audio/transcriptions"
        data = {
            "model": self.model,
            "language": language,
            "response_format": "verbose_json",
        }
        try:
            with audio_path.open("rb") as audio:
                files = {"file": (audio_path.name, audio, mime)}
                if self._client is not None:
                    resp = self._client.post(url, headers=headers, data=data, files=files, timeout=self.timeout)
                else:
                    with httpx.Client(timeout=self.timeout) as client:
                        resp = client.post(url, headers=headers, data=data, files=files)
            resp.raise_for_status()
            payload = resp.json()
        except httpx.HTTPStatusError as exc:
            raise AcquisitionError(f"Whisper returned HTTP {exc.response.status_code}") from None
        except (httpx.HTTPError, httpx.InvalidURL, ValueError, OSError) as exc:
            raise AcquisitionError(f"Whisper ASR request failed ({type(exc).__name__})") from None
        return _whisper_units(payload, word_segmentation)


class FasterWhisperAsr:
    """Optional local ASR backed by faster-whisper (lazy imported)."""

    def __init__(self, model_size: str = "small", device: str = "auto", compute_type: str = "int8"):
        self.model_size = model_size
        self.device = device
        self.compute_type = compute_type
        self._model = None

    def transcribe(
        self, audio_path: Path, language: str, *, word_segmentation: str = "whitespace"
    ) -> list[TranscriptUnit]:
        try:
            from faster_whisper import WhisperModel
        except ImportError as exc:
            raise AcquisitionError(
                "faster-whisper is not installed. Install optional extra 'local-asr' "
                "or switch ASR provider to 'openai_whisper'."
            ) from exc
        if self._model is None:
            self._model = WhisperModel(self.model_size, device=self.device, compute_type=self.compute_type)
        segments_iter, _info = self._model.transcribe(str(audio_path), language=language)
        rows = []
        for seg in segments_iter:
            text = (seg.text or "").strip()
            if not text:
                continue
            start = max(0.0, float(seg.start))
            end = max(start + 0.05, float(seg.end))
            rows.append((start, end, text))
        if not rows:
            raise AcquisitionError("faster-whisper produced no speech segments")
        return _units(_caption_windows(rows, word_segmentation))


def build_asr(cfg: dict[str, Any]) -> AsrProvider | None:
    provider = cfg.get("asrProvider", "none")
    if provider == "none" or not provider:
        return None
    if provider == "faster_whisper":
        return FasterWhisperAsr(model_size=cfg.get("asrModel") or "small")
    if provider == "openai_whisper":
        if cfg.get("asrKeyOriginUnknown"):
            raise AcquisitionError("Unknown ASR key origin. Re-enter or clear the ASR API key in Studio Settings.")
        base_url = cfg.get("asrBaseUrl") or "https://api.openai.com/v1"
        api_key = cfg.get("asrApiKey") or ""
        model = cfg.get("asrModel") or "whisper-1"
        if not api_key and base_url.rstrip("/") == "https://api.openai.com/v1":
            return None
        return OpenAICompatibleWhisperAsr(base_url=base_url, api_key=api_key, model=model)
    raise AcquisitionError(f"Unsupported ASR provider: {provider}")


def transcribe_audio_file(
    audio_path: Path,
    profile: LanguageProfile,
    cfg: dict[str, Any],
    *,
    asr: AsrProvider | None = None,
) -> list[TranscriptUnit]:
    provider = asr if asr is not None else build_asr(cfg)
    if provider is None:
        raise AcquisitionError(
            "No ASR provider is configured. Supply an SRT/VTT subtitle or configure ASR in Studio settings."
        )
    if isinstance(provider, (OpenAICompatibleWhisperAsr, FasterWhisperAsr)):
        units = provider.transcribe(audio_path, profile.whisperLang, word_segmentation=profile.wordSegmentation)
    else:
        units = provider.transcribe(audio_path, profile.whisperLang)
    if not units:
        raise AcquisitionError("ASR returned an empty transcript")
    return units


def _run_yt_dlp(db: Database, cfg: dict[str, Any], *extra: str, timeout: int = 120) -> str:
    cmd = ["yt-dlp", "--ignore-config", "--js-runtimes", "node", "--no-playlist", "--no-cache-dir"]
    proxy = (cfg.get("ytdlpProxy") or "").strip()
    if proxy:
        cmd.extend(["--proxy", proxy])
    cookie_copy = None
    try:
        # yt-dlp writes its cookie jar on exit. Give it an isolated 0600 snapshot.
        try:
            cookies = db.cookies.read_bytes()
        except FileNotFoundError:
            cookies = None
        if cookies is not None:
            with tempfile.NamedTemporaryFile(prefix="ll-cookies-", delete=False) as fp:
                cookie_copy = Path(fp.name)
                fp.write(cookies)
            cmd.extend(["--cookies", str(cookie_copy)])
        result = subprocess.run(
            [*cmd, *extra], text=True, capture_output=True, timeout=timeout, env=tool_env()
        )
    except (OSError, subprocess.SubprocessError, ValueError) as exc:
        raise AcquisitionError(f"yt-dlp failed ({type(exc).__name__})") from None
    finally:
        if cookie_copy is not None:
            cookie_copy.unlink(missing_ok=True)
    if result.returncode != 0:
        raise AcquisitionError(f"yt-dlp exited with code {result.returncode}")
    return result.stdout


def _match_caption_tracks(video_id: str, caption_langs: list[str]) -> list[Any]:
    from youtube_transcript_api import YouTubeTranscriptApi

    wanted_exact = {lang.lower() for lang in caption_langs}
    wanted_base = {lang.split("-")[0].lower() for lang in caption_langs}
    try:
        tracks = list(YouTubeTranscriptApi().list(video_id))
    except Exception:
        return []
    matched = []
    for t in tracks:
        code = (getattr(t, "language_code", "") or "").lower()
        if code in wanted_exact or code.split("-")[0] in wanted_base:
            matched.append(t)
    return matched


def _fetch_api_tracks(tracks: list[Any], word_segmentation: str) -> list[TranscriptUnit]:
    for track in sorted(tracks, key=lambda t: getattr(t, "is_generated", True)):
        try:
            fetched = track.fetch()
            rows = []
            for item in fetched:
                start = getattr(item, "start", None)
                dur = getattr(item, "duration", None)
                text = getattr(item, "text", None)
                if start is None and isinstance(item, dict):
                    start, dur, text = item["start"], item["duration"], item["text"]
                if start is None or dur is None or not text:
                    continue
                clean = _strip_sfx(str(text), segmenter=(word_segmentation == "segmenter")).strip()
                if not clean:
                    continue
                if dur <= 0:
                    dur = 0.1
                rows.append((float(start), float(start) + float(dur), clean))
            units = _units(_caption_windows(rows, word_segmentation))
            if units:
                return units
        except Exception:
            continue
    return []


def _fetch_json3_subtitles(
    video_id: str,
    profile: LanguageProfile,
    db: Database,
    cfg: dict[str, Any],
) -> list[TranscriptUnit]:
    url = f"https://www.youtube.com/watch?v={video_id}"
    sub_langs = ",".join(profile.captionLangs)
    with tempfile.TemporaryDirectory(prefix="ll-subs-") as folder:
        try:
            _run_yt_dlp(
                db, cfg,
                "--skip-download", "--write-subs", "--write-auto-subs",
                "--sub-lang", sub_langs, "--sub-format", "json3",
                "-o", str(Path(folder) / "track.%(ext)s"),
                url,
                timeout=120,
            )
        except AcquisitionError:
            return []
        for path in sorted(Path(folder).glob("*.json3")):
            try:
                units = parse_json3(
                    json.loads(path.read_text(encoding="utf-8")),
                    word_segmentation=profile.wordSegmentation,
                )
                if units:
                    return units
            except (OSError, ValueError, KeyError, TypeError):
                continue
    return []


def _download_youtube_audio_and_transcribe(
    video_id: str,
    profile: LanguageProfile,
    db: Database,
    cfg: dict[str, Any],
    *,
    asr: AsrProvider | None = None,
    before_asr: Callable[[Path], None] | None = None,
) -> list[TranscriptUnit]:
    provider = asr if asr is not None else build_asr(cfg)
    if provider is None:
        raise MissingCaptions(
            "No YouTube captions found and no ASR provider is configured. "
            "Paste an SRT/VTT subtitle or configure ASR in Studio settings."
        )
    url = f"https://www.youtube.com/watch?v={video_id}"
    with tempfile.TemporaryDirectory(prefix="ll-yt-audio-") as folder:
        target = Path(folder) / "speech.%(ext)s"
        _run_yt_dlp(
            db, cfg,
            "-f", "bestaudio[vcodec=none]/bestaudio",
            "-x", "--audio-format", "mp3",
            "-o", str(target),
            url,
            timeout=600,
        )
        audio = next(
            (p for p in sorted(Path(folder).glob("speech.*")) if p.is_file()),
            None,
        )
        if audio is None:
            raise AcquisitionError("yt-dlp did not produce an audio file for ASR")
        if before_asr is not None:
            before_asr(audio)
        return transcribe_audio_file(audio, profile, cfg, asr=provider)


def acquire_youtube_transcript(
    video_id: str,
    profile: LanguageProfile,
    db: Database,
    cfg: dict[str, Any],
    *,
    force_asr: bool = False,
    manual_subtitle: str | None = None,
    asr: AsrProvider | None = None,
    before_asr: Callable[[Path], None] | None = None,
) -> list[TranscriptUnit]:
    """Acquire timed transcript units for a YouTube video.

    Order: manual SRT/VTT -> youtube-transcript-api (manual) -> yt-dlp json3 ->
    youtube-transcript-api (auto) -> audio download + ASR.
    """
    if manual_subtitle and manual_subtitle.strip():
        return parse_srt_vtt(manual_subtitle, word_segmentation=profile.wordSegmentation)

    if force_asr:
        return _download_youtube_audio_and_transcribe(video_id, profile, db, cfg, asr=asr, before_asr=before_asr)

    tracks = _match_caption_tracks(video_id, profile.captionLangs)
    manual_tracks = [t for t in tracks if not getattr(t, "is_generated", True)]
    if manual_tracks:
        units = _fetch_api_tracks(manual_tracks, profile.wordSegmentation)
        if units:
            return units

    units = _fetch_json3_subtitles(video_id, profile, db, cfg)
    if units:
        return units

    auto_tracks = [t for t in tracks if getattr(t, "is_generated", True)]
    if auto_tracks:
        units = _fetch_api_tracks(auto_tracks, profile.wordSegmentation)
        if units:
            return units

    return _download_youtube_audio_and_transcribe(video_id, profile, db, cfg, asr=asr, before_asr=before_asr)
