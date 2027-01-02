"""Port of backend/src/routes/tickets.rs (handlers only; shared rules live in
itms.shared.ticket_rules / itms.shared.sla_rules).

Exports for C1 (portal): ``create_ticket_core`` and ``apply_status_transition``
as plain functions.
"""

import csv
import io
import logging

import psycopg
from fastapi import APIRouter, Request
from starlette.responses import Response

from itms import role_tiers
from itms.app import Mount
from itms.auth_ctx import ME, Principal
from itms.db import DB, Db, Sql
from itms.errors import AppError, not_found
from itms.models.requests import CreateTicketRequest, UpdateTicketRequest, UpdateTicketStatusRequest
from itms.models.rows import Ticket
from itms.shared import sla_rules
from itms.shared.notify import notify
from itms.shared.seats import allocate_seat
from itms.shared.ticket_rules import (
    MAX_TITLE_CHARS,
    TICKET_SELECT,
    TicketListParams,
    allowed_transitions,
    check_assignee,
    check_description_len,
    check_requester,
    ensure_visible,
    map_fk_violation,
    next_ticket_number,
    normalize_ticket_type,
    parse_filters,
    parse_list_limit,
    parse_list_offset,
    parse_order_asc,
    parse_sort_key,
    push_filter_clauses,
    push_order_by,
    validate_priority_db,
    validate_status_value,
    validate_ticket_type_db,
    validate_ticket_type_update_db,
)
from itms.util import audit, csv_safe, push_pagination, total_header
from itms.wire import JsonOut, json_body, project, rfc3339, uuid_path

log = logging.getLogger("itms")

router = APIRouter()
MOUNTS = [Mount("/tickets", router)]


def _chrono_rfc3339(dt) -> str:
    """Rust ``DateTime::to_rfc3339()`` — same AutoSi fractional rule as serde
    but with a ``+00:00`` suffix instead of ``Z`` (export CSV only)."""
    return rfc3339(dt).removesuffix("Z") + "+00:00"


def _params(request: Request) -> TicketListParams:
    q = request.query_params
    return TicketListParams(
        status=q.get("status"), priority=q.get("priority"), overdue=q.get("overdue"),
        ticket_type=q.get("type"), limit=q.get("limit"), offset=q.get("offset"),
        sort=q.get("sort"), order=q.get("order"), search=q.get("search"),
    )


# Non-staff callers always file as themselves; staff (ADMIN/AGENT) may file
# on behalf of another requester (portal/phone intake).
def resolve_requester_id(role: str, requested, actor_id):
    if role_tiers.is_staff(role):
        return requested if requested is not None else actor_id
    return actor_id


# Priority / assignee / status changes are staff-only.
def require_staff(role: str) -> None:
    if not role_tiers.is_staff(role):
        raise AppError(403, "IT support engineers and admins only")


@router.get("")
def list_tickets(request: Request, me: Principal = ME, db: Db = DB):
    params = _params(request)
    filters = parse_filters(params)
    sort_sql = parse_sort_key(params.sort)
    asc = parse_order_asc(params.order)
    limit = parse_list_limit(params.limit)
    offset = parse_list_offset(params.offset)
    scope = None if role_tiers.is_staff(me.role) else me.id

    qb = Sql(TICKET_SELECT + " WHERE ")
    cqb = Sql("SELECT COUNT(*) FROM tickets t WHERE ")
    push_filter_clauses(qb, filters, scope)
    push_filter_clauses(cqb, filters, scope)
    push_order_by(qb, sort_sql, asc)
    push_pagination(qb, limit, offset)

    rows = db.fetch_all(qb.text, *qb.args)
    total = db.scalar(cqb.text, *cqb.args) if limit is not None else len(rows)
    return JsonOut([project(Ticket, r) for r in rows], headers=total_header(total))


@router.get("/{id}")
def get_ticket(me: Principal = ME, id=uuid_path("id"), db: Db = DB):  # noqa: B008
    ensure_visible(db, id, me.id, me.role)
    row = db.fetch_optional(f"{TICKET_SELECT} WHERE t.id = $1", id)
    if row is None:
        raise not_found("ticket not found")
    return JsonOut(project(Ticket, row))


