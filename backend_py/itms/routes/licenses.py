"""Port of backend/src/routes/licenses.rs."""
import math
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter
from pydantic import BaseModel
from starlette.responses import Response

from itms.app import Mount
from itms.auth_ctx import ADMIN, ME, Principal
from itms.db import DB, Db, Sql
from itms.errors import AppError, not_found
from itms.models.requests import AssignSeatRequest, CreateLicenseRequest, UpdateLicenseRequest
from itms.models.rows import License, LicenseAllocation
from itms.shared.seats import allocate_seat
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
    scope = params.scope if params.scope is not None else "all"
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
    today = datetime.now(UTC).date()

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


# Slice 278-412: update, delete
@router.patch("/{id}", dependencies=[ADMIN])
def update_license(me: Principal = ME, id=plain_uuid_path("id"),  # noqa: B008
                   body: UpdateLicenseRequest = json_body(UpdateLicenseRequest),  # noqa: B008
                   db: Db = DB):
    exists = db.fetch_optional("SELECT name FROM licenses WHERE id = $1", id)
    if exists is None:
        raise not_found("license not found")
    if body.name is not None and not body.name.strip():
        raise AppError(422, "name is required")
    lt = None
    if body.license_type is not None:
        lt = body.license_type.strip().upper()
        if lt not in LICENSE_TYPES:
            raise AppError(422, "license_type must be SUBSCRIPTION, PERPETUAL or OPEN_SOURCE")
    if body.seats_total is not None:
        used = db.scalar(
            "SELECT COUNT(*) FROM license_allocations WHERE license_id = $1 AND revoked_at IS NULL", id)
        if body.seats_total < used:
            raise AppError(422, f"cannot reduce seats below {used} assigned")
    validate_money("cost_per_seat", body.cost_per_seat if body.given("cost_per_seat") else None)
    validate_money("cost_total", body.cost_total if body.given("cost_total") else None)
    validate_money("renewal_cost", body.renewal_cost if body.given("renewal_cost") else None)
    row = db.fetch_one(
        "UPDATE licenses SET"
        " name = COALESCE($2, name),"
        " vendor = CASE WHEN $3 THEN $4 ELSE COALESCE($4, vendor) END,"
        " license_type = COALESCE($5, license_type),"
        " seats_total = COALESCE($6, seats_total),"
        " cost_per_seat = CASE WHEN $7 THEN $8 ELSE COALESCE($8, cost_per_seat) END,"
        " cost_total = CASE WHEN $9 THEN $10 ELSE COALESCE($10, cost_total) END,"
        " currency = COALESCE($11, currency),"
        " expiry_date = CASE WHEN $12 THEN $13 ELSE COALESCE($13, expiry_date) END,"
        " renewal_cost = CASE WHEN $14 THEN $15 ELSE COALESCE($15, renewal_cost) END,"
        " notes = CASE WHEN $16 THEN $17 ELSE COALESCE($17, notes) END,"
        " active = COALESCE($18, active),"
        " updated_at = NOW()"
        " WHERE id = $1"
        " RETURNING id, name, vendor, license_type, seats_total,"
        " (SELECT COUNT(*) FROM license_allocations a WHERE a.license_id = id AND a.revoked_at IS NULL) AS seats_used,"
        " cost_per_seat, cost_total, currency, expiry_date, renewal_cost, notes, active, created_at, updated_at",
        id,
        None if body.name is None else body.name.strip(),
        body.given("vendor"), body.vendor if body.given("vendor") else None,
        lt,
        body.seats_total,
        body.given("cost_per_seat"), body.cost_per_seat if body.given("cost_per_seat") else None,
        body.given("cost_total"), body.cost_total if body.given("cost_total") else None,
        None if body.currency is None else body.currency.strip().upper(),
        body.given("expiry_date"), body.expiry_date if body.given("expiry_date") else None,
        body.given("renewal_cost"), body.renewal_cost if body.given("renewal_cost") else None,
        body.given("notes"), body.notes if body.given("notes") else None,
        body.active,
    )
    audit(db, me.id, "LICENSE_UPDATE", "license", id, {"name": exists["name"]})
    return JsonOut(project(License, row))


@router.delete("/{id}", dependencies=[ADMIN])
def delete_license(me: Principal = ME, id=plain_uuid_path("id"), db: Db = DB):  # noqa: B008
    exists = db.fetch_optional("SELECT name FROM licenses WHERE id = $1", id)
    if exists is None:
        raise not_found("license not found")
    db.execute("DELETE FROM licenses WHERE id = $1", id)
    audit(db, me.id, "LICENSE_DELETE", "license", id, {"name": exists["name"]})
    return Response(status_code=204)


# Slice 507-565: assign, revoke (seat core in itms/shared/seats.py, F15)


@router.post("/{id}/assign", dependencies=[ADMIN])
def assign_seat(me: Principal = ME, id=plain_uuid_path("id"),  # noqa: B008
                body: AssignSeatRequest = json_body(AssignSeatRequest),  # noqa: B008
                db: Db = DB):
    with db.begin() as tx:
        kind, result = allocate_seat(tx, id, body.user_id, me.id)
        if kind == "held":
            raise AppError(409, "user already has a seat on this license")
    return JsonOut(result, 201)


@router.post("/{id}/revoke", dependencies=[ADMIN])
def revoke_seat(me: Principal = ME, id=plain_uuid_path("id"),  # noqa: B008
                body: AssignSeatRequest = json_body(AssignSeatRequest),  # noqa: B008
                db: Db = DB):
    lic = db.fetch_optional("SELECT name FROM licenses WHERE id = $1", id)
    if lic is None:
        raise not_found("license not found")
    row = db.fetch_optional(
        "UPDATE license_allocations SET revoked_at = NOW()"
        " WHERE license_id = $1 AND user_id = $2 AND revoked_at IS NULL"
        " RETURNING id, license_id, user_id, assigned_at, revoked_at,"
        " (SELECT name FROM users WHERE id = $2) AS user_name,"
        " (SELECT email FROM users WHERE id = $2) AS user_email",
        id, body.user_id)
    if row is None:
        raise AppError(404, "no active seat for this user")
    alloc = project(LicenseAllocation, row)
    audit(db, me.id, "LICENSE_REVOKE", "license", id,
          {"name": lic["name"], "user": alloc["user_name"]})
    return JsonOut(alloc)


# Slice 569-577: dashboard metric


def license_alert_count(db) -> int:
    return db.scalar(
        "SELECT COUNT(*) FROM licenses WHERE active = TRUE AND expiry_date IS NOT NULL"
        " AND expiry_date <= CURRENT_DATE + 90")

