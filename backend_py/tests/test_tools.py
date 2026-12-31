import os
import subprocess
import sys
from pathlib import Path

import psycopg
import pytest

from itms import migrate
from itms.security import verify_password
from tests.conftest import MIGRATIONS
from tools.seed import DEMO_PASSWORD

ROOT = Path(__file__).resolve().parents[1]


def _run_module(module: str, args: list[str], env_extra: dict, remove=()):
    env = {**os.environ, "PYTHONPATH": str(ROOT)}
    for key in remove:
        env.pop(key, None)
    env.update(env_extra)
    return subprocess.run(
        [sys.executable, "-m", module, *args],
        cwd=ROOT, env=env, capture_output=True, text=True, timeout=300, check=False,
    )


@pytest.fixture
def seed_url():
    admin = os.environ.get("TEST_DATABASE_URL")
    if not admin:
        pytest.fail("TEST_DATABASE_URL is required for seed tests")  # never skip silently
    name = f"itms_c02_{os.getpid()}"
    url = admin.rsplit("/", 1)[0] + "/" + name
    with psycopg.connect(admin, autocommit=True) as c:
        c.execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')
        c.execute(f'CREATE DATABASE "{name}"')
    migrate.run(url, MIGRATIONS)
    yield url
    with psycopg.connect(admin, autocommit=True) as c:
        c.execute(f'DROP DATABASE "{name}" WITH (FORCE)')


def test_hashpass_prints_verifiable_phc_with_fresh_salt():
    pw = "demo-pw-verifiable-1"
    first = _run_module("tools.hashpass", [pw], {})
    assert first.returncode == 0, first.stderr
    lines = first.stdout.strip().splitlines()
    assert len(lines) == 1
    phc = lines[0]
    assert phc.startswith("$argon2id$v=19$m=19456,t=2,p=1$")
    assert verify_password(pw, phc)
    assert not verify_password(pw + "-x", phc)

    second = _run_module("tools.hashpass", [pw], {})
    assert second.returncode == 0, second.stderr
    other = second.stdout.strip()
    assert other.startswith("$argon2id$")
    assert other.split("$")[4] != phc.split("$")[4]  # fresh salt each run
    assert verify_password(pw, other)


def test_hashpass_missing_argv_prints_usage_and_fails():
    r = _run_module("tools.hashpass", [], {})
    assert r.returncode != 0
    assert "usage: hashpass <password>" in r.stderr


def test_seed_refuses_without_allow_truncate_and_leaves_db_untouched(seed_url):
    with psycopg.connect(seed_url, autocommit=True) as c:
        c.execute(
            "INSERT INTO users (email, name, role, department, password_hash)"
            " VALUES ('marker@itms.local', 'Marker', 'EMPLOYEE', 'IT', 'x')"
        )
    for value in (None, "true", "YES"):
        env = {"DATABASE_URL": seed_url}
        remove = ("ITMS_ALLOW_TRUNCATE",)
        if value is not None:
            env["ITMS_ALLOW_TRUNCATE"] = value
            remove = ()
        r = _run_module("tools.seed", [], env, remove=remove)
        assert r.returncode != 0
        assert "ITMS_ALLOW_TRUNCATE=yes" in r.stderr
        with psycopg.connect(seed_url, autocommit=True) as c:
            rows = c.execute("SELECT email FROM users ORDER BY email").fetchall()
        assert rows == [("marker@itms.local",)]


def test_seed_with_allow_truncate_inserts_rust_rows(seed_url):
    assert DEMO_PASSWORD == "demo1234"  # seed.rs:20 const, not from env
    r = _run_module(
        "tools.seed", [],
        {"DATABASE_URL": seed_url, "ITMS_ALLOW_TRUNCATE": "yes"},
        remove=(),
    )
    assert r.returncode == 0, r.stderr
    assert "  users: 5" in r.stdout
    assert "  assets: 10" in r.stdout
    assert "  tickets: 5" in r.stdout
    assert "  ci_relationships: 4" in r.stdout
    assert "  audit_logs: 0" in r.stdout
    assert "Login credentials (all users): demo1234" in r.stdout

    with psycopg.connect(seed_url, autocommit=True) as c:
        users = c.execute(
            "SELECT email, name, role, department, password_hash FROM users ORDER BY email"
        ).fetchall()
        assert [(u[0], u[1], u[2], u[3]) for u in users] == [
            ("admin@itms.local", "IT Admin", "ADMIN", "IT"),
            ("agent1@itms.local", "Support Lead", "AGENT", "IT"),
            ("agent2@itms.local", "Support Lead", "AGENT", "IT"),
            ("demo@itms.local", "Demo User", "EMPLOYEE", "IT"),
            ("emp@itms.local", "Finance Employee", "EMPLOYEE", "Finance"),
        ]
        assert all(verify_password(DEMO_PASSWORD, u[4]) for u in users)

        tags = [r[0] for r in c.execute("SELECT asset_tag FROM assets ORDER BY asset_tag")]
        assert tags == [f"AST-{n:04d}" for n in range(1, 11)]
        specs = c.execute("SELECT specs FROM assets WHERE asset_tag = 'AST-0001'").fetchone()[0]
        assert specs["cpu"] == "Intel Core i5-1345U" and specs["ram_gb"] == 16

        tickets = c.execute(
            "SELECT ticket_number, ticket_type, priority, status FROM tickets"
            " ORDER BY ticket_number"
        ).fetchall()
        assert tickets == [
            ("INC-0001", "INCIDENT", "HIGH", "IN_PROGRESS"),
            ("INC-0002", "INCIDENT", "URGENT", "OPEN"),
            ("INC-0003", "SERVICE_REQUEST", "LOW", "RESOLVED"),
            ("INC-0004", "SERVICE_REQUEST", "MEDIUM", "OPEN"),
            ("INC-0005", "CHANGE", "MEDIUM", "IN_PROGRESS"),
        ]
        rels = c.execute(
            "SELECT relationship_type, COUNT(*) FROM ci_relationships"
            " GROUP BY relationship_type ORDER BY relationship_type"
        ).fetchall()
        assert rels == [("CONNECTS_TO", 2), ("RUNS_ON", 2)]

        # Pin parent -> child direction, not just counts by type.
        directed = c.execute(
            "SELECT p.asset_tag, ch.asset_tag, r.relationship_type"
            " FROM ci_relationships r"
            " JOIN assets p ON p.id = r.parent_asset_id"
            " JOIN assets ch ON ch.id = r.child_asset_id"
            " ORDER BY p.asset_tag, ch.asset_tag"
        ).fetchall()
        assert directed == [
            ("AST-0006", "AST-0004", "CONNECTS_TO"),
            ("AST-0006", "AST-0005", "CONNECTS_TO"),
            ("AST-0009", "AST-0004", "RUNS_ON"),
            ("AST-0010", "AST-0005", "RUNS_ON"),
        ]
