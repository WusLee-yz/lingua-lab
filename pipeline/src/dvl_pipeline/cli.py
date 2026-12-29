"""Command-line interface. Status and auth help never initiate network requests."""
import argparse
import sqlite3
import sys

from . import scheduler
from .config import AUTH_HELP, Config
from .errors import PipelineError
from .state import State, StateStore, status


def _positive(value: str) -> int:
    number = int(value)
    if number < 1:
        raise argparse.ArgumentTypeError("must be positive")
    return number


def parser() -> argparse.ArgumentParser:
    root = argparse.ArgumentParser(prog="dvl-pipeline", description="Deutsch Video Lab local pipeline")
    commands = root.add_subparsers(dest="command", required=True)
    run = commands.add_parser("run", help="discover YouTube videos (Reading + Listening) and resume pending jobs")
    selection = run.add_mutually_exclusive_group()
    selection.add_argument("--youtube-only", action="store_true",
                           help="YouTube Reading (description) + Listening (captions) [default]")
    selection.add_argument("--listening-only", action="store_true",
                           help="only YouTube Listening lessons")
    selection.add_argument("--reading-only", action="store_true",
                           help="only YouTube description Reading lessons")
    selection.add_argument("--with-x", action="store_true",
                           help="also fetch X timeline via TwitterAPI.io")
    selection.add_argument("--x-only", action="store_true",
                           help="only fetch X timeline via TwitterAPI.io")
    run.add_argument("--max-items", type=_positive, help="maximum jobs across selected sources")
    video = commands.add_parser("run-video", help="process one YouTube video (Listening + Reading description)")
    video.add_argument("youtube_id")
    video.add_argument("--force-asr", action="store_true", help="skip subtitles and use mlx-whisper")
    video_mode = video.add_mutually_exclusive_group()
    video_mode.add_argument("--listening-only", action="store_true", help="skip Reading lesson from description")
    video_mode.add_argument("--reading-only", action="store_true", help="only generate Reading lesson from description")
    tweet = commands.add_parser("run-tweet", help="process a supplied X post without cookies")
    for flag in ("id", "url", "date", "text"):
        tweet.add_argument("--" + flag, required=True)
    for sub in (run, video, tweet):
        sub.add_argument("--dry-run", action="store_true",
                         help="read existing KV, write only to a separate local output directory")
        sub.add_argument("--drop-example", action="store_true",
                         help="omit placeholder entries when publishing")
    commands.add_parser("status", help="show local state without contacting any service")
    commands.add_parser("x-auth-help", help="X session cookie instructions")
    install = commands.add_parser("install-launchd", help="install and load periodic live publishing")
    install.add_argument("--interval-minutes", type=_positive, default=120)
    install.add_argument("--max-items", type=_positive, default=2,
                         help="max jobs per scheduled wake (default 2 = 1 Reading + 1 Listening)")
    commands.add_parser("uninstall-launchd", help="unload and remove the LaunchAgent")
    return root


def _execute(args: argparse.Namespace, config: Config) -> int:
    dry_db = config.output_dir / "state.sqlite"
    if args.command == "status":
        print(f"Local state ({config.state_db})\n{status(config.state_db)}")
        if dry_db.exists():
            print(f"Dry run ({dry_db})\n{status(dry_db)}")
        return 0
    if args.command == "x-auth-help":
        print(AUTH_HELP)
        return 0
    if args.command == "install-launchd":
        print(f"Loaded {scheduler.install(args.interval_minutes, max_items=args.max_items)}")
        return 0
    if args.command == "uninstall-launchd":
        scheduler.uninstall()
        print(f"Removed {scheduler.LABEL}")
        return 0

    from . import x_fetcher, youtube
    from .pipeline import Pipeline
    from .publisher import DirectoryKV, MoeKV, Publisher

    kv = MoeKV(config.app)
    if args.dry_run:
        if config.state_db == dry_db:
            raise ValueError("dry-run and live state paths must differ")
        kv = DirectoryKV(config.output_dir, upstream=kv)
        print(f"Dry run. Local output under {config.output_dir}")
    with StateStore(dry_db if args.dry_run else config.state_db) as store:
        worker = Pipeline(config, store, Publisher(kv, args.drop_example))
        if args.command == "run":
            if args.x_only:
                platforms = {"x"}
            elif args.listening_only:
                platforms = {"youtube"}
            elif args.reading_only:
                platforms = {"youtube_reading"}
            elif args.with_x:
                platforms = {"youtube", "youtube_reading", "x"}
            else:
                platforms = {"youtube", "youtube_reading"}
            return 0 if worker.run(platforms, args.max_items) else 1
        if args.command == "run-video":
            youtube.video_url(args.youtube_id)
            keys: list[tuple[tuple[str, str], str | None]] = []
            if args.listening_only:
                keys.append((("youtube", args.youtube_id), None))
            elif args.reading_only:
                keys.append((("youtube_reading", args.youtube_id), None))
            else:
                meta = youtube.fetch_metadata(args.youtube_id)
                post = youtube.description_to_post(meta)
                if post is not None:
                    keys.append((("youtube_reading", args.youtube_id), post.model_dump_json()))
                keys.append((("youtube", args.youtube_id), meta.model_dump_json()))
            ok = True
            for key, raw in keys:
                store.discover(key, raw)
                state = worker.process(
                    key,
                    force_asr=(key[0] == "youtube" and getattr(args, "force_asr", False)),
                    explicit=True,
                )
                if state != State.COMPLETED:
                    ok = False
            return 0 if ok else 1
        post = x_fetcher.manual_tweet(args.id, args.url, args.date, args.text)
        key = ("x", post.id)
        store.discover(key, post.model_dump_json())
        state = worker.process(key, force_asr=False, explicit=True)
        return 0 if state == State.COMPLETED else 1


def main(argv: list[str] | None = None) -> int:
    args = parser().parse_args(argv)
    try:
        return _execute(args, Config())
    except ModuleNotFoundError as exc:
        print(f"Missing {exc.name}. Run uv sync in pipeline/.", file=sys.stderr)
        return 1
    except (PipelineError, ValueError, OSError, sqlite3.Error) as exc:
        print(f"dvl-pipeline: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
