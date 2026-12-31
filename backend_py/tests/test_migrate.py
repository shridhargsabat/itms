import psycopg
import pytest

from itms import migrate
from tests.conftest import MIGRATIONS


def test_loads_all_files():
    ms = migrate.load(MIGRATIONS)
    assert [m.version for m in ms[:38]] == list(range(1, 39))
    assert ms[37].description == "apps assets currency"
    assert len(ms[0].checksum) == 48


def test_second_run_is_a_noop(db_url):
    assert migrate.run(db_url, MIGRATIONS) == 0


def test_tampered_checksum_refuses_to_boot(db_url):
    with psycopg.connect(db_url, autocommit=True) as c:
        old = c.execute("SELECT checksum FROM _sqlx_migrations WHERE version = 1").fetchone()[0]
        c.execute("UPDATE _sqlx_migrations SET checksum = '\\x00' WHERE version = 1")
        try:
            with pytest.raises(migrate.MigrationError, match="modified after"):
                migrate.run(db_url, MIGRATIONS)
        finally:
            c.execute("UPDATE _sqlx_migrations SET checksum = %s WHERE version = 1", (old,))


def test_newer_row_warns_but_boots(db_url):
    with psycopg.connect(db_url, autocommit=True) as c:
        c.execute("INSERT INTO _sqlx_migrations VALUES (9999, 'future', now(), TRUE, '\\x00', 0)")
        try:
            assert migrate.run(db_url, MIGRATIONS) == 0
        finally:
            c.execute("DELETE FROM _sqlx_migrations WHERE version = 9999")
