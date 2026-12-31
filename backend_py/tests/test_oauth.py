import secrets
from contextlib import contextmanager

import pytest

from itms.routes.auth import demo_enabled_value
from itms.routes.oauth import (
    OAUTH_CODE_TTL_MINUTES,
    OAUTH_STATE_COOKIE_MAX_AGE_SECS,
    OAuthConfigRow,
    SSO_DEFAULT_ROLE,
    STATE_TTL_MINUTES,
    auto_provision_sso_user,
    generate_state,
    oauth_state_clear_cookie,
    oauth_state_set_cookie,
    oauth_status_payload,
    provision_sso_user,
    sanitized_oauth_error,
    sso_failed_redirect,
)

# ---- slice 49-192: cookies / sanitizer / JIT provisioning helpers ----


def test_state_cookie_is_httponly_lax_secure_with_ten_min_ttl():
    nonce = generate_state()
    v = oauth_state_set_cookie(nonce)
    assert v.startswith(f"itms_oauth_state={nonce};")
    for flag in ["Path=/", "HttpOnly", "SameSite=Lax", "Secure", "Max-Age=600"]:
        assert flag in v


def test_state_clear_cookie_empties_with_zero_max_age():
    v = oauth_state_clear_cookie()
    assert v.startswith("itms_oauth_state=;")
    assert "Max-Age=0" in v


def test_exchange_code_ttl_is_five_minutes():
    assert OAUTH_CODE_TTL_MINUTES == 5
    assert OAUTH_STATE_COOKIE_MAX_AGE_SECS == STATE_TTL_MINUTES * 60


def test_sso_failed_redirect_lands_on_login_with_generic_flash():
    resp = sso_failed_redirect("https://itms.ai-automation-hub.tech")
    assert resp.status_code == 307
    assert resp.headers["location"] == "https://itms.ai-automation-hub.tech/login?error=sso_failed"


def test_oauth_error_param_is_sanitized_before_reflection():
    assert sanitized_oauth_error("access_denied") == "access_denied"
    assert sanitized_oauth_error("server_error") == "server_error"
    for hostile in [
        "x&redirect=https://evil.example", "x#frag", "x\r\nSet-Cookie: ***", "x/y",
        "ACCESS_DENIED", "", "   ", "a b",
    ]:
        assert sanitized_oauth_error(hostile) == "failed", hostile
    assert sanitized_oauth_error("a" * 33) == "failed"


def test_sso_default_role_is_employee():
    assert SSO_DEFAULT_ROLE == "EMPLOYEE"


def test_provision_keeps_userinfo_name_and_lowercases_email():
    name, email, role, dept = provision_sso_user("  Priya Sharma  ", "  Priya.Sharma@SAPLIND.COM ")
    assert name == "Priya Sharma"
    assert email == "priya.sharma@saplind.com"
    assert role == "EMPLOYEE"
    assert dept == "IT"


def test_provision_falls_back_to_email_local_part():
    for missing in [None, "", "   "]:
        name, email, role, dept = provision_sso_user(missing, "New.Joiner@SAPLINd.com")
        assert name == "new.joiner", missing
        assert email == "new.joiner@saplind.com"
        assert role == "EMPLOYEE"
        assert dept == "IT"


def test_provision_role_is_fixed_regardless_of_userinfo():
    for nm, em in [
        ("Admin", "admin@saplind.com"),
        ("AGENT Smith", "agent@saplind.com"),
        (None, "root@saplind.com"),
    ]:
        assert provision_sso_user(nm, em)[2] == "EMPLOYEE"
        assert provision_sso_user(nm, em)[3] == "IT"


def test_provision_caps_name_at_255_chars():
    name = provision_sso_user("x" * 300, "a@saplind.com")[0]
    assert len(name) == 255


