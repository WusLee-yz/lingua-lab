"""SSRF-guarded URL validation, 5 content importers, and subscription item discovery."""
from __future__ import annotations

import io
import ipaddress
import json
import math
import mimetypes
import re
import secrets
import socket
import subprocess
import tempfile
import warnings
import wave
from datetime import UTC, datetime
from html.parser import HTMLParser
from pathlib import Path
from typing import Any, BinaryIO, Literal
from urllib.parse import parse_qs, unquote, urljoin, urlparse

import defusedxml.ElementTree as DefusedET
import feedparser
import httpx

from .asr import (
    AcquisitionError,
    AsrProvider,
    _match_caption_tracks,
    _run_yt_dlp,
    acquire_youtube_transcript,
    build_asr,
    parse_srt_vtt,
    transcribe_audio_file,
)
from .config import allow_private_urls, max_upload_bytes, tool_env
from .db import Database, track_pending_media
from .models import MediaSource, RawListeningSource, RawReadingSource, TranscriptUnit
from .profiles import LanguageProfile


class DurationExceeded(Exception):
    """A subscription item exceeds its configured duration budget."""


def check_duration(
    duration: float | None, limit: int | None, *,
    probed: float | None = None, units: list[TranscriptUnit] | None = None,
    allow_unknown: bool = False,
) -> float | None:
    """Use the largest available measurement. Only discovery may defer a missing duration."""
    transcript_end = max((unit.end_sec for unit in units or ()), default=0.0)
    longest = max(duration or 0, probed or 0, transcript_end)
    if limit and (not math.isfinite(longest) or longest > limit or (not longest and not allow_unknown)):
        raise DurationExceeded
    return longest or None


class ImportError_(RuntimeError):
    """Raised when importing or fetching external content fails."""


_BLOCKED_HOST_SUFFIXES = (".localhost", ".local", ".internal")
_BLOCKED_HOSTS = {"localhost", "metadata.google.internal", "metadata"}

_AUDIO_EXTENSIONS: dict[str, str] = {
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
    ".mp4": "audio/mp4",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".opus": "audio/opus",
    ".webm": "audio/webm",
    ".flac": "audio/flac",
}

_MIME_TO_EXT: dict[str, str] = {
    "audio/mpeg": ".mp3",
    "audio/mp3": ".mp3",
    "audio/mp4": ".m4a",
    "audio/x-m4a": ".m4a",
    "audio/m4a": ".m4a",
    "audio/wav": ".wav",
    "audio/x-wav": ".wav",
    "audio/wave": ".wav",
    "audio/ogg": ".ogg",
    "audio/opus": ".opus",
    "audio/webm": ".webm",
    "audio/flac": ".flac",
    "audio/x-flac": ".flac",
}

_ATOM = "{http://www.w3.org/2005/Atom}"
_YT = "{http://www.youtube.com/xml/schemas/2015}"
_MEDIA = "{http://search.yahoo.com/mrss/}"