def _insert_ticket_with_number_retry(tx, body: dict, requester_id, source: str) -> dict:
    ticket_type = normalize_ticket_type(body["ticket_type"])
    priority = body["priority"] or "MEDIUM"
    title = body["title"].strip()
    description = body["description"].strip()
    # NOTE: runs inside the caller's transaction, so number races use
    # ON CONFLICT DO NOTHING + retry (an error would poison the whole tx).
    for attempt in range(10):
        base = next_ticket_number(tx)
        ticket_number = f"INC-{int(base.removeprefix('INC-') or 1) + attempt:04d}" if attempt else base
        row = tx.fetch_optional(
            "INSERT INTO tickets (ticket_number, title, description, ticket_type, priority, status, "
            "source, requester_id, assignee_id, asset_id, license_id) "
            "VALUES ($1, $2, $3, $4, $5, 'OPEN', $6, $7, $8, $9, $10) "
            "ON CONFLICT (ticket_number) DO NOTHING "
            "RETURNING id, ticket_number, title, description, ticket_type, priority, status, source, "
            "requester_id, assignee_id, asset_id, license_id, created_at, updated_at, "
            "NULL::timestamptz AS sla_due_at, NULL::timestamptz AS sla_escalated_at, "
            "NULL::text AS requester_name, NULL::text AS assignee_name, "
            "NULL::text AS asset_tag, NULL::text AS asset_name",
            ticket_number, title, description, ticket_type, priority, source,
            requester_id, body["assignee_id"], body["asset_id"], body["license_id"],
        )
        if row is not None:
            return row
        log.warning("ticket number %s collided, retrying", ticket_number)
    raise AppError(500, "could not allocate a unique ticket number")


def create_ticket_core(db: Db, actor_id, role: str, body: CreateTicketRequest) -> dict:
    """Plain-function core of POST /tickets (Rust ``create_ticket``), exported
    for the C1 portal. Returns the projected Ticket dict."""
    title = body.title.strip()
    if not title:
        raise AppError(422, "title is required")
    if len(title) > MAX_TITLE_CHARS:
        raise AppError(422, f"title exceeds {MAX_TITLE_CHARS} characters")
    description = body.description.strip()
    check_description_len(description)
    priority = "MEDIUM" if body.priority is None else validate_priority_db(db, body.priority)
    ticket_type = validate_ticket_type_db(db, body.ticket_type)

    requester_id = resolve_requester_id(role, body.requester_id, actor_id)
    check_requester(db, requester_id)

    # TBE-07: silently ignore assignee_id from non-staff.
    assignee_id = body.assignee_id if role_tiers.is_staff(role) else None
    if assignee_id is not None:
        check_assignee(db, assignee_id)
    # T8: non-staff may only link an asset assigned to them (mirrors the
    # portal predicate in portal.py); staff may link any existing asset.
    if body.asset_id is not None:
        if role_tiers.is_staff(role):
            asset_ok = db.scalar(
                "SELECT EXISTS(SELECT 1 FROM assets WHERE id = $1)", body.asset_id)
        else:
            asset_ok = db.scalar(
                "SELECT EXISTS(SELECT 1 FROM assets WHERE id = $1 AND assigned_to_user_id = $2)",
                body.asset_id, actor_id)
        if not asset_ok:
            raise AppError(422, "asset not found")
    if body.license_id is not None and not db.scalar(
            "SELECT EXISTS(SELECT 1 FROM licenses WHERE id = $1)", body.license_id):
        raise AppError(422, "license not found")

    normalized = {"title": title, "description": description, "ticket_type": ticket_type,
                  "priority": priority, "assignee_id": assignee_id,
                  "asset_id": body.asset_id, "license_id": body.license_id}
    with db.begin() as tx:
        try:
            inserted = _insert_ticket_with_number_retry(tx, normalized, requester_id, "PORTAL")
        except AppError:
            raise
        except psycopg.Error as e:
            raise map_fk_violation(e) from None
        audit(tx, actor_id, "TICKET_CREATE", "ticket", inserted["id"], {
            "old": {},
            "new": {"ticket_number": inserted["ticket_number"], "title": inserted["title"],
                    "ticket_type": inserted["ticket_type"], "priority": inserted["priority"],
                    "status": inserted["status"], "requester_id": inserted["requester_id"],
                    "assignee_id": inserted["assignee_id"], "asset_id": inserted["asset_id"],
                    "license_id": inserted["license_id"]},
        })
        sla_rules.set_sla_due(tx, inserted["id"], inserted["priority"], "OPEN",
                              inserted["created_at"], False)
        ticket_id = inserted["id"]
    ticket = project(Ticket, db.fetch_one(f"{TICKET_SELECT} WHERE t.id = $1", ticket_id))

    if ticket["assignee_id"] is not None:
        notify(db, ticket["assignee_id"], "TICKET_ASSIGNED", "New ticket assigned to you",
               f"{ticket['ticket_number']} · {ticket['title']} — {ticket['priority']}",
               "ticket", ticket["id"])
    if requester_id != actor_id:
        notify(db, requester_id, "TICKET_FILED", f"Ticket filed for you: {ticket['ticket_number']}",
               f"{ticket['title']} — {ticket['priority']} (filed on your behalf)",
               "ticket", ticket["id"])
    return ticket


