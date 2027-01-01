"""Port of backend/src/routes/assets.rs."""
import csv
import io
import json
import math
import os
import uuid
from datetime import UTC

import psycopg
from fastapi import APIRouter
from pydantic import BaseModel
from starlette.responses import Response

from itms.app import Mount
from itms.auth_ctx import ADMIN, ME, STAFF, Principal
from itms.db import DB, Db, Sql, jsonb
from itms.errors import AppError, not_found
from itms.models.requests import (
    AssignAssetRequest,
    CreateAssetRequest,
    UpdateAssetRequest,
    normalize_currency_code,
)
from itms.models.rows import Asset, AssetMove, LifecycleEvent, WarrantyAlert
from itms.shared.asset_sql import ASSET_SELECT
from itms.util import audit, csv_safe, escape_like, page_params, total_header
from itms.wire import In, JsonOut, QInt, dumps, json_body, plain_uuid_path, project, query, raw_body

router = APIRouter()
MOUNTS = [Mount("/assets", router)]

ASSET_RETURNING = (
    "RETURNING id, asset_tag, name, category, serial_number, status, "
    "assigned_to_user_id, specs, purchase_date, warranty_expiry, unit_cost, currency, expected_eol, "
    "created_at, updated_at, NULL::text AS assigned_user_name, "
    "ROUND((unit_cost * LEAST(1.0, GREATEST(0.0, "
    "(CURRENT_DATE - COALESCE(purchase_date, expected_eol))::float8 / 1095.0)))::numeric, 2)::float8 "
    "AS current_value, vendor_id, NULL::text AS vendor_name, "
    "location_id, (SELECT concat_ws(' / ', NULLIF(site, ''), NULLIF(building, ''), NULLIF(floor, ''), NULLIF(room, '')) "
    "FROM locations WHERE id = location_id) AS location_name"
)

KNOWN_STATUSES = ("IN_STOCK", "ASSIGNED", "MAINTENANCE", "RETIRED")


def search_pattern(search: str) -> str:
    return f"%{escape_like(search)}%"


def invalid_money(v: float) -> bool:
    return not math.isfinite(v) or v < 0.0


def normalize_asset_currency(raw):
    if raw is None or not raw.strip():
        return "INR"
    code = normalize_currency_code(raw)
    if code is None:
        raise AppError(422, "currency must be a 3-letter code")
    return code


def patch_asset_currency(raw):
    if raw is None or not raw.strip():
        return None
    code = normalize_currency_code(raw)
    if code is None:
        raise AppError(422, "currency must be a 3-letter code")
    return code


def normalize_create_status(status):
    s = (status or "").strip().upper() or "IN_STOCK"
    if s not in KNOWN_STATUSES:
        raise AppError(422, f"invalid status '{s}'")
    return s


def next_asset_tag(max_suffix, count) -> str:
    return f"AST-{(max_suffix if max_suffix is not None else count) + 1:04d}"


def allocate_next_asset_tag(q) -> str:
    row = q.fetch_one(
        "SELECT MAX((substring(asset_tag FROM '^AST-([0-9]+)$'))::bigint) AS max_suffix, COUNT(*) AS count FROM assets")
    return next_asset_tag(row["max_suffix"], row["count"])


def can_transition(frm: str, to: str) -> bool:
    if frm == to:
        return True
    return (frm, to) in {
        ("IN_STOCK", "ASSIGNED"), ("IN_STOCK", "MAINTENANCE"), ("IN_STOCK", "RETIRED"),
        ("ASSIGNED", "IN_STOCK"), ("ASSIGNED", "MAINTENANCE"), ("ASSIGNED", "RETIRED"),
        ("MAINTENANCE", "IN_STOCK"), ("MAINTENANCE", "ASSIGNED"), ("MAINTENANCE", "RETIRED"),
        ("RETIRED", "IN_STOCK"),
    }


def assign_target_status(current_status: str, assigning: bool) -> str:
    if assigning and current_status == "RETIRED":
        raise AppError(422, "cannot assign a RETIRED asset")
    if current_status == "RETIRED":
        return "RETIRED"
    return "ASSIGNED" if assigning else "IN_STOCK"


def transition_error(frm: str, to: str) -> AppError:
    return AppError(422, f"invalid lifecycle transition {frm} \u2192 {to}")


def resolve_import_status(explicit_status, has_assignee: bool) -> str:
    status = explicit_status if explicit_status is not None else "IN_STOCK"
    if status in ("IN_STOCK", "ASSIGNED") and has_assignee:
        return "ASSIGNED"
    if status == "ASSIGNED" and not has_assignee:
        raise ValueError("status ASSIGNED requires an assignee")
    if status in ("MAINTENANCE", "RETIRED") and has_assignee:
        raise ValueError(f"status {status} is inconsistent with an assignee")
    if status in KNOWN_STATUSES:
        return status
    raise ValueError(f"invalid status '{status}'")


