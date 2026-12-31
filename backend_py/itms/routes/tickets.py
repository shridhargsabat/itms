"""Port of backend/src/routes/tickets.rs (handlers only; shared rules live in
itms.shared.ticket_rules / itms.shared.sla_rules).

Exports for C1 (portal): ``create_ticket_core`` and ``apply_status_transition``
as plain functions.
"""

import logging

from fastapi import APIRouter, Request

from itms import role_tiers
from itms.app import Mount
from itms.auth_ctx import ME, Principal
from itms.db import DB, Db, Sql
from itms.errors import AppError, not_found
from itms.models.rows import Ticket
from itms.shared.ticket_rules import (
    TICKET_SELECT,
    TicketListParams,
    ensure_visible,
    parse_filters,
    parse_list_limit,
    parse_list_offset,
    parse_order_asc,
    parse_sort_key,
    push_filter_clauses,
    push_order_by,
)
from itms.util import push_pagination, total_header
from itms.wire import JsonOut, project, uuid_path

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
