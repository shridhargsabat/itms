import uuid

import pytest

from itms.errors import AppError
from itms.routes.password import validate_password
from itms.security import generate_token, hash_password, hash_token, verify_password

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


def _reset(client, token, pw):
    return client.post(RESET_URL, json={"token": token, "new_password": pw})


# ---- slice 122-262: reset-password (Rust r3_sec05 / r3_sec03 / R3-SEC-04) ----


def test_second_sequential_redeem_is_rejected(client, db):
    # Rust password.rs:333-353
    marker = _marker()
    user = _make_user(db, marker)
    uid = user["id"]
    try:
        raw = _issue_token(db, uid)
        r = _reset(client, raw, f"r3-sec05-pw-{marker}-1")
        assert (r.status_code, r.json()) == (200, {"ok": True})
        r = _reset(client, raw, f"r3-sec05-pw-{marker}-2")
        assert (r.status_code, r.json()) == (422, {"error": "reset token invalid or expired"})
    finally:
        _cleanup(db, uid)


def test_concurrent_redeem_has_exactly_one_winner(client, db):
    # Rust password.rs:356-402 — the atomic UPDATE…RETURNING claim, not a
    # SELECT-then-UPDATE (two racers must not both pass the check).
    import threading

    for round_ in range(1, 6):
        marker = _marker()
        user = _make_user(db, marker)
        uid = user["id"]
        raw = _issue_token(db, uid)
        results = {}

        def redeem(tag, pw, client=client, raw=raw, results=results):
            results[tag] = _reset(client, raw, pw)

        try:
            a = threading.Thread(target=redeem, args=("a", f"r3-sec05-pw-{marker}-a"))
            a.start()
            import time
            time.sleep(0.2)  # stagger inside the winner's argon hash, as Rust does
            b = threading.Thread(target=redeem, args=("b", f"r3-sec05-pw-{marker}-b"))
            b.start()
            a.join(30)
            b.join(30)
            wins = [r for r in results.values() if r.status_code == 200]
            assert len(wins) == 1, f"round {round_}: {[(r.status_code, r.text) for r in results.values()]}"
            for r in results.values():
                if r.status_code != 200:
                    assert (r.status_code, r.json()) == (422, {"error": "reset token invalid or expired"})
        finally:
            _cleanup(db, uid)


def test_expired_token_is_rejected_and_stays_unused(client, db):
    # Rust password.rs:405-431
    marker = _marker()
    user = _make_user(db, marker)
    uid = user["id"]
    try:
        raw = _issue_token(db, uid, expired=True)
        r = _reset(client, raw, f"r3-sec05-pw-{marker}-1")
        assert (r.status_code, r.json()) == (422, {"error": "reset token invalid or expired"})
        used = db.scalar(
            "SELECT used_at IS NOT NULL FROM password_resets WHERE token_hash = $1",
            hash_token(raw))
        assert used is False, "expired token must stay unclaimed"
    finally:
        _cleanup(db, uid)


def test_short_password_does_not_burn_token(client, db):
    # Rust password.rs:434-455: validation runs before the claim.
    marker = _marker()
    user = _make_user(db, marker)
    uid = user["id"]
    try:
        raw = _issue_token(db, uid)
        r = _reset(client, raw, "short")
        assert (r.status_code, r.json()) == (422, {"error": "password must be at least 12 characters"})
        r = _reset(client, raw, f"r3-sec05-pw-{marker}-1")
        assert (r.status_code, r.json()) == (200, {"ok": True})
    finally:
        _cleanup(db, uid)


def test_sibling_tokens_die_on_successful_reset(client, db):
    # Rust password.rs:544-581 (R3-SEC-04 #232)
    marker = _marker()
    user = _make_user(db, marker)
    uid = user["id"]
    try:
        token_a = _issue_token(db, uid)
        token_b = _issue_token(db, uid)
        r = _reset(client, token_a, f"test-pw-{marker}-1")
        assert (r.status_code, r.json()) == (200, {"ok": True})
        assert _live_tokens(db, uid) == 0
        r = _reset(client, token_b, f"test-pw-{marker}-2")
        assert (r.status_code, r.json()) == (422, {"error": "reset token invalid or expired"})
    finally:
        _cleanup(db, uid)


def test_forgot_password_supersedes_prior_tokens(client, db):
    # Rust password.rs:586-628 (R3-SEC-04 #232)
    marker = _marker()
    user = _make_user(db, marker)
    uid = user["id"]
    try:
        old_raw = _issue_token(db, uid)
        assert _live_tokens(db, uid) == 1
        r = client.post(FORGOT_URL, json={"email": user["email"]})
        assert (r.status_code, r.json()) == (200, {"ok": True})
        assert _live_tokens(db, uid) == 1, "exactly one live token (the fresh one)"
        r = _reset(client, old_raw, f"test-pw-{marker}-3")
        assert (r.status_code, r.json()) == (422, {"error": "reset token invalid or expired"})
    finally:
        _cleanup(db, uid)


