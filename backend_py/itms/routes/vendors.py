"""Port of backend/src/routes/vendors.rs (17-524)."""

import uuid
from datetime import date, datetime

import psycopg
from fastapi import APIRouter
from pydantic import BaseModel
from starlette.responses import Response

from itms import role_tiers
from itms.app import Mount
from itms.auth_ctx import ME, Principal
from itms.db import DB, Db, Sql
from itms.errors import AppError, not_found
from itms.util import audit, page_params, total_header
from itms.wire import I64, BlankUuid, In, JsonOut, QInt, json_body, plain_uuid_path, project, query


class Vendor(BaseModel):
    id: uuid.UUID
    name: str
    contact_name: str | None
    contact_email: str | None
    contact_phone: str | None
    support_link: str | None
    amc_expiry: date | None
    created_at: datetime
    updated_at: datetime


class Claim(BaseModel):
    id: uuid.UUID
    vendor_id: uuid.UUID
    asset_id: uuid.UUID | None
    ticket_id: uuid.UUID | None
    issue: str
    outcome: str | None
    replacement: bool
    created_at: datetime
    asset_tag: str | None
    asset_name: str | None
    ticket_number: str | None
    vendor_name: str | None


class CategoryBucket(BaseModel):
    category: str
    label: str
    count: I64


class LocationBucket(BaseModel):
    location_id: uuid.UUID
    label: str
    count: I64


class DepartmentBucket(BaseModel):
    department: str
    count: I64


class VendorCoverage(BaseModel):
    vendor_id: uuid.UUID
    vendor_name: str
    amc_expiry: date | None
    total_assets: I64
    by_category: list[CategoryBucket]
    by_location: list[LocationBucket]
    unassigned_location: I64
    by_department: list[DepartmentBucket]
    unassigned_department: I64
    claims_total: I64
    claims_replacement: I64
    active_tickets: I64


VENDOR_SELECT = (
    "SELECT id, name, contact_name, contact_email, contact_phone, "
    "support_link, amc_expiry, created_at, updated_at FROM vendors"
)
CLAIM_SELECT = (
    "SELECT c.id, c.vendor_id, c.asset_id, c.ticket_id, c.issue, c.outcome, "
    "c.replacement, c.created_at, a.asset_tag, a.name AS asset_name, "
    "t.ticket_number, v.name AS vendor_name "
    "FROM vendor_claims c LEFT JOIN assets a ON a.id = c.asset_id "
    "LEFT JOIN tickets t ON t.id = c.ticket_id LEFT JOIN vendors v ON v.id = c.vendor_id"
)

vendors_router = APIRouter()
claims_router = APIRouter()
MOUNTS = [Mount("/vendors", vendors_router), Mount("/claims", claims_router)]


class VendorInput(In):
    name: str
    contact_name: str | None = None
    contact_email: str | None = None
    contact_phone: str | None = None
    support_link: str | None = None
    amc_expiry: date | None = None


def require_staff(role: str) -> None:
    if not role_tiers.is_staff(role):
        raise AppError(403, "IT support engineers and admins only")


def require_admin(role: str) -> None:
    if not role_tiers.is_admin(role):
        raise AppError(403, "admins only")


def validate_vendor(v: VendorInput) -> None:
    if not v.name.strip():
        raise AppError(400, "vendor name is required")
    if len(v.name.encode()) > 120:  # Rust String::len is bytes, not chars
        raise AppError(400, "vendor name too long (max 120)")


def _name_conflict(e: psycopg.errors.IntegrityError) -> AppError:
    if e.diag and e.diag.constraint_name:
        return AppError(409, "vendor name already exists")
    raise e


@vendors_router.get("")
def list_vendors(me: Principal = ME, db: Db = DB):
    # Staff-gated (rescan T5): VENDOR_SELECT exposes contact_name/email/phone,
    # so an ungated listing let any requester enumerate vendor contacts.
    # Tiering now matches create/update (staff) — delete stays admin-only.
    require_staff(me.role)
    rows = db.fetch_all(f"{VENDOR_SELECT} ORDER BY name")
    return JsonOut([project(Vendor, r) for r in rows])


@vendors_router.post("")
def create_vendor(me: Principal = ME, body: VendorInput = json_body(VendorInput), db: Db = DB):  # noqa: B008
    require_staff(me.role)
    validate_vendor(body)
    try:
        vid = db.scalar(
            "INSERT INTO vendors (name, contact_name, contact_email, contact_phone, "
            "support_link, amc_expiry, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id",
            body.name.strip(),
            body.contact_name,
            body.contact_email,
            body.contact_phone,
            body.support_link,
            body.amc_expiry,
            me.id,
        )
    except psycopg.errors.IntegrityError as e:
        raise _name_conflict(e) from None
    row = db.fetch_one(f"{VENDOR_SELECT} WHERE id = $1", vid)
    audit(db, me.id, "VENDOR_CREATED", "vendor", row["id"], {"name": row["name"]})
    return JsonOut(project(Vendor, row), 201)


