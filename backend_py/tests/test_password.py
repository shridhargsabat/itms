import uuid

import pytest

from itms.errors import AppError
from itms.routes.password import validate_password
from itms.security import generate_token, hash_token

FORGOT_URL = "/api/v1/auth/forgot-password"
RESET_URL = "/api/v1/auth/reset-password"
CHANGE_URL = "/api/v1/auth/change-password"


def _marker():
    return uuid.uuid4().hex[:12]


def _make_user(db, marker, *, active=True, password_hash="dummy"):
    return db.fetch_one(
        "INSERT INTO users (email, name, role, department, password_hash, active) "
        "VALUES ($1, 'Pw Tester', 'EMPLOYEE', 'QA', $2, $3) RETURNING id, email",
        f"pw-{marker}@itms.local", password_hash, active)


def _issue_token(db, uid, expired=False):
    raw = generate_token()
    expiry = "NOW() - INTERVAL '1 minute'" if expired else "NOW() + INTERVAL '30 minutes'"
    db.execute(
        f"INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES ($1, $2, {expiry})",
        uid, hash_token(raw))
    return raw


def _live_tokens(db, uid):
    return db.scalar(
        "SELECT COUNT(*) FROM password_resets "
        "WHERE user_id = $1 AND used_at IS NULL AND expires_at > NOW()", uid)


def _cleanup(db, uid):
    db.execute("DELETE FROM sessions WHERE user_id = $1", uid)
    db.execute("DELETE FROM notifications WHERE user_id = $1", uid)
    db.execute("DELETE FROM pending_emails WHERE ref_id = $1 AND ref_type = 'user'", uid)
    db.execute("DELETE FROM password_resets WHERE user_id = $1", uid)
    db.execute("DELETE FROM audit_logs WHERE target_id = $1", uid)
    db.execute("DELETE FROM users WHERE id = $1", uid)


# ---- slice 41-120: password policy + forgot-password ----


def test_eleven_chars_rejected_twelve_accepted():
    # Rust password.rs:463-470 (password_policy_tests)
    with pytest.raises(AppError) as exc:
        validate_password("12345678901")
    assert exc.value.status == 422
    assert exc.value.message == "password must be at least 12 characters"
    validate_password("123456789012")
    validate_password("a much longer passphrase")
    with pytest.raises(AppError):
        validate_password("")


def test_forgot_password_unknown_email_is_always_200(client, db):
    # Rust password.rs:51-119: no account enumeration.
    marker = _marker()
    r = client.post(FORGOT_URL, json={"email": f"nobody-{marker}@example.com"})
    assert (r.status_code, r.json()) == (200, {"ok": True})
    assert db.scalar(
        "SELECT COUNT(*) FROM password_resets pr JOIN users u ON u.id = pr.user_id "
        "WHERE u.email = $1", f"nobody-{marker}@example.com") == 0


def test_forgot_password_issues_token_notification_and_audit(client, db):
    # Rust password.rs:69-117: token + notify() (in-app + pending_emails) + audit.
    marker = _marker()
    user = _make_user(db, marker)
    uid = user["id"]
    try:
        r = client.post(FORGOT_URL, json={"email": f"  PW-{marker}@ITMS.LOCAL "})
        assert (r.status_code, r.json()) == (200, {"ok": True})
        assert _live_tokens(db, uid) == 1
        note = db.fetch_one(
            "SELECT kind, title, body FROM notifications WHERE user_id = $1", uid)
        assert note["kind"] == "PASSWORD_RESET"
        assert note["title"] == "Password reset requested"
        assert "Reset link (expires in 30 minutes):" in note["body"]
        assert "https://itms.ai-automation-hub.tech/reset-password?token=" in note["body"]
        # @itms.local users get no pending_emails row (notify parity).
        row = db.fetch_one(
            "SELECT action, diff FROM audit_logs WHERE target_id = $1 "
            "AND action = 'PASSWORD_RESET_REQUESTED'", uid)
        assert row["diff"] == {"via": "forgot-password"}
    finally:
        _cleanup(db, uid)


def test_forgot_password_rate_limited_per_ip(client):
    # Rust password.rs:60-61: attempts.public("fp:{ip}") — 11th call 429s.
    statuses = [client.post(FORGOT_URL, json={"email": "fp-storm@example.com"}).status_code
                for _ in range(11)]
    assert statuses == [200] * 10 + [429]
