import uuid
from pathlib import Path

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
MIGRATIONS = Path(__file__).resolve().parents[1] / "migrations"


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


def _make_login_user(db, marker):
    email = f"p1-{marker}@example.com"
    password = f"p1-correct-pw-{marker}"
    uid = db.scalar(
        "INSERT INTO users (name, email, role, department, password_hash, active, theme) "
        "VALUES ('P1 Tester', $1, 'EMPLOYEE', 'IT', $2, TRUE, 'light') RETURNING id",
        email, hash_password(password))
    return uid, email, password


def _delete_login_user(db, uid):
    db.execute("DELETE FROM sessions WHERE user_id = $1", uid)
    db.execute("DELETE FROM users WHERE id = $1", uid)


def test_login_correct_password_is_blocked_once_account_bucket_trips(client, db):
    # P-1: the account bucket is consulted BEFORE password verification, so
    # after 5 failures even the CORRECT password gets 429 (previously it
    # succeeded and cleared the counters, so guessing was never throttled).
    marker = uuid.uuid4().hex
    uid, email, password = _make_login_user(db, marker)
    try:
        for _ in range(5):
            r = client.post(LOGIN_URL, json={"email": email, "password": f"wrong-pw-{marker}"})
            assert (r.status_code, r.json()) == (401, {"error": "invalid email or password"})
        r = client.post(LOGIN_URL, json={"email": email, "password": password})
        assert (r.status_code, r.json()) == (
            429, {"error": "too many login attempts for this account — try again in 15 minutes"})
    finally:
        _delete_login_user(db, uid)


def test_login_success_clears_buckets_so_only_failures_accumulate(client, db):
    # 4 failures, a success, then 4 more failures and another success must
    # both pass: successes clear the buckets instead of counting toward them.
    marker = uuid.uuid4().hex
    uid, email, password = _make_login_user(db, marker)
    try:
        for _round in range(2):
            for _ in range(4):
                r = client.post(LOGIN_URL, json={"email": email, "password": f"wrong-pw-{marker}"})
                assert r.status_code == 401, r.text
            r = client.post(LOGIN_URL, json={"email": email, "password": password})
            assert r.status_code == 200, r.text
            db.execute("DELETE FROM sessions WHERE token_hash = $1", hash_token(r.json()["token"]))
    finally:
        _delete_login_user(db, uid)


def test_login_correct_password_is_blocked_once_ip_bucket_trips(client):
    # P-1 per-IP bucket: 10 failures from one IP (distinct unknown accounts,
    # so no single account bucket trips) block the 11th attempt — here a
    # login with the seeded admin's CORRECT password — with the IP message.
    for i in range(10):
        r = client.post(LOGIN_URL, json={"email": f"ghost-{i}@parity.example",
                                          "password": "whatever-12345"})
        assert (r.status_code, r.json()) == (401, {"error": "invalid email or password"})
    r = client.post(LOGIN_URL, json={"email": "admin@parity.example", "password": SEED_PW})
    assert (r.status_code, r.json()) == (
        429, {"error": "too many login attempts — try again in 15 minutes"})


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
    from itms.routes.auth import is_valid_theme

    sql = (MIGRATIONS / "0037_theme_default_opus.sql").read_text()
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


# ---- slice 346-488: CSRF + staff/admin gates ----


def test_auth_source_classifies_bearer_first_then_cookie():
    from itms.auth_ctx import auth_source

    both = _request([("authorization", "Bearer x"), ("cookie", "itms_session=y")])
    assert auth_source(both) == "bearer"
    assert auth_source(_request([("cookie", "itms_session=y")])) == "cookie"
    malformed = _request([("authorization", "Basic xyz"), ("cookie", "itms_session=y")])
    assert auth_source(malformed) == "cookie"
    assert auth_source(_request()) is None


def test_cookie_mutation_with_matching_origin_passes():
    from itms.auth_ctx import csrf_ok

    assert csrf_ok("POST", "cookie", "https://itms.example.com", None, "itms.example.com")
    assert csrf_ok("PUT", "cookie", "https://ITMS.example.com:443", None, "itms.example.com")
    assert csrf_ok("PATCH", "cookie", "http://localhost:5173", None, "localhost:5173")
    assert csrf_ok("DELETE", "cookie", None, "https://itms.example.com/tickets?page=2", "itms.example.com")


