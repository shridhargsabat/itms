"""Port of backend/src/routes/requests.rs (slices 28-177, 201-345,
347-409, 411-540, 542-689, 691-840)."""
import logging
import uuid
from datetime import UTC, datetime
from typing import Any

import psycopg
from fastapi import APIRouter
from pydantic import BaseModel

from itms import role_tiers
from itms.app import Mount
from itms.auth_ctx import ADMIN, ME, Principal
from itms.db import DB, Db, Sql, jsonb
from itms.errors import AppError, not_found
from itms.models.rows import CatalogItem, ServiceRequest
from itms.shared.notify import notify
from itms.util import audit, escape_like, page_params, push_pagination, total_header
from itms.wire import I32, In, JsonOut, QBool, QInt, _parse_uuid, json_body, plain_uuid_path, project, query

log = logging.getLogger("itms")

router = APIRouter()
MOUNTS = [Mount("/requests", router)]

REQUEST_SELECT = (
    "SELECT r.id, r.request_number, r.catalog_item_id, r.requester_id, "
    "r.subject, r.details, r.priority, r.status, r.assignee_id, r.approved_by, r.approved_at, "
    "r.created_at, r.updated_at, "
    "u.name AS requester_name, a.name AS assignee_name, "
    "c.name AS catalog_name, c.code AS catalog_code "
    "FROM service_requests r "
    "JOIN users u ON u.id = r.requester_id "
    "LEFT JOIN users a ON a.id = r.assignee_id "
    "JOIN request_catalog_items c ON c.id = r.catalog_item_id"
)
COUNT_SELECT = (
    "SELECT COUNT(*) FROM service_requests r "
    "JOIN users u ON u.id = r.requester_id "
    "LEFT JOIN users a ON a.id = r.assignee_id "
    "JOIN request_catalog_items c ON c.id = r.catalog_item_id"
)
CATALOG_SELECT = (
    "SELECT id, code, name, description, category, approval_required, "
    "form_fields, active, sort_order, created_at, updated_at FROM request_catalog_items"
)
CATALOG_RETURNING = (
    "id, code, name, description, category, approval_required, form_fields, "
    "active, sort_order, created_at, updated_at"
)
REQUEST_RETURNING = (
    "id, request_number, catalog_item_id, requester_id, subject, details, priority, status, "
    "assignee_id, approved_by, approved_at, created_at, updated_at, "
    "(SELECT name FROM users WHERE id = requester_id) AS requester_name, "
    "(SELECT name FROM users WHERE id = assignee_id) AS assignee_name, "
    "(SELECT name FROM request_catalog_items WHERE id = catalog_item_id) AS catalog_name, "
    "(SELECT code FROM request_catalog_items WHERE id = catalog_item_id) AS catalog_code"
)
REQUEST_STATUSES = ("SUBMITTED", "APPROVED", "REJECTED", "IN_PROGRESS", "COMPLETED", "CANCELLED")
PRIORITIES = ("LOW", "MEDIUM", "HIGH", "URGENT")


# ── catalog ────────────────────────────────────────────────────────────────


class CatalogQuery(BaseModel):
    include_inactive: QBool | None = None


class CreateCatalogRequest(In):
    code: str
    name: str
    description: str | None = None
    category: str = ""
    approval_required: bool = False
    form_fields: Any = None
    active: bool = False
    sort_order: I32 = 0


class UpdateCatalogRequest(In):
    name: str | None = None
    description: str | None = None
    category: str | None = None
    approval_required: bool | None = None
    form_fields: Any = None
    active: bool | None = None
    sort_order: I32 | None = None


@router.get("/catalog")
def list_catalog(params: CatalogQuery = query(CatalogQuery), db: Db = DB):  # noqa: B008
    if params.include_inactive:
        rows = db.fetch_all(f"{CATALOG_SELECT} ORDER BY sort_order, name")
    else:
        rows = db.fetch_all(f"{CATALOG_SELECT} WHERE active = TRUE ORDER BY sort_order, name")
    return JsonOut([project(CatalogItem, r) for r in rows])


