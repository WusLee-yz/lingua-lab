"""YouTube metadata and timed text. No code path requests a video stream."""
import json
import math
import re
import subprocess
import tempfile
import time
import unicodedata
from datetime import UTC, datetime
from pathlib import Path
from xml.etree import ElementTree

from .config import tool_env
from .errors import RetryableAcquisitionError, SourceUnavailableError
from .models import TranscriptUnit, Tweet, Video

FEED = "https://www.youtube.com/feeds/videos.xml?channel_id={channel_id}"
ATOM = "{http://www.w3.org/2005/Atom}"
YT = "{http://www.youtube.com/xml/schemas/2015}"
MEDIA = "{http://search.yahoo.com/mrss/}"


def video_url(video_id: str) -> str:
    if not re.fullmatch(r"[A-Za-z0-9_-]{11}", video_id):
        raise SourceUnavailableError("Expected an 11-character YouTube ID")
    return f"https://www.youtube.com/watch?v={video_id}"


def parse_feed(xml: bytes | str) -> list[Video]:
    videos = []
    try:
        for entry in ElementTree.fromstring(xml).findall(f"{ATOM}entry"):
            vid = entry.findtext(f"{YT}videoId")
            links = [l.get("href") for l in entry.findall(f"{ATOM}link")
                     if l.get("rel", "alternate") == "alternate" and l.get("href")]
            url = links[0] if links else video_url(vid or "")
            title = entry.findtext(f"{ATOM}title") or ""
            description = (entry.findtext(f"{MEDIA}group/{MEDIA}description") or "").strip()
            videos.append(Video(video_id=vid, title=title, url=url,
                                published=entry.findtext(f"{ATOM}published"),
                                is_short="/shorts/" in url or "#shorts" in title.lower(),
                                description=description))
    except (ValueError, ElementTree.ParseError) as exc:
        raise RetryableAcquisitionError("Invalid YouTube Atom feed") from exc
    return videos


def description_to_post(video: Video) -> Tweet | None:
    """Turn a substantive German YouTube description into a Reading source."""
    text = (video.description or "").strip()
    words = re.findall(r"[^\W\d_]+", re.sub(r"https?://\S+|#\w+|@\w+", "", text))
    if len(words) < 8:
        return None
    return Tweet(
        id=video.video_id,
        url=video.url,
        published=video.published,
        text=text,
        is_quote=False,
        source_platform="YouTube",
        source_label="YouTube 视频简介",
        duration_sec=video.duration_sec,
    )


def _discover_flat_playlist(channel_id: str, limit: int = 15) -> list[Video]:
    """Fallback discovery when YouTube Atom RSS returns transient 503s."""
    seen: set[str] = set()
    videos: list[Video] = []
    for tab in ("videos", "shorts"):
        tab_url = f"https://www.youtube.com/channel/{channel_id}/{tab}"
        try:
            raw = _yt_dlp("--flat-playlist", "--dump-json", "--playlist-end", str(limit), tab_url)
        except (RetryableAcquisitionError, SourceUnavailableError):
            continue
        for line in raw.splitlines():
            if not line.strip():
                continue
            try:
                entry = json.loads(line)
                vid = entry.get("id")
                if not vid or vid in seen or not re.fullmatch(r"[A-Za-z0-9_-]{11}", vid):
                    continue
                seen.add(vid)
                # Populate full metadata lazily during processing when date/description needed.
                dur = entry.get("duration")
                videos.append(fetch_metadata(vid) if dur is None or dur <= 360 else Video(
                    video_id=vid,
                    title=entry.get("title") or vid,
                    published=datetime.now(UTC).date().isoformat(),
                    url=video_url(vid),
                    is_short=(tab == "shorts"),
                    duration_sec=float(dur),
                ))
            except Exception:
                continue
    if not videos:
        raise RetryableAcquisitionError("Could not load YouTube channel feed or playlist")
    return videos


def discover(channel_id: str, attempts: int = 2) -> list[Video]:
    import httpx

    if not re.fullmatch(r"UC[\w-]{22}", channel_id, re.ASCII):
        raise SourceUnavailableError("Set DVL_CHANNEL_ID to the YouTube channel ID before running the feed.")
    url = FEED.format(channel_id=channel_id)
    for attempt in range(max(1, attempts)):
        try:
            response = httpx.get(url, follow_redirects=True, timeout=20)
            response.raise_for_status()
            return parse_feed(response.content)
        except httpx.HTTPError:
            if attempt + 1 < attempts:
                time.sleep(1.0 * (attempt + 1))
                continue
    return _discover_flat_playlist(channel_id)