def log_location_move(q, asset_id, from_location_id, to_location_id, actor_id, note):
    q.execute(
        "INSERT INTO asset_moves (asset_id, from_location_id, to_location_id, actor_id, note) "
        "VALUES ($1, $2, $3, $4, $5)",
        asset_id, from_location_id, to_location_id, actor_id, note)


def log_lifecycle_event(q, asset_id, from_status, to_status, actor_id, note):
    q.execute(
        "INSERT INTO asset_lifecycle_events (asset_id, from_status, to_status, actor_id, note) "
        "VALUES ($1, $2, $3, $4, $5)",
        asset_id, from_status, to_status, actor_id, note)


def asset_sort(col: str) -> str:
    return {
        "name": "a.name", "tag": "a.asset_tag", "category": "a.category",
        "status": "a.status", "serial_number": "a.serial_number", "updated_at": "a.updated_at",
    }.get(col, "a.created_at")


class AssetListParams(BaseModel):
    search: str | None = None
    category: str | None = None
    status: str | None = None
    limit: QInt | None = None
    offset: QInt | None = None
    sort: str | None = None
    order: str | None = None
    ids: str | None = None
    location_id: uuid.UUID | None = None


def _asset_filters(params):
    """Return (where_sql_with_$n_placeholders, args) shared by list/export. Identical to Rust filter order."""
    clauses, args = [], []

    if params.search and params.search.strip():
        pattern = search_pattern(params.search.strip())
        n = len(args) + 1
        clauses.append(
            f"(a.name ILIKE ${n} ESCAPE '\\' OR a.asset_tag ILIKE ${n + 1} ESCAPE '\\' "
            f"OR a.serial_number ILIKE ${n + 2} ESCAPE '\\')")
        args.extend([pattern, pattern, pattern])
    if params.category and params.category.strip():
        clauses.append(f"a.category = ${len(args) + 1}")
        args.append(params.category.strip())
    if params.location_id is not None:
        clauses.append(f"a.location_id = ${len(args) + 1}")
        args.append(params.location_id)
    if params.status and params.status.strip():
        clauses.append(f"a.status = ${len(args) + 1}")
        args.append(params.status.strip())
    where = " AND ".join(clauses) if clauses else "1 = 1"
    return where, args


def insert_asset_with_tag_retry(q, body: CreateAssetRequest, actor_id):
    specs = body.specs if body.specs is not None else {}
    currency = normalize_asset_currency(body.currency)
    requested_status = normalize_create_status(body.status)
    try:
        status = resolve_import_status(requested_status, body.assigned_to_user_id is not None)
    except ValueError as e:
        raise AppError(422, str(e)) from None
    if body.assigned_to_user_id is not None:
        exists = q.scalar("SELECT EXISTS(SELECT 1 FROM users WHERE id = $1 AND active = TRUE)",
                          body.assigned_to_user_id)
        if not exists:
            raise AppError(422, "assigned_to_user_id does not reference an existing active user")
    for attempt in range(3):
        asset_tag = allocate_next_asset_tag(q)
        if body.location_id is not None and not q.scalar(
                "SELECT EXISTS(SELECT 1 FROM locations WHERE id = $1)", body.location_id):
            raise AppError(422, "invalid location_id")
        if body.vendor_id is not None and not q.scalar(
                "SELECT EXISTS(SELECT 1 FROM vendors WHERE id = $1)", body.vendor_id):
            raise AppError(422, "invalid vendor_id")
        try:
            row = q.fetch_one(
                "INSERT INTO assets (asset_tag, name, category, serial_number, status, specs, purchase_date, "
                "warranty_expiry, unit_cost, currency, expected_eol, vendor_id, location_id, assigned_to_user_id) "
                f"VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) {ASSET_RETURNING}",
                asset_tag, body.name, body.category, body.serial_number, status, jsonb(specs),
                body.purchase_date, body.warranty_expiry, body.unit_cost, currency,
                body.expected_eol, body.vendor_id, body.location_id, body.assigned_to_user_id)
        except psycopg.errors.UniqueViolation as e:
            cons = e.diag.constraint_name if e.diag else None
            if cons == "assets_asset_tag_key" and attempt < 2:
                continue
            if cons == "assets_serial_number_key":
                raise AppError(409, "serial_number already exists") from None
            raise
        if body.location_id is not None:
            q.execute(
                "INSERT INTO asset_moves (asset_id, from_location_id, to_location_id, actor_id, note) "
                "VALUES ($1, NULL, $2, $3, 'initial placement')",
                row["id"], body.location_id, actor_id)
        return row
    raise AppError(500, "could not allocate a unique asset tag")


@router.get("", dependencies=[STAFF])
def list_assets(params: AssetListParams = query(AssetListParams), db: Db = DB):  # noqa: B008
    where, args = _asset_filters(params)
    order_dir = "ASC" if params.order == "asc" else "DESC"
    order_sql = f" ORDER BY {asset_sort(params.sort or 'created_at')} {order_dir}"
    limit_v, offset = page_params(params.limit, params.offset)
    limit = limit_v if limit_v is not None else 100
    data_sql = Sql(f"{ASSET_SELECT} WHERE {where}{order_sql}")
    data_sql.args = list(args)
    # push_pagination binds via Sql; rebuild placeholder numbering by appending to data_sql text/args
    data_sql.push(" LIMIT ").bind(limit)
    if offset > 0:
        data_sql.push(" OFFSET ").bind(offset)
    rows = db.fetch_all(data_sql.text, *data_sql.args)
    total = args  # count with same args/where
    total_row = db.fetch_one(f"SELECT COUNT(*) AS c FROM assets a WHERE {where}", *total)
    return JsonOut([project(Asset, r) for r in rows], headers=total_header(total_row["c"]))


