"""Port of backend/src/routes/password.rs.

Public: forgot-password / reset-password. Protected: change-password only.
"""
from fastapi import APIRouter, Request

from itms.app import Mount
from itms.auth_ctx import ME, Principal, client_ip, session_token
from itms.db import DB, Db
from itms.errors import AppError
from itms.security import (
    MIN_PASSWORD_LENGTH,
    generate_token,
    hash_password,
    hash_token,
    password_too_short,
    verify_password,
)
from itms.shared.notify import notify
from itms.util import audit
from itms.wire import In, JsonOut, json_body

public_router = APIRouter()
protected_router = APIRouter()
MOUNTS = [
    Mount("/auth", public_router, protected=False),
    Mount("/auth", protected_router),
]

RESET_TTL_MINUTES = 30


# Slice 41-120: password policy + forgot-password


def validate_password(pw: str) -> None:
    if password_too_short(pw):
        raise AppError(422, f"password must be at least {MIN_PASSWORD_LENGTH} characters")


def _hash_or_500(password: str) -> str:
    try:
        return hash_password(password)
    except Exception:  # noqa: BLE001 - Rust maps any hashing failure to this 500
        raise AppError(500, "hash failed") from None


class ForgotPasswordRequest(In):
    email: str


@public_router.post("/forgot-password")
def forgot_password(request: Request, body: ForgotPasswordRequest = json_body(ForgotPasswordRequest), db: Db = DB):  # noqa: B008
    # #86: shared per-IP bucket with login (separate key so a forgot-password
    # storm can't lock the account out of login itself)
    request.app.state.attempts.public(f"fp:{client_ip(request)}")
    email = body.email.strip().lower()
    row = db.fetch_optional("SELECT id FROM users WHERE email = $1 AND active = TRUE", email)
    if row is not None:
        uid = row["id"]
        raw = generate_token()
        token_hash = hash_token(raw)
        # R3-SEC-04 (#232): a fresh request supersedes all prior live
        # tokens — burn them first so only the newest link works.
        db.execute(
            "UPDATE password_resets SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL", uid)
        db.execute(
            "INSERT INTO password_resets (user_id, token_hash, expires_at) "
            "VALUES ($1, $2, NOW() + $3 * INTERVAL '1 minute')",
            uid, token_hash, RESET_TTL_MINUTES)
        link = f"https://itms.ai-automation-hub.tech/reset-password?token={raw}"
        text = (
            "A password reset was requested for your ITMS account.\n"
            f"Reset link (expires in {RESET_TTL_MINUTES} minutes):\n{link}\n\n"
            "If you did not request this, ignore this message."
        )
        notify(db, uid, "PASSWORD_RESET", "Password reset requested", text, "user", uid)
        audit(db, uid, "PASSWORD_RESET_REQUESTED", "user", uid, {"via": "forgot-password"})
    return JsonOut({"ok": True})


# Slice 122-262: reset-password + change-password


class ResetPasswordRequest(In):
    token: str
    new_password: str


@public_router.post("/reset-password")
def reset_password(body: ResetPasswordRequest = json_body(ResetPasswordRequest), db: Db = DB):  # noqa: B008
    # Validation BEFORE the claim: a bad password must not burn the token.
    validate_password(body.new_password)
    token_hash = hash_token(body.token.strip())

    # R3-SEC-05 (#233): claim the token atomically — a single
    # UPDATE…RETURNING statement, so concurrent redeems of one token yield
    # exactly one winner. Claimed-before-hash: a hashing failure burns the
    # token and the user requests a new link.
    row = db.fetch_optional(
        "UPDATE password_resets SET used_at = NOW() "
        "WHERE token_hash = $1 AND used_at IS NULL AND expires_at > NOW() "
        "RETURNING user_id", token_hash)
    if row is None:
        raise AppError(422, "reset token invalid or expired")
    uid = row["user_id"]

    # R3-SEC-03 (#231): a token claimed for an account deactivated since
    # issuance must not complete a reset. The claim above has already
    # burned the token; reject with the same generic message.
    if db.scalar_optional("SELECT active FROM users WHERE id = $1", uid) is not True:
        raise AppError(422, "reset token invalid or expired")

    db.execute("UPDATE users SET password_hash = $2 WHERE id = $1", uid, _hash_or_500(body.new_password))
    # R3-SEC-04 (#232): a completed reset kills ALL of the user's live
    # tokens (siblings included) — the atomic claim already burned this one.
    db.execute(
        "UPDATE password_resets SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL", uid)
    # wave-1a: a completed reset proves the old credentials leaked —
    # revoke ALL of the user's sessions.
    db.execute("DELETE FROM sessions WHERE user_id = $1", uid)
    audit(db, uid, "PASSWORD_RESET_COMPLETED", "user", uid, {"via": "reset-token"})
    return JsonOut({"ok": True})


class ChangePasswordRequest(In):
    current_password: str
    new_password: str


@protected_router.post("/change-password")
def change_password(request: Request, me: Principal = ME,  # noqa: B008
                    body: ChangePasswordRequest = json_body(ChangePasswordRequest), db: Db = DB):  # noqa: B008
    validate_password(body.new_password)
    row = db.fetch_optional("SELECT password_hash FROM users WHERE id = $1", me.id)
    if row is None:
        raise AppError(404, "user not found")
    if not verify_password(body.current_password, row["password_hash"] or ""):
        raise AppError(422, "current password is incorrect")
    db.execute("UPDATE users SET password_hash = $2 WHERE id = $1", me.id,
               _hash_or_500(body.new_password))
    # wave-1a: revoke every OTHER session (stolen-session containment), keep
    # only the current one alive. Fail secure: no token → revoke all.
    # R3-SEC-07 (#291): resolve the current token the same way require_auth
    # does — Bearer first, then cookie (session_token) — instead of
    # bearer-only (which deleted the caller's own cookie session).
    try:
        current = hash_token(session_token(request))
    except AppError:
        db.execute("DELETE FROM sessions WHERE user_id = $1", me.id)
    else:
        db.execute("DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2",
                   me.id, current)
    audit(db, me.id, "PASSWORD_CHANGED", "user", me.id, {"via": "self-service"})
    return JsonOut({"ok": True})
