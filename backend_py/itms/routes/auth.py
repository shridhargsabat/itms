"""Port of backend/src/routes/auth.rs.

Two mounts (routes/mod.rs: public login/demo, guards in auth_ctx for the
protected logout/me/theme routes). Cookie/token/IP/CSRF primitives live in
itms/auth_ctx.py (foundation F6); they are re-exported here so this module
exposes the same surface as the Rust module.
"""
import uuid

from fastapi import APIRouter, Request
from pydantic import BaseModel

from itms import role_tiers
from itms.app import Mount
from itms.auth_ctx import (
    ME,
    SESSION_COOKIE,
    Principal,
    client_ip,
    client_ip_from,
    cookie_value,
    issue_session,
    session_clear_cookie,
    session_set_cookie,
    session_token,
)
from itms.db import DB, Db
from itms.errors import AppError
from itms.security import hash_token, verify_password
from itms.wire import In, JsonOut, json_body, project

# auth.rs:14 — unknown emails burn an argon2 verify against this fixed hash.
DUMMY_HASH = "$argon2id$v=19$m=19456,t=2,p=1$WJTsXQIWAJyDithOWz2n3A$FV4ZObbnkcR6pwM5YvRD/GyFpbxWT92CqB7KOs97lxg"

__all__ = [
    "SESSION_COOKIE",
    "client_ip_from",
    "cookie_value",
    "protected_router",
    "public_router",
    "session_clear_cookie",
    "session_set_cookie",
    "session_token",
]

public_router = APIRouter()
protected_router = APIRouter()
MOUNTS = [
    Mount("/auth", public_router, protected=False),
    Mount("/auth", protected_router),
]


class LoginRequest(In):
    email: str
    password: str


class AuthUser(BaseModel):
    id: uuid.UUID
    email: str
    name: str
    role: str
    department: str
    theme: str


VALID_THEMES = (
    "light", "dark", "ledgerly", "ledgerly-light", "system", "paper",
    "console", "bold", "shell", "terminal", "clarity", "clarity-dark",
    "calm-light", "ops-console", "neu-light", "opus-light", "opus-dark",
)


def is_valid_theme(t: str) -> bool:
    return t in VALID_THEMES


def is_admin_role(role: str) -> bool:
    return role_tiers.is_admin(role)


def is_staff_role(role: str) -> bool:
    return role_tiers.is_staff(role)


def demo_enabled_value(v: str | None) -> bool:
    return v == "true"


class ThemeRequest(In):
    theme: str


def _with_cookie(payload, cookie: str):
    resp = JsonOut(payload)
    resp.headers["set-cookie"] = cookie
    return resp


def _session_payload(token, expires_at, row) -> dict:
    return {
        "token": token,
        "expires_at": expires_at,
        "user": {k: row[k] for k in ("id", "email", "name", "role", "department", "theme")},
    }


@public_router.post("/login")
def login(request: Request, body: LoginRequest = json_body(LoginRequest), db: Db = DB):  # noqa: B008
    attempts = request.app.state.attempts
    ip = client_ip(request)
    email = body.email.strip().lower()
    # P-1 (deliberate divergence from Rust): consult BOTH throttle buckets
    # before the DB lookup and any password verify, so a tripped bucket
    # returns 429 even when the supplied password is correct — previously
    # the counters were only consulted after a failed verify, so a correct
    # guess always succeeded and cleared them and guessing was never
    # actually throttled. These calls also record this attempt; a
    # successful login clears both buckets below, so only failed (or
    # inactive-account) attempts accumulate toward lockout. Thresholds and
    # the 15-minute window are unchanged. Accepted trade-off: the
    # per-account bucket lets an attacker who knows an email lock that
    # account out for the window (extended by continued hammering, per
    # Attempts.account) — same exposure Rust already had on failures.
    attempts.public(ip)
    attempts.account(email)
    row = db.fetch_optional(
        "SELECT id, email, name, role, department, theme, password_hash, active "
        "FROM users WHERE email = $1", email)
    if row is None:
        verify_password(body.password, DUMMY_HASH)
        raise AppError(401, "invalid email or password")
    if row["password_hash"]:
        valid = verify_password(body.password, row["password_hash"])
    else:
        verify_password(body.password, DUMMY_HASH)
        valid = False
    if not row["active"]:
        if valid:
            raise AppError(403, "account disabled — contact your administrator")
        raise AppError(401, "invalid email or password")
    if not valid:
        raise AppError(401, "invalid email or password")
    attempts.clear(ip)
    attempts.clear(f"acct:{email}")
    token, expires_at = issue_session(db, row["id"])
    return _with_cookie(_session_payload(token, expires_at, row), session_set_cookie(token))


@protected_router.post("/logout")
def logout(request: Request, db: Db = DB):
    db.execute("DELETE FROM sessions WHERE token_hash = $1", hash_token(session_token(request)))
    return _with_cookie({"ok": True}, session_clear_cookie())


@protected_router.get("/me")
def me(me: Principal = ME):
    return JsonOut(project(AuthUser, me.user))


@protected_router.put("/theme")
def set_theme(me: Principal = ME, body: ThemeRequest = json_body(ThemeRequest), db: Db = DB):  # noqa: B008
    theme = body.theme.strip().lower()
    if not is_valid_theme(theme):
        raise AppError(422, "theme must be one of: " + ", ".join(VALID_THEMES))
    db.execute("UPDATE users SET theme = $1 WHERE id = $2", theme, me.id)
    return JsonOut({"ok": True, "theme": theme})


@public_router.post("/demo")
def demo_login(request: Request, db: Db = DB):
    request.app.state.attempts.public(f"demo:{client_ip(request)}")
    settings = request.app.state.settings
    if not settings.demo_login_enabled:
        raise AppError(404, "demo login disabled")
    row = db.fetch_optional(
        "SELECT id, email, name, role, department, theme, active FROM users WHERE email = $1",
        settings.demo_login_email.lower())
    if row is None or not row["active"]:
        raise AppError(404, "demo login disabled")
    token, expires_at = issue_session(db, row["id"])
    return _with_cookie(_session_payload(token, expires_at, row), session_set_cookie(token))