@vendors_router.put("/{id}")
def update_vendor(
    me: Principal = ME,
    id=plain_uuid_path("id"),  # noqa: B008
    body: VendorInput = json_body(VendorInput),  # noqa: B008
    db: Db = DB,
):
    require_staff(me.role)
    validate_vendor(body)
    try:
        updated = db.scalar_optional(
            "UPDATE vendors SET name = $1, contact_name = $2, contact_email = $3, "
            "contact_phone = $4, support_link = $5, amc_expiry = $6, updated_at = NOW() "
            "WHERE id = $7 RETURNING id",
            body.name.strip(),
            body.contact_name,
            body.contact_email,
            body.contact_phone,
            body.support_link,
            body.amc_expiry,
            id,
        )
    except psycopg.errors.IntegrityError as e:
        raise _name_conflict(e) from None
    if updated is None:
        raise not_found("vendor not found")
    row = db.fetch_one(f"{VENDOR_SELECT} WHERE id = $1", updated)
    audit(db, me.id, "VENDOR_UPDATED", "vendor", id, {"name": row["name"]})
    return JsonOut(project(Vendor, row))


@vendors_router.delete("/{id}")
def delete_vendor(me: Principal = ME, id=plain_uuid_path("id"), db: Db = DB):  # noqa: B008
    require_admin(me.role)
    name = db.scalar_optional("SELECT name FROM vendors WHERE id = $1", id)
    if name is None:
        raise not_found("vendor not found")
    # claims cascade (ON DELETE CASCADE); assets keep vendor_id NULL via SET NULL
    db.execute("DELETE FROM vendors WHERE id = $1", id)
    audit(db, me.id, "VENDOR_DELETED", "vendor", id, {"name": name})
    return Response(status_code=204)


@vendors_router.get("/{id}/coverage")
def vendor_coverage(me: Principal = ME, id=plain_uuid_path("id"), db: Db = DB):  # noqa: B008
    # Staff-gated (rescan T5): coverage exposes per-vendor asset/ticket/claim
    # breakdowns, so it shares the list/create staff tier.
    require_staff(me.role)
    vendor = db.fetch_optional("SELECT name, amc_expiry FROM vendors WHERE id = $1", id)
    if vendor is None:
        raise not_found("vendor not found")
    total_assets = db.scalar("SELECT COUNT(*)::int8 FROM assets WHERE vendor_id = $1", id)
    # Label from the asset_category lookup (active rows only); fallback = raw code.
    by_category = db.fetch_all(
        "SELECT a.category, COALESCE(lo.label, a.category) AS label, COUNT(*)::int8 AS count "
        "FROM assets a LEFT JOIN lookup_options lo ON lo.family = 'asset_category' "
        "AND lo.code = a.category AND lo.active = TRUE "
        "WHERE a.vendor_id = $1 GROUP BY a.category, lo.label ORDER BY count DESC, label ASC",
        id,
    )
    by_location = db.fetch_all(
        "SELECT a.location_id, concat_ws(' / ', NULLIF(l.site, ''), NULLIF(l.building, ''), "
        "NULLIF(l.floor, ''), NULLIF(l.room, '')) AS label, COUNT(*)::int8 AS count "
        "FROM assets a JOIN locations l ON l.id = a.location_id "
        "WHERE a.vendor_id = $1 GROUP BY a.location_id, l.site, l.building, l.floor, l.room "
        "ORDER BY count DESC, label ASC",
        id,
    )
    unassigned_location = db.scalar(
        "SELECT COUNT(*)::int8 FROM assets WHERE vendor_id = $1 AND location_id IS NULL", id
    )
    # Department via the assignee; blank/whitespace-only groups under '—'.
    by_department = db.fetch_all(
        "SELECT COALESCE(NULLIF(TRIM(u.department), ''), '—') AS department, COUNT(*)::int8 AS count "
        "FROM assets a JOIN users u ON u.id = a.assigned_to_user_id "
        "WHERE a.vendor_id = $1 "
        "GROUP BY COALESCE(NULLIF(TRIM(u.department), ''), '—') "
        "ORDER BY count DESC, department ASC",
        id,
    )
    unassigned_department = db.scalar(
        "SELECT COUNT(*)::int8 FROM assets WHERE vendor_id = $1 AND assigned_to_user_id IS NULL", id
    )
    agg = db.fetch_one(
        "SELECT COUNT(*)::int8 AS claims_total, "
        "COUNT(*) FILTER (WHERE replacement)::int8 AS claims_replacement "
        "FROM vendor_claims WHERE vendor_id = $1",
        id,
    )
    active_tickets = db.scalar(
        "SELECT COUNT(DISTINCT t.id)::int8 FROM vendor_claims c "
        "JOIN tickets t ON t.id = c.ticket_id "
        "WHERE c.vendor_id = $1 AND t.status NOT IN ('RESOLVED', 'CLOSED')",
        id,
    )
    row = {
        "vendor_id": id,
        "vendor_name": vendor["name"],
        "amc_expiry": vendor["amc_expiry"],
        "total_assets": total_assets,
        "by_category": [project(CategoryBucket, r) for r in by_category],
        "by_location": [project(LocationBucket, r) for r in by_location],
        "unassigned_location": unassigned_location,
        "by_department": [project(DepartmentBucket, r) for r in by_department],
        "unassigned_department": unassigned_department,
        "claims_total": agg["claims_total"],
        "claims_replacement": agg["claims_replacement"],
        "active_tickets": active_tickets,
    }
    return JsonOut(project(VendorCoverage, row))