def _yt_dlp(*args: str, timeout: int = 90) -> str:
    # Disallow local config that could change format selection or write extra files.
    command = ["yt-dlp", "--ignore-config", "--no-playlist", "--no-cache-dir", *args]
    try:
        result = subprocess.run(command, text=True, capture_output=True, timeout=timeout,
                                env=tool_env())
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise RetryableAcquisitionError("yt-dlp unavailable or timed out") from exc
    if result.returncode:
        if re.search(r"private video|video unavailable|has been removed|has been deleted",
                     result.stderr, re.I):
            raise SourceUnavailableError("YouTube video is unavailable")
        raise RetryableAcquisitionError(f"yt-dlp exited with {result.returncode}")
    return result.stdout


def fetch_metadata(video_id: str) -> Video:
    url = video_url(video_id)
    raw = _yt_dlp("--skip-download", "--dump-single-json", url)
    try:
        info = json.loads(raw)
        if info["id"] != video_id:
            raise ValueError("unexpected video id")
        stamp = info.get("timestamp")
        published = (datetime.fromtimestamp(stamp, UTC).isoformat() if stamp is not None
                     else datetime.strptime(info["upload_date"], "%Y%m%d").date().isoformat())
        link = info.get("webpage_url") or url
        return Video(video_id=video_id, title=info["title"], published=published, url=link,
                     is_short="/shorts/" in link or "#shorts" in info["title"].lower(),
                     duration_sec=info.get("duration") or None,
                     description=(info.get("description") or "").strip())
    except (KeyError, TypeError, ValueError, OverflowError) as exc:
        raise RetryableAcquisitionError("Incomplete YouTube metadata") from exc


def _units(rows) -> list[TranscriptUnit]:
    """Reject a malformed track as a whole. Never skip words with missing timing."""
    result = []
    for start, end, text in rows:
        if not text.strip():
            continue
        unit = TranscriptUnit(unit_id=f"u{len(result)+1:03d}", start_sec=start,
                              end_sec=end, text=text.strip())
        if result and unit.start_sec < result[-1].start_sec:
            raise ValueError("source timestamps are not in order")
        result.append(unit)
    return result


def _caption_windows(rows):
    """Clip rolling display times to the next start. Merge ties without inventing time."""
    pending = None
    for start, end, text in rows:
        if not text.strip():
            continue
        if not (math.isfinite(start) and math.isfinite(end) and 0 <= start < end):
            raise ValueError("invalid caption timing")
        text = text.strip()
        if pending:
            prev_start, prev_end, prev_text = pending
            if start < prev_start:
                raise ValueError("caption starts out of order")
            if start == prev_start:
                pending = (start, max(prev_end, end), f"{prev_text} {text}")
                continue
            yield prev_start, min(prev_end, start), prev_text
        pending = start, end, text
    if pending:
        yield pending


def _german_tracks(video_id: str) -> list:
    from youtube_transcript_api import YouTubeTranscriptApi

    try:
        tracks = YouTubeTranscriptApi().list(video_id)
        return [t for t in tracks if t.language_code.split("-")[0] == "de"]
    except Exception:
        # yt-dlp independently verifies availability and distinguishes transport errors.
        return []


def _api_subtitles(video_id: str, *, tracks=None) -> list[TranscriptUnit]:
    if tracks is None:
        tracks = _german_tracks(video_id)
    for track in sorted(tracks, key=lambda t: t.is_generated):
        try:
            rows = ((s.start, s.start + s.duration, s.text) for s in track.fetch())
            units = _units(_caption_windows(rows))
            if units:
                return units
        except Exception:
            # A broken track must not result in a partial transcript.
            continue
    return []


_ABBREVIATION = re.compile(
    r"(?:[a-zäöü]\.)+|(?:dr|prof|nr|bzw|ca|usw|etc|vgl|sog|abs|art|mio|mrd|str|hr|fr)\.",
    re.IGNORECASE,
)


def _sentence_end(text: str, following: str) -> bool:
    token = text.split()[-1].rstrip('"”’»«“)]}')
    if token.endswith(("!", "?")):
        return True
    if not token.endswith(".") or _ABBREVIATION.fullmatch(token):
        return False
    # A German ordinal preceding a month or other noun belongs with that noun.
    if token[:-1].isdigit() and following[:1].isupper():
        return False
    return True


def _clauses(words):
    parts = []
    count = 0
    for i, (start, end, text) in enumerate(words):
        if not parts:
            first = start
        parts.append(text)
        count += len(text.split())
        following = words[i + 1] if i + 1 < len(words) else None
        if (not following or count >= 16 or following[0] - end >= 0.7 - 1e-9
                or _sentence_end(text, following[2])):
            yield first, end, re.sub(r"\s+([.,!?;:])", r"\1", " ".join(parts))
            parts = []
            count = 0