@router.get("/{id}", dependencies=[STAFF])
def get_asset(id=plain_uuid_path("id"), db: Db = DB):  # noqa: B008
    row = db.fetch_optional(f"{ASSET_SELECT} WHERE a.id = $1", id)
    if row is None:
        raise not_found("asset not found")
    return JsonOut(project(Asset, row))


@router.post("", dependencies=[ADMIN])
def create_asset(me: Principal = ME, body: CreateAssetRequest = json_body(CreateAssetRequest),  # noqa: B008
                 db: Db = DB):
    if body.unit_cost is not None and invalid_money(body.unit_cost):
        raise AppError(422, "unit_cost must be >= 0")
    normalize_asset_currency(body.currency)
    name = body.name.strip()
    if not name:
        raise AppError(422, "name must not be empty")
    category = body.category.strip()
    if not category:
        raise AppError(422, "category must not be empty")
    normalize_create_status(body.status)  # validated here; helper re-derives
    cats = [r["code"] for r in db.fetch_all(
        "SELECT code FROM lookup_options WHERE family = 'asset_category' AND active = TRUE")]
    if cats and category not in cats:
        raise AppError(422, f"invalid category '{category}'")
    body.name, body.category = name, category
    row = insert_asset_with_tag_retry(db, body, me.id)
    audit(db, me.id, "ASSET_CREATE", "asset", row["id"], {
        "old": {},
        "new": {
            "asset_tag": row["asset_tag"], "name": row["name"], "category": row["category"],
            "serial_number": row["serial_number"], "status": row["status"],
            "assigned_to_user_id": row["assigned_to_user_id"], "specs": row["specs"],
        },
    })
    return JsonOut(project(Asset, row), 201)


@router.patch("/{id}/assign", dependencies=[ADMIN])
def assign_asset(me: Principal = ME, id=plain_uuid_path("id"),  # noqa: B008
                 body: AssignAssetRequest = json_body(AssignAssetRequest), db: Db = DB):  # noqa: B008
    current = db.fetch_optional(f"{ASSET_SELECT} WHERE a.id = $1", id)
    if current is None:
        raise not_found("asset not found")
    if body.assigned_to_user_id is not None and not db.scalar(
            "SELECT EXISTS(SELECT 1 FROM users WHERE id = $1 AND active = TRUE)",
            body.assigned_to_user_id):
        raise AppError(422, "assigned_to_user_id does not reference an existing active user")
    target_status = assign_target_status(current["status"], body.assigned_to_user_id is not None)
    if not can_transition(current["status"], target_status):
        raise transition_error(current["status"], target_status)
    updated = db.fetch_one(
        "UPDATE assets SET assigned_to_user_id = $2, status = $3, updated_at = NOW() "
        f"WHERE id = $1 {ASSET_RETURNING}",
        id, body.assigned_to_user_id, target_status)
    if target_status != current["status"]:
        log_lifecycle_event(db, id, current["status"], target_status, me.id, "assignment changed")
    audit(db, me.id, "ASSET_ASSIGN", "asset", id,
          {"old_user_id": current["assigned_to_user_id"], "new_user_id": body.assigned_to_user_id})
    return JsonOut(project(Asset, updated))


@router.patch("/{id}", dependencies=[ADMIN])
def update_asset(me: Principal = ME, id=plain_uuid_path("id"),  # noqa: B008
                 body: UpdateAssetRequest = json_body(UpdateAssetRequest), db: Db = DB):  # noqa: B008
    current = db.fetch_optional(f"{ASSET_SELECT} WHERE a.id = $1", id)
    if current is None:
        raise not_found("asset not found")
    _validate_update(db, body, current)
    new_status = body.status.strip().upper() if body.status is not None else None
    new_currency = patch_asset_currency(body.currency)
    updated = _write_update(db, body, id, current, new_status, new_currency)
    if updated is None:
        return JsonOut(project(Asset, current))
    if new_status is not None and new_status != current["status"]:
        log_lifecycle_event(db, id, current["status"], new_status, me.id, None)
    if updated["location_id"] != current["location_id"]:
        log_location_move(db, id, current["location_id"], updated["location_id"], me.id, "location updated")
    _audit_update(db, me.id, id, current, updated)
    return JsonOut(project(Asset, updated))


