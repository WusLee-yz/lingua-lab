"""Read an X timeline via TwitterAPI.io (zero personal X account or cookies required)."""
import json
import os
import re
from email.utils import parsedate_to_datetime
from pathlib import Path
from urllib.parse import urlparse

import httpx

from .config import Config
from .errors import AuthorizationRequiredError, RetryableAcquisitionError
from .models import Tweet

LAST_TWEETS_URL = "https://api.twitterapi.io/twitter/user/last_tweets"
AUTH_ERROR = "TwitterAPI.io API key required or invalid. See dvl-pipeline x-auth-help."


def load_api_key(path: Path | None = None) -> str:
    env_key = os.getenv("DVL_TWITTERAPI_KEY")
    try:
        if env_key is not None:
            raw = env_key.strip()
        else:
            raw = (path or Config().twitterapi_key_file).read_text("utf-8-sig").strip()
            if raw.startswith("{"):
                data = json.loads(raw)
                raw = str(data.get("api_key") or data.get("apiKey") or data.get("X-API-Key") or "").strip()
        if not raw or not re.fullmatch(r"[^\s;]+", raw):
            raise ValueError
        return raw
    except (KeyError, TypeError, ValueError, AttributeError, OSError):
        raise AuthorizationRequiredError(AUTH_ERROR) from None


def extract_tweet_text(tweet: dict) -> str:
    legacy = tweet.get("legacy") or tweet
    note = tweet.get("note_tweet") or legacy.get("note_tweet") or {}
    result = ((note.get("note_tweet_results") or {}).get("result") or {})
    return (result.get("text") or note.get("text") or legacy.get("full_text")
            or legacy.get("text") or tweet.get("text") or "")


def is_pure_retweet(tweet: dict) -> bool:
    legacy = tweet.get("legacy") or tweet
    fields = ("retweeted_tweet", "retweeted_status", "retweeted_status_result",
              "retweeted_status_id_str", "retweeted_status_id", "is_retweet")
    for ob in (legacy, tweet):
        for key in fields:
            val = ob.get(key)
            if val is not None and val is not False and val != {}:
                return True
    if any(ref.get("type") == "retweeted" for ref in tweet.get("referenced_tweets", [])):
        return True
    return bool(re.match(r"^\s*RT\s+@", legacy.get("full_text") or extract_tweet_text(tweet), re.I))


def tweet_url(tweet_id: str, handle: str) -> str:
    return f"https://x.com/{handle}/status/{tweet_id}"


def manual_tweet(tweet_id: str, url: str, published: str, text: str) -> Tweet:
    link = urlparse(url)
    handle = link.path.strip("/").split("/")[0]
    if not re.fullmatch(r"[A-Za-z0-9_]{1,15}", handle):
        raise ValueError("Invalid X handle")
    if (link.scheme != "https" or link.hostname not in {"x.com", "twitter.com", "www.x.com"}
            or link.path.rstrip("/").lower() != f"/{handle}/status/{tweet_id}".lower()
            or is_pure_retweet({"text": text})):
        raise ValueError("Expected an original post and matching X status URL")
    return Tweet(id=tweet_id, url=tweet_url(tweet_id, handle), published=published, text=text)


def normalize_tweet(data: dict, handle: str = "") -> Tweet | None:
    legacy = data.get("legacy") or data
    author = data.get("author") or {}
    author_handle = author.get("userName") or author.get("screen_name")
    handle = handle or str(author_handle or "")
    if not re.fullmatch(r"[A-Za-z0-9_]{1,15}", handle):
        return None
    if author_handle and str(author_handle).lower() != handle.lower():
        return None
    text = extract_tweet_text(data)
    if (is_pure_retweet(data)
            or data.get("isReply") is True
            or legacy.get("in_reply_to_status_id_str")
            or legacy.get("in_reply_to_status_id")
            or data.get("inReplyToId")):
        return None
    quoted_obj = data.get("quoted_tweet") or legacy.get("quoted_tweet")
    quote = bool(
        (quoted_obj is not None and quoted_obj is not False and quoted_obj != {})
        or legacy.get("is_quote_status")
        or data.get("quoted_status_result")
        or legacy.get("quoted_status_id_str")
        or data.get("quoted_status")
    )
    words = re.findall(r"[^\W\d_]+", re.sub(r"https?://\S+|@\w+", "", text))
    if not words or (quote and len(words) < 3):
        return None
    tweet_id = str(data.get("id") or data.get("rest_id") or legacy.get("id_str") or legacy.get("id"))
    if not tweet_id or tweet_id == "None":
        return None
    date = data.get("createdAt") or legacy.get("created_at")
    if not date:
        return None
    if not str(date)[:4].isdigit():
        date = parsedate_to_datetime(str(date)).isoformat()
    return Tweet(id=tweet_id, url=tweet_url(tweet_id, handle), published=str(date),
                 text=text, is_quote=quote)


def _extract_tweets_list(payload: dict) -> list[dict]:
    if not isinstance(payload, dict):
        raise ValueError("unexpected payload type")
    if str(payload.get("status", "")).lower() == "error":
        msg = str(payload.get("msg") or payload.get("message") or "").lower()
        if any(tok in msg for tok in ("key", "auth", "credit", "balance", "unauthorized", "forbidden")):
            raise AuthorizationRequiredError(AUTH_ERROR)
        raise RetryableAcquisitionError("TwitterAPI.io returned error status")
    data = payload.get("data")
    if isinstance(data, dict) and isinstance(data.get("tweets"), list):
        return data["tweets"]
    if isinstance(payload.get("tweets"), list):
        return payload["tweets"]
    raise ValueError("missing tweets list")


def discover(config: Config) -> list[Tweet]:
    if not re.fullmatch(r"[A-Za-z0-9_]{1,15}", config.x_handle):
        raise ValueError("Choose a source with DVL_X_HANDLE before running the X feed.")
    api_key = load_api_key(config.twitterapi_key_file)
    try:
        response = httpx.get(
            LAST_TWEETS_URL,
            params={"userName": config.x_handle, "includeReplies": "false"},
            headers={"X-API-Key": api_key},
            follow_redirects=True,
            timeout=25,
        )
    except httpx.HTTPError:
        raise RetryableAcquisitionError("TwitterAPI.io request failed or timed out") from None
    if response.status_code in {401, 402, 403}:
        raise AuthorizationRequiredError(AUTH_ERROR)
    if response.status_code == 429 or response.status_code >= 500:
        raise RetryableAcquisitionError(f"TwitterAPI.io HTTP {response.status_code}")
    if response.status_code >= 400:
        raise RetryableAcquisitionError(f"TwitterAPI.io HTTP {response.status_code}")
    try:
        records = _extract_tweets_list(response.json())
        return [post for item in records if (post := normalize_tweet(item, config.x_handle))]
    except AuthorizationRequiredError:
        raise
    except RetryableAcquisitionError:
        raise
    except Exception:
        raise RetryableAcquisitionError("TwitterAPI.io response malformed") from None
