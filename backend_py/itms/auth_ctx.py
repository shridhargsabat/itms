import ipaddress
import uuid
from dataclasses import dataclass

from fastapi import Depends, Request

from itms import role_tiers
from itms.db import DB, Db
from itms.errors import AppError
from itms.security import generate_token, hash_token

SESSION_COOKIE = "itms_session"
_ATTRS = "Path=/; HttpOnly; SameSite=Lax; Secure"
_PORTS = {"http": ":80", "https": ":443"}


def session_set_cookie(token: str) -> str:
    return f"{SESSION_COOKIE}={token}; {_ATTRS}; Max-Age=604800"


def session_clear_cookie() -> str:
    return f"{SESSION_COOKIE}=; {_ATTRS}; Max-Age=0"


def cookie_value(request: Request, name: str) -> str | None:
    for header in request.headers.getlist("cookie"):
        for part in header.split(";"):
            part = part.strip()
            if part.startswith(name + "="):
                v = part[len(name) + 1:].split(",")[0].strip()
                if v:
                    return v
    return None


def bearer_token(request: Request) -> str | None:
    v = request.headers.get("authorization", "")
    return (v[7:] or None) if v.startswith("Bearer ") else None


def session_token(request: Request) -> str:
    token = bearer_token(request) or cookie_value(request, SESSION_COOKIE)
    if token is None:
        raise AppError(401, "authentication required")
    return token


def auth_source(request: Request) -> str | None:
    if bearer_token(request):
        return "bearer"
    if cookie_value(request, SESSION_COOKIE):
        return "cookie"
    return None


def issue_session(db: Db, user_id: uuid.UUID):
    token = generate_token()
    expires_at = db.scalar(
        "INSERT INTO sessions (user_id, token_hash, expires_at) "
        "VALUES ($1, $2, NOW() + $3::interval) RETURNING expires_at",
        user_id, hash_token(token), "7 days")
    return token, expires_at


@dataclass(frozen=True)
class Principal:
    id: uuid.UUID
    role: str
    source: str  # "bearer" | "cookie"
    user: dict


def require_auth(request: Request, db: Db = DB) -> Principal:
    row = db.fetch_optional(
        "SELECT u.id, u.email, u.name, u.role, u.department, u.theme FROM sessions s "
        "JOIN users u ON u.id = s.user_id "
        "WHERE s.token_hash = $1 AND s.expires_at > NOW() AND u.active = TRUE",
        hash_token(session_token(request)))
    if row is None:
        raise AppError(401, "session expired or invalid")
    return Principal(row["id"], row["role"], auth_source(request) or "cookie", row)


ME = Depends(require_auth)


def origin_authority(value: str) -> str | None:
    v = value.strip()
    if not v or v == "null" or "://" not in v:
        return None
    scheme, rest = v.split("://", 1)
    a = rest.split("/", 1)[0].rsplit("@", 1)[-1].strip().lower()
    return a.removesuffix(_PORTS.get(scheme.lower(), "")) if a else None


def csrf_ok(method, source, origin, referer, host, fwd_host=None) -> bool:
    if method in ("GET", "HEAD", "OPTIONS") or source != "cookie":
        return True
    value = origin if origin is not None else referer
    if value is None:
        return False  # fail closed
    expected = next((h for h in ((x or "").split(",")[0].strip().lower() for x in (host, fwd_host)) if h), None)
    actual = origin_authority(value)
    if actual is None or expected is None:
        return False
    return actual == expected.removesuffix(_PORTS.get(value.split("://", 1)[0].strip().lower(), ""))


def csrf_guard(request: Request, me: Principal = ME) -> None:
    h = request.headers
    if not csrf_ok(request.method, me.source, h.get("origin"), h.get("referer"),
                   h.get("host"), h.get("x-forwarded-host")):
        raise AppError(403, "cross-origin request blocked")


def _require_admin(me: Principal = ME) -> None:
    if not role_tiers.is_admin(me.role):
        raise AppError(403, "admin role required")


def _require_staff(me: Principal = ME) -> None:
    if not role_tiers.is_staff(me.role):
        raise AppError(403, "staff role required")


ADMIN, STAFF = Depends(_require_admin), Depends(_require_staff)


def _ip(s: str):
    try:
        return ipaddress.ip_address(s)
    except ValueError:
        return None


def _trusted(ip, raw: str) -> bool:
    if ip.version != 4:
        return False
    for entry in (e.strip() for e in raw.split(",")):
        if "/" in entry:
            net, _, prefix = entry.partition("/")
            net, prefix = _ip(net.strip()), prefix.strip()
            if net is None or net.version != 4 or not prefix.isdecimal() or int(prefix) > 32:
                continue  # malformed entries never match
            if ip in ipaddress.ip_network(f"{net}/{prefix}", strict=False):
                return True
        elif entry and _ip(entry) == ip:
            return True
    return False


def client_ip_from(peer: str | None, xff: str | None, trusted: str) -> str:
    if peer is None:
        return "unknown" if xff is None else xff.split(",")[0].strip()
    p = _ip(peer)
    if p is None:
        return peer
    chain = [i for i in (_ip(x.strip()) for x in (xff or "").split(",")) if i is not None] + [p]
    return str(next((i for i in reversed(chain) if not _trusted(i, trusted)), p))


def client_ip(request: Request) -> str:
    peer = request.client.host if request.client else None
    return client_ip_from(peer, request.headers.get("x-forwarded-for"), request.app.state.settings.trusted_proxies)
