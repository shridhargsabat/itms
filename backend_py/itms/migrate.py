import hashlib
import logging
import time
from dataclasses import dataclass
from pathlib import Path

import psycopg

from itms.db import SESSION_OPTIONS

log = logging.getLogger("itms")
_LOCK = 0x49544D53  # "ITMS"; old and new containers never migrate at the same time


class MigrationError(RuntimeError):
    pass


@dataclass(frozen=True)
class Migration:
    version: int
    description: str
    sql: str
    checksum: bytes


def load(directory: str | Path) -> list[Migration]:
    out = []
    for f in sorted(Path(directory).glob("*.sql")):
        version, rest = f.name.split("_", 1)
        raw = f.read_bytes()
        out.append(Migration(int(version), rest.removesuffix(".sql").replace("_", " "),
                             raw.decode(), hashlib.sha384(raw).digest()))
    if not out:
        raise MigrationError(f"no migrations found in {directory}")
    if len({m.version for m in out}) != len(out):
        raise MigrationError("duplicate migration version")
    return out


def run(url: str, directory: str | Path) -> int:
    """Apply pending migrations; return how many ran."""
    files = load(directory)
    known = {m.version for m in files}
    with psycopg.connect(url, autocommit=True, options=SESSION_OPTIONS) as conn:
        conn.execute("SELECT pg_advisory_lock(%s)", (_LOCK,))
        conn.execute(
            "CREATE TABLE IF NOT EXISTS _sqlx_migrations ("
            "version BIGINT PRIMARY KEY, description TEXT NOT NULL,"
            "installed_on TIMESTAMPTZ NOT NULL DEFAULT now(), success BOOLEAN NOT NULL,"
            "checksum BYTEA NOT NULL, execution_time BIGINT NOT NULL)"
        )
        applied = {}
        for version, checksum, ok in conn.execute("SELECT version, checksum, success FROM _sqlx_migrations"):
            if not ok:
                raise MigrationError(f"migration {version} is partially applied; fix it by hand")
            applied[version] = bytes(checksum)
        for version in sorted(applied.keys() - known):
            if version < max(known):
                raise MigrationError(f"applied migration {version} is missing from {directory}")
            log.warning("database has migration %s, newer than this build", version)
        count = 0
        for m in files:
            if m.version in applied:
                if applied[m.version] != m.checksum:
                    raise MigrationError(f"migration {m.version} was modified after being applied")
                continue
            started = time.perf_counter_ns()
            with conn.transaction():
                conn.execute(m.sql)  # no parameters, so multi-statement files are allowed
                conn.execute(
                    "INSERT INTO _sqlx_migrations (version, description, success, checksum, execution_time)"
                    " VALUES (%s, %s, TRUE, %s, %s)",
                    (m.version, m.description, m.checksum, time.perf_counter_ns() - started),
                )
            count += 1
        return count