@router.post("")
def create_ticket(me: Principal = ME, body: CreateTicketRequest = json_body(CreateTicketRequest),  # noqa: B008
                  db: Db = DB):
    return JsonOut(create_ticket_core(db, me.id, me.role, body), 201)


def apply_status_transition(db: Db, actor_id, ticket_id, new_status: str):
    """Plain-function core of PATCH /tickets/{id}/status (Rust
    ``apply_ticket_status_transition``), exported for the C1 portal.
    Returns (projected ticket dict, previous status)."""
    with db.begin() as tx:
        current = tx.fetch_optional(
            "SELECT status, priority, created_at FROM tickets WHERE id = $1 FOR UPDATE", ticket_id)
        if current is None:
            raise not_found("ticket not found")
        old_status, old_priority, old_created_at = (
            current["status"], current["priority"], current["created_at"])
        if new_status == old_status:
            raise AppError(422, f"ticket is already {old_status}")
        if new_status not in allowed_transitions(old_status):
            raise AppError(422, f"illegal status transition: {old_status} -> {new_status}")
        try:
            tx.execute("UPDATE tickets SET status = $2, updated_at = NOW() WHERE id = $1",
                       ticket_id, new_status)
        except psycopg.Error as e:
            raise map_fk_violation(e) from None
        reopened = old_status in ("CLOSED", "RESOLVED") and new_status in ("OPEN", "IN_PROGRESS")
        sla_rules.set_sla_due(tx, ticket_id, old_priority, new_status, old_created_at, reopened)
        audit(tx, actor_id, "TICKET_STATUS", "ticket", ticket_id,
              {"from": old_status, "to": new_status})
    ticket = project(Ticket, db.fetch_one(f"{TICKET_SELECT} WHERE t.id = $1", ticket_id))
    return ticket, old_status


@router.patch("/{id}/status")
def update_ticket_status(me: Principal = ME, id=uuid_path("id"),  # noqa: B008
                         body: UpdateTicketStatusRequest = json_body(UpdateTicketStatusRequest),  # noqa: B008
                         db: Db = DB):
    require_staff(me.role)
    new_status = validate_status_value(body.status)
    ticket, old_status = apply_status_transition(db, me.id, id, new_status)
    title = f"{ticket['ticket_number']} → {new_status.replace('_', ' ')}"
    text = (f"Status of {ticket['title']} changed from "
            f"{old_status.replace('_', ' ')} to {new_status.replace('_', ' ')}")
    notify(db, ticket["requester_id"], "TICKET_STATUS", title, text, "ticket", id)
    if ticket["assignee_id"] is not None and ticket["assignee_id"] != ticket["requester_id"]:
        notify(db, ticket["assignee_id"], "TICKET_STATUS", title, text, "ticket", id)
    return JsonOut(ticket)


