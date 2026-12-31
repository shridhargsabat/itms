"""Shared ticket rules ported from backend/src/routes/tickets.rs:15-631, 1299-1322.

SQL is pasted verbatim from the Rust; dynamic SQL goes through
``itms.db.Sql`` binds. DB functions take a ``Db`` or ``Tx`` (both expose the
same query surface), mirroring Rust's ``&PgPool`` / ``&mut PgConnection``.
"""

import logging
import uuid
from dataclasses import dataclass, field

from itms import role_tiers
from itms.db import Db, Sql, Tx
from itms.errors import AppError, not_found
from itms.util import escape_like
from itms.wire import parse_i64

log = logging.getLogger("itms")

__all__ = [
    "ALLOWED_PRIORITIES",
    "ALLOWED_SORTS",
    "ALLOWED_STATUSES",
    "ALLOWED_TICKET_TYPES",
    "DEFAULT_LIST_LIMIT",
    "MAX_DESCRIPTION_CHARS",
    "MAX_LIST_LIMIT",
    "MAX_SEARCH_CHARS",
    "MAX_TITLE_CHARS",
    "TICKET_SELECT",
    "ParsedFilters",
    "TicketListParams",
    "active_masters_codes",
    "allocate_next_ticket_number",
    "allowed_transitions",
    "check_assignee",
    "check_description_len",
    "check_requester",
    "ensure_ticket_visible",
    "ensure_visible",
    "escape_like",
    "in_canonical_or_masters",
    "map_fk_violation",
    "next_ticket_number",
    "normalize_ticket_type",
    "parse_filters",
    "parse_list_limit",
    "parse_list_offset",
    "parse_order_asc",
    "parse_overdue_filter",
    "parse_sort_key",
    "parse_status_filter",
    "push_filter_clauses",
    "push_order_by",
    "push_ticket_visibility_scope",
    "push_visibility_scope",
    "ticket_sort",
    "validate_priority",
    "validate_priority_db",
    "validate_status_value",
    "validate_ticket_type",
    "validate_ticket_type_db",
    "validate_ticket_type_update",
    "validate_ticket_type_update_db",
]

# Shared joined SELECT for enriched ticket rows. `t.license_id` (B5 #446)
# rides along so every ticket JSON exposes the seat-request link.
TICKET_SELECT = (
    "SELECT t.id, t.ticket_number, t.title, t.description, "
    "t.ticket_type, t.priority, t.status, t.source, t.requester_id, t.assignee_id, t.asset_id, "
    "t.license_id, "
    "t.created_at, t.updated_at, t.sla_due_at, t.sla_escalated_at, "
    "r.name AS requester_name, a2.name AS assignee_name, a.asset_tag, a.name AS asset_name "
    "FROM tickets t "
    "LEFT JOIN users r  ON r.id  = t.requester_id "
    "LEFT JOIN users a2 ON a2.id = t.assignee_id "
    "LEFT JOIN assets a ON a.id  = t.asset_id"
)

# Canonical allowlists — mirror migration 0026 CHECKs exactly. Handlers
# validate pre-insert (422); the DB constraints are the backstop.
ALLOWED_PRIORITIES = ("LOW", "MEDIUM", "HIGH", "URGENT")
ALLOWED_STATUSES = ("OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED")
# Masters ticket_type (INCIDENT/SERVICE_REQUEST/CHANGE) + the extra values
# the shipped New-Ticket form offers (PROBLEM/ACCESS/OTHER).
ALLOWED_TICKET_TYPES = (
    "INCIDENT",
    "SERVICE_REQUEST",
    "CHANGE",
    "PROBLEM",
    "ACCESS",
    "OTHER",
)
# Sortable list keys (TBE-19: unknown keys are 422, not silent created_at).
ALLOWED_SORTS = (
    "ticket_number",
    "title",
    "status",
    "ticket_type",
    "updated_at",
    "priority",
    "created_at",
    # UX-12 (#186): sibling Tickets.tsx writes ?sort=sla_due_at — the key name
    # is a cross-file contract, keep it exactly.
    "sla_due_at",
)
# Title mirrors VARCHAR(255) (TBE-10: overlong → 422, never 500).
MAX_TITLE_CHARS = 255
# GL-CT-06 (#346): description cap mirrors the frontend 4000-char limit
# (NewTicketForm/Tickets) — overlong → 422 server-side, never 500.
MAX_DESCRIPTION_CHARS = 4000
# TBE-16: bounded default page; `limit=all` opts back into unlimited.
DEFAULT_LIST_LIMIT = 100
MAX_LIST_LIMIT = 500
# TBE-11: search pattern cap (chars, before wildcard wrapping).
MAX_SEARCH_CHARS = 200


