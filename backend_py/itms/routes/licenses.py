"""Port of backend/src/routes/licenses.rs."""
import math
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter
from pydantic import BaseModel

from itms.app import Mount
from itms.auth_ctx import ADMIN, ME, Principal
from itms.db import DB, Db, Sql
from itms.errors import AppError, not_found
from itms.models.requests import CreateLicenseRequest
from itms.models.rows import License, LicenseAllocation
from itms.util import audit, escape_like, page_params, push_pagination, total_header
from itms.wire import JsonOut, QBool, QInt, json_body, plain_uuid_path, project, query

router = APIRouter()
MOUNTS = [Mount("/licenses", router)]

# Slice 26-138: money validation, list


def invalid_money(v: float) -> bool:
    return not math.isfinite(v) or v < 0.0


def validate_money(field: str, v: float | None) -> None:
    if v is not None and invalid_money(v):
        raise AppError(422, f"{field} must be >= 0")


LICENSE_SELECT = (
    "SELECT l.id, l.name, l.vendor, l.license_type, l.seats_total, "
    "(SELECT COUNT(*) FROM license_allocations a WHERE a.license_id = l.id AND a.revoked_at IS NULL) AS seats_used, "
    "l.cost_per_seat, l.cost_total, l.currency, l.expiry_date, l.renewal_cost, l.notes, l.active, "
    "l.created_at, l.updated_at FROM licenses l"
)


class LicenseQuery(BaseModel):
    search: str | None = None
    scope: str | None = None  # all | expired | expiring (90d)
    include_inactive: QBool | None = None
    limit: QInt | None = None
    offset: QInt | None = None


def push_license_filters(qb: Sql, q: LicenseQuery) -> None:
    """Shared WHERE builder for the data + count queries (R3-OPS-03)."""
    qb.push(" WHERE 1 = 1")
    if q.include_inactive is not True:
        qb.push(" AND l.active = TRUE")
    if q.search is not None:
        pat = f"%{escape_like(q.search)}%"
        qb.push(" AND (l.name ILIKE ").bind(pat).push(" ESCAPE '\\'")
        qb.push(" OR COALESCE(l.vendor, '') ILIKE ").bind(pat).push(" ESCAPE '\\'")
        qb.push(")")
    if q.scope == "expired":
        qb.push(" AND l.expiry_date IS NOT NULL AND l.expiry_date < CURRENT_DATE")
    elif q.scope == "expiring":
        qb.push(
            " AND l.expiry_date IS NOT NULL AND l.expiry_date >= CURRENT_DATE"
            " AND l.expiry_date <= CURRENT_DATE + 90"
        )
    elif q.scope in ("all", None):
        pass
    else:
        raise AppError(422, "scope must be all, expired or expiring")


@router.get("", dependencies=[ADMIN])
def list_licenses(params: LicenseQuery = query(LicenseQuery), db: Db = DB):  # noqa: B008
    qb = Sql(LICENSE_SELECT)
    cqb = Sql("SELECT COUNT(*) FROM licenses l")
    push_license_filters(qb, params)
    push_license_filters(cqb, params)
    total = db.scalar(cqb.text, *cqb.args)
    qb.push(" ORDER BY l.expiry_date ASC NULLS LAST, l.name")
    limit, offset = page_params(params.limit, params.offset)
    push_pagination(qb, 100 if limit is None else limit, offset)
    rows = db.fetch_all(qb.text, *qb.args)
    return JsonOut([project(License, r) for r in rows], headers=total_header(total))


# Slice 145-276: alerts, get, create


class AlertsQuery(BaseModel):
    scope: str | None = None  # all | expired | expiring


LICENSE_TYPES = ("SUBSCRIPTION", "PERPETUAL", "OPEN_SOURCE")


