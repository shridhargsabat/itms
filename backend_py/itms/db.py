import logging
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

import psycopg
from fastapi import Depends, Request
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from psycopg.types.string import StrDumper
from psycopg_pool import ConnectionPool

# sqlx declares &str parameters as TEXT. psycopg defaults to "unknown", which breaks SQL that reuses $n.
psycopg.adapters.register_dumper(str, StrDumper)
SESSION_OPTIONS = "-c TimeZone=UTC"  # the server runs Asia/Kolkata; see trap 1
log = logging.getLogger("itms")


class RowNotFound(Exception):
    pass


class _Queries:
    def _cursor(self):
        raise NotImplementedError

    def execute(self, sql: str, *args: Any) -> int:
        with self._cursor() as cur:
            return cur.execute(sql, args or None).rowcount

    def fetch_all(self, sql: str, *args: Any) -> list[dict]:
        with self._cursor() as cur:
            return cur.execute(sql, args or None).fetchall()

    def fetch_optional(self, sql: str, *args: Any) -> dict | None:
        with self._cursor() as cur:
            return cur.execute(sql, args or None).fetchone()

    def fetch_one(self, sql: str, *args: Any) -> dict:
        row = self.fetch_optional(sql, *args)
        if row is None:
            raise RowNotFound()
        return row

    def scalar(self, sql: str, *args: Any) -> Any:
        return next(iter(self.fetch_one(sql, *args).values()))

    def scalar_optional(self, sql: str, *args: Any) -> Any:
        row = self.fetch_optional(sql, *args)
        return None if row is None else next(iter(row.values()))


class Tx(_Queries):
    """Rust `&mut *tx`."""

    def __init__(self, conn: psycopg.Connection) -> None:
        self._conn = conn

    def _cursor(self):
        return self._conn.cursor()


class Db(_Queries):
    """Rust `&state.pool`: each call borrows a connection and autocommits."""

    def __init__(self, url: str, max_size: int = 10) -> None:
        self.pool = ConnectionPool(
            url, min_size=1, max_size=max_size, timeout=10, open=False,
            kwargs={"autocommit": True, "row_factory": dict_row,
                    "cursor_factory": psycopg.RawCursor, "options": SESSION_OPTIONS},
        )

    def open(self) -> None:
        self.pool.open(wait=True, timeout=10)

    def close(self) -> None:
        self.pool.close(timeout=10)

    @contextmanager
    def _cursor(self) -> Iterator[psycopg.Cursor]:
        with self.pool.connection() as conn, conn.cursor() as cur:
            yield cur

    @contextmanager
    def begin(self) -> Iterator[Tx]:
        """Commits on success, rolls back on any exception, including AppError."""
        with self.pool.connection() as conn, conn.transaction():
            yield Tx(conn)


class Sql:
    """sqlx::QueryBuilder. Text goes through push(), values through bind(). Never f-string user input."""

    def __init__(self, text: str = "") -> None:
        self._parts, self.args = [text], []

    def push(self, text: str) -> "Sql":
        self._parts.append(text)
        return self

    def bind(self, value: Any) -> "Sql":
        self.args.append(value)
        self._parts.append(f"${len(self.args)}")
        return self

    @property
    def text(self) -> str:
        return "".join(self._parts)


def jsonb(value: Any) -> Jsonb:
    from itms.wire import dumps

    return Jsonb(value, dumps=dumps)


def get_db(request: Request) -> Db:
    return request.app.state.db


DB = Depends(get_db)