def test_reset_for_inactive_account_is_rejected_and_password_unchanged(client, db):
    # Rust password.rs:732-800 (R3-SEC-03 #231)
    marker = _marker()
    user = _make_user(db, marker, active=False, password_hash="old-hash")
    uid = user["id"]
    try:
        raw = _issue_token(db, uid)
        r = _reset(client, raw, f"sec03-new-pw-{marker}")
        assert (r.status_code, r.json()) == (422, {"error": "reset token invalid or expired"})
        assert db.scalar("SELECT password_hash FROM users WHERE id = $1", uid) == "old-hash"
        used = db.scalar(
            "SELECT used_at IS NOT NULL FROM password_resets WHERE token_hash = $1",
            hash_token(raw))
        assert used is True, "claimed token stays burned even for an inactive account"
    finally:
        _cleanup(db, uid)


def test_successful_reset_revokes_all_sessions_and_audits(client, db):
    # Rust password.rs:185-198 (wave-1a + audit PASSWORD_RESET_COMPLETED)
    marker = _marker()
    user = _make_user(db, marker, password_hash=hash_password("old-password-123"))
    uid = user["id"]
    try:
        db.execute(
            "INSERT INTO sessions (user_id, token_hash, expires_at) "
            "VALUES ($1, $2, NOW() + INTERVAL '1 hour')", uid, hash_token(generate_token()))
        raw = _issue_token(db, uid)
        new_pw = f"reset-new-pw-{marker}"
        r = _reset(client, f"  {raw}  ", new_pw)  # token is trimmed before hashing
        assert (r.status_code, r.json()) == (200, {"ok": True})
        assert db.scalar("SELECT COUNT(*) FROM sessions WHERE user_id = $1", uid) == 0
        assert verify_password(new_pw, db.scalar("SELECT password_hash FROM users WHERE id = $1", uid))
        row = db.fetch_one(
            "SELECT diff FROM audit_logs WHERE target_id = $1 AND action = 'PASSWORD_RESET_COMPLETED'", uid)
        assert row["diff"] == {"via": "reset-token"}
    finally:
        _cleanup(db, uid)


def test_reset_unknown_token_is_422(client):
    r = _reset(client, "0" * 64, "some-new-password-1")
    assert (r.status_code, r.json()) == (422, {"error": "reset token invalid or expired"})


# ---- slice 122-262: change-password (Rust R3-SEC-07 #291) ----


def test_cookie_session_survives_change_password_other_sessions_revoked(client, db):
    # Rust password.rs:635-701
    marker = _marker()
    old_pw = f"r3-sec07-old-{marker}"
    user = _make_user(db, marker, password_hash=hash_password(old_pw))
    uid = user["id"]
    current_raw, other_raw = generate_token(), generate_token()
    for raw in (current_raw, other_raw):
        db.execute(
            "INSERT INTO sessions (user_id, token_hash, expires_at) "
            "VALUES ($1, $2, NOW() + INTERVAL '1 hour')", uid, hash_token(raw))
    try:
        new_pw = f"r3-sec07-new-{marker}"
        r = client.post(
            CHANGE_URL,
            headers={"cookie": f"itms_session={current_raw}", "origin": "http://testserver"},
            json={"current_password": old_pw, "new_password": new_pw})
        assert (r.status_code, r.json()) == (200, {"ok": True}), r.text
        live = [row["token_hash"] for row in db.fetch_all(
            "SELECT token_hash FROM sessions WHERE user_id = $1 ORDER BY token_hash", uid)]
        assert live == [hash_token(current_raw)]
        assert verify_password(new_pw, db.scalar("SELECT password_hash FROM users WHERE id = $1", uid))
        row = db.fetch_one(
            "SELECT diff FROM audit_logs WHERE target_id = $1 AND action = 'PASSWORD_CHANGED'", uid)
        assert row["diff"] == {"via": "self-service"}
    finally:
        _cleanup(db, uid)


def test_change_password_wrong_current_short_new_and_unauth(client, db, as_):
    # Rust password.rs:210-224 gate order: 401 unauth, 422 short new, 422 wrong current.
    marker = _marker()
    old_pw = f"chg-old-pw-{marker}"
    user = _make_user(db, marker, password_hash=hash_password(old_pw))
    uid = user["id"]
    raw = generate_token()
    db.execute(
        "INSERT INTO sessions (user_id, token_hash, expires_at) "
        "VALUES ($1, $2, NOW() + INTERVAL '1 hour')", uid, hash_token(raw))
    auth = {"authorization": f"Bearer {raw}"}
    try:
        r = client.post(CHANGE_URL, json={"current_password": old_pw, "new_password": "brand-new-pw-1"})
        assert (r.status_code, r.json()) == (401, {"error": "authentication required"})
        r = client.post(CHANGE_URL, headers=auth,
                        json={"current_password": old_pw, "new_password": "short"})
        assert (r.status_code, r.json()) == (422, {"error": "password must be at least 12 characters"})
        r = client.post(CHANGE_URL, headers=auth,
                        json={"current_password": "not-the-password", "new_password": "brand-new-pw-1"})
        assert (r.status_code, r.json()) == (422, {"error": "current password is incorrect"})
        # bearer session is the current one: it survives a successful change
        r = client.post(CHANGE_URL, headers=auth,
                        json={"current_password": old_pw, "new_password": "brand-new-pw-1"})
        assert (r.status_code, r.json()) == (200, {"ok": True})
        assert db.scalar("SELECT COUNT(*) FROM sessions WHERE user_id = $1", uid) == 1
    finally:
        _cleanup(db, uid)