@dataclass
class TicketListParams:
    status: str | None = None
    priority: str | None = None
    # Overdue as raw text ("true"/"false"/"1"/"0"): parsed manually so
    # `?overdue=maybe` is a 422 with a message, not axum's bare 400
    # (R2-BE-14 #161 — tickets-limit pattern).
    overdue: str | None = None
    ticket_type: str | None = None
    # Page size as raw text: integer, or "all" for the explicit unlimited
    # escape hatch (TBE-16). Parsed manually so garbage is a 422 with a
    # message instead of axum's bare 400.
    limit: str | None = None
    offset: str | None = None
    sort: str | None = None
    order: str | None = None
    search: str | None = None


# GL-CT-06 (#346): shared create/update cap — overlong descriptions are
# a 422 (never a 500 from a downstream length failure). Counted in
# chars, not bytes, matching the frontend cap.
def check_description_len(description: str) -> None:
    if len(description) > MAX_DESCRIPTION_CHARS:
        raise AppError(422, f"description exceeds {MAX_DESCRIPTION_CHARS} characters")


# Whitelisted ORDER BY columns. Priority sorts semantically
# (URGENT > HIGH > MEDIUM > LOW), not alphabetically.
def ticket_sort(col: str) -> str:
    return {
        "ticket_number": "t.ticket_number",
        "title": "t.title",
        "status": "t.status",
        "ticket_type": "t.ticket_type",
        "updated_at": "t.updated_at",
        "priority": (
            "CASE t.priority WHEN 'URGENT' THEN 0 WHEN 'HIGH' THEN 1 "
            "WHEN 'MEDIUM' THEN 2 ELSE 3 END"
        ),
        "sla_due_at": "t.sla_due_at",
    }.get(col, "t.created_at")


# TBE-19: unknown sort keys are 422 (matched case-insensitively); absent →
# created_at (existing default).
def parse_sort_key(raw: str | None) -> str:
    s = (raw or "").strip()
    if not s:
        return "t.created_at"
    lower = s.lower()
    if lower in ALLOWED_SORTS:
        return ticket_sort(lower)
    raise AppError(
        422, f"invalid sort: {s} (expected one of: {', '.join(ALLOWED_SORTS)})",
    )


# TBE-19: order is asc/desc (case-insensitive); absent → DESC (existing
# default). Anything else is 422, not silent DESC.
def parse_order_asc(raw: str | None) -> bool:
    s = (raw or "").strip()
    if not s:
        return False
    if s.lower() == "asc":
        return True
    if s.lower() == "desc":
        return False
    raise AppError(422, f"invalid order: {s} (expected asc or desc)")


# ORDER BY builder shared by list + export so the two can't drift.
# Nullable sort keys (sla_due_at — UX-12 #186) sort NULLS LAST in BOTH
# directions so tickets without a deadline sink to the end instead of
# topping the list; every other key keeps the bare ASC/DESC. The trailing
# `t.created_at DESC` is the long-standing stable tiebreak.
def push_order_by(q: Sql, sort_sql: str, asc: bool) -> None:
    q.push(" ORDER BY ").push(sort_sql)
    q.push(" ASC" if asc else " DESC")
    if sort_sql == "t.sla_due_at":
        q.push(" NULLS LAST")
    q.push(", t.created_at DESC")


# Normalize a raw ticket-type filter/body value: trim + uppercase, default
# INCIDENT, legacy "REQUEST" → "SERVICE_REQUEST".
def normalize_ticket_type(raw: str | None) -> str:
    upper = (raw if raw is not None else "INCIDENT").strip().upper()
    if not upper:
        return "INCIDENT"
    if upper == "REQUEST":
        return "SERVICE_REQUEST"
    return upper


# TBE-01: priority allowlist (trim + uppercase, then strict) → 422.
def validate_priority(raw: str) -> str:
    upper = raw.strip().upper()
    if upper in ALLOWED_PRIORITIES:
        return upper
    raise AppError(
        422,
        f"invalid priority: {raw.strip()} (expected one of: {', '.join(ALLOWED_PRIORITIES)})",
    )


# TBE-02: ticket-type allowlist (normalize, then strict) → 422.
# None → INCIDENT (existing create default).
def validate_ticket_type(raw: str | None) -> str:
    normalized = normalize_ticket_type(raw)
    if normalized in ALLOWED_TICKET_TYPES:
        return normalized
    raise AppError(
        422,
        f"invalid ticket_type: {normalized} "
        f"(expected one of: {', '.join(ALLOWED_TICKET_TYPES)})",
    )


