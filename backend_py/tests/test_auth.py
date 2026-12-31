import uuid

import pytest
from starlette.requests import Request

from itms.errors import AppError
from itms.routes.auth import (
    SESSION_COOKIE,
    cookie_value,
    session_clear_cookie,
    session_set_cookie,
    session_token,
)
from itms.security import hash_password, hash_token

SEED_PW = "legacy-compat-test-pw-7"
LOGIN_URL = "/api/v1/auth/login"


def _request(headers=None):
    raw = [(k.lower().encode(), v.encode()) for k, v in (headers or [])]
    return Request({"type": "http", "method": "GET", "path": "/", "headers": raw})


# ---- slice 31-79: session cookies (wave2a_tests) ----


def test_session_cookie_is_httponly_lax_secure_with_path_and_ttl():
    v = session_set_cookie("abc123")
    assert v.startswith("itms_session=abc123;")
    for flag in ["Path=/", "HttpOnly", "SameSite=Lax", "Secure", "Max-Age=604800"]:
        assert flag in v


def test_session_clear_cookie_empties_with_zero_max_age():
    v = session_clear_cookie()
    assert v.startswith("itms_session=;")
    assert "Max-Age=0" in v
    for flag in ["Path=/", "HttpOnly", "SameSite=Lax", "Secure"]:
        assert flag in v


def test_cookie_value_parses_single_and_multi_cookie_headers():
    assert cookie_value(_request([("cookie", "itms_session=tok1")]), SESSION_COOKIE) == "tok1"
    assert (
        cookie_value(_request([("cookie", "a=1; itms_session=tok2; b=3")]), SESSION_COOKIE) == "tok2"
    )
    multi = _request([("cookie", "a=1"), ("cookie", "itms_session=tok3; b=2")])
    assert cookie_value(multi, SESSION_COOKIE) == "tok3"
    assert cookie_value(_request([("cookie", "a=1; b=2")]), SESSION_COOKIE) is None
    assert cookie_value(_request([("cookie", "itms_session=")]), SESSION_COOKIE) is None
    assert cookie_value(_request(), SESSION_COOKIE) is None
    assert cookie_value(_request([("cookie", "itms_session2=x")]), SESSION_COOKIE) is None


def test_session_token_prefers_bearer_then_cookie_then_401():
    both = _request([("authorization", "Bearer bearer-tok"), ("cookie", "itms_session=cookie-tok")])
    assert session_token(both) == "bearer-tok"
    assert session_token(_request([("cookie", "itms_session=cookie-tok")])) == "cookie-tok"
    with pytest.raises(AppError) as exc:
        session_token(_request())
    assert exc.value.status == 401
    malformed = _request([("authorization", "Basic xyz"), ("cookie", "itms_session=cookie-tok")])
    assert session_token(malformed) == "cookie-tok"


# ---- slice 97-231: login / logout / me ----


def test_login_success_sets_cookie_and_me_roundtrip(client, db):
    r = client.post(LOGIN_URL, json={"email": "admin@parity.example", "password": SEED_PW})
    assert r.status_code == 200, r.text
    body = r.json()
    token = body["token"]
    assert len(token) == 64 and int(token, 16) >= 0
    assert body["user"] == {
        "id": "00000000-0000-0000-0000-0000000000a1",
        "email": "admin@parity.example",
        "name": "Ada Admin",
        "role": "ADMIN",
        "department": "IT",
        "theme": body["user"]["theme"],
    }
    cookie = r.headers["set-cookie"]
    assert f"itms_session={token}" in cookie and "HttpOnly" in cookie and "Max-Age=604800" in cookie
    me = client.get("/api/v1/auth/me", headers={"authorization": f"Bearer {token}"})
    assert (me.status_code, me.json()) == (200, body["user"])
    out = client.post("/api/v1/auth/logout", headers={"authorization": f"Bearer {token}"})
    assert (out.status_code, out.json()) == (200, {"ok": True})
    assert "itms_session=;" in out.headers["set-cookie"] and "Max-Age=0" in out.headers["set-cookie"]
    gone = client.get("/api/v1/auth/me", headers={"authorization": f"Bearer {token}"})
    assert (gone.status_code, gone.json()) == (401, {"error": "session expired or invalid"})
    assert db.scalar("SELECT count(*) FROM sessions WHERE token_hash = $1", hash_token(token)) == 0


