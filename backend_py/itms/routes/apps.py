"""Port of backend/src/routes/apps.rs (slices 26-137, 166-292, 294-340, 369-503, 505-632)."""
import math
import uuid
from datetime import datetime

from fastapi import APIRouter
from pydantic import BaseModel
from starlette.responses import Response

from itms.app import Mount
from itms.auth_ctx import ADMIN, ME, STAFF, Principal
from itms.db import DB, Db, Sql
from itms.errors import AppError, not_found
from itms.models.requests import normalize_currency_code
from itms.util import audit, escape_like, page_params, push_pagination, total_header
from itms.wire import I32, BlankUuid, In, JsonOut, QInt, json_body, project, query, uuid_path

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


class CreateAppRequest(In):
    name: str
    purpose: str | None = None
    uses_ai: bool = False
    users_count: I32 | None = None
    monthly_cost: float | None = None
    currency: str | None = None
    source: str | None = None
    risk: str | None = None
    risk_note: str | None = None
    status: str | None = None
    # "" from a cleared select = None (empty_string_as_none_uuid)
    owner_id: BlankUuid = None


class UpdateAppRequest(In):
    name: str | None = None
    purpose: str | None = None
    uses_ai: bool | None = None
    users_count: I32 | None = None
    monthly_cost: float | None = None
    # Absent/empty = unchanged (never clearable to empty).
    currency: str | None = None
    source: str | None = None
    risk: str | None = None
    risk_note: str | None = None
    status: str | None = None
    # Double-option: absent = unchanged, explicit null/"" = clear owner.
    owner_id: BlankUuid = None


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


