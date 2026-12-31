"""Port of backend/src/routes/reports.rs (slices 37-186, 188-296, 298-383,
387-521, 525-585, 587-677, 679-805)."""
import uuid
from dataclasses import dataclass
from datetime import datetime

from fastapi import APIRouter
from pydantic import BaseModel, Field

from itms import role_tiers
from itms.app import Mount
from itms.auth_ctx import ME, Principal
from itms.db import DB, Db, Sql
from itms.errors import AppError
from itms.shared.ticket_rules import normalize_ticket_type, push_visibility_scope
from itms.util import format_money
from itms.wire import JsonOut, QInt, project, query

router = APIRouter()
MOUNTS = [Mount("/reports", router)]


class RepeatIncident(BaseModel):
    title: str
    ticket_type: str = Field(serialization_alias="ticketType")
    count: int
    last_at: datetime = Field(serialization_alias="lastAt")
    asset_tag: str | None = Field(serialization_alias="assetTag")
    asset_id: uuid.UUID | None = Field(serialization_alias="assetId")
    ticket_numbers: list[str] = Field(serialization_alias="ticketNumbers")


class RepeatParams(BaseModel):
    days: QInt | None = None
    min_count: QInt | None = None
    ticket_type: str | None = None


@router.get("/repeat-incidents")
def repeat_incidents(me: Principal = ME, params: RepeatParams = query(RepeatParams), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    # GET /reports/repeat-incidents?days=90&min_count=2&ticket_type=
    # Groups OPEN+CLOSED tickets by lower(trim(title)) + asset; surfaces the
    # top recurring patterns (P2, problem-lite). No staff gate: non-staff
    # aggregate only over tickets visible to them (R4-BE-02, #316).
    days = max(7, min(730, params.days if params.days is not None else 90))
    min_count = max(2, min(50, params.min_count if params.min_count is not None else 2))
    qb = Sql(
        "SELECT lower(btrim(title)) AS title, mode() WITHIN GROUP (ORDER BY t.ticket_type) AS ticket_type, "
        "COUNT(*) AS count, MAX(t.created_at) AS last_at, a.asset_tag, t.asset_id, "
        "ARRAY_AGG(t.ticket_number ORDER BY t.created_at DESC) AS ticket_numbers "
        "FROM tickets t LEFT JOIN assets a ON a.id = t.asset_id")
    qb.push(" WHERE t.created_at >= NOW() - make_interval(days => ").bind(days).push(")")
    qb.push(" AND btrim(title) <> ''")
    tt = params.ticket_type.strip() if params.ticket_type is not None else None
    if tt is not None and tt != "" and tt != "ALL":
        # TBE-34: normalize like the ticket list (was case-sensitive exact).
        normalized = normalize_ticket_type(tt)
        if normalized == "SERVICE_REQUEST":
            # Match historical 'REQUEST' rows too.
            qb.push(" AND t.ticket_type IN ('SERVICE_REQUEST', 'REQUEST')")
        else:
            qb.push(" AND t.ticket_type = ").bind(normalized)
    # R4-BE-02 (#316): non-staff only aggregate over tickets visible to them
    # (same predicate as the ticket list, incl. mentioned — #315), so other
    # users' titles/numbers never leak through shared-title groups. Staff see
    # all rows. Aggregates are recomputed over the scoped rows by GROUP BY.
    if not role_tiers.is_staff(me.role):
        qb.push(" AND ")
        push_visibility_scope(qb, "t", me.id)
    qb.push(" GROUP BY lower(btrim(title)), t.asset_id, a.asset_tag "
            "HAVING COUNT(*) >= ").bind(min_count)
    qb.push(" ORDER BY count DESC, last_at DESC LIMIT 50")
    rows = db.fetch_all(qb.text, *qb.args)
    return JsonOut([project(RepeatIncident, r) for r in rows])


# ── Opus B3 (#444): report suite ─────────────────────────────────────────────
# GET /api/v1/reports/{id}?days=7|28 — staff-tier (route_layer require_staff,
# like insights.rs). Definitions mirror the prototype
# design/opus-prototype/src/lib/reports.ts, over ITMS tables:
# - "solved" reuses the dashboard velocity derivation verbatim
#   (dashboard.rs velocity + insights.rs overview): an audit_logs
#   TICKET_STATUS row to RESOLVED, or to CLOSED directly from a
#   non-RESOLVED status — a RESOLVED→CLOSED lifecycle counts once, at
#   resolution. Resolved-at is that audit row's created_at (tickets has
#   no resolved_at column).
# - "on time" reuses the prototype onTime() over sla_due_at (the ticket
#   SLA expiry dashboard/tickets overdue definitions are built on):
#   resolved_at <= sla_due_at, denominator = solved events that carry an
#   sla_due_at (NULL due → excluded, never silently counted late).
# - "open now" = status NOT IN ('RESOLVED','CLOSED') (insights
#   open_by_agent); "overdue now" = the dashboard definition
#   (sla_due_at < NOW() AND status IN ('OPEN','IN_PROGRESS')).
# - ticket_type grouping normalizes the legacy 'REQUEST' alias to
#   'SERVICE_REQUEST' (tickets.rs normalize_ticket_type boundary rule).
# - license aging reuses insights.rs: COALESCE(last_used_at,
#   assigned_at) older than 60 days — labelled "Aging 60d+", never
#   "unused" (assigned_at-only seats have no usage evidence).


@dataclass(frozen=True)
class ReportColumn:
    name: str
    col_type: str  # serialized as "type"


@dataclass(frozen=True)
class ReportMeta:
    id: str
    title: str
    about: str
    group: str
    dated: bool


REPORT_METAS = [
    ReportMeta("team-performance", "Team performance",
               "How many tickets each agent solved, how fast, and how many were on time.",
               "Tickets", True),
    ReportMeta("problem-types", "Problem types",
               "What people ask about most, to decide which help articles or fixes to work on.",
               "Tickets", True),
    ReportMeta("asset-register", "Asset register",
               "Every device with its owner, price and dates, for finance or an audit.",
               "Devices", False),
    ReportMeta("replacement-plan", "Replacement plan",
               "Devices to replace in the next 12 months, for next year's budget.",
               "Devices", False),
    ReportMeta("license-usage", "License use and savings",
               "Paid seats against people assigned, for renewals and software audits.",
               "Software", False),
    ReportMeta("leaver-check", "Leaver check",
               "Proof that devices came back and access was removed, for security reviews.",
               "People", False),
    ReportMeta("app-risk", "App risk register",
               "Apps found in expense claims and sign-ins, with the risk and the decision.",
               "Software", False),
]


class ReportParams(BaseModel):
    # Option<String> parsed by hand in Rust (parse_days): bad values are a
    # 422 JSON envelope from the handler, not an axum query rejection.
    days: str | None = None


def parse_days(raw: str | None) -> int:
    if raw is None or raw == "28":
        return 28
    if raw == "7":
        return 7
    raise AppError(422, "days must be one of: 7, 28")


def col(name: str, col_type: str) -> ReportColumn:
    return ReportColumn(name, col_type)


def money_str(n: float) -> str:
    """Backend money string for report summaries: INR by default (`₹` +
    en-IN grouping, 0 decimals when whole). Report columns carry no
    currency of their own, so INR is the documented default; amounts are
    never rendered as USD."""
    return format_money(n, None)


def plural(n: int, one: str, many: str) -> str:
    return f"{n} {one}" if n == 1 else f"{n} {many}"