def _is_blocked_ip(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return not ip.is_global or ip.is_multicast or ip.is_reserved


def validate_external_url(url: str) -> tuple[httpx.URL, tuple[str, ...]]:
    """Resolve once and validate every possible connection target, including literals."""
    try:
        parsed = httpx.URL((url or "").strip())
    except httpx.InvalidURL as exc:
        raise ValueError("Invalid URL") from exc
    if parsed.scheme not in ("http", "https"):
        raise ValueError("URL must use http or https scheme")
    host = parsed.raw_host.decode("ascii").rstrip(".")
    if not host or parsed.userinfo or "%" in host:
        raise ValueError("Invalid URL hostname or credentials")
    private = allow_private_urls()
    if not private and (host in _BLOCKED_HOSTS or host.endswith(_BLOCKED_HOST_SUFFIXES)):
        raise ValueError(f"Blocked restricted host: {host}")
    port = parsed.port if parsed.port is not None else (443 if parsed.scheme == "https" else 80)
    if not 0 < port <= 65535:
        raise ValueError("Invalid URL port")
    try:
        addresses = [ipaddress.ip_address(host)]
    except ValueError:
        try:
            infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
        except (OSError, UnicodeError) as exc:
            raise ValueError(f"Cannot resolve hostname {host!r}") from exc
        addresses = [ipaddress.ip_address(info[4][0]) for info in infos]
    if not addresses:
        raise ValueError(f"No IP addresses resolved for {host!r}")
    if not private and any(_is_blocked_ip(ip) for ip in addresses):
        raise ValueError(f"Hostname {host!r} resolves to a non-public IP address")
    return parsed, tuple(dict.fromkeys(map(str, addresses)))


def safe_http_get(
    url: str,
    *,
    client: httpx.Client | None = None,
    max_bytes: int = 10 * 1024 * 1024,
    timeout: float = 30.0,
    max_redirects: int = 5,
    headers: dict[str, str] | None = None,
) -> tuple[str, bytes, str]:
    """Perform an SSRF-validated GET following redirects safely and enforcing a byte limit."""
    current = url
    req_headers = httpx.Headers({"User-Agent": "LinguaLab/0.1 (+selfhost)", **(headers or {})})
    # Pool keys would otherwise be IPs, allowing different virtual hosts to share TLS.
    req_headers["Connection"] = "close"
    active = client or httpx.Client(timeout=timeout, trust_env=False)
    try:
        for _ in range(max_redirects + 1):
            target, addresses = validate_external_url(current)
            req_headers["Host"] = target.netloc.decode("ascii")
            extensions = {"sni_hostname": target.raw_host.decode("ascii")}
            for index, address in enumerate(addresses):
                try:
                    with active.stream(
                        "GET", target.copy_with(host=address), headers=req_headers,
                        extensions=extensions, follow_redirects=False, timeout=timeout,
                    ) as resp:
                        if resp.is_redirect and "location" in resp.headers:
                            current = urljoin(str(target), resp.headers["location"])
                            break
                        resp.raise_for_status()
                        body = io.BytesIO()
                        for chunk in resp.iter_bytes():
                            if body.tell() + len(chunk) > max_bytes:
                                raise ImportError_(f"Remote response exceeded maximum size ({max_bytes} bytes)")
                            body.write(chunk)
                        return str(target), body.getvalue(), resp.headers.get("content-type", "")
                except (httpx.ConnectError, httpx.ConnectTimeout):
                    if index + 1 == len(addresses):
                        raise
        raise ImportError_("Too many HTTP redirects")
    except httpx.HTTPError as exc:
        raise ImportError_(f"HTTP fetch failed ({type(exc).__name__})") from exc
    finally:
        if client is None:
            active.close()


# ---------------------------------------------------------------------------
# 1. YouTube Importer
# ---------------------------------------------------------------------------


def validate_youtube_url(url: str):
    parsed = urlparse(url)
    if (parsed.scheme not in {"http", "https"}
            or parsed.netloc.lower() not in {"youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"}
            or "\\" in url or any(c.isspace() or not c.isprintable() for c in url)):
        raise ValueError("Invalid YouTube URL")
    return parsed


def extract_youtube_id(url_or_id: str) -> str:
    raw = (url_or_id or "").strip()
    if re.fullmatch(r"[A-Za-z0-9_-]{11}", raw):
        return raw
    parsed = validate_youtube_url(raw)
    if parsed.hostname == "youtu.be":
        candidate = parsed.path.strip("/").split("/")[0]
        if re.fullmatch(r"[A-Za-z0-9_-]{11}", candidate):
            return candidate
    else:
        if parsed.path == "/watch":
            vid = (parse_qs(parsed.query).get("v") or [""])[0]
            if re.fullmatch(r"[A-Za-z0-9_-]{11}", vid):
                return vid
        parts = [p for p in parsed.path.split("/") if p]
        if len(parts) >= 2 and parts[0] in ("shorts", "embed", "live", "v"):
            if re.fullmatch(r"[A-Za-z0-9_-]{11}", parts[1]):
                return parts[1]
    raise ValueError("Invalid YouTube URL or video ID")


def _youtube_info(watch_url: str, db: Database, cfg: dict[str, Any], *, timeout: int) -> dict[str, Any]:
    raw = _run_yt_dlp(db, cfg, "--skip-download", "--dump-single-json", watch_url, timeout=timeout)
    try:
        info = json.loads(raw)
    except (ValueError, TypeError, RecursionError):
        raise AcquisitionError("Invalid YouTube metadata") from None
    if not isinstance(info, dict):
        raise AcquisitionError("Invalid YouTube metadata")
    return info


def inspect_youtube_video(
    url: str, profile: LanguageProfile, db: Database, cfg: dict[str, Any]
) -> dict[str, Any]:
    """List caption options without fetching a transcript, audio or video."""
    video_id = extract_youtube_id(url)
    watch_url = f"https://www.youtube.com/watch?v={video_id}"
    info = _youtube_info(watch_url, db, cfg, timeout=25)

    def text(key: str) -> str:
        value = info.get(key)
        return value.strip() if isinstance(value, str) else ""

    duration = info.get("duration")
    try:
        seconds = float(duration) if not isinstance(duration, bool) else 0
    except (ValueError, TypeError, OverflowError):
        seconds = 0

    def caption_keys(key: str) -> set[str]:
        listing = info.get(key)
        return set(listing) if isinstance(listing, dict) else set()

    manual = {k for k in caption_keys("subtitles") if k.lower() != "live_chat"}
    raw_auto = caption_keys("automatic_captions")
    # Real YouTube responses list ~150 machine-translated auto tracks alongside "*-orig".
    orig_auto = {k[:-5] for k in raw_auto if k.lower().endswith("-orig") and k[:-5]}
    auto = orig_auto if orig_auto else raw_auto
    if not manual and not auto:
        for track in _match_caption_tracks(video_id, profile.captionLangs):
            code = getattr(track, "language_code", None)
            if isinstance(code, str) and code:
                tracks = auto if getattr(track, "is_generated", True) else manual
                tracks.add(code)

    wanted = {lang.lower() for lang in profile.captionLangs}
    bases = {lang.partition("-")[0] for lang in wanted}
    caption_status, matched_lang = "none", None
    for status, languages in (("manual", manual), ("auto", auto)):
        keys = sorted(languages)
        match = next((key for key in keys if key.lower() in wanted), None)
        if match is None:
            match = next((key for key in keys if key.lower().partition("-")[0] in bases), None)
        if match is not None:
            caption_status, matched_lang = status, match
            break

    warning = None
    try:
        has_asr = build_asr(cfg) is not None
    except AcquisitionError:
        has_asr = False
        warning = "ASR is unavailable. Check the provider and API key in Studio Settings."

    recommended_mode = "captions"
    if caption_status == "none":
        recommended_mode = "asr" if has_asr else "manual_subtitles"
    return {
        "videoId": video_id,
        "title": text("title") or video_id,
        "channel": text("channel") or text("uploader") or "YouTube",
        "durationSec": seconds if seconds > 0 and math.isfinite(seconds) else None,
        "captionStatus": caption_status,
        "matchedCaptionLang": matched_lang,
        "availableCaptionLangs": sorted(manual | auto)[:20],
        "hasAsrConfigured": has_asr,
        "recommendedMode": recommended_mode,
        "warning": warning,
    }


def _youtube_video_end(info: dict[str, Any], duration: float | None) -> float | None:
    """Read the playback boundary from video tracks, without fetching the media."""
    formats = info.get("formats")
    if not duration or not math.isfinite(duration) or not isinstance(formats, list):
        return None
    ends = []
    for fmt in formats:
        if not isinstance(fmt, dict) or not isinstance(fmt.get("url"), str):
            continue
        if fmt.get("vcodec") in (None, "none") or fmt.get("acodec") != "none":
            continue
        # YouTube's direct format URLs can include a fractional duration. Audio
        # tracks may include encoder padding and extend beyond the last frame.
        try:
            raw = parse_qs(urlparse(fmt["url"]).query).get("dur")
            if not raw:
                continue
            seconds = float(raw[0])
        except ValueError:
            continue
        # Do not infer a boundary if the tracks disagree with the video's
        # reported duration by more than whole-second rounding could explain.
        if not (seconds > 0 and abs(seconds - duration) < 1):
            return None
        ends.append(seconds)
    return max(ends, default=None)


def fetch_youtube_metadata(video_id: str, db: Database, cfg: dict[str, Any]) -> dict[str, Any]:
    url = f"https://www.youtube.com/watch?v={video_id}"
    info = _youtube_info(url, db, cfg, timeout=90)
    try:
        stamp = info.get("timestamp")
        if stamp is not None:
            published = datetime.fromtimestamp(stamp, UTC).isoformat().replace("+00:00", "Z")
        elif info.get("upload_date"):
            published = datetime.strptime(info["upload_date"], "%Y%m%d").date().isoformat()
        else:
            published = datetime.now(UTC).date().isoformat()
        dur = float(info.get("duration") or 0)
        duration = dur if dur > 0 else None
        return {
            "video_id": video_id,
            "title": (info.get("title") or video_id).strip(),
            "published": published,
            "url": info.get("webpage_url") or url,
            "duration_sec": duration,
            "video_end_sec": _youtube_video_end(info, duration),
            "description": (info.get("description") or "").strip(),
            "channel": (info.get("channel") or info.get("uploader") or "YouTube").strip(),
        }
    except (ValueError, KeyError, TypeError) as exc:
        raise AcquisitionError(f"Incomplete YouTube metadata for {video_id}") from exc


def import_youtube(
    url: str,
    profile: LanguageProfile,
    native_lang: str,
    level: str | None,
    db: Database,
    cfg: dict[str, Any],
    *,
    max_duration_sec: int | None = None,
    include_reading: bool = False,
    include_listening: bool = True,
    force_asr: bool = False,
    manual_subtitle: str | None = None,
    asr: AsrProvider | None = None,
) -> tuple[RawReadingSource | None, RawListeningSource | None]:
    video_id = extract_youtube_id(url)
    meta = fetch_youtube_metadata(video_id, db, cfg)
    video_end = meta.get("video_end_sec") if include_listening else None
    duration = check_duration(meta["duration_sec"], max_duration_sec, probed=video_end)
    youtube_captions = not (force_asr or (manual_subtitle or "").strip())
    reading: RawReadingSource | None = None
    listening: RawListeningSource | None = None

    def check_audio(path: Path) -> None:
        nonlocal duration, youtube_captions
        youtube_captions = False
        if max_duration_sec:
            duration = check_duration(duration, max_duration_sec, probed=probe_audio_duration(path))

    def transcript() -> list[TranscriptUnit]:
        nonlocal duration
        result = acquire_youtube_transcript(
            video_id, profile, db, cfg,
            force_asr=force_asr, manual_subtitle=manual_subtitle, asr=asr,
            before_asr=check_audio,
        )
        # A final YouTube cue can remain on display for seconds after playback
        # ends. Correct only this short overhang. Later speech, long overruns,
        # pasted subtitles and ASR timestamps still count toward the full limit.
        if youtube_captions and video_end and result:
            last = result[-1]
            if last.start_sec < video_end and 0 < last.end_sec - video_end <= 5:
                result = [*result[:-1], last.model_copy(update={"end_sec": video_end})]
        duration = check_duration(duration, max_duration_sec, units=result)
        return result

    units = []
    if include_listening:
        units = transcript()
        listening = RawListeningSource(
            title=meta["title"],
            source_name=meta["channel"],
            source_platform="YouTube",
            media=MediaSource(kind="youtube", youtubeId=video_id),
            youtube_url=meta["url"],
            published=meta["published"],
            duration_sec=duration,
            target_lang=profile.code,
            native_lang=native_lang,
            level=level,
            description=meta["description"],
            units=units,
        )

    if include_reading:
        desc = meta["description"]
        cleaned_desc = re.sub(r"https?://\S+|#\w+|@\w+", "", desc).strip()
        if len(cleaned_desc) >= 40:
            body = desc
            label = "YouTube Description"
        else:
            units = units or transcript()
            sep = "" if profile.wordSegmentation == "segmenter" else " "
            body = sep.join(u.text for u in units)
            label = "YouTube Transcript"
        reading = RawReadingSource(
            title=meta["title"],
            text=body,
            source_name=meta["channel"],
            source_platform="YouTube",
            source_url=meta["url"],
            source_label=label,
            published=meta["published"],
            kind="short" if len(body) < 600 else "article",
            target_lang=profile.code,
            native_lang=native_lang,
            level=level,
        )

    return reading, listening


# ---------------------------------------------------------------------------
# 2. Webpage URL Importer
# ---------------------------------------------------------------------------


class _ParagraphFallbackParser(HTMLParser):
    _SKIP_TAGS = {"script", "style", "noscript", "nav", "footer", "header", "aside"}

    def __init__(self) -> None:
        super().__init__()
        self._skip_depth = 0
        self._in_title = False
        self._in_p = False
        self._title_parts: list[str] = []
        self._p_parts: list[str] = []
        self.paragraphs: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        low = tag.lower()
        if low in self._SKIP_TAGS:
            self._skip_depth += 1
        elif low == "title" and not self._skip_depth:
            self._in_title = True
        elif low == "p" and not self._skip_depth:
            self._in_p = True
            self._p_parts = []

    def handle_endtag(self, tag: str) -> None:
        low = tag.lower()
        if low in self._SKIP_TAGS and self._skip_depth > 0:
            self._skip_depth -= 1
        elif low == "title":
            self._in_title = False
        elif low == "p" and self._in_p:
            self._in_p = False
            text = re.sub(r"\s+", " ", "".join(self._p_parts)).strip()
            if text:
                self.paragraphs.append(text)

    def handle_data(self, data: str) -> None:
        if self._skip_depth:
            return
        if self._in_title:
            self._title_parts.append(data)
        elif self._in_p:
            self._p_parts.append(data)

    @property
    def title(self) -> str | None:
        t = re.sub(r"\s+", " ", "".join(self._title_parts)).strip()
        return t or None


def _import_trafilatura():
    with warnings.catch_warnings():
        warnings.filterwarnings("ignore", category=Warning, module=r"urllib3\.contrib\.socks")
        import trafilatura
    return trafilatura


def extract_webpage_text(html_text: str, url: str = "") -> tuple[str | None, str]:
    """Extract clean article text and title using trafilatura with HTML <p> fallback."""
    trafilatura = _import_trafilatura()
    extracted = trafilatura.extract(
        html_text,
        url=url or None,
        include_comments=False,
        include_tables=False,
    )
    meta = trafilatura.extract_metadata(html_text)
    title = meta.title.strip() if meta and meta.title else None

    if not extracted or len(extracted.strip()) < 30:
        parser = _ParagraphFallbackParser()
        parser.feed(html_text)
        if not title:
            title = parser.title
        fallback = "\n\n".join(parser.paragraphs).strip()
        if len(fallback) > len((extracted or "").strip()):
            extracted = fallback

    cleaned = (extracted or "").strip()
    if not cleaned:
        raise ImportError_("Could not extract readable text from webpage")
    return title, cleaned


def import_web(
    url: str,
    target_lang: str,
    native_lang: str,
    *,
    level: str | None = None,
    title: str | None = None,
    source_name: str | None = None,
    client: httpx.Client | None = None,
) -> RawReadingSource:
    final_url, body, content_type = safe_http_get(url, client=client, max_bytes=10 * 1024 * 1024)
    if content_type and not any(t in content_type.lower() for t in ("html", "xml", "text/plain")):
        raise ImportError_(f"Unsupported webpage content type: {content_type}")
    html_text = body.decode("utf-8", errors="replace")
    extracted_title, text = extract_webpage_text(html_text, final_url)
    parsed = urlparse(final_url)
    resolved_source = (source_name or parsed.hostname or "Web").strip()
    resolved_title = (title or extracted_title or resolved_source).strip()
    return RawReadingSource(
        title=resolved_title,
        text=text,
        source_name=resolved_source,
        source_platform="Web",
        source_url=final_url,
        published=datetime.now(UTC).date().isoformat(),
        kind="short" if len(text) < 600 else "article",
        target_lang=target_lang,
        native_lang=native_lang,
        level=level,
    )


# ---------------------------------------------------------------------------
# 3. Raw Text / Markdown Importer
# ---------------------------------------------------------------------------


def import_text(
    text: str,
    title: str,
    target_lang: str,
    native_lang: str,
    *,
    source_name: str | None = None,
    source_url: str | None = None,
    level: str | None = None,
    topic: str | None = None,
    kind: Literal["short", "article"] | None = None,
) -> RawReadingSource:
    cleaned_text = (text or "").strip()
    cleaned_title = (title or "").strip()
    if not cleaned_text:
        raise ValueError("Text content must not be blank")
    if not cleaned_title:
        first_line = next((ln.strip().lstrip("# ").strip() for ln in cleaned_text.splitlines() if ln.strip()), "")
        cleaned_title = (first_line[:80] or "Untitled Text").strip()
    if source_url:
        parsed = urlparse(source_url.strip())
        if parsed.scheme not in ("http", "https") or not parsed.hostname:
            raise ValueError("sourceUrl must be a valid http or https URL")
        source_url = source_url.strip()
    resolved_kind: Literal["short", "article"] = (
        kind
        if kind in ("short", "article")
        else ("short" if len(cleaned_text) < 600 and "\n\n" not in cleaned_text else "article")
    )
    return RawReadingSource(
        title=cleaned_title,
        text=cleaned_text,
        source_name=(source_name or "Manual Import").strip(),
        source_platform="Text",
        source_url=source_url,
        published=datetime.now(UTC).date().isoformat(),
        kind=resolved_kind,
        topic=topic.strip() if topic and topic.strip() else None,
        target_lang=target_lang,
        native_lang=native_lang,
        level=level,
    )


# ---------------------------------------------------------------------------
# 4. Audio Upload Importer
# ---------------------------------------------------------------------------


def probe_audio_duration(path: Path) -> float | None:
    if path.suffix.lower() == ".wav":
        try:
            with wave.open(str(path), "rb") as wf:
                rate = wf.getframerate()
                frames = wf.getnframes()
                if rate > 0 and frames > 0:
                    return round(frames / float(rate), 3)
        except (wave.Error, EOFError, OSError):
            pass
    try:
        res = subprocess.run(
            [
                "ffprobe", "-v", "error",
                "-show_entries", "format=duration",
                "-of", "default=noprint_wrappers=1:nokey=1",
                str(path),
            ],
            text=True, capture_output=True, timeout=15, env=tool_env(),
        )
        if res.returncode == 0 and res.stdout.strip():
            val = float(res.stdout.strip())
            if val > 0:
                return round(val, 3)
    except (OSError, ValueError, subprocess.TimeoutExpired):
        pass
    return None


def resolve_audio_format(filename: str | None, content_type: str | None) -> tuple[str, str]:
    ext = Path(filename or "").suffix.lower()
    mime = (content_type or "").split(";")[0].strip().lower()
    if ext in _AUDIO_EXTENSIONS:
        resolved_mime = mime if mime in _MIME_TO_EXT else _AUDIO_EXTENSIONS[ext]
        return ext, resolved_mime
    if mime in _MIME_TO_EXT:
        resolved_ext = _MIME_TO_EXT[mime]
        return resolved_ext, _AUDIO_EXTENSIONS[resolved_ext]
    raise ValueError(f"Unsupported audio format (filename={filename!r}, content_type={content_type!r})")


class AudioTooLarge(ValueError):
    pass


def save_uploaded_audio(
    db: Database,
    filename: str | None,
    content_type: str | None,
    data: BinaryIO | bytes,
    *,
    job_id: str | None = None,
) -> tuple[str, Path, str, float | None]:
    """Copy the upload into private storage, then publish the file atomically."""
    if isinstance(data, bytes):
        data = io.BytesIO(data)
    ext, mime = resolve_audio_format(filename, content_type)
    target = db.media / f"med_{secrets.token_hex(12)}{ext}"
    limit = max_upload_bytes()
    total = 0
    fp = tempfile.NamedTemporaryFile(dir=db.media, suffix=ext, delete=False)
    tmp = Path(fp.name)
    try:
        with fp:
            while chunk := data.read(65536):
                total += len(chunk)
                if total > limit:
                    raise AudioTooLarge(f"file_too_large (limit {limit} bytes)")
                fp.write(chunk)
            if not total:
                raise ValueError("empty_audio_file")
        duration = probe_audio_duration(tmp)
        if job_id is not None:
            # Podcast jobs already exist. Record ownership before exposing the final file.
            with db.connect(write=True) as con:
                track_pending_media(con, target.name, job_id)
        tmp.replace(target)
    finally:
        tmp.unlink(missing_ok=True)
    return target.name, target, mime, duration


def import_audio(
    media_id: str,
    audio_path: Path,
    mime_type: str,
    title: str,
    profile: LanguageProfile,
    native_lang: str,
    cfg: dict[str, Any],
    *,
    source_name: str | None = None,
    source_platform: str = "Audio",
    level: str | None = None,
    subtitle: str | None = None,
    duration_sec: float | None = None,
    asr: AsrProvider | None = None,
) -> RawListeningSource:
    if subtitle and subtitle.strip():
        units = parse_srt_vtt(subtitle, word_segmentation=profile.wordSegmentation)
    else:
        units = transcribe_audio_file(audio_path, profile, cfg, asr=asr)
    resolved_duration = check_duration(duration_sec or probe_audio_duration(audio_path), None, units=units)
    return RawListeningSource(
        title=title.strip(),
        source_name=(source_name or "Audio Upload").strip(),
        source_platform=source_platform,  # type: ignore[arg-type]
        media=MediaSource(kind="audio", audioUrl=f"/api/media/{media_id}", mimeType=mime_type),
        published=datetime.now(UTC).date().isoformat(),
        duration_sec=resolved_duration,
        target_lang=profile.code,
        native_lang=native_lang,
        level=level,
        units=units,
    )


# ---------------------------------------------------------------------------
# 5. Podcast RSS Importer
# ---------------------------------------------------------------------------


def _parse_itunes_duration(raw: Any) -> float | None:
    if raw is None:
        return None
    text = str(raw).strip()
    if not text:
        return None
    if text.isdigit():
        val = float(text)
        return val if val > 0 else None
    parts = text.split(":")
    try:
        nums = [float(p) for p in parts]
    except ValueError:
        return None
    if len(nums) == 2:
        val = nums[0] * 60 + nums[1]
    elif len(nums) == 3:
        val = nums[0] * 3600 + nums[1] * 60 + nums[2]
    else:
        return None
    return val if val > 0 else None


def _entry_audio_enclosure(entry: Any) -> tuple[str, str] | None:
    for enc in entry.get("enclosures", []):
        href = enc.get("href") or enc.get("url")
        enc_type = (enc.get("type") or "").split(";")[0].strip().lower()
        if not href:
            continue
        ext = Path(urlparse(href).path).suffix.lower()
        if enc_type.startswith("audio/") or ext in _AUDIO_EXTENSIONS:
            return href, enc_type or _AUDIO_EXTENSIONS.get(ext, "audio/mpeg")
    for link in entry.get("links", []):
        if link.get("rel") == "enclosure" and link.get("href"):
            href = link["href"]
            enc_type = (link.get("type") or "").split(";")[0].strip().lower()
            ext = Path(urlparse(href).path).suffix.lower()
            if enc_type.startswith("audio/") or ext in _AUDIO_EXTENSIONS:
                return href, enc_type or _AUDIO_EXTENSIONS.get(ext, "audio/mpeg")
    return None


def _entry_published_date(entry: Any) -> str:
    parsed = entry.get("published_parsed") or entry.get("updated_parsed")
    if parsed:
        return datetime(*parsed[:6], tzinfo=UTC).date().isoformat()
    return datetime.now(UTC).date().isoformat()


def import_podcast(
    feed_url: str,
    profile: LanguageProfile,
    native_lang: str,
    db: Database,
    cfg: dict[str, Any],
    *,
    max_duration_sec: int | None = None,
    episode_guid: str | None = None,
    episode_url: str | None = None,
    level: str | None = None,
    asr: AsrProvider | None = None,
    client: httpx.Client | None = None,
    job_id: str | None = None,
) -> RawListeningSource:
    _final_feed, feed_bytes, _ct = safe_http_get(feed_url, client=client, max_bytes=10 * 1024 * 1024)
    parsed = feedparser.parse(io.BytesIO(feed_bytes))
    entries = list(parsed.get("entries", []))
    if not entries:
        raise ImportError_("Podcast RSS feed contains no episodes")

    requested = {value for value in (episode_guid, episode_url) if value}
    if episode_guid:
        exact = [e for e in entries if episode_guid in (e.get("guid"), e.get("id"))]
        if exact:
            entries = exact
    for entry in entries:
        enclosure = _entry_audio_enclosure(entry)
        if not enclosure:
            continue
        aliases = {entry.get("id"), entry.get("guid"), entry.get("link")}
        aliases.add(enclosure[0])
        if not requested or requested.intersection(aliases):
            break
    else:
        if requested:
            raise ImportError_("Requested podcast episode was not found in feed")
        raise ImportError_("No podcast episode with a supported audio enclosure was found")

    enclosure_url, enclosure_mime = enclosure
    metadata_duration = _parse_itunes_duration(entry.get("itunes_duration"))
    check_duration(metadata_duration, max_duration_sec, allow_unknown=True)
    final_audio_url, audio_bytes, audio_ct = safe_http_get(
        enclosure_url, client=client, max_bytes=max_upload_bytes(), timeout=120.0
    )
    filename = Path(urlparse(final_audio_url).path).name or "episode.mp3"
    media_id, audio_path, mime_type, duration = save_uploaded_audio(
        db, filename, audio_ct or enclosure_mime, audio_bytes, job_id=job_id
    )
    try:
        feed_title = (parsed.get("feed", {}).get("title") or urlparse(feed_url).hostname or "Podcast").strip()
        ep_title = (entry.get("title") or "Podcast Episode").strip()
        dur = check_duration(metadata_duration, max_duration_sec, probed=duration)
        source = import_audio(
            media_id,
            audio_path,
            mime_type,
            ep_title,
            profile,
            native_lang,
            cfg,
            source_name=feed_title,
            source_platform="Podcast",
            level=level,
            duration_sec=dur,
            asr=asr,
        )
        check_duration(source.duration_sec, max_duration_sec, units=source.units)
        source.published = _entry_published_date(entry)
        return source
    except Exception:
        if job_id is None:
            audio_path.unlink(missing_ok=True)
        raise


# ---------------------------------------------------------------------------
# 6. Subscription Discovery
# ---------------------------------------------------------------------------


def normalize_youtube_channel_url(raw: str) -> str:
    """Canonicalize channel and playlist links, discarding share parameters."""
    cleaned = (raw or "").strip()
    channel_id = r"UC[A-Za-z0-9_-]{22}"
    if re.fullmatch(channel_id, cleaned):
        return cleaned
    if cleaned.startswith("@"):
        cleaned = f"https://www.youtube.com/{cleaned}"
    parsed = validate_youtube_url(cleaned)
    if parsed.hostname == "youtu.be":
        raise ValueError("Expected a YouTube channel or playlist")
    path = unquote(parsed.path).rstrip("/")
    query = parse_qs(parsed.query)
    channel = re.fullmatch(rf"/channel/({channel_id})(?:/videos)?", path)
    if channel:
        return channel.group(1)
    if path == "/feeds/videos.xml":
        code = query.get("channel_id", [""])[0]
        if re.fullmatch(channel_id, code):
            return code
    if path in {"/playlist", "/feeds/videos.xml"}:
        playlist = query.get("list" if path == "/playlist" else "playlist_id", [""])[0]
        if re.fullmatch(r"[A-Za-z0-9_-]+", playlist):
            return f"https://www.youtube.com/playlist?list={playlist}"
    account = re.fullmatch(
        rf"/(@[\w.-]{{1,60}}|(?:c|user)/[\w.-]+|channel/{channel_id})(?:/(videos|shorts|streams))?", path,
    )
    if account:
        tab = account.group(2) or "videos"
        return f"https://www.youtube.com/{account.group(1)}/{tab}"
    raise ValueError("Expected a YouTube channel, @handle, or playlist URL")


def _youtube_channel_feed_url(raw: str) -> str | None:
    cleaned = normalize_youtube_channel_url(raw)
    if cleaned.startswith("UC"):
        return f"https://www.youtube.com/feeds/videos.xml?channel_id={cleaned}"
    return None


def _parse_youtube_atom(xml_bytes: bytes) -> list[dict[str, Any]]:
    root = DefusedET.fromstring(xml_bytes)
    items: list[dict[str, Any]] = []
    for entry in root.findall(f"{_ATOM}entry"):
        vid = entry.findtext(f"{_YT}videoId")
        if not vid or not re.fullmatch(r"[A-Za-z0-9_-]{11}", vid):
            continue
        links = [
            l.get("href") for l in entry.findall(f"{_ATOM}link")
            if l.get("rel", "alternate") == "alternate" and l.get("href")
        ]
        items.append({
            "item_id": vid,
            "url": links[0] if links else f"https://www.youtube.com/watch?v={vid}",
            "title": (entry.findtext(f"{_ATOM}title") or vid).strip(),
            "published": entry.findtext(f"{_ATOM}published") or datetime.now(UTC).date().isoformat(),
            "duration_sec": None,
        })
    return items


def discover_source_items(
    source: dict[str, Any],
    db: Database,
    cfg: dict[str, Any],
    *,
    limit: int = 5,
    client: httpx.Client | None = None,
) -> list[dict[str, Any]]:
    """Discover recent candidate items for a configured subscription source."""
    kind = source["kind"]
    url = source["url"]
    max_dur = source.get("maxDurationSec")

    if kind == "youtube_channel":
        feed_url = _youtube_channel_feed_url(url)
        items: list[dict[str, Any]] = []
        if feed_url:
            try:
                _final, xml_bytes, _ct = safe_http_get(feed_url, client=client, max_bytes=5 * 1024 * 1024)
                items = _parse_youtube_atom(xml_bytes)
            except Exception:
                items = []
        if not items:
            raw_url = normalize_youtube_channel_url(url)
            if re.fullmatch(r"UC[A-Za-z0-9_-]{20,}", raw_url):
                raw_url = f"https://www.youtube.com/channel/{raw_url}/videos"
            validate_youtube_url(raw_url)
            validate_external_url(raw_url)
            out = _run_yt_dlp(
                db, cfg,
                "--flat-playlist", "--dump-json", "--playlist-end", str(limit),
                raw_url,
                timeout=90,
            )
            for line in out.splitlines():
                if not line.strip():
                    continue
                entry = json.loads(line)
                vid = entry.get("id")
                if not vid or not re.fullmatch(r"[A-Za-z0-9_-]{11}", vid):
                    continue
                dur = entry.get("duration")
                if max_dur and dur and float(dur) > float(max_dur):
                    continue
                items.append({
                    "item_id": vid,
                    "url": f"https://www.youtube.com/watch?v={vid}",
                    "title": (entry.get("title") or vid).strip(),
                    "published": datetime.now(UTC).date().isoformat(),
                    "duration_sec": float(dur) if dur else None,
                })
        return items[:limit]

    if kind == "rss_reading":
        _final, body, _ct = safe_http_get(url, client=client, max_bytes=10 * 1024 * 1024)
        parsed = feedparser.parse(io.BytesIO(body))
        items = []
        for entry in parsed.get("entries", [])[:limit]:
            link = entry.get("link") or ""
            item_id = entry.get("id") or entry.get("guid") or link
            if not item_id:
                continue
            items.append({
                "item_id": str(item_id),
                "url": link,
                "title": (entry.get("title") or str(item_id)).strip(),
                "published": _entry_published_date(entry),
                "summary": (entry.get("summary") or "").strip(),
            })
        return items

    if kind == "podcast_rss":
        _final, body, _ct = safe_http_get(url, client=client, max_bytes=10 * 1024 * 1024)
        parsed = feedparser.parse(io.BytesIO(body))
        items = []
        for entry in parsed.get("entries", []):
            enclosure = _entry_audio_enclosure(entry)
            if enclosure is None:
                continue
            dur = _parse_itunes_duration(entry.get("itunes_duration"))
            if max_dur and dur and dur > float(max_dur):
                continue
            guid = entry.get("id") or entry.get("guid") or enclosure[0]
            items.append({
                "item_id": str(guid),
                "guid": str(guid),
                "url": entry.get("link") or enclosure[0],
                "audio_url": enclosure[0],
                "title": (entry.get("title") or str(guid)).strip(),
                "published": _entry_published_date(entry),
                "duration_sec": dur,
            })
            if len(items) >= limit:
                break
        return items

    raise ValueError(f"Unsupported source kind: {kind}")