@router.post("/{id}/grant-seat")
def grant_ticket_seat(me: Principal = ME, id=uuid_path("id"), db: Db = DB):  # noqa: B008
    require_staff(me.role)
    with db.begin() as tx:
        current = tx.fetch_optional(
            "SELECT status, requester_id, license_id, priority, created_at "
            "FROM tickets WHERE id = $1 FOR UPDATE", id)
        if current is None:
            raise not_found("ticket not found")
        old_status = current["status"]
        requester_id = current["requester_id"]
        license_id = current["license_id"]
        old_priority = current["priority"]
        old_created_at = current["created_at"]
        if license_id is None:
            raise AppError(422, "ticket has no license_id — link a license before granting a seat")
        if old_status == "CLOSED":
            raise AppError(422, "ticket is closed — reopen it before granting a seat")

        outcome, payload = allocate_seat(tx, license_id, requester_id, me.id)
        already_held = outcome == "held"
        allocation_id = payload if already_held else payload["id"]
        license_name = tx.scalar("SELECT name FROM licenses WHERE id = $1", license_id)

        comment_body = f"You now have a {license_name} seat. Sign in with your work account."
        commented = False
        if not (already_held and old_status == "RESOLVED"):
            try:
                tx.execute("INSERT INTO ticket_comments (ticket_id, author_id, body) VALUES ($1, $2, $3)",
                           id, me.id, comment_body)
            except psycopg.Error as e:
                raise map_fk_violation(e) from None
            commented = True

        hops = {"OPEN": ("IN_PROGRESS", "RESOLVED"), "IN_PROGRESS": ("RESOLVED",)}.get(old_status, ())
        for hop in hops:
            try:
                tx.execute("UPDATE tickets SET status = $2, updated_at = NOW() WHERE id = $1", id, hop)
            except psycopg.Error as e:
                raise map_fk_violation(e) from None
            sla_rules.set_sla_due(tx, id, old_priority, hop, old_created_at, False)
        final_status = hops[-1] if hops else old_status

        audit(tx, me.id, "TICKET_SEAT_GRANTED", "ticket", id, {
            "from": old_status, "to": final_status, "license_id": license_id,
            "license_name": license_name, "allocation_id": allocation_id,
            "already_held": already_held, "requester_id": requester_id,
        })
    ticket = project(Ticket, db.fetch_one(f"{TICKET_SELECT} WHERE t.id = $1", id))
    if commented and requester_id != me.id:
        notify(db, requester_id, "TICKET_SEAT_GRANTED", f"{ticket['ticket_number']} → RESOLVED",
               comment_body, "ticket", id)
    return JsonOut(ticket)