def _validate_update(db, body, current):
    for field in ("name", "category", "serial_number"):
        v = getattr(body, field)
        if v is not None and not v.strip():
            raise AppError(422, f"{field} must not be empty")
    if body.given("unit_cost") and body.unit_cost is not None and invalid_money(body.unit_cost):
        raise AppError(422, "unit_cost must be >= 0")
    patch_asset_currency(body.currency)
    if body.category is not None:
        valid = db.scalar(
            "SELECT EXISTS(SELECT 1 FROM lookup_options WHERE family = 'asset_category' AND code = $1 AND active)",
            body.category)
        if not valid:
            raise AppError(422, f"invalid category '{body.category}'")
    if body.given("vendor_id") and body.vendor_id is not None and not db.scalar(
            "SELECT EXISTS(SELECT 1 FROM vendors WHERE id = $1)", body.vendor_id):
        raise AppError(422, "invalid vendor_id")
    if body.given("location_id") and body.location_id is not None and not db.scalar(
            "SELECT EXISTS(SELECT 1 FROM locations WHERE id = $1)", body.location_id):
        raise AppError(422, "invalid location_id")
    new_status = body.status.strip().upper() if body.status is not None else None
    if new_status is not None and not can_transition(current["status"], new_status):
        raise transition_error(current["status"], new_status)


def _write_update(db, body, asset_id, current, new_status, new_currency):
    q = Sql("UPDATE assets SET ")
    sets = 0

    def col(name, cast, value):
        nonlocal sets
        if sets:
            q.push(", ")
        q.push(f"{name} = ").bind(value)
        if cast:
            q.push(cast)
        sets += 1

    if body.name is not None:
        col("name", "", body.name)
    if body.category is not None:
        col("category", "", body.category)
    if body.serial_number is not None:
        col("serial_number", "", body.serial_number)
    if new_status is not None:
        col("status", "", new_status)
    if body.specs is not None:
        col("specs", "::jsonb", dumps(body.specs))
    if body.given("purchase_date"):
        col("purchase_date", "::date", body.purchase_date)
    if body.given("warranty_expiry"):
        col("warranty_expiry", "::date", body.warranty_expiry)
    if body.given("unit_cost"):
        col("unit_cost", "::float8", body.unit_cost)
    if new_currency is not None:
        col("currency", "", new_currency)
    if body.given("expected_eol"):
        col("expected_eol", "::date", body.expected_eol)
    if body.given("vendor_id"):
        col("vendor_id", "::uuid", body.vendor_id)
    if body.given("location_id"):
        col("location_id", "::uuid", body.location_id)
    if sets == 0:
        return None
    q.push(", updated_at = NOW() WHERE id = ").bind(asset_id)
    q.push(f" {ASSET_RETURNING}")
    try:
        return db.fetch_one(q.text, *q.args)
    except psycopg.errors.UniqueViolation as e:
        if e.diag and e.diag.constraint_name == "assets_serial_number_key":
            raise AppError(409, "serial_number already exists") from None
        raise


def _audit_update(db, actor_id, asset_id, current, updated):
    keys = ("name", "category", "serial_number", "status", "purchase_date",
            "warranty_expiry", "unit_cost", "currency", "expected_eol")
    audit(db, actor_id, "ASSET_UPDATE", "asset", asset_id,
          {"old": {k: current[k] for k in keys}, "new": {k: updated[k] for k in keys}})


@router.post("/{id}/extend-warranty", dependencies=[ADMIN])
def extend_warranty(me: Principal = ME, id=plain_uuid_path("id"), db: Db = DB):  # noqa: B008
    row = db.fetch_optional("SELECT warranty_expiry FROM assets WHERE id = $1", id)
    if row is None:
        raise not_found("asset not found")
    old_expiry = row["warranty_expiry"]
    updated = db.fetch_one(
        "UPDATE assets SET warranty_expiry = (GREATEST(CURRENT_DATE, COALESCE(warranty_expiry, CURRENT_DATE)) "
        f"+ INTERVAL '12 months')::date, updated_at = NOW() WHERE id = $1 {ASSET_RETURNING}", id)
    audit(db, me.id, "WARRANTY_EXTENDED", "asset", id,
          {"old": {"warranty_expiry": old_expiry}, "new": {"warranty_expiry": updated["warranty_expiry"]}})
    return JsonOut(project(Asset, updated))


@router.get("/{id}/lifecycle", dependencies=[STAFF])
def asset_lifecycle(id=plain_uuid_path("id"), db: Db = DB):  # noqa: B008
    rows = db.fetch_all(
        "SELECT e.id, e.asset_id, e.from_status, e.to_status, e.actor_id, e.note, e.created_at, "
        "u.name AS actor_name FROM asset_lifecycle_events e LEFT JOIN users u ON u.id = e.actor_id "
        "WHERE e.asset_id = $1 ORDER BY e.created_at DESC", id)
    return JsonOut([project(LifecycleEvent, r) for r in rows])


