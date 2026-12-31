"""Port of backend/src/routes/reports.rs (slices 37-186, 188-296, 298-383,
387-521, 525-585, 587-677, 679-805)."""
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime

from fastapi import APIRouter
from pydantic import BaseModel, Field

from itms import role_tiers
from itms.app import Mount
from itms.auth_ctx import ME, STAFF, Principal
from itms.db import DB, Db, Sql
from itms.errors import AppError, not_found
from itms.shared.ticket_rules import normalize_ticket_type, push_visibility_scope
from itms.util import format_money, rround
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


def date_cell(d) -> str | None:
    return d.strftime("%Y-%m-%d") if d is not None else None


def opt_money(v: float | None):
    return v


# Solved-events CTE shared by the two dated reports (window bound by $1).
SOLVED_CTE = """WITH solved AS ( \
     SELECT t.assignee_id, t.ticket_type, t.created_at AS ticket_created, \
            a.created_at AS resolved_at, t.sla_due_at \
     FROM audit_logs a JOIN tickets t ON t.id = a.target_id \
     WHERE a.action = 'TICKET_STATUS' AND a.target_type = 'ticket' \
       AND (a.diff->>'to' = 'RESOLVED' \
            OR (a.diff->>'to' = 'CLOSED' AND a.diff->>'from' IS DISTINCT FROM 'RESOLVED')) \
       AND a.created_at::date >= CURRENT_DATE - ($1 - 1) \
 ) """