def test_cookie_mutation_with_foreign_or_missing_origin_is_403():
    from itms.auth_ctx import csrf_ok

    for origin, referer in [
        ("https://evil.example.com", None),
        ("null", None),
        ("https://itms.example.com.evil.com", None),
        ("https://itms.example.com:8443", None),
        (None, "https://evil.example.com/attack"),
        (None, None),
    ]:
        assert not csrf_ok("POST", "cookie", origin, referer, "itms.example.com"), (origin, referer)


def test_bearer_and_safe_methods_are_never_blocked():
    from itms.auth_ctx import csrf_ok

    assert csrf_ok("POST", "bearer", "https://evil.example.com", None, "itms.example.com")
    assert csrf_ok("POST", "bearer", None, None, "itms.example.com")
    assert csrf_ok("DELETE", "bearer", None, None, "itms.example.com")
    assert csrf_ok("GET", "cookie", "https://evil.example.com", None, "itms.example.com")
    assert csrf_ok("HEAD", "cookie", None, None, "itms.example.com")
    assert csrf_ok("OPTIONS", "cookie", "https://evil.example.com", None, "itms.example.com")
    assert csrf_ok("POST", None, None, None, "itms.example.com")


def test_staff_gate_allows_admin_and_agent_only():
    from itms.routes.auth import is_staff_role

    assert is_staff_role("ADMIN")
    assert is_staff_role("AGENT")
    assert not is_staff_role("EMPLOYEE")
    assert not is_staff_role("")
    assert not is_staff_role("admin")
    assert not is_staff_role("SUPERADMIN")


def test_staff_gate_honours_cached_custom_role_tier():
    from itms import role_tiers
    from itms.routes.auth import is_staff_role

    try:
        role_tiers._cache["OPSGATE"] = "staff"
        assert is_staff_role("OPSGATE")
        role_tiers._cache["OPSGATE"] = "requester"
        assert not is_staff_role("OPSGATE")
    finally:
        role_tiers._cache.pop("OPSGATE", None)
    assert not is_staff_role("OPSGATE")


def test_converted_gates_honour_cached_custom_role_tiers():
    from itms import role_tiers
    from itms.routes.auth import is_admin_role, is_staff_role

    assert is_admin_role("ADMIN")
    assert not is_admin_role("AGENT")
    assert not is_admin_role("EMPLOYEE")
    assert not is_admin_role("")
    try:
        role_tiers._cache["OPSGATE2"] = "admin"
        assert is_admin_role("OPSGATE2") and is_staff_role("OPSGATE2")
        role_tiers._cache["OPSGATE2"] = "staff"
        assert is_staff_role("OPSGATE2") and not is_admin_role("OPSGATE2")
    finally:
        role_tiers._cache.pop("OPSGATE2", None)
    assert not is_admin_role("OPSGATE2")


def test_cookie_mutations_require_same_authority_origin_bearer_does_not(client, db):
    uniq = uuid.uuid4().hex
    uid = db.scalar(
        "INSERT INTO users (name, email, role, department, password_hash, active, theme) "
        "VALUES ($1, $2, 'EMPLOYEE', 'IT', $3, TRUE, 'light') RETURNING id",
        f"csrf tester {uniq}", f"csrf-{uniq}@itms.local", f"test-hash-{uniq}")
    token = f"csrf-{uniq}-{uuid.uuid4().hex}"
    db.execute(
        "INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, NOW() + INTERVAL '1 hour')",
        uid, hash_token(token))
    cookie = {"cookie": f"itms_session={token}"}
    try:
        def theme():
            return db.scalar("SELECT theme FROM users WHERE id = $1", uid)

        r = client.put("/api/v1/auth/theme", headers={**cookie, "origin": "https://evil.example.com"},
                       json={"theme": "dark"})
        assert (r.status_code, r.json()) == (403, {"error": "cross-origin request blocked"})
        assert theme() == "light"
        r = client.put("/api/v1/auth/theme", headers=cookie, json={"theme": "dark"})
        assert r.status_code == 403 and theme() == "light"
        r = client.put("/api/v1/auth/theme", headers={**cookie, "origin": "http://testserver"},
                       json={"theme": "dark"})
        assert r.status_code == 200 and theme() == "dark"
        r = client.put("/api/v1/auth/theme",
                       headers={"authorization": f"Bearer {token}", "origin": "https://evil.example.com"},
                       json={"theme": "paper"})
        assert r.status_code == 200 and theme() == "paper"
        r = client.get("/api/v1/auth/me", headers={**cookie, "origin": "https://evil.example.com"})
        assert r.status_code == 200
    finally:
        db.execute("DELETE FROM sessions WHERE user_id = $1", uid)
        db.execute("DELETE FROM users WHERE id = $1", uid)