@router.get("/{id}/moves", dependencies=[STAFF])
def asset_moves(id=plain_uuid_path("id"), db: Db = DB):  # noqa: B008
    rows = db.fetch_all(
        "SELECT m.id, m.asset_id, m.from_location_id, m.to_location_id, "
        "fl.site || CASE WHEN NULLIF(fl.building,'') IS NULL THEN '' ELSE ' / ' || fl.building END || "
        "CASE WHEN NULLIF(fl.floor,'') IS NULL THEN '' ELSE ' / ' || fl.floor END || "
        "CASE WHEN NULLIF(fl.room,'') IS NULL THEN '' ELSE ' / ' || fl.room END AS from_location_name, "
        "tl.site || CASE WHEN NULLIF(tl.building,'') IS NULL THEN '' ELSE ' / ' || tl.building END || "
        "CASE WHEN NULLIF(tl.floor,'') IS NULL THEN '' ELSE ' / ' || tl.floor END || "
        "CASE WHEN NULLIF(tl.room,'') IS NULL THEN '' ELSE ' / ' || tl.room END AS to_location_name, "
        "m.actor_id, u.name AS actor_name, m.note, m.created_at "
        "FROM asset_moves m LEFT JOIN locations fl ON fl.id = m.from_location_id "
        "LEFT JOIN locations tl ON tl.id = m.to_location_id LEFT JOIN users u ON u.id = m.actor_id "
        "WHERE m.asset_id = $1 ORDER BY m.created_at DESC", id)
    return JsonOut([project(AssetMove, r) for r in rows])


class AlertParams(BaseModel):
    scope: str | None = None
    limit: QInt | None = None
    offset: QInt | None = None


@router.get("/alerts", dependencies=[STAFF])
def warranty_alerts(params: AlertParams = query(AlertParams), db: Db = DB):  # noqa: B008
    scope = params.scope if params.scope is not None else "all"
    where_sql = ("WHERE status <> 'RETIRED' AND warranty_expiry IS NOT NULL "
                 "AND warranty_expiry <= CURRENT_DATE + 90")
    if scope == "expired":
        where_sql += " AND warranty_expiry < CURRENT_DATE"
    elif scope == "expiring":
        where_sql += " AND warranty_expiry >= CURRENT_DATE"
    elif scope != "all":
        raise AppError(422, "scope must be one of: all, expired, expiring")
    total = db.scalar(f"SELECT COUNT(*) AS c FROM assets {where_sql}")
    limit_v, offset = page_params(params.limit, params.offset)
    limit = limit_v if limit_v is not None else 20
    rows = db.fetch_all(
        "SELECT id, asset_tag, name, status, warranty_expiry, "
        f"(warranty_expiry - CURRENT_DATE)::bigint AS days_left FROM assets {where_sql} "
        f"ORDER BY warranty_expiry ASC LIMIT {limit} OFFSET {offset}")
    return JsonOut([project(WarrantyAlert, r) for r in rows], headers=total_header(total))


# ---------------------------------------------------------------------------
# CSV import (slices 894-1039, 1066-1332)
# ---------------------------------------------------------------------------

MAX_IMPORT_ROWS = 10_000
IMPORT_BODY_LIMIT = 10 * 1024 * 1024
# D7: csv's default field_size_limit (131072) rejects legitimate wide
# fields (e.g. a specs JSON blob). No field can exceed the body, so the
# body limit is the natural bound; IMPORT_BODY_LIMIT stays the only gate.
IMPORT_FIELD_LIMIT = IMPORT_BODY_LIMIT


class _RowError(Exception):
    pass


def _bad_constant(_x):
    raise ValueError("invalid constant")


def _parse_rust_f64(s: str):
    if "_" in s:
        return None
    try:
        return float(s)
    except ValueError:
        return None


def insert_imported_asset(q, name, category, serial, status, assigned_to_user_id, specs,
                          purchase_date, warranty_expiry, unit_cost, currency, expected_eol, custom_tag):
    # Caller (import_assets) runs inside one transaction with a per-row
    # SAVEPOINT asset_import_row already established; a failed
    # insert aborts that savepoint's subtransaction, so the auto-tag
    # retry below must roll back to it before re-querying.
    for attempt in range(3):
        asset_tag = custom_tag if custom_tag is not None else allocate_next_asset_tag(q)
        try:
            return q.fetch_one(
                "INSERT INTO assets (asset_tag, name, category, serial_number, status, "
                "assigned_to_user_id, specs, purchase_date, warranty_expiry, unit_cost, currency, expected_eol) "
                f"VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) {ASSET_RETURNING}",
                asset_tag, name, category, serial, status, assigned_to_user_id, jsonb(specs),
                purchase_date, warranty_expiry, unit_cost, currency, expected_eol)
        except psycopg.errors.UniqueViolation as e:
            cons = (e.diag.constraint_name if e.diag else None) or ""
            if cons == "assets_serial_number_key":
                raise _RowError("serial_number already exists") from None
            if cons == "assets_asset_tag_key" and custom_tag is not None:
                raise _RowError(f"asset_tag '{asset_tag}' already exists") from None
            if cons == "assets_asset_tag_key" and attempt < 2:
                try:
                    q.execute("ROLLBACK TO SAVEPOINT asset_import_row")
                except psycopg.Error:
                    pass  # no savepoint (autocommit caller): nothing to undo
                continue
            raise _RowError(f"unique constraint violation: {cons}") from None
        except psycopg.DataError as e:
            # P-4: over-long values (varchar truncation) and numeric
            # out-of-range are per-row failures, not a mid-file 500.
            msg = (e.diag.message_primary if e.diag else None) or str(e)
            raise _RowError(msg.strip()) from None
    raise _RowError("could not allocate a unique asset tag")