# R2-BE-11 (#144): ticket-type on UPDATE — None stays unchanged, but a
# present-but-blank value is 422 (normalize maps '' → INCIDENT, which used
# to silently reset e.g. CHANGE tickets to INCIDENT on PATCH).
def validate_ticket_type_update(raw: str | None) -> str | None:
    if raw is None:
        return None
    if not raw.strip():
        raise AppError(422, "ticket_type must not be empty")
    return validate_ticket_type(raw)


# GL-CT-05 (#346): masters-aware membership — a value passes when it is in
# the canonical (DB-CHECK-mirroring) set OR an active masters code for the
# family. Masters ticket_* codes are themselves constrained to the
# canonical sets at create time (masters.rs), so the union can never admit
# a value the 0026 CHECKs would reject; the canonical side keeps values
# the masters table does not seed (PROBLEM/ACCESS/OTHER) valid.
def in_canonical_or_masters(value: str, canonical, masters: list[str]) -> bool:
    return value in canonical or value in masters


def active_masters_codes(db: Db | Tx, family: str) -> list[str]:
    return [
        r["code"]
        for r in db.fetch_all(
            "SELECT code FROM lookup_options WHERE family = $1 AND active = TRUE", family,
        )
    ]


# Masters-aware priority validation (GL-CT-05): reads the `ticket_priority`
# lookup instead of trusting the hardcoded list alone.
def validate_priority_db(db: Db | Tx, raw: str) -> str:
    upper = raw.strip().upper()
    masters = active_masters_codes(db, "ticket_priority")
    if in_canonical_or_masters(upper, ALLOWED_PRIORITIES, masters):
        return upper
    raise AppError(
        422,
        f"invalid priority: {raw.strip()} (expected one of: {', '.join(ALLOWED_PRIORITIES)})",
    )


# Masters-aware ticket-type validation (GL-CT-05): reads the `ticket_type`
# lookup (legacy REQUEST normalization preserved).
def validate_ticket_type_db(db: Db | Tx, raw: str | None) -> str:
    normalized = normalize_ticket_type(raw)
    masters = active_masters_codes(db, "ticket_type")
    if in_canonical_or_masters(normalized, ALLOWED_TICKET_TYPES, masters):
        return normalized
    raise AppError(
        422,
        f"invalid ticket_type: {normalized} "
        f"(expected one of: {', '.join(ALLOWED_TICKET_TYPES)})",
    )


# Masters-aware ticket-type validation for PATCH (blank stays 422).
def validate_ticket_type_update_db(db: Db | Tx, raw: str | None) -> str | None:
    if raw is None:
        return None
    if not raw.strip():
        raise AppError(422, "ticket_type must not be empty")
    return validate_ticket_type_db(db, raw)


# Single status value: trim + uppercase, then strict → 422.
def validate_status_value(raw: str) -> str:
    upper = raw.strip().upper()
    if upper in ALLOWED_STATUSES:
        return upper
    raise AppError(
        422,
        f"invalid status: {raw.strip()} (expected one of: {', '.join(ALLOWED_STATUSES)})",
    )


# C2: comma-separated multi-status (`status=OPEN,IN_PROGRESS`), each value
# normalized + validated → 422 on the first garbage entry.
def parse_status_filter(raw: str) -> list[str]:
    return [
        validate_status_value(s)
        for s in (p.strip() for p in raw.split(","))
        if s
    ]


# R2-BE-14 (#161): `?overdue=` accepts true/false/1/0 (case-insensitive
# for the words); absent/blank → false (no filter). Anything else is 422.
def parse_overdue_filter(raw: str | None) -> bool:
    s = (raw or "").strip()
    if not s:
        return False
    if s.lower() == "true" or s == "1":
        return True
    if s.lower() == "false" or s == "0":
        return False
    raise AppError(422, f"invalid overdue: {s} (expected true, false, 1 or 0)")


# TBE-16: default cap 100; explicit `limit=all` restores unlimited;
# integers clamp to [1, 500]. Zero/negative/garbage → 422 (TBE-20: no more
# silent clamp-to-1).
def parse_list_limit(raw: str | None) -> int | None:
    s = (raw or "").strip()
    if not s:
        return DEFAULT_LIST_LIMIT
    if s.lower() == "all":
        return None
    n = parse_i64(s)
    if n is not None and n >= 1:
        return min(n, MAX_LIST_LIMIT)
    raise AppError(422, f"invalid limit: {s} (expected a positive integer or 'all')")