@router.get("/{id}", dependencies=[STAFF])
def report_by_id(id: str, params: ReportParams = query(ReportParams), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    # GET /api/v1/reports/{id}?days=7|28 — unknown id 404 (checked before the
    # days parse, so a bad id never masks as a days error and vice versa is
    # impossible: a known id with bad days is 422).
    meta = next((m for m in REPORT_METAS if m.id == id), None)
    if meta is None:
        raise not_found("unknown report")
    days = parse_days(params.days)
    columns, rows, summary = run_report(db, meta.id, days)
    today = datetime.now(UTC).date()
    generated_for = (
        f"Last {days} days, up to {today.strftime('%-d %b %Y')}"
        if meta.dated else f"As of {today.strftime('%-d %b %Y')}")
    return JsonOut({
        "id": meta.id,
        "title": meta.title,
        "about": meta.about,
        "group": meta.group,
        "dated": meta.dated,
        "columns": [{"name": c.name, "type": c.col_type} for c in columns],
        "rows": rows,
        "summary": summary,
        "generated_for": generated_for,
    })


def run_report(db: Db, id: str, days: int):
    # Report bodies are appended below, one per slice (298-805).
    if id == "team-performance":
        return team_performance(db, days)
    if id == "problem-types":
        return problem_types(db, days)
    if id == "asset-register":
        return asset_register(db)
    if id == "replacement-plan":
        return replacement_plan(db)
    if id == "license-usage":
        return license_usage(db)
    if id == "leaver-check":
        return leaver_check(db)
    if id == "app-risk":
        return app_risk(db)
    raise not_found("unknown report")


def pct(on_time: int, with_sla: int):
    if with_sla == 0:
        return None
    return rround(on_time / with_sla * 100.0)


def median_cell(m: float | None):
    return None if m is None else rround(m)


def team_summary(global_agg: tuple) -> str:
    """One-sentence summary for team-performance. The on-time clause exists
    only when the denominator does: solved tickets carrying an
    `sla_due_at` (`with_sla`) — when none do, `pct` is Null (the column
    renders "–") and the summary must say there is no on-time data,
    never "0% on time" (that read as every ticket late)."""
    solved, _median, with_sla, on_time = global_agg
    if solved == 0:
        return "No tickets were solved in this period."
    solved_phrase = plural(solved, "ticket", "tickets")
    if with_sla == 0:
        return f"{solved_phrase} solved, with no on-time data."
    p = pct(on_time, with_sla)
    return f"{solved_phrase} solved, {0 if p is None else p}% on time."


def team_performance(db: Db, days: int):
    # Staff-tier users via the roles tier module (cache + legacy fallback),
    # never a literal role string in SQL.
    users = db.fetch_all("SELECT id, name, role FROM users WHERE active ORDER BY name ASC, id ASC")
    staff = [(u["id"], u["name"]) for u in users if role_tiers.is_staff(u["role"])]

    agg_rows = db.fetch_all(
        f"{SOLVED_CTE} "
        "SELECT assignee_id, COUNT(*)::int8 AS solved, "
        "percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (resolved_at - ticket_created)) / 3600.0) AS median_hours, "
        "(COUNT(*) FILTER (WHERE sla_due_at IS NOT NULL))::int8 AS with_sla, "
        "(COUNT(*) FILTER (WHERE sla_due_at IS NOT NULL AND resolved_at <= sla_due_at))::int8 AS on_time "
        "FROM solved WHERE assignee_id IS NOT NULL GROUP BY assignee_id",
        days)
    agg_by_id = {r["assignee_id"]: r for r in agg_rows}

    open_rows = db.fetch_all(
        "SELECT assignee_id, COUNT(*)::int8 AS c FROM tickets "
        "WHERE status NOT IN ('RESOLVED', 'CLOSED') AND assignee_id IS NOT NULL "
        "GROUP BY assignee_id")
    open_by_id = {r["assignee_id"]: r["c"] for r in open_rows}

    g = db.fetch_one(
        f"{SOLVED_CTE} "
        "SELECT COUNT(*)::int8 AS solved, "
        "percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (resolved_at - ticket_created)) / 3600.0) AS median_hours, "
        "(COUNT(*) FILTER (WHERE sla_due_at IS NOT NULL))::int8 AS with_sla, "
        "(COUNT(*) FILTER (WHERE sla_due_at IS NOT NULL AND resolved_at <= sla_due_at))::int8 AS on_time "
        "FROM solved",
        days)
    global_agg = (g["solved"], g["median_hours"], g["with_sla"], g["on_time"])

    rows = []
    for uid, name in staff:
        agg = agg_by_id.get(uid)
        if agg is None:
            solved, med, with_sla, on_time = 0, None, 0, 0
        else:
            solved, med, with_sla, on_time = agg["solved"], agg["median_hours"], agg["with_sla"], agg["on_time"]
        rows.append([
            name,
            solved,
            median_cell(med),
            pct(on_time, with_sla),
            open_by_id.get(uid, 0),
        ])

    summary = team_summary(global_agg)
    return (
        [
            col("Agent", "text"),
            col("Solved", "number"),
            col("Typical hours to solve (median)", "number"),
            col("Solved on time", "percent"),
            col("Open now", "number"),
        ],
        rows,
        summary,
    )


def problem_types(db: Db, days: int):
    NORM = "CASE WHEN ticket_type = 'REQUEST' THEN 'SERVICE_REQUEST' ELSE ticket_type END"
    norm_t = NORM.replace("ticket_type", "t.ticket_type")
    agg = db.fetch_all(
        f"{SOLVED_CTE} "
        f", types AS (SELECT DISTINCT {NORM} AS tt FROM tickets), "
        "solved_by_type AS ( "
        f"  SELECT {NORM} AS tt, COUNT(*)::int8 AS cnt, "
        "         percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (resolved_at - ticket_created)) / 3600.0) AS median_hours, "
        "         (COUNT(*) FILTER (WHERE sla_due_at IS NOT NULL))::int8 AS with_sla, "
        "         (COUNT(*) FILTER (WHERE sla_due_at IS NOT NULL AND resolved_at <= sla_due_at))::int8 AS on_time "
        "FROM solved GROUP BY 1 "
        ") "
        "SELECT types.tt AS tt, "
        f"       (SELECT COUNT(*)::int8 FROM tickets t WHERE {norm_t} = types.tt "
        "          AND t.created_at::date >= CURRENT_DATE - ($1 - 1)) AS opened, "
        "COALESCE(s.cnt, 0)::int8 AS solved, s.median_hours AS median_hours, "
        "COALESCE(s.with_sla, 0)::int8 AS with_sla, COALESCE(s.on_time, 0)::int8 AS on_time, "
        f"       (SELECT COUNT(*)::int8 FROM tickets t WHERE {norm_t} = types.tt "
        "          AND t.status NOT IN ('RESOLVED', 'CLOSED')) AS open_now, "
        f"       (SELECT COUNT(*)::int8 FROM tickets t WHERE {norm_t} = types.tt "
        "          AND t.sla_due_at IS NOT NULL AND t.sla_due_at < NOW() "
        "          AND t.status IN ('OPEN', 'IN_PROGRESS')) AS overdue_now "
        "FROM types LEFT JOIN solved_by_type s ON s.tt = types.tt "
        "ORDER BY opened DESC, types.tt ASC",
        days)

    rows = [
        [r["tt"], r["opened"], r["solved"], median_cell(r["median_hours"]), r["open_now"], r["overdue_now"]]
        for r in agg
    ]
    total_opened = sum(r["opened"] for r in agg)
    if total_opened == 0:
        summary = "No tickets were opened in this period."
    else:
        summary = f"{agg[0]['tt']} is the most common, with {agg[0]['opened']} of {total_opened} new tickets."
    return (
        [
            col("Type", "text"),
            col("Opened", "number"),
            col("Solved", "number"),
            col("Typical hours to solve (median)", "number"),
            col("Open now", "number"),
            col("Overdue now", "number"),
        ],
        rows,
        summary,
    )


def asset_register(db: Db):
    rows_data = db.fetch_all(
        "SELECT a.asset_tag AS asset_tag, a.category AS category, a.name AS name, "
        "a.serial_number AS serial_number, u.name AS owner, a.status AS status, "
        "a.purchase_date AS purchase_date, a.unit_cost::double precision AS unit_cost, "
        "a.warranty_expiry AS warranty_expiry "
        "FROM assets a LEFT JOIN users u ON u.id = a.assigned_to_user_id "
        "ORDER BY a.asset_tag ASC")
    total_cost = sum(r["unit_cost"] for r in rows_data if r["unit_cost"] is not None)
    rows = [
        [
            r["asset_tag"],
            r["category"],
            r["name"],
            r["serial_number"],
            r["owner"],
            r["status"],
            date_cell(r["purchase_date"]),
            opt_money(r["unit_cost"]),
            date_cell(r["warranty_expiry"]),
        ]
        for r in rows_data
    ]
    summary = f"{plural(len(rows), 'device', 'devices')} bought for {money_str(total_cost)}, including retired ones."
    return (
        [
            col("Tag", "text"),
            col("Category", "text"),
            col("Name", "text"),
            col("Serial", "text"),
            col("Assigned to", "text"),
            col("Status", "text"),
            col("Bought", "date"),
            col("Price", "money"),
            col("Cover ends", "date"),
        ],
        rows,
        summary,
    )


def replacement_plan(db: Db):
    rows_data = db.fetch_all(
        "SELECT a.asset_tag AS asset_tag, a.name AS name, u.name AS owner, a.expected_eol AS expected_eol, "
        "CASE WHEN a.warranty_expiry IS NULL THEN NULL "
        "     WHEN a.warranty_expiry < CURRENT_DATE THEN 'Expired' "
        "     WHEN a.warranty_expiry <= CURRENT_DATE + 90 THEN 'Ending soon' "
        "     ELSE 'Covered' END AS cover, "
        "a.unit_cost::double precision AS unit_cost "
        "FROM assets a LEFT JOIN users u ON u.id = a.assigned_to_user_id "
        "WHERE a.status <> 'RETIRED' AND a.expected_eol IS NOT NULL "
        "  AND a.expected_eol <= (CURRENT_DATE + INTERVAL '12 months')::date "
        "ORDER BY a.expected_eol ASC, a.asset_tag ASC")
    total_cost = sum(r["unit_cost"] for r in rows_data if r["unit_cost"] is not None)
    rows = [
        [
            r["asset_tag"],
            r["name"],
            r["owner"],
            date_cell(r["expected_eol"]),
            r["cover"],
            opt_money(r["unit_cost"]),
        ]
        for r in rows_data
    ]
    if not rows:
        summary = "No device is due for replacement."
    else:
        summary = (f"{plural(len(rows), 'device', 'devices')} to replace. "
                   f"They cost {money_str(total_cost)} when bought.")
    return (
        [
            col("Tag", "text"),
            col("Name", "text"),
            col("Assigned to", "text"),
            col("Replace by", "date"),
            col("Cover", "text"),
            col("Price when bought", "money"),
        ],
        rows,
        summary,
    )


def license_usage(db: Db):
    # Active licenses only (insights.rs license derivations); aging =
    # COALESCE(last_used_at, assigned_at) < NOW() - 60 days on active
    # allocations. Could save mirrors prototype seatsOf(): 0 when over
    # the limit, else (free + aging) × cost_per_seat.
    rows_data = db.fetch_all(
        "SELECT l.name AS name, l.seats_total AS seats_total, "
        "(SELECT COUNT(*) FROM license_allocations a "
        "  WHERE a.license_id = l.id AND a.revoked_at IS NULL)::int8 AS assigned, "
        "(SELECT COUNT(*) FROM license_allocations a "
        "  WHERE a.license_id = l.id AND a.revoked_at IS NULL "
        "    AND COALESCE(a.last_used_at, a.assigned_at) < NOW() - INTERVAL '60 days')::int8 AS aging, "
        "l.expiry_date AS expiry_date, "
        "(COALESCE(l.cost_per_seat, 0) * l.seats_total)::double precision AS yearly "
        "FROM licenses l WHERE l.active = TRUE "
        "ORDER BY l.name ASC")

    built = []  # (row, yearly, could_save, over)
    for r in rows_data:
        total = r["seats_total"]
        assigned = r["assigned"]
        aging = r["aging"]
        yearly_raw = r["yearly"]
        free = max(total - assigned, 0)
        over = max(assigned - total, 0)
        cost_per_seat = yearly_raw / total if total > 0 else 0.0
        could_save = 0.0 if over > 0 else (free + aging) * cost_per_seat
        built.append((
            [
                r["name"],
                total,
                assigned,
                aging,
                free,
                over,
                date_cell(r["expiry_date"]),
                yearly_raw,
                could_save,
            ],
            yearly_raw,
            could_save,
            over,
        ))
    built.sort(key=lambda b: (-b[2], b[0][0]))
    total_yearly = sum(b[1] for b in built)
    total_saving = sum(b[2] for b in built)
    over_count = sum(1 for b in built if b[3] > 0)
    if over_count > 0:
        over_phrase = f" {plural(over_count, 'license is', 'licenses are')} over the paid limit."
    else:
        over_phrase = " None are over the paid limit."
    summary = (f"{money_str(total_yearly)} a year, of which {money_str(total_saving)} "
               f"could be saved on free or aging (60+ days) seats.{over_phrase}")
    return (
        [
            col("License", "text"),
            col("Paid seats", "number"),
            col("Assigned", "number"),
            col("Aging 60d+", "number"),
            col("Free", "number"),
            col("Over limit", "number"),
            col("Renews", "date"),
            col("Yearly cost", "money"),
            col("Could save", "money"),
        ],
        [b[0] for b in built],
        summary,
    )


def leaver_check(db: Db):
    rows_data = db.fetch_all(
        "SELECT e.person_name AS person_name, e.start_date AS start_date, "
        "(COUNT(*) FILTER (WHERE t.status <> 'DONE' AND t.category = 'ASSET'))::int8 AS assets, "
        "(COUNT(*) FILTER (WHERE t.status <> 'DONE' AND t.category IN ('LICENSE', 'ACCESS')))::int8 AS access, "
        "(COUNT(*) FILTER (WHERE t.status <> 'DONE' "
        "                    AND t.category NOT IN ('ASSET', 'LICENSE', 'ACCESS')))::int8 AS other "
        "FROM onboarding_events e LEFT JOIN onboarding_tasks t ON t.event_id = e.id "
        "WHERE e.event_type = 'OFFBOARDING' "
        "GROUP BY e.id, e.person_name, e.start_date "
        "ORDER BY e.start_date ASC NULLS LAST, e.person_name ASC, e.id ASC")
    today = datetime.now(UTC).date()
    late = 0
    rows = []
    for r in rows_data:
        open_count = r["assets"] + r["access"] + r["other"]
        if open_count == 0:
            result = "Complete"
        elif r["start_date"] is not None and r["start_date"] < today:
            late += 1
            result = "Late"
        else:
            result = "In progress"
        rows.append([
            r["person_name"],
            date_cell(r["start_date"]),
            r["assets"],
            r["access"],
            r["other"],
            result,
        ])
    if late > 0:
        summary = f"{plural(late, 'person has', 'people have')} left with steps still open."
    else:
        summary = "Nobody has left with steps still open."
    return (
        [
            col("Person", "text"),
            col("Last day", "date"),
            col("Assets to collect", "number"),
            col("Access to remove", "number"),
            col("Other steps", "number"),
            col("Result", "text"),
        ],
        rows,
        summary,
    )


def app_risk(db: Db):
    rows_data = db.fetch_all(
        "SELECT a.name AS name, a.purpose AS purpose, a.uses_ai AS uses_ai, a.risk AS risk, "
        "a.risk_note AS risk_note, a.status AS status, a.users_count AS users_count, "
        "(a.monthly_cost::double precision * 12) AS yearly, u.name AS owner "
        "FROM discovered_apps a LEFT JOIN users u ON u.id = a.owner_id "
        "ORDER BY CASE a.risk WHEN 'HIGH' THEN 0 WHEN 'MEDIUM' THEN 1 ELSE 2 END ASC, "
        "         a.name ASC, a.id ASC")
    waiting = sum(1 for r in rows_data if r["status"] in ("NEW", "IN_REVIEW"))
    rows = [
        [
            r["name"],
            r["purpose"],
            "Yes" if r["uses_ai"] else "No",
            r["risk"],
            r["risk_note"],
            r["status"],
            r["users_count"],
            r["yearly"],
            r["owner"],
        ]
        for r in rows_data
    ]
    summary = f"{waiting} of {len(rows)} apps still need a decision."
    return (
        [
            col("App", "text"),
            col("Purpose", "text"),
            col("Uses AI", "text"),
            col("Risk", "text"),
            col("Concern", "text"),
            col("Decision", "text"),
            col("People", "number"),
            col("Yearly spend", "money"),
            col("Owner", "text"),
        ],
        rows,
        summary,
    )