def _parse_import_date(v, field, errs):
    from datetime import datetime

    if v is None:
        return None
    try:
        return datetime.strptime(v, "%Y-%m-%d").date()
    except ValueError:
        errs.append(f"invalid {field} '{v}' (expected YYYY-MM-DD)")
        return None


@router.post("/import", dependencies=[ADMIN])
def import_assets(me: Principal = ME, body: bytes = raw_body(IMPORT_BODY_LIMIT), db: Db = DB):
    # D7: utf-8-sig strips a leading BOM (else it sticks to the first
    # header and the file 422s); non-strict csv tolerates `"ab"c` and
    # unterminated quotes like Rust's reader instead of erroring rows.
    text = body.decode("utf-8-sig", "replace")
    csv.field_size_limit(IMPORT_FIELD_LIMIT)
    reader = csv.reader(io.StringIO(text))
    raw_rows = []
    while True:
        try:
            raw_rows.append(next(reader))
        except StopIteration:
            break
        except csv.Error as e:  # keep position-per-row like Rust's collected Results
            raw_rows.append(e)
    # D1: csv.reader yields [] for blank lines (leading/middle/trailing);
    # Rust's csv crate skips them. Drop [] rows everywhere — including
    # before the header — so row numbers count real records only, exactly
    # like enumerating Rust's records() iterator.
    raw_rows = [r for r in raw_rows if not (isinstance(r, list) and not r)]
    if not raw_rows:
        headers = []
        records = []
    else:
        first = raw_rows[0]
        if isinstance(first, Exception):
            raise AppError(400, f"csv error: {first}")
        headers = [h.strip().lower() for h in first]
        records = raw_rows[1:]

    def col(name):
        return headers.index(name) if name in headers else None

    for req in ("name", "category", "serial_number"):
        if col(req) is None:
            raise AppError(422, f"missing required column: {req}")

    cats = {r["code"] for r in db.fetch_all(
        "SELECT code FROM lookup_options WHERE family = 'asset_category' AND active")}

    if len(records) > MAX_IMPORT_ROWS:
        raise AppError(422, f"too many rows (max {MAX_IMPORT_ROWS})")

    # preload assignees in ONE query (Rust #292)
    assignees = {}
    a_idx = col("assigned_to")
    if a_idx is not None:
        emails = sorted({
            rec[a_idx].strip().lower()
            for rec in records if not isinstance(rec, Exception) and a_idx < len(rec) and rec[a_idx].strip()
        })
        if emails:
            for r in db.fetch_all(
                    "SELECT lower(email) AS email_lower, id FROM users WHERE lower(email) = ANY($1) AND active",
                    emails):
                assignees[r["email_lower"]] = r["id"]

    # P-4: one transaction for the whole import (was autocommit-per-row,
    # so a mid-file fatal error left earlier rows committed with no audit
    # row). Per-row SAVEPOINTs below preserve Rust's partial-success
    # contract: a failed row rolls back to its savepoint and the import
    # continues; a fatal error escaping the loop rolls back everything.
    with db.begin() as tx:
        imported = 0
        failed = []

        for i, record in enumerate(records):
            row_no = i + 2
            if isinstance(record, Exception):
                failed.append({"row": row_no, "error": f"parse error: {record}", "data": {}})
                continue
            cells = [c.strip() for c in record]

            def get(name, _cells=cells):
                idx = col(name)
                if idx is None or idx >= len(_cells):
                    return None
                return _cells[idx] or None

            data = {h: v for h, v in zip(headers, cells) if v.strip()}

            errs = []
            name = get("name") or ""
            category = (get("category") or "").upper()
            serial = get("serial_number") or ""
            if not name:
                errs.append("name is required")
            if not category:
                errs.append("category is required")
            elif category not in cats:
                errs.append(f"unknown category '{category}'")
            if not serial:
                errs.append("serial_number is required")

            explicit_status = get("status").upper() if get("status") else None
            if explicit_status is not None and explicit_status not in KNOWN_STATUSES:
                errs.append(f"invalid status '{explicit_status}'")

            purchase_date = _parse_import_date(get("purchase_date"), "purchase_date", errs)
            warranty_expiry = _parse_import_date(get("warranty_expiry"), "warranty_expiry", errs)
            expected_eol = _parse_import_date(get("expected_eol"), "expected_eol", errs)

            unit_cost = None
            raw_cost = get("unit_cost")
            if raw_cost is not None:
                parsed = _parse_rust_f64(raw_cost)
                if parsed is not None and not invalid_money(parsed):
                    unit_cost = parsed
                else:
                    errs.append(f"invalid unit_cost '{raw_cost}'")

            raw_currency = get("currency")
            if raw_currency is None:
                currency = "INR"
            else:
                code = normalize_currency_code(raw_currency)
                if code is None:
                    errs.append(f"invalid currency '{raw_currency}'")
                    currency = "INR"
                else:
                    currency = code

            raw_specs = get("specs")
            if raw_specs is None:
                specs = {}
            else:
                try:
                    v = json.loads(raw_specs, parse_constant=_bad_constant)
                except ValueError:
                    errs.append("specs is not valid JSON")
                    specs = {}
                else:
                    if isinstance(v, dict):
                        specs = v
                    else:
                        errs.append("specs must be a JSON object")
                        specs = {}

            assigned_to_user_id = None
            raw_assignee = get("assigned_to")
            if raw_assignee is not None:
                found = assignees.get(raw_assignee.lower())
                if found is None:
                    errs.append(f"unknown user email '{raw_assignee}'")
                else:
                    assigned_to_user_id = found

            try:
                status = resolve_import_status(explicit_status, assigned_to_user_id is not None)
            except ValueError as e:
                if str(e) not in errs:
                    errs.append(str(e))
                status = "IN_STOCK"

            if errs:
                failed.append({"row": row_no, "error": "; ".join(errs), "data": data})
                continue

            tx.execute("SAVEPOINT asset_import_row")
            try:
                insert_imported_asset(
                    tx, name, category, serial, status, assigned_to_user_id, specs,
                    purchase_date, warranty_expiry, unit_cost, currency, expected_eol,
                    get("asset_tag"))
            except _RowError as e:
                tx.execute("ROLLBACK TO SAVEPOINT asset_import_row")
                tx.execute("RELEASE SAVEPOINT asset_import_row")
                failed.append({"row": row_no, "error": str(e), "data": data})
            else:
                tx.execute("RELEASE SAVEPOINT asset_import_row")
                imported += 1

        if imported > 0 or failed:
            audit(tx, me.id, "ASSET_IMPORT", "asset", uuid.uuid4(),
                  {"imported": imported, "failed": len(failed)})
    return JsonOut({"imported": imported, "failed": failed})