class ClaimListParams(BaseModel):
    vendor_id: uuid.UUID | None = None
    asset_id: uuid.UUID | None = None
    limit: QInt | None = None
    offset: QInt | None = None


class ClaimInput(In):
    vendor_id: uuid.UUID
    asset_id: BlankUuid = None
    ticket_id: BlankUuid = None
    issue: str
    outcome: str | None = None
    replacement: bool = False


@claims_router.get("")
def list_claims(me: Principal = ME, params: ClaimListParams = query(ClaimListParams), db: Db = DB):  # noqa: B008
    # Staff-gated (wave scan T2): CLAIM_SELECT exposes issue/outcome/
    # ticket_number/asset_tag for every claim, so an ungated listing let any
    # requester enumerate claims on tickets outside their visibility scope.
    # Tiering now matches create (staff) — delete stays admin-only.
    require_staff(me.role)
    cqb = Sql(
        "SELECT COUNT(*) FROM vendor_claims c "
        "LEFT JOIN assets a ON a.id = c.asset_id "
        "LEFT JOIN tickets t ON t.id = c.ticket_id LEFT JOIN vendors v ON v.id = c.vendor_id"
    )
    qb = Sql(CLAIM_SELECT)
    any_filter = False
    if params.vendor_id is not None:
        any_filter = True
        qb.push(" WHERE c.vendor_id = ").bind(params.vendor_id)
        cqb.push(" WHERE c.vendor_id = ").bind(params.vendor_id)
    if params.asset_id is not None:
        qb.push(" AND " if any_filter else " WHERE ").push("c.asset_id = ").bind(params.asset_id)
        cqb.push(" AND " if any_filter else " WHERE ").push("c.asset_id = ").bind(params.asset_id)
    total = db.scalar(cqb.text, *cqb.args)
    limit, offset = page_params(params.limit, params.offset)
    limit = 50 if limit is None else limit
    qb.push(" ORDER BY c.created_at DESC LIMIT ").bind(limit)
    if offset > 0:
        qb.push(" OFFSET ").bind(offset)
    rows = db.fetch_all(qb.text, *qb.args)
    return JsonOut([project(Claim, r) for r in rows], headers=total_header(total))


@claims_router.post("")
def create_claim(me: Principal = ME, body: ClaimInput = json_body(ClaimInput), db: Db = DB):  # noqa: B008
    require_staff(me.role)
    if not body.issue.strip():
        raise AppError(400, "issue description is required")
    if not db.scalar("SELECT EXISTS(SELECT 1 FROM vendors WHERE id = $1)", body.vendor_id):
        raise AppError(400, "vendor not found")
    # R3-OPS-13 (#242): unchecked asset_id/ticket_id were 500 FK violations.
    if body.asset_id is not None and not db.scalar(
        "SELECT EXISTS(SELECT 1 FROM assets WHERE id = $1)", body.asset_id
    ):
        raise AppError(422, "asset not found")
    if body.ticket_id is not None and not db.scalar(
        "SELECT EXISTS(SELECT 1 FROM tickets WHERE id = $1)", body.ticket_id
    ):
        raise AppError(422, "ticket not found")
    cid = db.scalar(
        "INSERT INTO vendor_claims (vendor_id, asset_id, ticket_id, issue, outcome, replacement, "
        "created_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id",
        body.vendor_id,
        body.asset_id,
        body.ticket_id,
        body.issue.strip(),
        body.outcome,
        body.replacement,
        me.id,
    )
    row = db.fetch_one(f"{CLAIM_SELECT} WHERE c.id = $1", cid)
    audit(
        db,
        me.id,
        "CLAIM_CREATED",
        "vendor_claim",
        row["id"],
        {"vendor": row["vendor_name"], "issue": row["issue"]},
    )
    return JsonOut(project(Claim, row), 201)


@claims_router.delete("/{id}")
def delete_claim(me: Principal = ME, id=plain_uuid_path("id"), db: Db = DB):  # noqa: B008
    require_admin(me.role)
    if db.execute("DELETE FROM vendor_claims WHERE id = $1", id) == 0:
        raise not_found("claim not found")
    audit(db, me.id, "CLAIM_DELETED", "vendor_claim", id, {})
    return Response(status_code=204)