@router.get("/alerts", dependencies=[ADMIN])
def license_alerts(params: AlertsQuery = query(AlertsQuery), db: Db = DB):  # noqa: B008
    scope = params.scope or "all"
    if scope not in ("all", "expired", "expiring"):
        raise AppError(422, "scope must be all, expired or expiring")
    expired = [
        project(License, r)
        for r in db.fetch_all(
            f"{LICENSE_SELECT} WHERE l.active = TRUE AND l.expiry_date IS NOT NULL"
            " AND l.expiry_date < CURRENT_DATE ORDER BY l.expiry_date")
    ]
    expiring = [
        project(License, r)
        for r in db.fetch_all(
            f"{LICENSE_SELECT} WHERE l.active = TRUE AND l.expiry_date IS NOT NULL"
            " AND l.expiry_date >= CURRENT_DATE AND l.expiry_date <= CURRENT_DATE + 90"
            " ORDER BY l.expiry_date")
    ]
    today = datetime.now(timezone.utc).date()

    def bucket(days: int):
        return [lic for lic in expiring if lic["expiry_date"] is not None
                and lic["expiry_date"] <= today + timedelta(days=days)]

    return JsonOut({
        "expired": expired if scope in ("all", "expired") else [],
        "expiring_30": bucket(30) if scope in ("all", "expiring") else [],
        "expiring_60": bucket(60) if scope in ("all", "expiring") else [],
        "expiring_90": bucket(90) if scope in ("all", "expiring") else [],
    })


@router.get("/{id}", dependencies=[ADMIN])
def get_license(id=plain_uuid_path("id"), db: Db = DB):  # noqa: B008
    row = db.fetch_optional(f"{LICENSE_SELECT} WHERE l.id = $1", id)
    if row is None:
        raise not_found("license not found")
    allocations = db.fetch_all(
        "SELECT a.id, a.license_id, a.user_id, a.assigned_at, a.revoked_at,"
        " u.name AS user_name, u.email AS user_email"
        " FROM license_allocations a JOIN users u ON u.id = a.user_id"
        " WHERE a.license_id = $1 AND a.revoked_at IS NULL ORDER BY a.assigned_at", id)
    return JsonOut({
        "license": project(License, row),
        "allocations": [project(LicenseAllocation, r) for r in allocations],
    })


@router.post("", dependencies=[ADMIN])
def create_license(me: Principal = ME, body: CreateLicenseRequest = json_body(CreateLicenseRequest),  # noqa: B008
                   db: Db = DB):
    name = body.name.strip()
    if not name:
        raise AppError(422, "name is required")
    lt = body.license_type.strip().upper()
    if lt not in LICENSE_TYPES:
        raise AppError(422, "license_type must be SUBSCRIPTION, PERPETUAL or OPEN_SOURCE")
    if body.seats_total < 0:
        raise AppError(422, "seats_total must be >= 0")
    validate_money("cost_per_seat", body.cost_per_seat)
    validate_money("cost_total", body.cost_total)
    validate_money("renewal_cost", body.renewal_cost)
    currency = "INR" if not body.currency.strip() else body.currency.strip().upper()
    row = db.fetch_one(
        "INSERT INTO licenses"
        " (name, vendor, license_type, seats_total, cost_per_seat, cost_total, currency, expiry_date, renewal_cost, notes)"
        " VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)"
        " RETURNING id, name, vendor, license_type, seats_total, 0::bigint AS seats_used,"
        " cost_per_seat, cost_total, currency, expiry_date, renewal_cost, notes, active, created_at, updated_at",
        name,
        None if body.vendor is None else body.vendor.strip(),
        lt,
        body.seats_total,
        body.cost_per_seat,
        body.cost_total,
        currency,
        body.expiry_date,
        body.renewal_cost,
        body.notes,
    )
    lic = project(License, row)
    audit(db, me.id, "LICENSE_CREATE", "license", lic["id"],
          {"name": name, "seats": lic["seats_total"], "type": lic["license_type"]})
    return JsonOut(lic, 201)
