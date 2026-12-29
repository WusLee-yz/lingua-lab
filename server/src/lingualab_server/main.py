"""FastAPI application factory, static Astro dist hosting, and CLI entrypoint."""
from __future__ import annotations

import asyncio
import os
from contextlib import asynccontextmanager
from pathlib import Path

import anyio
import uvicorn
from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from . import auth, config
from .db import Database, normalize_origin
from .routes import api_auth, api_kv, api_public, api_studio
from .worker import AnalyzerFactory, AsrFactory, JobWorker


def _csrf_ok(request: Request) -> bool:
    headers = request.headers
    if headers.getlist("x-lingualab-request") != ["1"]:
        return False
    sources = headers.getlist("origin") or headers.getlist("referer")
    if not sources:
        return True
    if len(sources) != 1 or len(headers.getlist("host")) != 1:
        return False
    try:
        expected = normalize_origin(f"{request.scope.get('scheme', 'http')}://{headers['host']}")
        return normalize_origin(sources[0]) == expected
    except ValueError:
        return False


class ApiGuard:
    def __init__(self, app: ASGIApp):
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or not scope["path"].startswith("/api/"):
            await self.app(scope, receive, send)
            return
        request = Request(scope)
        path = scope["path"].rstrip("/")

        async def reject(status, detail):
            await JSONResponse({"detail": detail}, status_code=status)(scope, receive, send)

        if scope["method"] in {"POST", "PUT", "PATCH", "DELETE"}:
            if not _csrf_ok(request):
                return await reject(403, "csrf_check_failed")
            if path.startswith("/api/studio/"):
                # FastAPI resolves route dependencies after parsing the request body.
                user = await asyncio.to_thread(auth.current_user, request, request.app.state.db)
                try:
                    auth.owner(auth.authenticated(user))
                except HTTPException as exc:
                    return await reject(exc.status_code, exc.detail)

        limit = (config.max_upload_bytes() + 2 * 1024 * 1024
                 if path == "/api/studio/import/audio" else 16 * 1024 * 1024)
        lengths = request.headers.getlist("content-length")
        if lengths:
            if len(lengths) != 1 or not lengths[0].isascii() or not lengths[0].isdigit():
                return await reject(400, "invalid_content_length")
            if len(lengths[0]) > 20 or int(lengths[0]) > limit:
                return await reject(413, "request_too_large")

        # Check even chunked or understated bodies before handing bytes to a parser.
        # Replay in small chunks, spilling large uploads to disk.
        memory_limit = 1024 * 1024
        async with anyio.SpooledTemporaryFile(max_size=memory_limit) as body:
            remaining = 0
            while True:
                message = await receive()
                if message["type"] == "http.disconnect":
                    return
                chunk = message.get("body", b"")
                remaining += len(chunk)
                if remaining > limit:
                    return await reject(413, "request_too_large")
                if remaining > memory_limit:
                    # Roll over before writing, even for a single very large ASGI message.
                    await body.rollover()
                if chunk:
                    await body.write(chunk)
                if not message.get("more_body"):
                    break
            del message, chunk  # Release the final incoming buffer before replay.
            await body.seek(0)
            complete = False

            async def replay():
                nonlocal remaining, complete
                if complete:
                    return await receive()
                chunk = await body.read(65536)
                remaining -= len(chunk)
                complete = remaining == 0
                if complete:
                    await body.aclose()
                return {"type": "http.request", "body": chunk, "more_body": not complete}

            await self.app(scope, replay, send)


def _resolve_static_file(static_root: Path, request_path: str) -> Path | None:
    if not static_root.is_dir():
        return None
    root_resolved = static_root.resolve()
    clean = request_path.strip("/")
    candidates: list[Path] = []
    if not clean:
        candidates.append(root_resolved / "index.html")
    else:
        direct = root_resolved / clean
        candidates.append(direct)
        candidates.append(direct / "index.html")
        if not clean.endswith(".html"):
            candidates.append(root_resolved / f"{clean}.html")

    for candidate in candidates:
        try:
            resolved = candidate.resolve()
        except OSError:
            continue
        if not resolved.is_relative_to(root_resolved):
            continue
        if resolved.is_file():
            return resolved
    return None


def _static_cache_headers(path: Path, static_root: Path) -> dict[str, str]:
    try:
        rel = path.resolve().relative_to(static_root.resolve())
    except ValueError:
        return {"Cache-Control": "no-cache"}
    if rel.parts and rel.parts[0] == "_astro":
        return {"Cache-Control": "public, max-age=31536000, immutable"}
    if path.suffix.lower() == ".html" or path.name == "manifest.webmanifest":
        return {"Cache-Control": "no-cache"}
    return {"Cache-Control": "public, max-age=3600"}


def create_app(
    data_dir: str | Path | None = None,
    static_dir: str | Path | None = None,
    enable_worker: bool | None = None,
    analyzer_factory: AnalyzerFactory | None = None,
    asr_factory: AsrFactory | None = None,
) -> FastAPI:
    db = Database(data_dir)
    db.initialize()
    setup_token = auth.bootstrap(db)

    worker_enabled = config.enable_worker() if enable_worker is None else bool(enable_worker)
    resolved_static = (
        Path(static_dir).resolve() if static_dir is not None else config.static_dir()
    )

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        worker: JobWorker | None = None
        if worker_enabled:
            worker = JobWorker(
                db,
                analyzer_factory=analyzer_factory,
                asr_factory=asr_factory,
            )
            app.state.worker = worker
            await worker.start()
        try:
            yield
        finally:
            if worker is not None:
                await worker.stop()
                app.state.worker = None

    app = FastAPI(title="LinguaLab Self-Hosted Server", version="0.1.0", lifespan=lifespan)
    app.state.db = db
    app.state.setup_token = setup_token
    app.state.auth_throttle = auth.AuthThrottle()
    app.add_middleware(ApiGuard)

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError):
        # Validation inputs can contain the whole request, including setup credentials.
        detail = [{k: err[k] for k in ("type", "loc", "msg")} for err in exc.errors()]
        return JSONResponse({"detail": detail}, status_code=422)

    app.state.static_dir = resolved_static
    app.state.analyzer_factory = analyzer_factory
    app.state.asr_factory = asr_factory
    app.state.worker_enabled = worker_enabled
    app.state.worker = None

    app.include_router(api_public.router)
    app.include_router(api_auth.router)
    app.include_router(api_auth.admin)
    app.include_router(api_kv.router)
    app.include_router(api_studio.router)

    @app.api_route("/{full_path:path}", methods=["GET", "HEAD"], include_in_schema=False)
    def serve_static(full_path: str):
        normalized = full_path.lstrip("/")
        if normalized == "api" or normalized.startswith("api/"):
            raise HTTPException(404, "not_found")
        found = _resolve_static_file(resolved_static, normalized)
        if found is not None:
            return FileResponse(found, headers=_static_cache_headers(found, resolved_static))
        not_found_page = _resolve_static_file(resolved_static, "404.html")
        if not_found_page is not None:
            return FileResponse(not_found_page, status_code=404, headers={"Cache-Control": "no-cache"})
        raise HTTPException(404, "not_found")

    return app


def cli() -> None:
    uvicorn.run(
        create_app(),
        host=config.host(),
        port=config.port(),
        proxy_headers=True,
        forwarded_allow_ips=os.getenv("FORWARDED_ALLOW_IPS", "127.0.0.1"),
    )


if __name__ == "__main__":
    cli()