def test_login_unknown_email_and_wrong_password_same_401(client):
    for email, pw in [("nobody@parity.example", "whatever-12345"), ("admin@parity.example", "wrong-pw-12345")]:
        r = client.post(LOGIN_URL, json={"email": email, "password": pw})
        assert (r.status_code, r.json()) == (401, {"error": "invalid email or password"})


def test_login_email_is_trimmed_and_lowercased(client, db):
    r = client.post(LOGIN_URL, json={"email": "  ADMIN@Parity.Example ", "password": SEED_PW})
    assert r.status_code == 200, r.text
    db.execute("DELETE FROM sessions WHERE token_hash = $1", hash_token(r.json()["token"]))


def test_me_and_logout_require_auth(client):
    r = client.get("/api/v1/auth/me")
    assert (r.status_code, r.json()) == (401, {"error": "authentication required"})
    r = client.post("/api/v1/auth/logout")
    assert (r.status_code, r.json()) == (401, {"error": "authentication required"})
    r = client.get("/api/v1/auth/me", headers={"authorization": "Bearer " + "0" * 64})
    assert (r.status_code, r.json()) == (401, {"error": "session expired or invalid"})


def test_inactive_login_verifies_then_rate_limits(client, db):
    marker = uuid.uuid4().hex
    email = f"sec02-{marker}@example.com"
    password = f"sec02-correct-pw-{marker}"
    uid = db.scalar(
        "INSERT INTO users (name, email, role, department, password_hash, active, theme) "
        "VALUES ('Sec02 Tester', $1, 'EMPLOYEE', 'IT', $2, FALSE, 'light') RETURNING id",
        email, hash_password(password))
    try:
        r = client.post(LOGIN_URL, json={"email": email, "password": password})
        assert (r.status_code, r.json()) == (403, {"error": "account disabled — contact your administrator"})
        r = client.post(LOGIN_URL, json={"email": email, "password": f"wrong-pw-{marker}"})
        assert (r.status_code, r.json()) == (401, {"error": "invalid email or password"})
        statuses = [
            client.post(LOGIN_URL, json={"email": email, "password": password}).status_code
            for _ in range(4)
        ]
        assert statuses == [403, 403, 403, 429], statuses
    finally:
        db.execute("DELETE FROM users WHERE id = $1", uid)


# ---- slice 233-344: theme ----


def test_allowlist_covers_all_seventeen_modes():
    from itms.routes.auth import is_valid_theme

    for t in ["light", "dark", "ledgerly", "ledgerly-light", "system", "paper", "console",
              "bold", "shell", "terminal", "clarity", "clarity-dark", "calm-light",
              "ops-console", "neu-light", "opus-light", "opus-dark"]:
        assert is_valid_theme(t), f"missing {t}"
    assert not is_valid_theme("paper ")
    assert not is_valid_theme("DARK")
    assert not is_valid_theme("")


def test_default_theme_migration_is_opus_light():
    from pathlib import Path

    from itms.routes.auth import is_valid_theme

    sql = (Path(__file__).resolve().parents[2] / "backend" / "migrations"
           / "0037_theme_default_opus.sql").read_text()
    assert "ALTER TABLE users ALTER COLUMN theme SET DEFAULT 'opus-light'" in sql
    assert "'calm-light'" not in sql
    assert is_valid_theme("opus-light")


def test_set_theme_normalizes_and_persists(client, db, as_):
    uid = "00000000-0000-0000-0000-0000000000a3"
    before = db.scalar("SELECT theme FROM users WHERE id = $1", uuid.UUID(uid))
    try:
        r = client.put("/api/v1/auth/theme", headers=as_("emp"), json={"theme": "  DARK "})
        assert (r.status_code, r.json()) == (200, {"ok": True, "theme": "dark"})
        assert db.scalar("SELECT theme FROM users WHERE id = $1", uuid.UUID(uid)) == "dark"
    finally:
        db.execute("UPDATE users SET theme = $1 WHERE id = $2", before, uuid.UUID(uid))


def test_set_theme_invalid_is_422_and_unauth_is_401(client, as_):
    r = client.put("/api/v1/auth/theme", headers=as_("emp"), json={"theme": "neon"})
    assert r.status_code == 422
    assert r.json()["error"].startswith("theme must be one of: light, dark,")
    assert r.json()["error"].endswith("opus-light, opus-dark")
    r = client.put("/api/v1/auth/theme", json={"theme": "dark"})
    assert (r.status_code, r.json()) == (401, {"error": "authentication required"})
