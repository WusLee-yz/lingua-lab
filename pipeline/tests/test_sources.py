import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace as Obj
from unittest.mock import AsyncMock, Mock, patch

from dvl_pipeline import x_fetcher as x, youtube as yt
from dvl_pipeline.config import Config
from dvl_pipeline.errors import (
    AuthorizationRequiredError, RetryableAcquisitionError, SourceUnavailableError,
)
from tests.fixtures import NOW, POST, TEXT, UNITS, VID, VIDEO


class YouTubeTests(unittest.TestCase):
    def test_atom_feed_and_shorts(self):
        xml = f"""<feed xmlns="http://www.w3.org/2005/Atom"
          xmlns:yt="http://www.youtube.com/xml/schemas/2015">
          <entry><yt:videoId>{VID}</yt:videoId><title>Mein Video</title>
          <link rel="alternate" href="{VIDEO.url}"/><published>{NOW}</published></entry>
          <entry><yt:videoId>abcdefghijk</yt:videoId><title>Kurz</title>
          <link href="https://www.youtube.com/shorts/abcdefghijk"/>
          <published>{NOW}</published></entry></feed>"""
        httpx = Mock()
        httpx.get.return_value.content = xml.encode()
        with patch.dict(sys.modules, httpx=httpx):
            regular, short = yt.discover("UC" + "x" * 22)
        self.assertEqual(httpx.get.call_args.args[0], yt.FEED.format(channel_id="UC" + "x" * 22))
        self.assertEqual((regular.video_id, regular.published, regular.is_short), (VID, NOW, False))
        self.assertTrue(short.is_short)
        with self.assertRaises(RetryableAcquisitionError):
            yt.parse_feed("<unclosed>")

    def test_metadata_uses_no_download(self):
        info = dict(id=VID, title="Beispiel #shorts", duration=12, upload_date="20261203")
        with patch.object(yt, "_yt_dlp", return_value=json.dumps(info)) as fetch:
            video = yt.fetch_metadata(VID)
        self.assertIn("--skip-download", fetch.call_args.args)
        self.assertEqual(video.published, "2026-12-03")
        self.assertTrue(video.is_short)
        with self.assertRaises(SourceUnavailableError):
            yt.video_url("../../../../")
        for stderr, expected in [("Private video", SourceUnavailableError),
                                 ("HTTP Error 429", RetryableAcquisitionError)]:
            with patch.object(yt.subprocess, "run", return_value=Obj(returncode=1, stderr=stderr)):
                with self.assertRaises(expected):
                    yt.fetch_metadata(VID)

    def test_manual_german_precedes_auto(self):
        def track(lang, auto, text):
            return Obj(language_code=lang, is_generated=auto,
                       fetch=Mock(return_value=[Obj(start=3.4, duration=1.6, text=text)]))
        en, auto, manual = track("en", False, "en"), track("de", True, "auto"), track("de", False, TEXT)
        api = Mock()
        api.YouTubeTranscriptApi.return_value.list.return_value = [en, auto, manual]
        with patch.dict(sys.modules, youtube_transcript_api=api), patch.object(yt, "_asr") as asr, \
                patch.object(yt, "_json3_subtitles", return_value=[]) as json3:
            unit, = yt.acquire(VID)
            self.assertEqual((unit.unit_id, unit.start_sec, unit.end_sec, unit.text),
                             ("u001", 3.4, 5.0, TEXT))
            auto.fetch.assert_not_called()
            json3.assert_not_called()
            manual.fetch.return_value = []
            self.assertEqual(yt.acquire(VID)[0].text, "auto")
            json3.assert_called_once_with(VIDEO.url)
            asr.assert_not_called()
            en.fetch.assert_not_called()

    def test_generated_track_uses_json3_first_and_api_if_yt_dlp_fails(self):
        generated = Obj(is_generated=True, fetch=Mock(return_value=[
            Obj(start=0, duration=2, text="Automatisch")]))
        with patch.object(yt, "_german_tracks", return_value=[generated]), \
                patch.object(yt, "_json3_subtitles", return_value=UNITS) as json3, \
                patch.object(yt, "_asr") as asr:
            self.assertEqual(yt.acquire(VID), UNITS)
            generated.fetch.assert_not_called()
            json3.side_effect = RetryableAcquisitionError("timeout")
            self.assertEqual(yt.acquire(VID)[0].text, "Automatisch")
            generated.fetch.assert_called_once()
            asr.assert_not_called()

    def test_json3_sentence_boundary_inside_rolling_caption(self):
        units = yt.parse_json3({"events": [
            {"tStartMs": 1379, "dDurationMs": 3041, "segs": [
                {"utf8": "Guten"}, {"utf8": " Morgen", "tOffsetMs": 241},
                {"utf8": " aus", "tOffsetMs": 520},
                {"utf8": " Sachsen-Anhalt.", "tOffsetMs": 720},
                {"utf8": " Gestern", "tOffsetMs": 1400}]},
            {"tStartMs": 3139, "aAppend": 1, "segs": [{"utf8": "\n"}]},
            {"tStartMs": 3140, "dDurationMs": 2700, "segs": [
                {"utf8": "Abend"}, {"utf8": " hatte", "tOffsetMs": 320},
                {"utf8": " ich...", "tOffsetMs": 510}]},
        ]})
        self.assertEqual([(u.unit_id, u.start_sec, u.end_sec, u.text) for u in units], [
            ("u001", 1.379, 2.779, "Guten Morgen aus Sachsen-Anhalt."),
            ("u002", 2.779, 4.22, "Gestern Abend hatte ich...")])
        self.assertTrue(all(a.end_sec <= b.start_sec for a, b in zip(units, units[1:])))

    def test_json3_trims_rolling_display_tail_and_splits_on_real_pause(self):
        units = yt.parse_json3({"events": [
            {"tStartMs": 1000, "dDurationMs": 6500, "segs": [
                {"utf8": "Hallo"}, {"utf8": " Welt", "tOffsetMs": 300},
                {"utf8": ".", "tOffsetMs": 600},
                {"utf8": " Weiter", "tOffsetMs": 2200}]},
        ]})
        self.assertEqual([(u.start_sec, u.end_sec, u.text) for u in units], [
            (1.0, 1.72, "Hallo Welt."),
            (3.2, 3.77, "Weiter"),
        ])

    def test_json3_abbreviations_ordinals_pauses_and_length(self):
        def event(start, duration, words):
            return {"tStartMs": start, "dDurationMs": duration, "segs": [
                {"utf8": word, "tOffsetMs": i * 100} for i, word in enumerate(words.split())]}

        units = yt.parse_json3({"events": [
            event(0, 1600, "Dr. Mayer nennt z.B. Nr. 3 am 15. Mai. Wirklich? Ja! Danach"),
            event(2300, 2500, "folgt " + "Wort " * 16),
        ]})
        self.assertEqual([u.text for u in units[:4]], [
            "Dr. Mayer nennt z.B. Nr. 3 am 15. Mai.", "Wirklich?", "Ja!", "Danach"])
        self.assertEqual((units[3].end_sec, units[4].start_sec), (1.6, 2.3))
        self.assertEqual([len(u.text.split()) for u in units[4:]], [16, 1])
        self.assertEqual(units[-1].end_sec, 4.34)

    def test_json3_sorts_offsets_and_coalesces_ties_without_zero_duration(self):
        units = yt.parse_json3({"events": [
            {"tStartMs": 1000, "dDurationMs": 3000, "segs": [
                {"utf8": "Das"}, {"utf8": " Danach!", "tOffsetMs": 900},
                {"utf8": " geht", "tOffsetMs": 400}, {"utf8": ".", "tOffsetMs": 400}]},
        ]})
        self.assertEqual([(u.text, u.start_sec, u.end_sec) for u in units],
                         [("Das geht.", 1, 1.84), ("Danach!", 1.9, 2.535)])

    def test_rolling_cues_api_and_json3_without_offsets(self):
        snippets = [Obj(start=0, duration=3.6, text="eins"),
                    Obj(start=1.4, duration=3.5, text="zwei"),
                    Obj(start=3.0, duration=2.0, text="drei"),
                    Obj(start=6.0, duration=1.0, text="vier")]
        track = Obj(is_generated=True, fetch=Mock(return_value=snippets))
        with patch.object(yt, "_german_tracks", return_value=[track]):
            api = yt._api_subtitles(VID)
        json3 = yt.parse_json3({"events": [
            {"tStartMs": s.start * 1000, "dDurationMs": s.duration * 1000,
             "segs": [{"utf8": s.text}]} for s in snippets]})
        self.assertEqual(api, json3)
        self.assertEqual([(u.start_sec, u.end_sec) for u in api],
                         [(0, 1.4), (1.4, 3), (3, 5), (6, 7)])

    def test_json3_timing_and_cleanup(self):
        files = []

        def download(args, **kwargs):
            self.assertIn("--ignore-config", args)
            self.assertIn("--skip-download", args)
            self.assertIn("--write-auto-subs", args)
            self.assertIn("--write-subs", args)
            path = Path(args[args.index("-o")+1]).parent / "track.de.json3"
            files.append(path)
            path.write_text(json.dumps({"events": [
                {}, {"segs": [{"utf8": "\n"}]},
                {"tStartMs": 50, "dDurationMs": 2525, "segs": [{"utf8": "Das "}, {"utf8": "ist."}]},
            ]}))
            return Obj(returncode=0, stdout="")

        with patch.object(yt, "_german_tracks", return_value=[]), \
                patch.object(yt.subprocess, "run", side_effect=download), patch.object(yt, "_asr") as asr:
            unit, = yt.acquire(VID)
            asr.assert_not_called()
        self.assertEqual((unit.text, unit.start_sec, unit.end_sec), ("Das ist.", 0.05, 2.575))
        self.assertFalse(files[0].parent.exists())

    def test_only_fallback_on_absent_subtitles_or_forced(self):
        with patch.object(yt, "_german_tracks", return_value=[]) as api, \
                patch.object(yt, "_json3_subtitles", return_value=[]) as subs, \
                patch.object(yt, "_asr", return_value=UNITS) as asr:
            self.assertEqual(yt.acquire(VID), UNITS)
            self.assertEqual(yt.acquire(VID, force_asr=True), UNITS)
            subs.side_effect = RetryableAcquisitionError("timeout")
            with self.assertRaises(RetryableAcquisitionError):
                yt.acquire(VID)
            self.assertEqual(asr.call_count, 2)
            self.assertEqual(api.call_count, 2)
            self.assertEqual(subs.call_count, 2)

    def test_audio_only_cleanup_even_on_asr_failure(self):
        paths = []

        def audio(args, **kwargs):
            fmt = args[args.index("-f")+1]
            self.assertIn("bestaudio[vcodec=none]", fmt)
            self.assertIn("[ext!=mp4]", fmt)
            self.assertIn("-x", args)
            self.assertEqual(args[args.index("--audio-format")+1], "mp3")
            path = Path(args[args.index("-o")+1]).with_suffix(".mp3")
            path.write_bytes(b"fixture")
            paths.append(path)
            return Obj(returncode=0, stdout="")

        whisper = Mock()
        whisper.transcribe.return_value = {"segments": [
            {"words": [{"word": "Wort", "start": 1.4, "end": 2.1}]}]}
        with patch.dict(sys.modules, mlx_whisper=whisper), \
                patch.object(yt.subprocess, "run", side_effect=audio):
            unit, = yt.acquire(VID, True)
            self.assertEqual((unit.text, unit.start_sec, unit.end_sec), ("Wort", 1.4, 2.1))
            self.assertEqual(whisper.transcribe.call_args.kwargs["language"], "de")
            self.assertTrue(whisper.transcribe.call_args.kwargs["word_timestamps"])
            for output, error in [({"segments": []}, SourceUnavailableError),
                                  ({"segments": [{"text": "no times"}]}, RetryableAcquisitionError)]:
                whisper.transcribe.return_value = output
                with self.assertRaises(error):
                    yt.acquire(VID, True)
            whisper.transcribe.side_effect = RuntimeError
            with self.assertRaises(RetryableAcquisitionError):
                yt.acquire(VID, True)
        self.assertEqual(len(paths), 4)
        self.assertTrue(all(not p.parent.exists() for p in paths))

    def test_missing_whisper_and_timeout(self):
        with patch.dict(sys.modules, mlx_whisper=None), patch.object(yt, "_yt_dlp") as download:
            with self.assertRaisesRegex(RetryableAcquisitionError, "extra whisper"):
                yt.acquire(VID, True)
            download.assert_not_called()
        with patch.object(yt.subprocess, "run", side_effect=subprocess.TimeoutExpired("test", 1)):
            with self.assertRaises(RetryableAcquisitionError):
                yt.fetch_metadata(VID)


class XTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "twitterapi_key"
        self.env = patch.dict(os.environ, {}, clear=True)
        self.env.start()
        self.addCleanup(self.env.stop)
        self.api_key = "test-twitterapi-key-123"

    def test_api_key_formats_and_env(self):
        for data in (self.api_key + "\n",
                     json.dumps({"api_key": self.api_key}),
                     json.dumps({"X-API-Key": self.api_key})):
            self.path.write_text(data)
            self.assertEqual(x.load_api_key(self.path), self.api_key)
        os.environ["DVL_TWITTERAPI_KEY"] = "env-key-456"
        self.assertEqual(x.load_api_key(self.path), "env-key-456")

    def test_missing_malformed_key_never_logs_secret(self):
        for body in (None, "", "   ", "{}", "bad value with space", '{"api_key":"bad secret"}'):
            if body is not None:
                self.path.write_text(body)
            with self.assertRaises(AuthorizationRequiredError) as raised:
                x.load_api_key(self.path)
            self.assertNotIn("secret", str(raised.exception))

    def test_unauthorized_and_rate_limited(self):
        self.path.write_text(self.api_key)
        for code in (401, 402, 403, 429, 503):
            resp = Obj(status_code=code, json=Mock(return_value={}))
            with patch.object(x.httpx, "get", return_value=resp):
                expected = AuthorizationRequiredError if code in (401, 402, 403) else RetryableAcquisitionError
                with self.assertRaises(expected) as raised:
                    x.discover(Config(twitterapi_key_file=self.path, x_handle="ExampleAuthor"))
                self.assertNotIn(self.api_key, str(raised.exception))

    def test_twitterapi_discovery_filters_author_and_uses_header(self):
        self.path.write_text(self.api_key)
        raw_mine = {
            "id": POST.id,
            "text": TEXT,
            "createdAt": NOW,
            "isReply": False,
            "retweeted_tweet": None,
            "quoted_tweet": None,
            "author": {"userName": "ExampleAuthor"},
        }
        raw_other = raw_mine | {"id": "999", "author": {"userName": "someoneelse"}}
        resp = Obj(status_code=200, json=Mock(return_value={"status": "success", "data": {"tweets": [raw_mine, raw_other]}}))
        with patch.object(x.httpx, "get", return_value=resp) as get:
            cfg = Config(twitterapi_key_file=self.path, x_handle="ExampleAuthor")
            self.assertEqual(x.discover(cfg), [POST])
            get.assert_called_once_with(
                x.LAST_TWEETS_URL,
                params={"userName": "ExampleAuthor", "includeReplies": "false"},
                headers={"X-API-Key": self.api_key},
                follow_redirects=True,
                timeout=25,
            )

    def test_retweet_quote_and_note_tweet(self):
        original = {"id": POST.id, "text": TEXT, "createdAt": NOW, "isReply": False,
                    "author": {"userName": "ExampleAuthor"}}
        self.assertEqual(x.normalize_tweet(original), POST)
        for change in (dict(retweeted_tweet={"id": "1"}),
                       dict(retweeted_status={"id": "1"}),
                       dict(text="RT @user: original"),
                       dict(isReply=True),
                       dict(inReplyToId="1"),
                       dict(quoted_tweet={"id": "2"}, text="Ja! https://t.co/abc")):
            self.assertIsNone(x.normalize_tweet(original | change))
        quote = x.normalize_tweet(original | {
            "quoted_tweet": {"id": "2", "text": "quoted"},
            "text": "Das ist ein langer eigener Kommentar.",
        })
        self.assertTrue(quote.is_quote)
        self.assertEqual(quote.text, "Das ist ein langer eigener Kommentar.")
        self.assertEqual(quote.url, POST.url)

    def test_manual_canonical_url(self):
        self.assertEqual(x.manual_tweet(POST.id, POST.url + "?s=20", NOW, TEXT), POST)
        with self.assertRaises(ValueError):
            x.manual_tweet("999", POST.url, NOW, TEXT)