# TBE-20: offset always applies now (there is always a limit unless
# `limit=all`); negatives clamp to 0 (long-standing lenient behavior).
def parse_list_offset(raw: str | None) -> int:
    s = (raw or "").strip()
    if not s:
        return 0
    n = parse_i64(s)
    if n is not None:
        return max(n, 0)
    raise AppError(422, f"invalid offset: {s} (expected an integer >= 0)")


# Validated list/export filters, shared so export mirrors list exactly.
@dataclass
class ParsedFilters:
    statuses: list[str] = field(default_factory=list)
    priority: str | None = None
    ticket_type: str | None = None
    overdue: bool = False
    search_like: str | None = None


def parse_filters(params: TicketListParams) -> ParsedFilters:
    statuses: list[str] = []
    if params.status and params.status.strip():
        statuses = parse_status_filter(params.status.strip())
    # TBE-18: priority filter normalized (was case-sensitive exact).
    priority = None
    if params.priority and params.priority.strip():
        priority = validate_priority(params.priority.strip())
    ticket_type = None
    if params.ticket_type and params.ticket_type.strip():
        ticket_type = validate_ticket_type(params.ticket_type.strip())
    search_like = None
    if params.search and params.search.strip():
        search_like = f"%{escape_like(params.search.strip())}%"
    return ParsedFilters(
        statuses=statuses,
        priority=priority,
        ticket_type=ticket_type,
        overdue=parse_overdue_filter(params.overdue),
        search_like=search_like,
    )


# Push the shared WHERE clauses (status/priority/type/overdue/search) plus,
# for non-staff callers, the requester-or-participant scope (TBE-06).
# `alias_binds` callers (count queries) pass the same filters — bind order is
# identical in both builders.
def push_filter_clauses(q: Sql, f: ParsedFilters, scope_actor: uuid.UUID | None) -> None:
    any_clause = False

    def and_(push: Sql) -> None:
        nonlocal any_clause
        if any_clause:
            push.push(" AND ")
        any_clause = True

    if f.statuses:
        and_(q)
        q.push("t.status = ANY(").bind(list(f.statuses)).push(")")
    if f.priority is not None:
        and_(q)
        q.push("t.priority = ").bind(f.priority)
    if f.ticket_type is not None:
        and_(q)
        if f.ticket_type == "SERVICE_REQUEST":
            # Match historical 'REQUEST' rows too (migration 0026 folds them,
            # but the IN keeps working regardless).
            q.push("t.ticket_type IN ('SERVICE_REQUEST', 'REQUEST')")
        else:
            q.push("t.ticket_type = ").bind(f.ticket_type)
    if f.overdue:
        and_(q)
        q.push(
            "t.sla_due_at IS NOT NULL AND t.sla_due_at < NOW() "
            "AND t.status IN ('OPEN', 'IN_PROGRESS')"
        )
    if f.search_like is not None:
        and_(q)
        q.push("(t.title ILIKE ").bind(f.search_like).push(" ESCAPE '\\'")
        q.push(" OR t.ticket_number ILIKE ").bind(f.search_like).push(" ESCAPE '\\'")
        q.push(" OR t.description ILIKE ").bind(f.search_like).push(" ESCAPE '\\'")
        q.push(")")
    # TBE-06 + R4-BE-01 (#315): non-staff see only tickets they filed, are
    # assigned to, have commented on, or were mentioned in. Staff see all.
    if scope_actor is not None:
        and_(q)
        push_visibility_scope(q, "t", scope_actor)
    if not any_clause:
        q.push("1 = 1")


# R4-BE-01 (#315) + R4-BE-02 (#316) + R4-CT-02 (#320): the shared non-staff
# ticket-visibility predicate — requester, assignee, any prior commenter,
# or any user mentioned in a comment on the ticket (mentioned users receive
# the ticket title + full comment body, so they must be able to open it).
# Pushes `(alias.requester_id = $n OR alias.assignee_id = $n OR EXISTS (...))`
# with the actor UUID bound 3× and the actor UUID string bound once for the
# JSONB `?` containment check against `ticket_comments.mentions` (a JSON
# array of UUID strings). `alias` is a hardcoded internal literal at every
# call site ("t"), never user input; the actor is always a bound parameter.
# Callers compose it with AND/WHERE as needed — this pushes no leading AND.
def push_visibility_scope(q: Sql, alias: str, actor: uuid.UUID) -> None:
    q.push(f"({alias}.requester_id = ")
    q.bind(actor)
    q.push(f" OR {alias}.assignee_id = ")
    q.bind(actor)
    q.push(
        f" OR EXISTS (SELECT 1 FROM ticket_comments c WHERE c.ticket_id = {alias}.id "
        "AND (c.author_id = ",
    )
    q.bind(actor)
    q.push(" OR c.mentions ? ")
    q.bind(str(actor))
    q.push(")))")