# ---- slice 490-633: client IP walk + IP rate bucket ----


def test_client_ip_prefers_peer_over_spoofable_xff():
    from itms.routes.auth import client_ip_from

    assert client_ip_from("198.51.100.7", "9.9.9.9", "") == "198.51.100.7"


def test_client_ip_falls_back_to_xff_without_peer():
    from itms.routes.auth import client_ip_from

    assert client_ip_from(None, "203.0.113.9, 10.0.0.1", "") == "203.0.113.9"
    assert client_ip_from(None, None, "") == "unknown"


def test_ip_bucket_trips_on_11th_failure():
    from itms.limits import Attempts

    a = Attempts()
    for _ in range(10):
        a.public("203.0.113.9")
    with pytest.raises(AppError) as exc:
        a.public("203.0.113.9")
    assert exc.value.status == 429
    a.clear("203.0.113.9")
    a.public("203.0.113.9")


def test_trusted_peer_xff_yields_xff_ip():
    from itms.routes.auth import client_ip_from

    assert client_ip_from("10.0.0.1", "203.0.113.9", "10.0.0.1") == "203.0.113.9"
    assert client_ip_from("10.0.0.1", "203.0.113.9, 10.0.0.1", "10.0.0.2, 10.0.0.1") == "203.0.113.9"
    assert client_ip_from("10.0.0.1", "203.0.113.9, 10.0.0.1", "10.0.0.0/8") == "203.0.113.9"


def test_untrusted_peer_spoofed_xff_yields_peer():
    from itms.routes.auth import client_ip_from

    assert client_ip_from("198.51.100.7", "9.9.9.9", "10.0.0.1") == "198.51.100.7"
    assert client_ip_from("198.51.100.7", "9.9.9.9", "10.0.0.0/8") == "198.51.100.7"


def test_invalid_xff_yields_peer_even_when_trusted():
    from itms.routes.auth import client_ip_from

    for bad in ["not-an-ip", "999.999.999.999", "", "   ", "203.0.113.9x"]:
        assert client_ip_from("10.0.0.1", bad, "10.0.0.1") == "10.0.0.1", bad
    assert client_ip_from("10.0.0.1", None, "10.0.0.1") == "10.0.0.1"


def test_empty_trust_set_yields_peer():
    from itms.routes.auth import client_ip_from

    for trust in ["", "   ", " , , "]:
        assert client_ip_from("172.18.0.2", "203.0.113.9", trust) == "172.18.0.2", trust
    assert client_ip_from("172.18.0.2", "203.0.113.9", "bogus, 10.0.0.0/99, 1.2.3.4/abc") == "172.18.0.2"


def test_cidr_boundary_matches_inside_only():
    import ipaddress

    from itms.routes.auth import client_ip_from

    net16 = ipaddress.ip_network("172.20.0.0/16")
    assert ipaddress.ip_address("172.20.0.5") in net16
    assert ipaddress.ip_address("172.20.255.255") in net16
    assert ipaddress.ip_address("172.21.0.5") not in net16
    assert ipaddress.ip_address("10.1.2.3") in ipaddress.ip_network("10.1.2.3/32")
    assert ipaddress.ip_address("10.1.2.4") not in ipaddress.ip_network("10.1.2.3/32")
    assert ipaddress.ip_address("192.0.2.1") in ipaddress.ip_network("0.0.0.0/0")
    assert client_ip_from("172.20.0.5", "203.0.113.9", "172.20.0.0/16") == "203.0.113.9"
    assert client_ip_from("172.21.0.5", "203.0.113.9", "172.20.0.0/16") == "172.21.0.5"