# ---------------------------------------------------------------------------
# Export, scan-audit, bulk (slices 1334-1841)
# ---------------------------------------------------------------------------

BULK_MAX_IDS = 500


class BulkIds(In):
    ids: list[uuid.UUID]


class BulkStatusRequest(In):
    ids: list[uuid.UUID]
    status: str


class BulkAssignRequest(In):
    ids: list[uuid.UUID]
    assigned_to_user_id: uuid.UUID | None = None


def validate_bulk_ids(ids):
    if not ids:
        raise AppError(422, "ids must not be empty")
    if len(ids) > BULK_MAX_IDS:
        raise AppError(422, f"too many ids (max {BULK_MAX_IDS})")


def _rfc3339_plus(dt) -> str:
    dt = dt.astimezone(UTC)
    base, us = dt.strftime("%Y-%m-%dT%H:%M:%S"), dt.microsecond
    if us == 0:
        return base + "+00:00"
    return base + (f".{us // 1000:03d}+00:00" if us % 1000 == 0 else f".{us:06d}+00:00")


@router.get("/export", dependencies=[STAFF])
def export_assets(params: AssetListParams = query(AssetListParams), db: Db = DB):  # noqa: B008
    where, args = _asset_filters(params)
    if params.ids and params.ids.strip():
        ids = []
        for part in params.ids.split(","):
            part = part.strip()
            if not part:
                continue
            try:
                ids.append(uuid.UUID(part))
            except ValueError:
                continue
        if not ids:
            raise AppError(422, "ids must be a comma-separated list of valid UUIDs")
        if len(ids) > BULK_MAX_IDS:
            raise AppError(422, f"too many ids (max {BULK_MAX_IDS})")
        # Rust inlines validated uuid literals (QueryBuilder binds Vec badly);
        # ANY($n::uuid[]) is the bound equivalent with the same semantics.
        where += f" AND a.id = ANY(${len(args) + 1}::uuid[])"
        args.append(ids)
    order_dir = "ASC" if params.order == "asc" else "DESC"
    sql = (f"{ASSET_SELECT} WHERE {where} ORDER BY {asset_sort(params.sort or 'created_at')} "
           f"{order_dir} LIMIT 10000")
    rows = db.fetch_all(sql, *args)

    buf = io.StringIO(newline="")
    w = csv.writer(buf, lineterminator="\n")
    w.writerow(["asset_tag", "name", "category", "serial_number", "status", "assigned_to",
                "purchase_date", "warranty_expiry", "unit_cost", "currency", "expected_eol",
                "current_value", "specs", "created_at"])
    for a in rows:
        w.writerow([
            csv_safe(a["asset_tag"]), csv_safe(a["name"]), csv_safe(a["category"]),
            csv_safe(a["serial_number"]), csv_safe(a["status"]),
            csv_safe(a["assigned_user_name"] or ""),
            csv_safe(a["purchase_date"].isoformat() if a["purchase_date"] else ""),
            csv_safe(a["warranty_expiry"].isoformat() if a["warranty_expiry"] else ""),
            csv_safe(f"{a['unit_cost']:.2f}" if a["unit_cost"] is not None else ""),
            csv_safe(a["currency"]),
            csv_safe(a["expected_eol"].isoformat() if a["expected_eol"] else ""),
            csv_safe(f"{a['current_value']:.2f}" if a["current_value"] is not None else ""),
            csv_safe(dumps(a["specs"])),
            _rfc3339_plus(a["created_at"]),
        ])
    return Response(
        content=buf.getvalue().encode(),
        media_type="text/csv; charset=utf-8",
        headers={"content-disposition": 'attachment; filename="assets.csv"'},
    )


