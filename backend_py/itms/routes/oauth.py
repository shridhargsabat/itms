"""Port of backend/src/routes/oauth.rs (slices 49-192, 208-293, 314-560,
571-687, 698-761). Google SSO: admin-configurable OAuth 2.0 with account
linking and JIT auto-provisioning as EMPLOYEE.

Public mounts: /auth/oauth/{status,start,callback,exchange}.
Protected mount: /admin/oauth (in-handler admin check, "admin only").
Mock-IdP test overrides: GOOGLE_OAUTH_{AUTH,TOKEN,USERINFO}_URL settings
(the Rust env names), read by Settings at startup.
"""
import logging
import secrets
from dataclasses import dataclass

import httpx
from fastapi import APIRouter
from pydantic import ValidationError
from starlette.responses import Response

from itms import role_tiers
from itms.app import Mount
from itms.auth_ctx import ME, Principal, client_ip, cookie_value, session_set_cookie
from itms.db import DB, Db, Sql
from itms.errors import AppError
from itms.security import generate_token, hash_password, hash_token
from itms.util import audit
from itms.wire import In, JsonOut, json_body, query

log = logging.getLogger("itms")

GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_USERINFO_URL = "https://www.googleapis.com/oauth2/v3/userinfo"
STATE_TTL_MINUTES = 10
OAUTH_CODE_TTL_MINUTES = 5
OAUTH_STATE_COOKIE = "itms_oauth_state"
OAUTH_STATE_COOKIE_MAX_AGE_SECS = STATE_TTL_MINUTES * 60

public_router = APIRouter()
admin_router = APIRouter()
MOUNTS = [
    Mount("/auth", public_router, protected=False),
    Mount("/admin", admin_router),
]

# ---- slice 49-192: cookies, JIT provisioning, config load ----


def oauth_state_set_cookie(nonce: str) -> str:
    return (f"{OAUTH_STATE_COOKIE}={nonce}; Path=/; HttpOnly; SameSite=Lax; Secure; "
            f"Max-Age={OAUTH_STATE_COOKIE_MAX_AGE_SECS}")


def oauth_state_clear_cookie() -> str:
    return f"{OAUTH_STATE_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=0"


SSO_DEFAULT_ROLE = "EMPLOYEE"
SSO_DEFAULT_DEPARTMENT = "IT"


def cap_255(s: str) -> str:
    return s[:255]  # Rust chars().take(255): unicode scalar count


def provision_sso_user(userinfo_name: str | None, email: str) -> tuple[str, str, str, str]:
    email = email.strip().lower()
    name = (userinfo_name.strip() if userinfo_name is not None else "") or None
    if name is not None:
        name = cap_255(name)
    else:
        local = email.split("@")[0]
        name = cap_255(email) if not local else cap_255(local)
    return name, email, SSO_DEFAULT_ROLE, SSO_DEFAULT_DEPARTMENT


class ProvisionError(Exception):
    """Rust auto_provision_sso_user Err(String) variants."""


def auto_provision_sso_user(db, userinfo_name: str | None, email: str):
    """Insert on conflict-do-nothing; race loser re-reads the winning row.
    Returns ((id, active), created) as (id, active, created)."""
    name, email, role, department = provision_sso_user(userinfo_name, email)
    try:
        password_hash = hash_password(generate_token())
    except Exception:  # noqa: BLE001 - Rust map_err to a static string
        raise ProvisionError("password hashing failed") from None
    try:
        inserted = db.fetch_optional(
            "INSERT INTO users (email, name, role, department, password_hash, active) "
            "VALUES ($1, $2, $3, $4, $5, true) ON CONFLICT (email) DO NOTHING RETURNING id, active",
            email, name, role, department, password_hash)
    except Exception:  # noqa: BLE001
        raise ProvisionError("insert failed") from None
    if inserted is not None:
        try:
            audit(db, None, "USER_CREATE", "user", inserted["id"],
                  {"old": {}, "new": {"email": email, "name": name, "role": role,
                                      "department": department, "source": "google_sso"}})
        except Exception:  # noqa: BLE001
            raise ProvisionError("audit write failed") from None
        return inserted["id"], inserted["active"], True
    try:
        existing = db.fetch_optional("SELECT id, active FROM users WHERE email = $1", email)
    except Exception:  # noqa: BLE001
        raise ProvisionError("re-check failed") from None
    if existing is None:
        raise ProvisionError("insert vanished")
    return existing["id"], existing["active"], False


def sso_failed_redirect(base: str) -> Response:
    return Response(status_code=307, headers={"location": f"{base}/login?error=sso_failed"})


def sanitized_oauth_error(err: str) -> str:
    err = err.strip()
    if (err and len(err.encode()) <= 32
            and all(c.isascii() and (c.islower() or c.isdigit() or c == "_") for c in err)):
        return err
    return "failed"


@dataclass
class OAuthConfigRow:
    enabled: bool
    client_id: str
    client_secret: str
    allowed_domains: list


def load_config(db) -> OAuthConfigRow:
    row = db.fetch_one(
        "SELECT enabled, client_id, client_secret, allowed_domains "
        "FROM oauth_config WHERE id = true")
    return OAuthConfigRow(row["enabled"], row["client_id"], row["client_secret"],
                          list(row["allowed_domains"]))


def generate_state() -> str:
    return secrets.token_hex(24)  # Rust: 24 random bytes, hex (48 chars)


def require_admin(role: str) -> None:
    if not role_tiers.is_admin(role):
        raise AppError(403, "admin only")
