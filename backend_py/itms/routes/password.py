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
