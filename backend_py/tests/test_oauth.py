import secrets

import pytest

from itms.routes.oauth import (
    OAUTH_CODE_TTL_MINUTES,
    OAUTH_STATE_COOKIE_MAX_AGE_SECS,
    SSO_DEFAULT_ROLE,
    STATE_TTL_MINUTES,
    auto_provision_sso_user,
    generate_state,
    oauth_state_clear_cookie,
    oauth_state_set_cookie,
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
