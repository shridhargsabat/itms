import os
from pathlib import Path

import psycopg
import pytest

ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = Path(os.environ.get("MIGRATIONS_DIR", ROOT.parent / "backend" / "migrations"))
TOKENS = {"admin": "a" * 64, "agent": "b" * 64, "emp": "c" * 64, "other": "d" * 64}


def pytest_collection_modifyitems(items):
    for item in items:
        if "db_url" in getattr(item, "fixturenames", ()):
            item.add_marker(pytest.mark.db)


@pytest.fixture(scope="session")
def db_url():
    admin = os.environ.get("TEST_DATABASE_URL")
    if not admin:
        pytest.fail("TEST_DATABASE_URL is required (use -m 'not db' for unit tests)")  # never skip silently
    name = f"itms_t_{os.getpid()}"
    url = admin.rsplit("/", 1)[0] + "/" + name
    with psycopg.connect(admin, autocommit=True) as c:
        c.execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')
        c.execute(f'CREATE DATABASE "{name}"')
        c.execute(f"ALTER DATABASE \"{name}\" SET timezone TO 'Asia/Kolkata'")
    from itms import migrate

    migrate.run(url, MIGRATIONS)
    with psycopg.connect(url, autocommit=True) as c:
        c.execute((ROOT / "parity" / "seed.sql").read_text())
    yield url
    with psycopg.connect(admin, autocommit=True) as c:
        c.execute(f'DROP DATABASE "{name}" WITH (FORCE)')


@pytest.fixture
def db(db_url):
    from itms.db import Db

    d = Db(db_url, max_size=5)
    d.open()
    yield d
    d.close()


@pytest.fixture
def client(db_url, tmp_path):
    from fastapi.testclient import TestClient

    from itms.app import create_app
    from itms.settings import Settings

    s = Settings(database_url=db_url, migrations_dir=str(MIGRATIONS), upload_dir=str(tmp_path),
                 demo_login_enabled=True, intake_token="parity-intake",
                 intake_sender_allowlist="@parity.example")
    with TestClient(create_app(s)) as c:
        yield c


@pytest.fixture
def as_():
    return lambda who: {"authorization": f"Bearer {TOKENS[who]}"}