def test_auto_provision_creates_employee_once_and_audits(db):
    marker = secrets.token_hex(16)
    email = f"jit-{marker}@saplind.com"
    uid, active, created = auto_provision_sso_user(db, "JIT Tester", email.upper())
    assert created and active
    row = db.fetch_one(
        "SELECT email, name, role, department, password_hash FROM users WHERE id = $1", uid)
    assert row["email"] == email
    assert row["name"] == "JIT Tester"
    assert row["role"] == "EMPLOYEE"
    assert row["department"] == "IT"
    assert row["password_hash"].startswith("$argon2id$")
    audit_row = db.fetch_one(
        "SELECT actor_id, action, diff FROM audit_logs WHERE target_type = 'user' AND target_id = $1",
        uid)
    assert audit_row["actor_id"] is None
    assert audit_row["action"] == "USER_CREATE"
    assert audit_row["diff"]["new"]["source"] == "google_sso"
    assert audit_row["diff"]["new"]["role"] == "EMPLOYEE"

    uid2, active2, created2 = auto_provision_sso_user(db, "Someone Else", email)
    assert uid2 == uid
    assert active2 and not created2
    assert db.scalar("SELECT count(*) FROM audit_logs WHERE target_id = $1", uid) == 1

    inactive_email = f"jit-off-{marker}@saplind.com"
    off_id = db.scalar(
        "INSERT INTO users (email, name, role, department, password_hash, active) "
        "VALUES ($1, 'Off Board', 'EMPLOYEE', 'IT', $2, FALSE) RETURNING id",
        inactive_email, f"hash-{marker}")
    off_seen, off_active, off_created = auto_provision_sso_user(db, None, inactive_email)
    assert off_seen == off_id
    assert not off_active and not off_created

    db.execute("DELETE FROM audit_logs WHERE target_id IN ($1, $2)", uid, off_id)
    db.execute("DELETE FROM users WHERE id IN ($1, $2)", uid, off_id)


# ---- slice 208-293: status / start ----

@contextmanager
def _config(db, *, enabled, client_id, client_secret, allowed_domains):
    orig = db.fetch_one("SELECT enabled, client_id, client_secret, allowed_domains FROM oauth_config WHERE id = true")
    db.execute("UPDATE oauth_config SET enabled=$1, client_id=$2, client_secret=$3, allowed_domains=$4 WHERE id=true",
               enabled, client_id, client_secret, allowed_domains)
    try:
        yield
    finally:
        db.execute("UPDATE oauth_config SET enabled=$1, client_id=$2, client_secret=$3, allowed_domains=$4 WHERE id=true",
                   orig["enabled"], orig["client_id"], orig["client_secret"], orig["allowed_domains"])


def test_oauth_status_serializes_demo_enabled_from_gate_predicate():
    for value, expected in [(None, False), ("", False), ("false", False)]:
        assert demo_enabled_value(value) is expected
    assert demo_enabled_value("true") is True
    for demo_enabled in [False, True]:
        cfg = OAuthConfigRow(enabled=True, client_id="cid", client_secret="", allowed_domains=[])
        v = oauth_status_payload(cfg, demo_enabled)
        assert v["demo_enabled"] is demo_enabled
        assert v["enabled"] is True
        assert v["client_id_set"] is True
        assert v["provider"] == "google"


def test_status_http_reflects_config_and_demo_flag(client, db):
    with _config(db, enabled=True, client_id=" cid ", client_secret="s", allowed_domains=[]):
        r = client.get("/api/v1/auth/oauth/status")
        assert r.status_code == 200, r.text
        assert r.json() == {"enabled": True, "provider": "google", "client_id_set": True,
                            "demo_enabled": True}


def test_start_disabled_is_409(client, db):
    with _config(db, enabled=False, client_id="", client_secret="", allowed_domains=[]):
        r = client.get("/api/v1/auth/oauth/start")
        assert r.status_code == 409
        assert r.json() == {"error": "Google SSO is not enabled — ask an administrator to configure it in Settings"}


def test_start_enabled_redirects_and_sets_state_cookie(client, db):
    with _config(db, enabled=True, client_id="cid", client_secret="s", allowed_domains=[]):
        r = client.get("/api/v1/auth/oauth/start", follow_redirects=False,
                       headers={"host": "itms.example.com", "x-forwarded-proto": "https"})
        assert r.status_code == 307, r.text
        loc = r.headers["location"]
        assert loc.startswith("https://accounts.google.com/o/oauth2/v2/auth?client_id=cid&")
        assert "redirect_uri=https%3A%2F%2Fitms.example.com%2Fapi%2Fv1%2Fauth%2Foauth%2Fcallback" in loc
        assert "response_type=code&scope=openid%20email%20profile&state=" in loc
        assert loc.endswith("&prompt=select_account")
        cookie = r.headers["set-cookie"]
        state = cookie.split(";")[0].split("=", 1)[1]
        assert len(state) == 48
        assert f"itms_oauth_state={state}" in cookie and "Max-Age=600" in cookie
        assert db.scalar("SELECT EXISTS(SELECT 1 FROM oauth_states WHERE state=$1)", state) is True
        db.execute("DELETE FROM oauth_states WHERE state=$1", state)