@router.post("/catalog", dependencies=[ADMIN])
def create_catalog_item(me: Principal = ME,
                        body: CreateCatalogRequest = json_body(CreateCatalogRequest), db: Db = DB):  # noqa: B008
    code = body.code.strip().upper().replace(" ", "_")
    name = body.name.strip()
    if not code or not name:
        raise AppError(400, "code and name are required")
    category = body.category.strip() or "IT"
    try:
        row = db.fetch_one(
            "INSERT INTO request_catalog_items (code, name, description, category, "
            "approval_required, form_fields, active, sort_order) "
            f"VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING {CATALOG_RETURNING}",
            code, name, body.description, category, body.approval_required,
            jsonb(body.form_fields), body.active, body.sort_order)
    except psycopg.errors.UniqueViolation:
        raise AppError(409, "catalog code already exists") from None
    audit(db, me.id, "CATALOG_CREATE", "request_catalog_item", row["id"],
          {"code": code, "name": name, "approval_required": row["approval_required"]})
    return JsonOut(project(CatalogItem, row), 201)


@router.patch("/catalog/{id}", dependencies=[ADMIN])
def update_catalog_item(me: Principal = ME, id=plain_uuid_path("id"),  # noqa: B008
                        body: UpdateCatalogRequest = json_body(UpdateCatalogRequest), db: Db = DB):  # noqa: B008
    current = db.fetch_optional(
        "SELECT code, name FROM request_catalog_items WHERE id = $1", id)
    if current is None:
        raise not_found("catalog item not found")
    row = db.fetch_one(
        "UPDATE request_catalog_items SET "
        "name = COALESCE($2, name), "
        "description = CASE WHEN $3 THEN $4 ELSE COALESCE($4, description) END, "
        "category = COALESCE($5, category), "
        "approval_required = COALESCE($6, approval_required), "
        "form_fields = COALESCE($7, form_fields), "
        "active = COALESCE($8, active), "
        "sort_order = COALESCE($9, sort_order), "
        "updated_at = NOW() "
        f"WHERE id = $1 RETURNING {CATALOG_RETURNING}",
        id,
        None if body.name is None else body.name.strip(),
        # Plain Option<Option<String>> (no double_option deserializer in
        # Rust): explicit null deserializes exactly like absent, so the
        # CASE only fires for a present string value.
        body.description is not None,
        body.description,
        None if body.category is None else body.category.strip(),
        body.approval_required,
        None if body.form_fields is None else jsonb(body.form_fields),
        body.active,
        body.sort_order)
    audit(db, me.id, "CATALOG_UPDATE", "request_catalog_item", id,
          {"code": current["code"], "name": current["name"]})
    return JsonOut(project(CatalogItem, row))


# ── requests ───────────────────────────────────────────────────────────────


class RequestQuery(BaseModel):
    mine: QBool | None = None
    status: str | None = None
    assignee: str | None = None  # "me" | "unassigned" | uuid
    pending: QBool | None = None  # approval queue
    search: str | None = None
    limit: QInt | None = None
    offset: QInt | None = None


def parse_assignee_filter(a: str):
    """R3-OPS-01: `me` | `unassigned` | uuid; anything else is a 422 so
    untrusted text never reaches SQL."""
    if a == "me":
        return "me"
    if a == "unassigned":
        return "unassigned"
    parsed = _parse_uuid(a)
    if parsed is None:
        raise AppError(422, "invalid assignee")
    return parsed


def push_request_filters(qb: Sql, q: RequestQuery, role: str, actor_id: uuid.UUID) -> None:
    """R3-OPS-01: shared WHERE builder for data + count queries. Every
    caller-controlled value is bound."""
    is_agent = role_tiers.is_staff(role)
    show_all = is_agent and q.mine is not True and q.pending is not True
    qb.push(" WHERE 1 = 1")
    if not show_all and q.pending is not True:
        qb.push(" AND r.requester_id = ").bind(actor_id)
    if q.mine is True:
        qb.push(" AND r.requester_id = ").bind(actor_id)
    if q.status is not None:
        if q.status not in REQUEST_STATUSES:
            raise AppError(422, "invalid status")
        qb.push(" AND r.status = ").bind(q.status)
    if q.pending is True:
        qb.push(" AND r.status = 'SUBMITTED' AND c.approval_required = TRUE")
    if q.assignee is not None:
        parsed = parse_assignee_filter(q.assignee)
        if parsed == "me":
            qb.push(" AND r.assignee_id = ").bind(actor_id)
        elif parsed == "unassigned":
            qb.push(" AND r.assignee_id IS NULL")
        else:
            qb.push(" AND r.assignee_id = ").bind(parsed)
    if q.search is not None:
        pat = f"%{escape_like(q.search)}%"
        qb.push(" AND (r.request_number ILIKE ").bind(pat).push(" ESCAPE '\\'")
        qb.push(" OR r.subject ILIKE ").bind(pat).push(" ESCAPE '\\'")
        qb.push(" OR u.name ILIKE ").bind(pat).push(" ESCAPE '\\'")
        qb.push(" OR c.name ILIKE ").bind(pat).push(" ESCAPE '\\'")
        qb.push(")")