@router.post("", dependencies=[STAFF])
def create_app(me: Principal = ME, body: CreateAppRequest = json_body(CreateAppRequest), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    name = validate_name(body.name)
    risk = validate_risk(body.risk)
    status = validate_status(body.status)
    users_count = validate_users_count(body.users_count)
    monthly_cost = validate_monthly_cost(body.monthly_cost)
    currency = validate_currency(body.currency)
    ensure_owner_exists(db, body.owner_id)
    row = db.fetch_one(
        "INSERT INTO discovered_apps "
        "(name, purpose, uses_ai, users_count, monthly_cost, currency, source, risk, risk_note, status, owner_id) "
        "VALUES ($1, $2, $3, $4, CAST($5 AS NUMERIC(12,2)), $6, $7, $8, $9, $10, $11) "
        "RETURNING id, name, purpose, uses_ai, users_count, monthly_cost::double precision AS monthly_cost, "
        "currency, source, risk, risk_note, status, owner_id, created_at, updated_at",
        name, (body.purpose or "").strip(), body.uses_ai, users_count, monthly_cost,
        currency, clean_source(body.source), risk, (body.risk_note or "").strip(),
        status, body.owner_id)
    audit(db, me.id, "APP_CREATED", "discovered_app", row["id"],
          {"name": row["name"], "status": row["status"], "risk": row["risk"]})
    return JsonOut(project(DiscoveredApp, row), 201)


@router.patch("/{id}", dependencies=[STAFF])
def update_app(me: Principal = ME, id=uuid_path("id"),  # noqa: B008 - FastAPI Depends-in-default pattern
               body: UpdateAppRequest = json_body(UpdateAppRequest), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    existing = db.fetch_optional(f"{APP_SELECT} WHERE id = $1", id)
    if existing is None:
        raise not_found("app not found")

    # Validate everything before any write (422s mirror create).
    name = validate_name(body.name) if body.name is not None else existing["name"]
    risk = validate_risk(body.risk) if body.risk is not None else existing["risk"]
    status = validate_status(body.status) if body.status is not None else existing["status"]
    users_count = (validate_users_count(body.users_count)
                   if body.users_count is not None else existing["users_count"])
    monthly_cost = (validate_monthly_cost(body.monthly_cost)
                    if body.monthly_cost is not None else existing["monthly_cost"])
    currency = validate_currency_patch(body.currency) or existing["currency"]
    if body.given("owner_id"):
        ensure_owner_exists(db, body.owner_id)
        owner_id = body.owner_id
    else:
        owner_id = existing["owner_id"]

    purpose = body.purpose.strip() if body.purpose is not None else existing["purpose"]
    uses_ai = body.uses_ai if body.uses_ai is not None else existing["uses_ai"]
    source = (body.source.strip() if body.source is not None and body.source.strip()
              else existing["source"])
    risk_note = (body.risk_note.strip() if body.risk_note is not None
                 else existing["risk_note"])

    row = db.fetch_one(
        "UPDATE discovered_apps SET name = $2, purpose = $3, uses_ai = $4, "
        "users_count = $5, monthly_cost = CAST($6 AS NUMERIC(12,2)), currency = $7, source = $8, "
        "risk = $9, risk_note = $10, status = $11, owner_id = $12, updated_at = NOW() "
        "WHERE id = $1 "
        "RETURNING id, name, purpose, uses_ai, users_count, "
        "monthly_cost::double precision AS monthly_cost, currency, "
        "source, risk, risk_note, status, owner_id, created_at, updated_at",
        id, name, purpose, uses_ai, users_count, monthly_cost, currency, source,
        risk, risk_note, status, owner_id)
    audit(db, me.id, "APP_UPDATED", "discovered_app", id,
          {"name": row["name"], "status": row["status"], "risk": row["risk"]})
    return JsonOut(project(DiscoveredApp, row))


@router.delete("/{id}", dependencies=[ADMIN])
def delete_app(me: Principal = ME, id=uuid_path("id"), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    name = db.scalar_optional("SELECT name FROM discovered_apps WHERE id = $1", id)
    if name is None:
        raise not_found("app not found")
    db.execute("DELETE FROM discovered_apps WHERE id = $1", id)
    audit(db, me.id, "APP_DELETED", "discovered_app", id, {"name": name})
    return Response(status_code=204)


def app_verdict(status: str):
    """Status -> (verdict, reason). Unknown statuses fall to the NEW branch."""
    return {
        "APPROVED": ("YES", "Approved for work."),
        "BLOCKED": ("NO", "Please stop using it."),
        "IN_REVIEW": ("NOT_YET", "IT is checking it now."),
    }.get(status, ("NOT_YET", "Nobody has checked it yet."))


def license_type_label(t: str) -> str:
    """Mirrors the frontend `licenseTypeLabel` exactly (display-only `what`)."""
    raw = t.strip()
    match raw.upper():
        case "SUBSCRIPTION":
            return "Subscription"
        case "PERPETUAL":
            return "Perpetual"
        case "OPEN_SOURCE" | "OPEN SOURCE" | "OPENSOURCE":
            return "Open source"
    is_code = (bool(raw) and "A" <= raw[0] <= "Z"
               and all("A" <= c <= "Z" or "0" <= c <= "9" or c == "_" for c in raw)
               and "_" in raw)
    if is_code:
        words = [w for w in raw.lower().split("_") if w]
        if words:
            first = words[0]
            return " ".join([first[:1].upper() + first[1:], *words[1:]])
    return raw


def fetch_app_checks(db, needle: str, limit: int):
    """Shared catalogue read (C1 portal reuses): licences verdict YES
    (expired licences excluded), discovered apps verdict by status."""
    pat = f"%{escape_like(needle)}%"
    rows = db.fetch_all(
        "SELECT name, what, status, is_license FROM ( "
        "SELECT name, license_type AS what, 'APPROVED' AS status, TRUE AS is_license "
        "FROM licenses "
        "WHERE active = TRUE AND name ILIKE $1 ESCAPE '\\' "
        "AND (expiry_date IS NULL OR expiry_date >= CURRENT_DATE) "
        "UNION ALL "
        "SELECT name, purpose AS what, status, FALSE AS is_license "
        "FROM discovered_apps "
        "WHERE name ILIKE $1 ESCAPE '\\' "
        ") matched "
        "ORDER BY name ASC, status ASC "
        "LIMIT $2",
        pat, limit)
    out = []
    for r in rows:
        verdict, reason = app_verdict(r["status"])
        out.append({
            "name": r["name"],
            "what": license_type_label(r["what"]) if r["is_license"] else r["what"],
            "verdict": verdict,
            "reason": reason,
        })
    return out


@router.get("/check")
def check_app(q: str | None = None, db: Db = DB):
    needle = (q or "").strip()
    if not needle:
        return JsonOut([])
    return JsonOut(fetch_app_checks(db, needle, 50))