push_ticket_visibility_scope = push_visibility_scope


# TBE-06: single-ticket visibility for non-staff (requester, assignee,
# prior commenter, or mentioned user — R4-BE-01 #315). Returns 404 — never
# 403 — so outsiders can't probe for ticket existence. Staff always pass.
# Shared by get + comments + timeline + attachment download.
def ensure_visible(db: Db | Tx, ticket_id: uuid.UUID, actor: uuid.UUID, role: str) -> None:
    if role_tiers.is_staff(role):
        return
    visible = db.scalar(
        "SELECT EXISTS(SELECT 1 FROM tickets t WHERE t.id = $1 "
        "AND (t.requester_id = $2 OR t.assignee_id = $2 "
        "OR EXISTS (SELECT 1 FROM ticket_comments c WHERE c.ticket_id = t.id "
        "AND (c.author_id = $2 OR c.mentions ? $3))))",
        ticket_id, actor, str(actor),
    )
    if not visible:
        raise not_found("ticket not found")


ensure_ticket_visible = ensure_visible


# TBE-26: map FK races (user/asset deleted between the EXISTS check and the
# write) to 422 instead of 500 — the users.rs constraint-mapping pattern,
# with the ticket-API status code.
def map_fk_violation(err: Exception) -> AppError:
    diag = getattr(err, "diag", None)
    constraint = getattr(diag, "constraint_name", None) or ""
    is_fk = getattr(err, "sqlstate", None) == "23503" or "fkey" in constraint
    if is_fk:
        return AppError(422, "referenced user or asset no longer exists")
    log.error("database error: %s", (diag and diag.message_primary) or type(err).__name__)
    return AppError(500, "internal server error")


# TBE-29: requester must exist and be active.
def check_requester(db: Db | Tx, user_id: uuid.UUID) -> None:
    row = db.fetch_optional("SELECT role, active FROM users WHERE id = $1", user_id)
    if row is None:
        raise AppError(422, "requester not found")
    if not row["active"]:
        raise AppError(422, "requester is inactive")


# TBE-29: assignee must exist, be active, and be staff (an EMPLOYEE assignee
# can't action the ticket — no staff mutation rights).
def check_assignee(db: Db | Tx, user_id: uuid.UUID) -> None:
    row = db.fetch_optional("SELECT role, active FROM users WHERE id = $1", user_id)
    if row is None:
        raise AppError(422, "assignee not found")
    if not row["active"]:
        raise AppError(422, "assignee is inactive")
    if not role_tiers.is_staff(row["role"]):
        raise AppError(422, "assignee must be an IT support engineer or admin")


# Status transition whitelist: OPEN→[IN_PROGRESS,CLOSED], IN_PROGRESS→[RESOLVED,OPEN],
# RESOLVED→[CLOSED,OPEN], CLOSED→[OPEN].
#
# TBE-35: the missing OPEN→RESOLVED and IN_PROGRESS→CLOSED direct jumps are
# deliberate product behavior (two-step resolution: work must pass through
# IN_PROGRESS, and closure of resolved work is an explicit second step), not
# an omission — keep this whitelist as-is.
def allowed_transitions(from_status: str) -> tuple[str, ...]:
    return {
        "OPEN": ("IN_PROGRESS", "CLOSED"),
        "IN_PROGRESS": ("RESOLVED", "OPEN"),
        "RESOLVED": ("CLOSED", "OPEN"),
        "CLOSED": ("OPEN",),
    }.get(from_status, ())


# Ticket number generation: MAX(numeric suffix) + 1 → `INC-{:04}`,
# retrying on unique-violation races. (The insert-side retry loop lives in
# routes/tickets.rs:1324+ and ports with the tickets module.)
def next_ticket_number(tx: Tx) -> str:
    next_num = tx.scalar(
        "SELECT COALESCE(MAX((substring(ticket_number FROM '([0-9]+)$'))::bigint), COUNT(*)) + 1 FROM tickets",
    )
    return f"INC-{next_num:04d}"


allocate_next_ticket_number = next_ticket_number
