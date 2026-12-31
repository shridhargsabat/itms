import psycopg
import pytest

from itms.db import Sql, jsonb


def test_sql_numbers_binds_and_leaves_jsonb_operator_alone():
    q = Sql("SELECT 1 WHERE a = ").bind(1).push(" AND b ? ").bind("x")
    assert (q.text, q.args) == ("SELECT 1 WHERE a = $1 AND b ? $2", [1, "x"])


def test_session_is_utc(db):
    assert db.scalar("SELECT current_setting('TimeZone')") == "UTC"


def test_reused_text_param_in_mixed_contexts(db):
    sql = "SELECT CASE WHEN $1 = 'DONE' THEN 1 ELSE 0 END AS a, COALESCE($1, 'x')::varchar AS b"
    assert db.fetch_one(sql, "DONE") == {"a": 1, "b": "DONE"}
    assert db.fetch_one(sql, None) == {"a": 0, "b": "x"}


def test_text_casts_and_arrays(db):
    assert db.scalar("SELECT EXTRACT(EPOCH FROM $1::interval)::int", "7 days") == 604800
    assert db.scalar("SELECT 'a' = ANY($1)", ["a", "b"]) is True
    assert db.scalar("SELECT $1::jsonb ? $2", jsonb(["u1"]), "u1") is True


def test_begin_rolls_back_and_plain_calls_autocommit(db):
    db.execute("CREATE TABLE IF NOT EXISTS t_tx (n int)")
    with pytest.raises(RuntimeError), db.begin() as tx:
        tx.execute("INSERT INTO t_tx VALUES (1)")
        raise RuntimeError
    assert db.scalar("SELECT count(*) FROM t_tx") == 0
    db.execute("INSERT INTO t_tx VALUES (2)")
    with pytest.raises(psycopg.Error):
        db.execute("SELECT nope")
    assert db.scalar("SELECT count(*) FROM t_tx") == 1
    db.execute("DROP TABLE t_tx")
