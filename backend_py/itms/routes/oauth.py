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
import time
from dataclasses import dataclass

import httpx
from fastapi import APIRouter, Request
from pydantic import ValidationError
from starlette.responses import Response

from itms import role_tiers
from itms.app import Mount
from itms.auth_ctx import ME, Principal, client_ip, cookie_value, issue_session, session_set_cookie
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


# ---- slice 208-293: status / start ----


def oauth_status_payload(cfg: OAuthConfigRow, demo_enabled: bool) -> dict:
    return {
        "enabled": cfg.enabled,
        "provider": "google",
        "client_id_set": bool(cfg.client_id.strip()),
        "demo_enabled": demo_enabled,
    }


@public_router.get("/oauth/status")
def status(request: Request, db: Db = DB):
    cfg = load_config(db)
    # Settings.demo_login_enabled is the same exact-"true" predicate
    # demo_enabled_value applies to DEMO_LOGIN_ENABLED (auth.py).
    return JsonOut(oauth_status_payload(cfg, request.app.state.settings.demo_login_enabled))


def base_url(request: Request) -> str:
    scheme = request.headers.get("x-forwarded-proto")
    if scheme is None:
        scheme = "http"
    host = request.headers.get("host")
    if host is None:
        host = "localhost"
    return f"{scheme}://{host}"  # nosemgrep: python.flask.security.audit.directly-returned-format-string.directly-returned-format-string -- FastAPI helper, not a Flask route; builds the redirect Location base from Host/X-Forwarded-Proto exactly like Rust base_url


@public_router.get("/oauth/start")
def start(request: Request, db: Db = DB):
    cfg = load_config(db)
    if not cfg.enabled or not cfg.client_id.strip():
        raise AppError(409, "Google SSO is not enabled — ask an administrator to configure it in Settings")
    state_nonce = generate_state()
    db.execute("INSERT INTO oauth_states (state) VALUES ($1)", state_nonce)
    db.execute("DELETE FROM oauth_states WHERE created_at < NOW() - make_interval(mins => $1::int)",
               STATE_TTL_MINUTES)
    redirect_uri = f"{base_url(request)}/api/v1/auth/oauth/callback"
    auth_url = request.app.state.settings.google_auth_url
    url = (f"{auth_url}?client_id={urlencode(cfg.client_id)}"
           f"&redirect_uri={urlencode(redirect_uri)}&response_type=code"
           f"&scope=openid%20email%20profile&state={urlencode(state_nonce)}"
           f"&prompt=select_account")
    return Response(status_code=307, headers={
        "location": url, "set-cookie": oauth_state_set_cookie(state_nonce)})


def urlencode(s: str) -> str:
    out = []
    for b in s.encode():
        c = chr(b)
        if c.isascii() and (c.isalnum() or c in "-_.~"):
            out.append(c)
        else:
            out.append(f"%{b:02X}")
    return "".join(out)


# ---- slice 314-560: callback ----


class CallbackParams(In):
    code: str | None = None
    state: str | None = None
    error: str | None = None


class TokenResponse(In):
    access_token: str


class UserInfo(In):
    email: str | None = None
    email_verified: bool | None = None
    name: str | None = None


def _http_client(transport: httpx.BaseTransport | None = None) -> httpx.Client:
    # oauth.rs reqwest builder: 15s timeout. Card: follow_redirects=False.
    # The 15s is enforced as an OVERALL wall-clock deadline per call by
    # _request_with_deadline (below) — httpx's own timeout is per-read, so
    # a trickling IdP could otherwise run unbounded.
    return httpx.Client(timeout=15.0, follow_redirects=False, transport=transport)


#: Overall wall-clock deadline (seconds) for EACH IdP call (token exchange
#: and userinfo), matching the reqwest 15s whole-call timeout.
OAUTH_OVERALL_TIMEOUT = 15.0


