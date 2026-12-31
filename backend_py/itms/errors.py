import logging

import psycopg
from fastapi import FastAPI
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.responses import PlainTextResponse, Response

log = logging.getLogger("itms")


class AppError(Exception):
    """JSON {"error": message}."""

    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status, self.message = status, message


class Rejection(Exception):
    """axum extractor rejection: text/plain, not the JSON envelope."""

    def __init__(self, status: int, text: str) -> None:
        super().__init__(text)
        self.status, self.text = status, text


def not_found(message: str) -> AppError:
    return AppError(404, message)


def install(app: FastAPI) -> None:
    from itms.db import RowNotFound
    from itms.wire import JsonOut

    @app.exception_handler(AppError)
    async def _app(_, e: AppError):
        return JsonOut({"error": e.message}, e.status)

    @app.exception_handler(Rejection)
    async def _rej(_, e: Rejection):
        return PlainTextResponse(e.text, e.status)

    @app.exception_handler(StarletteHTTPException)
    async def _http(_, e: StarletteHTTPException):  # 404/405: axum sends an empty body
        return Response(status_code=e.status_code, headers=e.headers)

    async def _db(_, e: Exception):
        # Never str(e): psycopg appends DETAIL, which holds row values such as emails.
        diag = getattr(e, "diag", None)
        log.error("database error: %s", (diag and diag.message_primary) or type(e).__name__)
        return JsonOut({"error": "internal server error"}, 500)

    app.add_exception_handler(psycopg.Error, _db)
    app.add_exception_handler(RowNotFound, _db)