@router.patch("/{id}")
def update_ticket(me: Principal = ME, id=uuid_path("id"),  # noqa: B008
                  body: UpdateTicketRequest = json_body(UpdateTicketRequest),  # noqa: B008
                  db: Db = DB):
    require_staff(me.role)

    # Validate provided scalar fields first (same rules as create).
    new_title = None
    if body.title is not None:
        new_title = body.title.strip()
        if not new_title:
            raise AppError(422, "title is required")
        if len(new_title) > MAX_TITLE_CHARS:
            raise AppError(422, f"title exceeds {MAX_TITLE_CHARS} characters")
    new_description = None if body.description is None else body.description.strip()
    if new_description is not None:
        check_description_len(new_description)
    new_ticket_type = validate_ticket_type_update_db(db, body.ticket_type)
    new_priority_opt = None if body.priority is None else validate_priority_db(db, body.priority)

    with db.begin() as tx:
        current = tx.fetch_optional(
            "SELECT status, priority, title, description, ticket_type, assignee_id, asset_id, created_at "
            "FROM tickets WHERE id = $1 FOR UPDATE", id)
        if current is None:
            raise not_found("ticket not found")
        old_status, old_priority, old_title = current["status"], current["priority"], current["title"]
        old_description, old_type = current["description"], current["ticket_type"]
        old_assignee, old_asset, old_created_at = (
            current["assignee_id"], current["asset_id"], current["created_at"])

        if old_status == "CLOSED":
            raise AppError(422, "ticket is closed — reopen it before editing")

        new_priority = new_priority_opt if new_priority_opt is not None else old_priority
        new_title = new_title if new_title is not None else old_title
        new_description = new_description if new_description is not None else old_description
        new_ticket_type = new_ticket_type if new_ticket_type is not None else old_type
        # double_option fields: absent = unchanged, explicit null/"" = clear.
        new_assignee = body.assignee_id if body.given("assignee_id") else old_assignee
        if new_assignee is not None and new_assignee != old_assignee:
            check_assignee(tx, new_assignee)
        new_asset = body.asset_id if body.given("asset_id") else old_asset
        if new_asset is not None and new_asset != old_asset and not tx.scalar(
                "SELECT EXISTS(SELECT 1 FROM assets WHERE id = $1)", new_asset):
            raise AppError(422, "asset not found")

        priority_changed = new_priority != old_priority
        title_changed = new_title != old_title
        description_changed = new_description != old_description
        type_changed = new_ticket_type != old_type
        assignee_changed = new_assignee != old_assignee
        asset_changed = new_asset != old_asset
        if not (priority_changed or title_changed or description_changed
                or type_changed or assignee_changed or asset_changed):
            noop_ticket = project(Ticket, tx.fetch_one(f"{TICKET_SELECT} WHERE t.id = $1", id))
            # context manager commits a read-only tx: no writes happened, so
            # observable behaviour matches Rust's explicit rollback + refetch.
            return JsonOut(noop_ticket)

        try:
            tx.execute(
                "UPDATE tickets SET title = $2, description = $3, ticket_type = $4, priority = $5, "
                "assignee_id = $6, asset_id = $7, updated_at = NOW() WHERE id = $1",
                id, new_title, new_description, new_ticket_type, new_priority, new_assignee, new_asset)
        except psycopg.Error as e:
            raise map_fk_violation(e) from None

        if priority_changed:
            sla_rules.set_sla_due(tx, id, new_priority, old_status, old_created_at, False)
            audit(tx, me.id, "TICKET_PRIORITY", "ticket", id,
                  {"from": old_priority, "to": new_priority})
        if title_changed or description_changed or type_changed:
            diff = {}
            if title_changed:
                diff["title"] = {"from": old_title, "to": new_title}
            if type_changed:
                diff["ticket_type"] = {"from": old_type, "to": new_ticket_type}
            if description_changed:
                diff["description"] = {"from": old_description[:200], "to": new_description[:200]}
            audit(tx, me.id, "TICKET_EDIT", "ticket", id, diff)
        if assignee_changed:
            new_name = None
            if new_assignee is not None:
                new_name = tx.scalar_optional("SELECT name FROM users WHERE id = $1", new_assignee)
            audit(tx, me.id, "TICKET_ASSIGN", "ticket", id,
                  {"from": old_assignee, "to": new_assignee,
                   "assignee_id": new_assignee, "assignee_name": new_name})
        if asset_changed:
            audit(tx, me.id, "TICKET_ASSET", "ticket", id, {"from": old_asset, "to": new_asset})

    ticket = project(Ticket, db.fetch_one(f"{TICKET_SELECT} WHERE t.id = $1", id))
    if assignee_changed and new_assignee is not None:
        notify(db, new_assignee, "TICKET_ASSIGNED", "Ticket assigned to you",
               f"{ticket['ticket_number']} · {ticket['title']} — {ticket['priority']}",
               "ticket", id)
    return JsonOut(ticket)


@router.get("/export")
def export_tickets(request: Request, me: Principal = ME, db: Db = DB):
    require_staff(me.role)
    params = _params(request)
    filters = parse_filters(params)
    sort_sql = parse_sort_key(params.sort)
    asc = parse_order_asc(params.order)

    qb = Sql(TICKET_SELECT + " WHERE ")
    push_filter_clauses(qb, filters, None)
    push_order_by(qb, sort_sql, asc)
    qb.push(" LIMIT 10000")
    rows = db.fetch_all(qb.text, *qb.args)

    buf = io.StringIO()
    wtr = csv.writer(buf, lineterminator="\n")
    wtr.writerow(["ticket_number", "title", "description", "ticket_type", "priority", "status",
                  "requester", "assignee", "asset_tag", "asset_name", "created_at", "updated_at"])
    for t in rows:
        wtr.writerow([
            csv_safe(t["ticket_number"]), csv_safe(t["title"]), csv_safe(t["description"]),
            csv_safe(t["ticket_type"]), csv_safe(t["priority"]), csv_safe(t["status"]),
            csv_safe(t["requester_name"] or ""), csv_safe(t["assignee_name"] or ""),
            csv_safe(t["asset_tag"] or ""), csv_safe(t["asset_name"] or ""),
            _chrono_rfc3339(t["created_at"]), _chrono_rfc3339(t["updated_at"]),
        ])
    return Response(
        content=buf.getvalue().encode(),
        headers={"content-type": "text/csv; charset=utf-8",
                 "content-disposition": 'attachment; filename="tickets.csv"'})
