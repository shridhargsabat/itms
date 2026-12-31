"""Port of backend/src/routes/apps.rs (slices 26-137, 166-292, 294-340, 369-503, 505-632)."""
import math
import uuid
from datetime import datetime

from fastapi import APIRouter
from pydantic import BaseModel

from itms.app import Mount
from itms.auth_ctx import STAFF
from itms.db import DB, Db, Sql
from itms.errors import AppError, not_found
from itms.models.requests import normalize_currency_code
from itms.util import escape_like, page_params, push_pagination, total_header
from itms.wire import JsonOut, QInt, project, query, uuid_path

router = APIRouter()
MOUNTS = [Mount("/apps", router)]

APP_SELECT = (
    "SELECT id, name, purpose, uses_ai, users_count, "
    "monthly_cost::double precision AS monthly_cost, currency, source, risk, risk_note, "
    "status, owner_id, created_at, updated_at FROM discovered_apps")


class DiscoveredApp(BaseModel):
    id: uuid.UUID
    name: str
    purpose: str
    uses_ai: bool
    users_count: int
    monthly_cost: float
    currency: str
    source: str
    risk: str
    risk_note: str
    status: str
    owner_id: uuid.UUID | None
    created_at: datetime
    updated_at: datetime


class AppListQuery(BaseModel):
    search: str | None = None
    status: str | None = None
    limit: QInt | None = None
    offset: QInt | None = None


# Slice 166-292: validation helpers (pulled forward: push_app_filters needs status)


def validate_enum(raw, field, allowed, default):
    if raw is None:
        return default
    v = raw.strip().upper()
    if v in allowed:
        return v
    raise AppError(422, f"{field} must be one of {', '.join(allowed)}")


def validate_risk(raw):
    return validate_enum(raw, "risk", ["HIGH", "MEDIUM", "LOW"], "MEDIUM")


def validate_status(raw):
    return validate_enum(raw, "status", ["NEW", "IN_REVIEW", "APPROVED", "BLOCKED"], "NEW")


def validate_name(raw: str) -> str:
    name = raw.strip()
    if not name:
        raise AppError(422, "name is required")
    return name


def validate_users_count(v):
    if v is None:
        return 0
    if v < 0:
        raise AppError(422, "users_count must be >= 0")
    return v


def validate_currency(raw):
    """Create side: absent/blank -> INR, otherwise normalized code or 422."""
    if raw is None or not raw.strip():
        return "INR"
    code = normalize_currency_code(raw)
    if code is None:
        raise AppError(422, "currency must be a 3-letter code")
    return code


def validate_currency_patch(raw):
    """Patch side: absent/blank -> None (keep existing), else normalized or 422."""
    if raw is None or not raw.strip():
        return None
    code = normalize_currency_code(raw)
    if code is None:
        raise AppError(422, "currency must be a 3-letter code")
    return code


def validate_monthly_cost(v):
    if v is None:
        return 0.0
    if not math.isfinite(v) or v < 0.0:
        raise AppError(422, "monthly_cost must be >= 0")
    return v


def ensure_owner_exists(db, owner_id) -> None:
    """Bogus owner_id is a 422, never a 500 FK violation."""
    if owner_id is not None and not db.scalar(
            "SELECT EXISTS(SELECT 1 FROM users WHERE id = $1)", owner_id):
        raise AppError(422, "owner not found")


def clean_source(raw) -> str:
    if raw is not None and raw.strip():
        return raw.strip()
    return "Manual"


def push_app_filters(qb: Sql, q: AppListQuery) -> None:
    """Shared WHERE builder; every caller-controlled value is BOUND, never interpolated."""
    qb.push(" WHERE 1 = 1")
    if q.search is not None and q.search.strip():
        pat = f"%{escape_like(q.search)}%"
        qb.push(" AND name ILIKE ").bind(pat).push(" ESCAPE '\\'")
    if q.status is not None:
        qb.push(" AND status = ").bind(validate_status(q.status))


@router.get("", dependencies=[STAFF])
def list_apps(q: AppListQuery = query(AppListQuery), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    qb = Sql(APP_SELECT)
    cqb = Sql("SELECT COUNT(*) FROM discovered_apps")
    push_app_filters(qb, q)
    push_app_filters(cqb, q)
    total = db.scalar(cqb.text, *cqb.args)
    qb.push(" ORDER BY name ASC")
    limit, offset = page_params(q.limit, q.offset)
    push_pagination(qb, 100 if limit is None else limit, offset)
    rows = db.fetch_all(qb.text, *qb.args)
    return JsonOut([project(DiscoveredApp, r) for r in rows], headers=total_header(total))


@router.get("/{id}", dependencies=[STAFF])
def get_app(id=uuid_path("id"), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    row = db.fetch_optional(f"{APP_SELECT} WHERE id = $1", id)
    if row is None:
        raise not_found("app not found")
    return JsonOut(project(DiscoveredApp, row))
