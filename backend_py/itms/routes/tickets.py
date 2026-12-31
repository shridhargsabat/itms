"""Port of backend/src/routes/tickets.rs (handlers only; shared rules live in
itms.shared.ticket_rules / itms.shared.sla_rules).

Exports for C1 (portal): ``create_ticket_core`` and ``apply_status_transition``
as plain functions.
"""

import logging

import psycopg
from fastapi import APIRouter, Request

from itms import role_tiers
from itms.app import Mount
from itms.auth_ctx import ME, Principal
from itms.db import DB, Db, Sql
from itms.errors import AppError, not_found
from itms.models.requests import CreateTicketRequest
from itms.models.rows import Ticket
from itms.shared import sla_rules
from itms.shared.notify import notify
from itms.shared.ticket_rules import (
    MAX_TITLE_CHARS,
    TICKET_SELECT,
    TicketListParams,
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
    validate_ticket_type_db,
)
from itms.util import audit, push_pagination, total_header
from itms.wire import JsonOut, json_body, project, uuid_path

log = logging.getLogger("itms")

router = APIRouter()
MOUNTS = [Mount("/tickets", router)]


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
    if body.asset_id is not None and not db.scalar(
            "SELECT EXISTS(SELECT 1 FROM assets WHERE id = $1)", body.asset_id):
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
