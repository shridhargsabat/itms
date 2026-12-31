"""Port of backend/src/routes/roles.rs."""
import hashlib
import uuid

import psycopg
from fastapi import APIRouter
from pydantic import BaseModel

from itms import role_tiers
from itms.app import Mount
from itms.auth_ctx import ADMIN, ME, Principal
from itms.db import DB, Db
from itms.errors import AppError
from itms.util import audit
from itms.wire import I64, In, JsonOut, json_body, project

ROLE_SELECT = (
    "SELECT r.code, r.name, r.description, r.tier, r.is_system, r.active, "
    "(SELECT count(*)::bigint FROM users u WHERE u.role = r.code) AS user_count "
    "FROM roles r"
)


class RoleRow(BaseModel):
    code: str
    name: str
    description: str
    tier: str
    is_system: bool
    active: bool
    user_count: I64


class CreateRole(In):
    code: str
    name: str
    description: str | None = None
    tier: str


router = APIRouter()
MOUNTS = [Mount("/roles", router)]


def normalize_role_code(raw: str) -> str | None:
    """Trimmed, must already be uppercase UPPER_SNAKE, 2-30 chars (bytes, as in
    Rust `str::len`), start with an ASCII letter."""
    code = raw.strip()
    if len(code.encode()) < 2 or len(code.encode()) > 30:
        return None
    if code != code.upper():
        return None
    if not ("A" <= code[0] <= "Z"):
        return None
    if not all(c.isascii() and (c.isupper() or c.isdigit() or c == "_") for c in code[1:]):
        return None
    return code


def valid_tier(tier: str) -> bool:
    return tier in ("admin", "staff", "requester")


def role_audit_id(code: str) -> uuid.UUID:
    """Deterministic audit target id: sha256 of the code, first 16 bytes (roles.rs:90)."""
    return uuid.UUID(bytes=hashlib.sha256(code.encode()).digest()[:16])


def _fetch_role(db: Db, code: str) -> dict | None:
    return db.fetch_optional(f"{ROLE_SELECT} WHERE r.code = $1", code)


@router.get("")
def list_roles(db: Db = DB):
    rows = db.fetch_all(
        f"{ROLE_SELECT} ORDER BY CASE r.tier WHEN 'admin' THEN 0 "
        "WHEN 'staff' THEN 1 ELSE 2 END, r.code")
    return JsonOut([project(RoleRow, r) for r in rows])


@router.post("", dependencies=[ADMIN])
def create_role(me: Principal = ME, body: CreateRole = json_body(CreateRole), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    code = normalize_role_code(body.code)
    if code is None:
        raise AppError(400, "code must be UPPER_SNAKE (2-30 chars, start with a letter)")
    name = body.name.strip()
    if not name or len(name) > 100:
        raise AppError(400, "name must be non-empty and at most 100 characters")
    description = (body.description or "").strip()
    if len(description) > 500:
        raise AppError(400, "description must be at most 500 characters")
    if not valid_tier(body.tier):
        raise AppError(400, "tier must be admin, staff or requester")
    try:
        db.execute(
            "INSERT INTO roles (code, name, description, tier) VALUES ($1, $2, $3, $4)",
            code, name, description, body.tier)
    except psycopg.errors.IntegrityError as e:
        if e.diag.constraint_name:
            raise AppError(409, "role already exists") from None
        raise
    row = _fetch_role(db, code)
    if row is None:
        raise AppError(500, "role vanished after insert")
    audit(db, me.id, "ROLE_CREATE", "role", role_audit_id(code),
          {"old": {}, "new": {"code": row["code"], "name": row["name"],
                              "description": row["description"], "tier": row["tier"]}})
    role_tiers.refresh(db)
    return JsonOut(project(RoleRow, row), 201)