@router.get("")
def list_requests(me: Principal = ME, params: RequestQuery = query(RequestQuery), db: Db = DB):  # noqa: B008
    is_agent = role_tiers.is_staff(me.role)
    if params.pending is True and not is_agent:
        return JsonOut([], headers=total_header(0))
    qb = Sql(REQUEST_SELECT)
    cqb = Sql(COUNT_SELECT)
    push_request_filters(qb, params, me.role, me.id)
    push_request_filters(cqb, params, me.role, me.id)
    total = db.scalar(cqb.text, *cqb.args)
    qb.push(" ORDER BY r.created_at DESC")
    limit, offset = page_params(params.limit, params.offset)
    push_pagination(qb, 100 if limit is None else limit, offset)
    rows = db.fetch_all(qb.text, *qb.args)
    return JsonOut([project(ServiceRequest, r) for r in rows], headers=total_header(total))


@router.get("/{id}")
def get_request(me: Principal = ME, id=plain_uuid_path("id"), db: Db = DB):  # noqa: B008
    row = db.fetch_optional(f"{REQUEST_SELECT} WHERE r.id = $1", id)
    if row is None:
        raise not_found("request not found")
    req = project(ServiceRequest, row)
    if row["requester_id"] != me.id and not role_tiers.is_staff(me.role):
        raise AppError(403, "not your request")
    return JsonOut({"request": req})


def pick_agent(db):
    """Auto-route: assign to the active staff-tier user with the fewest
    open requests. Staff tier resolves through role_tiers (cache + legacy
    fallback), never a literal role name in SQL, so custom staff roles are
    routed to. Tier "staff" only: built-in ADMIN (tier "admin") was never
    auto-assigned and stays excluded."""
    rows = db.fetch_all(
        "SELECT u.id, u.role, COUNT(sr.id)::bigint AS load FROM users u "
        "LEFT JOIN service_requests sr ON sr.assignee_id = u.id "
        "AND sr.status IN ('SUBMITTED', 'APPROVED', 'IN_PROGRESS') "
        "WHERE u.active = TRUE "
        "GROUP BY u.id, u.role ORDER BY load ASC, u.name ASC")
    for row in rows:
        if role_tiers.tier_of(row["role"]) == "staff":
            return row["id"]
    return None


def validate_catalog_required(form_fields, details) -> None:
    """GL-CT-07: catalog required-field validation, mirroring the frontend
    create form. Missing/null/empty answers for required fields → 400
    naming the fields. Malformed form_fields (not an array) impose nothing."""
    if not isinstance(form_fields, list):
        return
    missing = []
    for field in form_fields:
        if not isinstance(field, dict) or field.get("required") is not True:
            continue
        key = field.get("key")
        if not isinstance(key, str) or not key:
            continue
        value = details.get(key) if isinstance(details, dict) else None
        if value is None:
            present = False
        elif isinstance(value, str):
            present = bool(value.strip())
        elif isinstance(value, (list, dict)):
            present = len(value) > 0
        else:
            present = True
        if not present:
            label = field.get("label")
            missing.append(label if isinstance(label, str) and label.strip() else key)
    if missing:
        raise AppError(400, f"missing required catalog fields: {', '.join(missing)}")


class CreateRequestInput(In):
    catalog_item_id: uuid.UUID
    subject: str
    details: Any = None
    priority: str = "MEDIUM"