@router.post("/{id}/scan-audit", dependencies=[STAFF])
def scan_audit(me: Principal = ME, id=plain_uuid_path("id"), db: Db = DB):  # noqa: B008
    row = db.fetch_optional(
        "SELECT id, asset_tag, name, status, serial_number FROM assets WHERE id = $1", id)
    if row is None:
        raise not_found("asset not found")
    log_lifecycle_event(db, row["id"], row["status"], row["status"], me.id, "QR scan audit")
    audit(db, me.id, "ASSET_SCAN_AUDIT", "asset", id, {"tag": row["asset_tag"], "name": row["name"]})
    return JsonOut({
        "asset_tag": row["asset_tag"], "name": row["name"],
        "status": row["status"], "serial_number": row["serial_number"],
    })


@router.patch("/bulk/status", dependencies=[ADMIN])
def bulk_update_status(me: Principal = ME, body: BulkStatusRequest = json_body(BulkStatusRequest),  # noqa: B008
                       db: Db = DB):
    validate_bulk_ids(body.ids)
    status = body.status.strip().upper()
    if status not in KNOWN_STATUSES:
        raise AppError(422, f"invalid status '{status}'")
    with db.begin() as tx:
        current_statuses = [r["status"] for r in tx.fetch_all(
            "SELECT DISTINCT status FROM assets WHERE id = ANY($1)", body.ids)]
        for frm in current_statuses:
            if not can_transition(frm, status):
                raise transition_error(frm, status)
        tx.execute(
            "INSERT INTO asset_lifecycle_events (asset_id, from_status, to_status, actor_id, note) "
            "SELECT id, status, $2, $3, 'bulk status change' FROM assets WHERE id = ANY($1) AND status <> $2",
            body.ids, status, me.id)
        updated = tx.execute(
            "UPDATE assets SET status = $2, updated_at = NOW() WHERE id = ANY($1)", body.ids, status)
        audit(tx, me.id, "ASSET_BULK_STATUS", "asset", uuid.uuid4(), {"count": updated, "status": status})
    return JsonOut({"updated": updated})


@router.patch("/bulk/assign", dependencies=[ADMIN])
def bulk_assign(me: Principal = ME, body: BulkAssignRequest = json_body(BulkAssignRequest),  # noqa: B008
                db: Db = DB):
    validate_bulk_ids(body.ids)
    if body.assigned_to_user_id is not None and not db.scalar(
            "SELECT EXISTS(SELECT 1 FROM users WHERE id = $1 AND active = TRUE)",
            body.assigned_to_user_id):
        raise AppError(422, "assigned_to_user_id does not reference an existing active user")
    target = "ASSIGNED" if body.assigned_to_user_id is not None else "IN_STOCK"
    with db.begin() as tx:
        current_statuses = [r["status"] for r in tx.fetch_all(
            "SELECT DISTINCT status FROM assets WHERE id = ANY($1)", body.ids)]
        for frm in current_statuses:
            if not can_transition(frm, target):
                raise transition_error(frm, target)
        tx.execute(
            "INSERT INTO asset_lifecycle_events (asset_id, from_status, to_status, actor_id, note) "
            "SELECT id, status, $2, $3, 'bulk assignment' FROM assets WHERE id = ANY($1) AND status <> $2",
            body.ids, target, me.id)
        updated = tx.execute(
            "UPDATE assets SET assigned_to_user_id = $2, status = $3, updated_at = NOW() WHERE id = ANY($1)",
            body.ids, body.assigned_to_user_id, target)
        audit(tx, me.id, "ASSET_BULK_ASSIGN", "asset", uuid.uuid4(),
              {"count": updated, "assigned_to_user_id": body.assigned_to_user_id})
    return JsonOut({"updated": updated})


@router.delete("/bulk", dependencies=[ADMIN])
def bulk_delete(me: Principal = ME, body: BulkIds = json_body(BulkIds), db: Db = DB):  # noqa: B008
    validate_bulk_ids(body.ids)
    doc_paths = [r["storage_path"] for r in db.fetch_all(
        "SELECT storage_path FROM asset_documents WHERE asset_id = ANY($1)", body.ids)]
    deleted = db.execute("DELETE FROM assets WHERE id = ANY($1)", body.ids)
    for p in doc_paths:
        try:
            os.remove(p)
        except OSError:
            pass
    audit(db, me.id, "ASSET_BULK_DELETE", "asset", uuid.uuid4(), {"count": deleted})
    return JsonOut({"updated": deleted})