def test_two_proxy_chain_with_spoof_yields_real():
    from itms.routes.auth import client_ip_from

    trust = "10.0.0.1, 172.18.0.2"
    assert client_ip_from("10.0.0.1", "198.51.100.99, 203.0.113.9, 172.18.0.2", trust) == "203.0.113.9"
    assert client_ip_from("10.0.0.1", "198.51.100.99, 203.0.113.9, 172.18.0.2",
                          "10.0.0.0/8, 172.18.0.0/16") == "203.0.113.9"
    assert client_ip_from("10.0.0.1", "garbage, 198.51.100.99, 203.0.113.9, 172.18.0.2, , ", trust) == "203.0.113.9"


def test_two_proxy_chain_without_spoof_yields_real():
    from itms.routes.auth import client_ip_from

    assert client_ip_from("10.0.0.1", "203.0.113.9, 172.18.0.2", "10.0.0.1, 172.18.0.2") == "203.0.113.9"


def test_all_trusted_chain_yields_peer():
    from itms.routes.auth import client_ip_from

    assert client_ip_from("10.0.0.1", "10.0.0.2, 172.18.0.2", "10.0.0.0/8, 172.18.0.0/16") == "10.0.0.1"
    assert client_ip_from("10.0.0.1", "10.0.0.2, 172.18.0.2", "10.0.0.1, 10.0.0.2, 172.18.0.2") == "10.0.0.1"


def test_untrusted_peer_ignores_xff_chain_entirely():
    from itms.routes.auth import client_ip_from

    trust = "10.0.0.1, 172.18.0.2"
    assert client_ip_from("198.51.100.7", "203.0.113.9, 172.18.0.2", trust) == "198.51.100.7"
    assert client_ip_from("198.51.100.7", "198.51.100.99, 203.0.113.9, 172.18.0.2", trust) == "198.51.100.7"


def test_empty_trust_set_ignores_two_proxy_chain():
    from itms.routes.auth import client_ip_from

    for trust in ["", "   ", " , , "]:
        assert client_ip_from("10.0.0.1", "198.51.100.99, 203.0.113.9, 172.18.0.2", trust) == "10.0.0.1", trust


def test_single_proxy_chain_still_correct():
    from itms.routes.auth import client_ip_from

    assert client_ip_from("10.0.0.1", "203.0.113.9", "10.0.0.1") == "203.0.113.9"
    assert client_ip_from("10.0.0.1", "203.0.113.9", "10.0.0.0/8") == "203.0.113.9"


# ---- slice 639-726: account throttle + demo login ----


def test_account_bucket_trips_on_6th_failure_and_backs_off():
    from itms.limits import Attempts

    a = Attempts()
    for _ in range(5):
        a.account("victim@example.com")
    with pytest.raises(AppError) as exc:
        a.account("victim@example.com")
    assert exc.value.status == 429
    assert exc.value.message == "too many login attempts for this account — try again in 15 minutes"
    len_before = len(a._hits)
    with pytest.raises(AppError):
        a.account("victim@example.com")
    assert len(a._hits["acct:victim@example.com"]) > 5
    assert len_before == 1
    a.account("other@example.com")
    a.clear("acct:victim@example.com")
    a.account("victim@example.com")


def test_demo_gate_is_default_deny_exact_true_only():
    from itms.routes.auth import demo_enabled_value

    for v in [None, "", "false", "0", "True", "TRUE", "1"]:
        assert not demo_enabled_value(v), v
    assert demo_enabled_value("true")


def test_demo_login_enabled_issues_session(client, db):
    r = client.post("/api/v1/auth/demo")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["user"]["email"] == "demo@itms.local"
    assert "itms_session=" + body["token"] in r.headers["set-cookie"]
    db.execute("DELETE FROM sessions WHERE token_hash = $1", hash_token(body["token"]))


def test_demo_login_disabled_is_404(db_url, tmp_path):
    from fastapi.testclient import TestClient

    from itms.app import create_app
    from itms.settings import Settings

    s = Settings(database_url=db_url, migrations_dir=str(MIGRATIONS), upload_dir=str(tmp_path),
                 demo_login_enabled=False)
    with TestClient(create_app(s)) as c:
        r = c.post("/api/v1/auth/demo")
        assert (r.status_code, r.json()) == (404, {"error": "demo login disabled"})