@router.post("")
def create_request(me: Principal = ME, body: CreateRequestInput = json_body(CreateRequestInput),  # noqa: B008
                   db: Db = DB):
    catalog = db.fetch_optional(
        "SELECT name, approval_required, form_fields FROM request_catalog_items "
        "WHERE id = $1 AND active = TRUE", body.catalog_item_id)
    if catalog is None:
        raise not_found("catalog item not found or inactive")
    subject = body.subject.strip()
    if not subject:
        raise AppError(400, "subject is required")
    priority = body.priority.strip().upper()
    if priority not in PRIORITIES:
        raise AppError(400, "priority must be LOW, MEDIUM, HIGH or URGENT")
    details = {} if body.details is None else body.details
    validate_catalog_required(catalog["form_fields"], details)

    agent = pick_agent(db)
    year = str(datetime.now(UTC).year)
    req_row = None
    for attempt in range(10):
        seq = db.scalar(
            "SELECT COALESCE(MAX((substring(request_number FROM '([0-9]+)$'))::bigint), 0) + 1 "
            "FROM service_requests WHERE request_number LIKE $1", f"REQ-{year}-%")
        request_number = f"REQ-{year}-{seq + attempt:04d}"
        inserted = db.fetch_optional(
            "INSERT INTO service_requests "
            "(request_number, catalog_item_id, requester_id, subject, details, priority, status, assignee_id) "
            "VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $7 THEN 'SUBMITTED' ELSE 'APPROVED' END, $8) "
            "ON CONFLICT (request_number) DO NOTHING "
            "RETURNING id, request_number, catalog_item_id, requester_id, subject, details, priority, status, "
            "assignee_id, approved_by, approved_at, created_at, updated_at, "
            "NULL::text AS requester_name, NULL::text AS assignee_name, "
            "NULL::text AS catalog_name, NULL::text AS catalog_code",
            request_number, body.catalog_item_id, me.id, subject, jsonb(details), priority,
            catalog["approval_required"], agent)
        if inserted is not None:
            req_row = inserted
            break
        log.warning("request number collision, retrying")
    if req_row is None:
        raise AppError(500, "could not allocate a unique request number")
    request_number = req_row["request_number"]

    audit(db, me.id, "REQUEST_CREATE", "service_request", req_row["id"],
          {"number": request_number, "catalog": catalog["name"], "priority": priority,
           "status": req_row["status"],
           "routed_to": "none" if agent is None else str(agent)})
    if agent is not None:
        notify(db, agent, "REQUEST_ASSIGNED", f"New request: {subject}",
               f"{request_number} · {catalog['name']} · {priority} (assigned to you)",
               "service_request", req_row["id"])
    req_row["catalog_name"] = catalog["name"]
    if agent is not None:
        req_row["assignee_name"] = db.scalar("SELECT name FROM users WHERE id = $1", agent)
    return JsonOut(project(ServiceRequest, req_row), 201)


def validate_request_update_fields(subject, priority):
    """R3-OPS-07: update-side subject/priority validation as 422, returning
    the normalized (trimmed / uppercased) values to bind."""
    if subject is None:
        new_subject = None
    elif not subject.strip():
        raise AppError(422, "subject is required")
    else:
        new_subject = subject.strip()
    if priority is None:
        new_priority = None
    else:
        new_priority = priority.strip().upper()
        if new_priority not in PRIORITIES:
            raise AppError(422, "priority must be LOW, MEDIUM, HIGH or URGENT")
    return new_subject, new_priority


class UpdateRequestInput(In):
    status: str | None = None
    assignee_id: uuid.UUID | None = None
    priority: str | None = None
    subject: str | None = None


@router.patch("/{id}")
def update_request(me: Principal = ME, id=plain_uuid_path("id"),  # noqa: B008
                   body: UpdateRequestInput = json_body(UpdateRequestInput), db: Db = DB):  # noqa: B008
    current = db.fetch_optional(
        "SELECT requester_id, status, assignee_id FROM service_requests WHERE id = $1", id)
    if current is None:
        raise not_found("request not found")
    requester_id, old_status = current["requester_id"], current["status"]
    is_agent = role_tiers.is_staff(me.role)
    # T4: ownership gates every PATCH at entry (the get_request boundary:
    # requester or staff). It must not depend on which fields are present —
    # an empty/absent-fields body previously reached the unconditional
    # UPDATE ... RETURNING below and leaked the full row (incl. details).
    if not is_agent and me.id != requester_id:
        raise AppError(403, "only the requester or IT support engineers can edit this request")

    if body.status is not None:
        if body.status not in REQUEST_STATUSES:
            raise AppError(400, "invalid status")
        if body.status == "APPROVED" and old_status != "APPROVED":
            # P-5: approving must go through POST /{id}/approve, which
            # records approved_by/approved_at, audits REQUEST_APPROVE and
            # notifies the requester. Mirror its checks in order (staff,
            # approval_required, state) so PATCH returns the endpoint's
            # 400/403 shapes; a same-status APPROVED rewrite is a no-op,
            # not a transition, and stays allowed below.
            if not is_agent:
                raise AppError(403, "only IT support engineers can approve")
            approval_required = db.scalar(
                "SELECT c.approval_required FROM service_requests r "
                "JOIN request_catalog_items c ON c.id = r.catalog_item_id "
                "WHERE r.id = $1", id)
            if not approval_required:
                raise AppError(400, "this catalog item does not require approval")
            if old_status != "SUBMITTED":
                raise AppError(400, f"cannot approve request in state {old_status}")
            raise AppError(400, "use the approve endpoint to approve this request")
        if not is_agent:
            allowed = (me.id == requester_id and body.status == "CANCELLED"
                       and old_status in ("SUBMITTED", "APPROVED"))
            if not allowed:
                raise AppError(403, "you may only cancel your own pending request")
    new_subject, new_priority = validate_request_update_fields(body.subject, body.priority)
    # Plain Option<Option<Uuid>> (no double_option_uuid in Rust): is_some()
    # is true only when a UUID value is present; explicit null == absent.
    if body.assignee_id is not None and not is_agent:
        raise AppError(403, "only IT support engineers can reassign")
    if body.assignee_id is not None:
        exists = db.scalar("SELECT EXISTS(SELECT 1 FROM users WHERE id = $1)", body.assignee_id)
        if not exists:
            raise AppError(422, "invalid assignee_id")
    row = db.fetch_one(
        "UPDATE service_requests SET "
        "subject = COALESCE($2, subject), "
        "priority = COALESCE($3, priority), "
        "assignee_id = CASE WHEN $4 THEN $5 ELSE COALESCE($5, assignee_id) END, "
        "status = COALESCE($6, status), "
        "updated_at = NOW() "
        f"WHERE id = $1 RETURNING {REQUEST_RETURNING}",
        id, new_subject, new_priority, body.assignee_id is not None, body.assignee_id, body.status)
    if body.status is not None and body.status != old_status:
        audit(db, me.id, "REQUEST_STATUS", "service_request", id,
              {"number": row["request_number"], "from": old_status, "to": body.status})
    return JsonOut(project(ServiceRequest, row))