def _estimate_token_duration(token: str) -> float:
    """Estimate spoken duration in seconds instead of the rolling caption's display lifetime."""
    clean = token.strip()
    if all(unicodedata.category(char)[0] in "PS" for char in clean):
        return 0.12
    return min(1.1, max(0.24, 0.065 * len(clean) + 0.18))


def parse_json3(data: dict) -> list[TranscriptUnit]:
    rows = []
    timed = False
    for event in data["events"]:
        segs = event.get("segs", [])
        text = "".join(s.get("utf8", "") for s in segs)
        if not text.strip():  # Includes YouTube's standalone rolling-line breaks.
            continue
        start = event["tStartMs"]
        ev_end = (start + event["dDurationMs"]) / 1000
        if any("tOffsetMs" in s for s in segs):
            timed = True
            for seg in segs:
                word = seg.get("utf8", "")
                if word.strip():
                    w_start = (start + seg.get("tOffsetMs", 0)) / 1000
                    if w_start < ev_end:
                        w_end = min(ev_end, round(w_start + _estimate_token_duration(word), 3))
                        rows.append((w_start, w_end, word))
        else:
            # A single word may be its own event, even inside a timed track.
            rows.append((start / 1000, ev_end, text))

    # Flatten before clipping: the next word may be in a different rolling event.
    rows.sort(key=lambda row: row[0])
    windows = _caption_windows(rows)
    return _units(_clauses(list(windows)) if timed else windows)


def _json3_subtitles(url: str) -> list[TranscriptUnit]:
    with tempfile.TemporaryDirectory(prefix="dvl-subs-") as folder:
        _yt_dlp("--skip-download", "--write-subs", "--write-auto-subs",
                "--sub-lang", "de", "--sub-format", "json3",
                "-o", str(Path(folder) / "track.%(ext)s"), url)
        for path in Path(folder).glob("*.json3"):
            try:
                units = parse_json3(json.loads(path.read_text(encoding="utf-8")))
                if units:
                    return units
            except (TypeError, KeyError, ValueError, AttributeError):
                continue
    return []


def _whisper_units(data: dict) -> list[TranscriptUnit]:
    def rows():
        for segment in data["segments"]:
            words = segment.get("words")
            if words and all("start" in w and "end" in w and w["end"] > w["start"]
                             for w in words):
                for word in words:
                    yield word["start"], word["end"], word["word"]
            else:
                # Some Whisper segments only have reliable segment-level bounds.
                yield segment["start"], segment["end"], segment["text"]

    return _units(rows())


def _asr(url: str) -> list[TranscriptUnit]:
    try:
        import mlx_whisper
    except ImportError as exc:
        raise RetryableAcquisitionError(
            "Local ASR requires Apple Silicon and uv sync --extra whisper") from exc
    folder = tempfile.TemporaryDirectory(prefix="dvl-audio-")
    try:
        target = Path(folder.name) / "speech.%(ext)s"
        _yt_dlp("-f", "bestaudio[vcodec=none][ext!=mp4]", "-x", "--audio-format",
                "mp3", "-o", str(target), url, timeout=600)
        audio = target.with_suffix(".mp3")
        if not audio.is_file():
            raise RetryableAcquisitionError("Audio extraction did not produce MP3")
        try:
            output = mlx_whisper.transcribe(
                str(audio), language="de", word_timestamps=True,
                path_or_hf_repo="mlx-community/whisper-large-v3-turbo")
            units = _whisper_units(output)
        except Exception as exc:
            raise RetryableAcquisitionError("Local ASR or timestamp extraction failed") from exc
        if not units:
            raise SourceUnavailableError("No timed speech found")
        return units
    finally:
        folder.cleanup()


def acquire(video_id: str, force_asr: bool = False) -> list[TranscriptUnit]:
    url = video_url(video_id)
    if force_asr:
        return _asr(url)
    tracks = _german_tracks(video_id)
    manual = [t for t in tracks if not t.is_generated]
    if manual:
        units = _api_subtitles(video_id, tracks=manual)
        if units:
            return units

    # Auto captions from the API lack JSON3's word offsets. Keep them as a fallback
    # even if yt-dlp failed, but do not mistake a transport error for absent captions.
    generated = [t for t in tracks if t.is_generated]
    try:
        units = _json3_subtitles(url)
    except (RetryableAcquisitionError, SourceUnavailableError):
        units = _api_subtitles(video_id, tracks=generated)
        if not units:
            raise
        return units
    return units or _api_subtitles(video_id, tracks=generated) or _asr(url)