def _request_with_deadline(client: httpx.Client, method: str, url: str,
                           timeout: float | None = None, **kwargs) -> httpx.Response:
    """One IdP call bounded by an overall wall-clock deadline (D5).

    Streams the body chunk by chunk and aborts with ``httpx.ReadTimeout``
    as soon as the deadline passes, so a provider trickling one chunk per
    per-read timeout cannot hold the handler thread indefinitely (the
    plain ``client.post/get`` per-read timeout would reset on every
    chunk). The returned response is detached (body already read) so
    callers keep the usual ``.is_error`` / ``.json()`` shape.
    """
    limit = OAUTH_OVERALL_TIMEOUT if timeout is None else timeout
    deadline = time.monotonic() + limit
    with client.stream(method, url, timeout=limit, **kwargs) as resp:
        req = getattr(resp, "request", None)
        if time.monotonic() > deadline:
            raise httpx.ReadTimeout("overall deadline exceeded", request=req)
        chunks = []
        for chunk in resp.iter_bytes():
            if time.monotonic() > deadline:
                raise httpx.ReadTimeout("overall deadline exceeded", request=req)
            chunks.append(chunk)
        if time.monotonic() > deadline:
            raise httpx.ReadTimeout("overall deadline exceeded", request=req)
        return httpx.Response(resp.status_code, headers=resp.headers,
                              content=b"".join(chunks), request=req)


def _redirect(location: str) -> Response:
    return Response(status_code=307, headers={
        "location": location, "set-cookie": oauth_state_clear_cookie()})


def _failed(base: str) -> Response:
    return _redirect(f"{base}/login?error=sso_failed")


@public_router.get("/oauth/callback")
def callback(request: Request, params: CallbackParams = query(CallbackParams), db: Db = DB):  # noqa: B008
    base = base_url(request)
    if params.error is not None:
        reason = sanitized_oauth_error(params.error)
        return _redirect(f"{base}/login?error=sso_{reason}")
    if params.code is None or params.state is None:
        log.warning("oauth callback rejected: missing code or state")
        return _failed(base)
    code, state_nonce = params.code, params.state
    if cookie_value(request, OAUTH_STATE_COOKIE) != state_nonce:
        log.warning("oauth callback rejected: state mismatch")
        return _failed(base)
    consumed = db.execute(
        "DELETE FROM oauth_states WHERE state = $1 AND created_at > NOW() - make_interval(mins => $2::int)",
        state_nonce, STATE_TTL_MINUTES)
    if consumed == 0:
        log.warning("oauth callback rejected: invalid or expired state")
        return _failed(base)
    cfg = load_config(db)
    if not cfg.enabled or not cfg.client_id.strip():
        log.warning("oauth callback rejected: SSO not enabled")
        return _failed(base)

    settings = request.app.state.settings
    redirect_uri = f"{base}/api/v1/auth/oauth/callback"
    try:
        client = _http_client()
    except Exception:  # noqa: BLE001 - Rust: client build failure -> failed redirect
        log.warning("oauth callback rejected: http client")
        return _failed(base)
    with client:
        try:
            resp = _request_with_deadline(client, "POST", settings.google_token_url, data={
                "code": code,
                "client_id": cfg.client_id,
                "client_secret": cfg.client_secret,
                "redirect_uri": redirect_uri,
                "grant_type": "authorization_code",
            })
        except httpx.HTTPError:
            log.warning("oauth callback rejected: token exchange failed")
            return _failed(base)
        if resp.is_error:
            log.warning("oauth callback rejected: token exchange rejected")
            return _failed(base)
        try:
            token_resp = TokenResponse.model_validate(resp.json())
        except (ValueError, ValidationError):
            log.warning("oauth callback rejected: token response parse")
            return _failed(base)
        try:
            resp = _request_with_deadline(client, "GET", settings.google_userinfo_url,
                              headers={"Authorization": f"Bearer {token_resp.access_token}"})
        except httpx.HTTPError:
            log.warning("oauth callback rejected: userinfo failed")
            return _failed(base)
        if resp.is_error:
            log.warning("oauth callback rejected: userinfo rejected")
            return _failed(base)
        try:
            info = UserInfo.model_validate(resp.json())
        except (ValueError, ValidationError):
            log.warning("oauth callback rejected: userinfo parse")
            return _failed(base)

    if info.email is None:
        log.warning("oauth callback rejected: no email from Google")
        return _failed(base)
    if info.email_verified is not True:
        log.warning("oauth callback rejected: email not verified")
        return _failed(base)
    email = info.email.strip().lower()
    if cfg.allowed_domains:
        domain = email.rsplit("@", 1)[-1]
        if not any(d.lower() == domain.lower() for d in cfg.allowed_domains):
            log.warning("oauth callback rejected: domain not allowed")
            return _failed(base)

    row = db.fetch_optional(
        "SELECT id, email, name, role, department, theme, active FROM users WHERE email = $1", email)
    if row is not None:
        uid, active = row["id"], row["active"]
    elif cfg.allowed_domains:
        try:
            uid, active, created = auto_provision_sso_user(db, info.name, email)
        except ProvisionError:
            log.warning("oauth callback rejected: auto-provision failed")
            return _failed(base)
        if created:
            log.info("sso auto-provisioned user %s", uid)
    else:
        log.warning("oauth callback rejected: no linked account")
        return _failed(base)
    if not active:
        log.warning("oauth callback rejected: account disabled")
        return _failed(base)

    new_code = generate_token()
    db.execute(
        "INSERT INTO oauth_codes (code_hash, user_id, expires_at) "
        "VALUES ($1, $2, NOW() + make_interval(mins => $3::int))",
        hash_token(new_code), uid, OAUTH_CODE_TTL_MINUTES)
    db.execute("DELETE FROM oauth_codes WHERE expires_at <= NOW()")
    return _redirect(f"{base}/oauth/callback?code={new_code}")