@router.post("/{id}/approve")
def approve_request(me: Principal = ME, id=plain_uuid_path("id"), db: Db = DB):  # noqa: B008
    if not role_tiers.is_staff(me.role):
        raise AppError(403, "only IT support engineers can approve")
    exists = db.fetch_optional(
        "SELECT r.request_number, r.status, c.approval_required FROM service_requests r "
        "JOIN request_catalog_items c ON c.id = r.catalog_item_id WHERE r.id = $1", id)
    if exists is None:
        raise not_found("request not found")
    if not exists["approval_required"]:
        raise AppError(400, "this catalog item does not require approval")
    if exists["status"] != "SUBMITTED":
        raise AppError(400, f"cannot approve request in state {exists['status']}")
    row = db.fetch_one(
        "UPDATE service_requests SET status = 'APPROVED', approved_by = $2, approved_at = NOW(), "
        f"updated_at = NOW() WHERE id = $1 RETURNING {REQUEST_RETURNING}", id, me.id)
    audit(db, me.id, "REQUEST_APPROVE", "service_request", id, {"number": exists["request_number"]})
    notify(db, row["requester_id"], "REQUEST_APPROVED", f"Request approved: {row['subject']}",
           f"{row['request_number']} was approved by an IT support engineer.",
           "service_request", row["id"])
    return JsonOut(project(ServiceRequest, row))


@router.post("/{id}/reject")
def reject_request(me: Principal = ME, id=plain_uuid_path("id"), db: Db = DB):  # noqa: B008
    if not role_tiers.is_staff(me.role):
        raise AppError(403, "only IT support engineers can reject")
    number = db.fetch_optional(
        "SELECT request_number, status FROM service_requests WHERE id = $1", id)
    if number is None:
        raise not_found("request not found")
    if number["status"] != "SUBMITTED":
        raise AppError(400, f"cannot reject request in state {number['status']}")
    row = db.fetch_one(
        "UPDATE service_requests SET status = 'REJECTED', approved_by = $2, approved_at = NOW(), "
        f"updated_at = NOW() WHERE id = $1 RETURNING {REQUEST_RETURNING}", id, me.id)
    audit(db, me.id, "REQUEST_REJECT", "service_request", id, {"number": number["request_number"]})
    notify(db, row["requester_id"], "REQUEST_REJECTED", f"Request rejected: {row['subject']}",
           f"{row['request_number']} was rejected.", "service_request", row["id"])
    return JsonOut(project(ServiceRequest, row))


def open_request_count(db) -> int:
    """Dashboard metric: open requests (dashboard.py inlines the same count)."""
    return db.scalar(
        "SELECT COUNT(*) FROM service_requests "
        "WHERE status IN ('SUBMITTED', 'APPROVED', 'IN_PROGRESS')")
