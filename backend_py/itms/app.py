import importlib
import logging
import pkgutil
import sys
import time
from contextlib import asynccontextmanager
from dataclasses import dataclass

from fastapi import APIRouter, Depends, FastAPI
from fastapi.routing import APIRoute
from starlette.concurrency import run_in_threadpool
from starlette.middleware.cors import CORSMiddleware
from starlette.responses import PlainTextResponse

from itms import errors, migrate, role_tiers
from itms.auth_ctx import csrf_guard
from itms.db import DB, Db
from itms.limits import Attempts
from itms.settings import Settings

log = logging.getLogger("itms")


@dataclass(frozen=True)
class Mount:
    prefix: str
    router: APIRouter
    protected: bool = True


def configure_logging() -> None:
    logging.basicConfig(stream=sys.stdout, level=logging.INFO, force=True,
                        format="%(asctime)s.%(msecs)03dZ %(levelname)5s %(name)s: %(message)s",
                        datefmt="%Y-%m-%dT%H:%M:%S")
    logging.Formatter.converter = time.gmtime
    logging.getLogger("httpx").setLevel(logging.WARNING)  # logs full URLs at INFO


class RequestLog:
    """Logs the path only: query strings can carry OAuth codes."""

    def __init__(self, app) -> None:
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        started, status = time.perf_counter(), 500

        async def _send(msg):
            nonlocal status
            if msg["type"] == "http.response.start":
                status = msg["status"]
            await send(msg)

        try:
            await self.app(scope, receive, _send)
        finally:
            # D12: log raw_path (still percent-encoded), never the decoded
            # scope["path"] — a %0A in the URL decodes to a newline and
            # would forge extra log lines. repr() additionally escapes any
            # literal control characters a raw path might carry.
            raw_path = scope.get("raw_path")
            if isinstance(raw_path, bytes):
                logged_path = repr(raw_path.decode("utf-8", "backslashreplace"))
            elif raw_path:
                logged_path = repr(raw_path)
            else:
                logged_path = repr(scope.get("path", ""))
            log.info("finished processing request method=%s path=%s status=%s latency_ms=%d",
                     scope["method"], logged_path, status, (time.perf_counter() - started) * 1000)


def finalize_routes(app: FastAPI) -> None:
    """axum matches static segments before params and serves HEAD for GET. Starlette does neither."""
    routes = app.router.routes
    api = [r for r in routes if isinstance(r, APIRoute)]
    for r in api:
        if "GET" in r.methods:
            r.methods.add("HEAD")
    api.sort(key=lambda r: tuple(s.startswith("{") for s in r.path.strip("/").split("/")))
    routes[:] = [r for r in routes if not isinstance(r, APIRoute)] + api


def _probes() -> APIRouter:
    r = APIRouter()

    @r.get("/healthz")
    async def healthz():
        return PlainTextResponse("ok")

    @r.get("/readyz")
    def readyz(db: Db = DB):
        try:
            db.scalar("SELECT 1")
            return PlainTextResponse("ready")
        except Exception as e:  # noqa: BLE001 - probe must report 503, never raise
            log.warning("readyz: db probe failed: %s", type(e).__name__)
            return PlainTextResponse("not ready", 503)

    return r


def create_app(settings: Settings | None = None) -> FastAPI:
    s = settings or Settings.from_env()
    db = Db(s.database_url)

    def boot() -> None:
        migrate.run(s.database_url, s.migrations_dir)
        log.info("database migrations applied")
        db.open()
        try:
            role_tiers.refresh(db)
        except Exception as e:  # noqa: BLE001 - boot falls back to legacy tiers, never fails
            log.warning("role tier cache load failed, using legacy tiers: %s", type(e).__name__)

    @asynccontextmanager
    async def lifespan(_):
        await run_in_threadpool(boot)
        log.info("ITMS backend listening on http://0.0.0.0:%s", s.port)
        yield
        await run_in_threadpool(db.close)
        log.info("shutdown complete — pool drained")

    app = FastAPI(lifespan=lifespan, openapi_url=None, docs_url=None, redoc_url=None, redirect_slashes=False)
    app.state.settings, app.state.db, app.state.attempts = s, db, Attempts()
    app.include_router(_probes(), prefix="/api/v1")

    from itms import routes

    for info in pkgutil.iter_modules(routes.__path__):
        # info.name comes from pkgutil.iter_modules over our own itms.routes
        # package directory on disk, never from user input.
        for m in importlib.import_module(f"itms.routes.{info.name}").MOUNTS:  # nosemgrep: python.lang.security.audit.non-literal-import.non-literal-import
            app.include_router(m.router, prefix="/api/v1" + m.prefix,
                               dependencies=[Depends(csrf_guard)] if m.protected else [])
    errors.install(app)
    finalize_routes(app)
    app.add_middleware(CORSMiddleware,
                       allow_origins=["http://localhost:5173", "https://itms.ai-automation-hub.tech"],
                       allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],  # PUT is absent in Rust too
                       allow_headers=["*"])
    app.add_middleware(RequestLog)
    return app