# ---- slice 571-687: exchange + admin config view ----


class ExchangeRequest(In):
    code: str


@public_router.post("/oauth/exchange")
def exchange(request: Request, body: ExchangeRequest = json_body(ExchangeRequest), db: Db = DB):  # noqa: B008
    request.app.state.attempts.public(f"ssox:{client_ip(request)}")
    code = body.code.strip()
    if not code:
        raise AppError(400, "invalid or expired SSO code — please try signing in again")
    row = db.fetch_optional(
        "DELETE FROM oauth_codes WHERE code_hash = $1 AND expires_at > NOW() RETURNING user_id",
        hash_token(code))
    if row is None:
        raise AppError(400, "invalid or expired SSO code — please try signing in again")
    user_id = row["user_id"]
    db.execute("DELETE FROM oauth_codes WHERE expires_at <= NOW()")
    user = db.fetch_optional(
        "SELECT id, email, name, role, department, theme, active FROM users WHERE id = $1", user_id)
    if user is None:
        raise AppError(403, "no ITMS account linked to this Google email — ask an administrator to create one")
    if not user["active"]:
        raise AppError(403, "account disabled — contact your administrator")
    token, expires_at = issue_session(db, user["id"])
    resp = JsonOut({
        "token": token,
        "expires_at": expires_at,
        "user": {k: user[k] for k in ("id", "email", "name", "role", "department", "theme")},
    })
    resp.headers["set-cookie"] = session_set_cookie(token)
    return resp


def _config_view(cfg: OAuthConfigRow) -> dict:
    return {
        "provider": "google",
        "enabled": cfg.enabled,
        "client_id": cfg.client_id,
        "has_secret": bool(cfg.client_secret.strip()),
        "allowed_domains": cfg.allowed_domains,
    }


@admin_router.get("/oauth")
def admin_get(me: Principal = ME, db: Db = DB):
    require_admin(me.role)
    return JsonOut(_config_view(load_config(db)))


# ---- slice 698-761: admin_put ----


class OAuthConfigUpdate(In):
    enabled: bool | None = None
    client_id: str | None = None
    client_secret: str | None = None
    allowed_domains: list[str] | None = None


@admin_router.put("/oauth")
def admin_put(me: Principal = ME, body: OAuthConfigUpdate = json_body(OAuthConfigUpdate), db: Db = DB):  # noqa: B008
    require_admin(me.role)
    q = Sql("UPDATE oauth_config SET ")
    binds: list = []

    def _set(col, value, cast=""):
        q.push(", " if binds else "")
        q.push(f"{col} = ").bind(value).push(cast)
        binds.append(value)

    if body.enabled is not None:
        _set("enabled", str(body.enabled).lower(), "::boolean")
    if body.client_id is not None:
        _set("client_id", body.client_id.strip())
    if body.client_secret is not None:
        t = body.client_secret.strip()
        if t:
            _set("client_secret", t)
    domains = None
    if body.allowed_domains is not None:
        domains = [d.strip().lstrip("@").lower() for d in body.allowed_domains]
        domains = [d for d in domains if d]
    if domains is not None:
        q.push(", " if binds else "")
        q.push("allowed_domains = ").bind("__DOMAINS__")
        binds.append("__DOMAINS__")
    if not binds:
        return JsonOut(_config_view(load_config(db)))
    q.push(", updated_at = NOW() WHERE id = true")
    args = [domains if b == "__DOMAINS__" else b for b in binds]
    db.execute(q.text, *args)
    return JsonOut(_config_view(load_config(db)))
