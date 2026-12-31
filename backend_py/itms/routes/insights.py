"""Port of backend/src/routes/insights.rs (slices 31-164, 166-189, 206-457,
459-524, 594-607, 609-771).

Opus B2 (#443): insights endpoints for the Opus Today / Dashboard views.
Rules mirror the prototype's `attention()` over ITMS tables. Both endpoints
are staff-tier. The licenses honesty note (savings basis) is mirrored in
`_licenses` below.
"""
from dataclasses import dataclass
from datetime import date

from fastapi import APIRouter
from pydantic import BaseModel

from itms.app import Mount
from itms.auth_ctx import STAFF
from itms.db import DB, Db
from itms.errors import AppError
from itms.util import format_money, normalize_currency, rround
from itms.wire import JsonOut

router = APIRouter()
MOUNTS = [Mount("/insights", router)]


# ── shared formatting (prototype domain.ts helpers) ─────────────────────────


def plural(n: int, one: str, many: str) -> str:
    """Callers pass the full plural word ("seats", "people", "steps")."""
    return f"{n} {one}" if n == 1 else f"{n} {many}"


def relative_days(days_until: int) -> str:
    """Prototype `relative()`: "today" / "in 4 days" / "12 days ago",
    collapsing >60 days into rounded months."""
    if days_until == 0:
        return "today"
    n = abs(days_until)
    if n > 60:
        span = plural(rround(n / 30.4), "month", "months")
    else:
        span = plural(n, "day", "days")
    return f"in {span}" if days_until > 0 else f"{span} ago"


def fmt_short(d: date) -> str:
    """Day-first short date: "24 Dec" (no year, en-GB — matches reports.rs)."""
    return f"{d.day} {d.strftime('%b')}"


def fmt_money_currency(n: float, currency: str) -> str:
    """Money string in the licence's own currency (util.format_money)."""
    return format_money(n, currency)


def lower_first(s: str) -> str:
    return s[0].lower() + s[1:] if s else ""


def encode_query_value(s: str) -> str:
    """Minimal percent-encoding for a query-string value."""
    out = []
    for b in s.encode():
        c = chr(b)
        if c.isascii() and (c.isalnum() or c in "-_.~"):
            out.append(c)
        else:
            out.append(f"%{b:02X}")
    return "".join(out)


# ── GET /today shapes ────────────────────────────────────────────────────────
# TodayItem serialises savings/savings_currency/savings_basis only when set
# (serde skip_serializing_if = "Option::is_none"); the dicts built by
# `item()` / `_licenses()` mirror that exactly.


@dataclass
class Scored:
    """Internal ordering holder: topic order is fixed by concatenation in
    the handler, `due` breaks ties inside a topic (ascending, NULLs last)."""
    due: date | None
    item: dict


def sort_scored(v: list[Scored]) -> list[dict]:
    # Option's own ordering puts None FIRST; the contract here is NULLs
    # last, so compare explicitly instead of sort_by_key. Rust's sort_by
    # is stable; Python's sorted is too.
    ordered = sorted(v, key=lambda s: (s.due is None, s.due or date.min))
    return [s.item for s in ordered]


def item(key, topic: str, title: str, why: str, action: str, link: str,
         due: date | None) -> Scored:
    return Scored(due, {
        "key": str(key),
        "topic": topic,
        "title": title,
        "why": why,
        "action": action,
        "link": link,
    })


# Rust row tuples (dict rows in Python, aliased in each SELECT):
#   TicketRow   = (Uuid, String, String, bool, Option<DateTime<Utc>>)
#   LicenseRow  = (Uuid, String, i32, f64, Option<NaiveDate>, String,
#                  i64, i64, i64, Option<i32>)
#   WarrantyRow = (Uuid, String, String, String, Option<String>, NaiveDate, i32)


def _people(db: Db) -> list[Scored]:
    # PEOPLE — prototype: Leaver with daysUntil <= 3 and open steps.
    # ITMS spelling: event_type 'OFFBOARDING', start_date is the last day.
    rows = db.fetch_all(
        "SELECT e.id, e.person_name, e.start_date, "
        "(e.start_date - CURRENT_DATE)::int AS days_until, "
        "(SELECT COUNT(*) FROM onboarding_tasks t "
        "  WHERE t.event_id = e.id AND t.status <> 'DONE') AS steps_left "
        "FROM onboarding_events e "
        "WHERE e.event_type = 'OFFBOARDING' AND e.status = 'OPEN' "
        "  AND e.start_date IS NOT NULL AND e.start_date <= CURRENT_DATE + 3 "
        "ORDER BY e.start_date ASC")
    out = []
    for r in rows:
        if not r["steps_left"] > 0:
            continue
        was = "was " if r["days_until"] < 0 else ""
        out.append(item(
            r["id"], "PEOPLE",
            f"Finish offboarding {r['person_name']}",
            f"Last day {was}{relative_days(r['days_until'])}, "
            f"{plural(r['steps_left'], 'step', 'steps')} left",
            "Open checklist",
            f"/onboarding?tab=OFFBOARDING&open={r['id']}",
            r["start_date"]))
    return out


def _tickets(db: Db) -> list[Scored]:
    # TICKETS — prototype slaOf(): Overdue, or Due today && Urgent. The
    # card spec narrows the due-today arm to HIGH priority. Overdue reuses
    # the existing definition (dashboard.rs tickets overdue count /
    # tickets.rs ?overdue= filter): sla_due_at < NOW() — never recompute
    # SLA policy here.
    rows = db.fetch_all(
        "SELECT t.id, t.title, COALESCE(u.name, 'Requester') AS requester_name, "
        "(t.sla_due_at < NOW()) AS overdue, t.sla_due_at "
        "FROM tickets t LEFT JOIN users u ON u.id = t.requester_id "
        "WHERE t.status NOT IN ('RESOLVED', 'CLOSED') AND t.sla_due_at IS NOT NULL "
        "  AND (t.sla_due_at < NOW() "
        "       OR (t.priority = 'HIGH' AND t.sla_due_at::date = CURRENT_DATE)) "
        "ORDER BY t.sla_due_at ASC")
    out = []
    for r in rows:
        due_at = r["sla_due_at"]
        due = due_at.date() if due_at is not None else None
        out.append(item(
            r["id"], "TICKETS", r["title"],
            f"{r['requester_name']}, {'reply overdue' if r['overdue'] else 'due today'}",
            "Reply",
            f"/tickets?open={r['id']}",
            due))
    return out


def _licenses(db: Db) -> tuple[list[Scored], bool, bool]:
    # LICENSES — prototype seatsOf(): over-limit wins; otherwise a renewal
    # within 30 days with (free + inactive) savings fires the trim item.
    # Inactive = COALESCE(last_used_at, assigned_at) older than 60 days.
    # Returns (items, trim_any, trim_all_unused) for the top-level basis:
    # "unused" only if ≥1 trim item fired and every trim item is "unused".
    rows = db.fetch_all(
        "SELECT l.id, l.name, l.seats_total, "
        "COALESCE(l.cost_per_seat, 0)::double precision AS cost_per_seat, "
        "l.expiry_date, COALESCE(l.currency, '') AS currency, "
        "(SELECT COUNT(*) FROM license_allocations a "
        "  WHERE a.license_id = l.id AND a.revoked_at IS NULL) AS used, "
        "(SELECT COUNT(*) FROM license_allocations a "
        "  WHERE a.license_id = l.id AND a.revoked_at IS NULL "
        "    AND COALESCE(a.last_used_at, a.assigned_at) < NOW() - INTERVAL '60 days') AS inactive, "
        "(SELECT COUNT(*) FROM license_allocations a "
        "  WHERE a.license_id = l.id AND a.revoked_at IS NULL "
        "    AND a.last_used_at IS NOT NULL "
        "    AND a.last_used_at < NOW() - INTERVAL '60 days') AS inactive_unused, "
        "(l.expiry_date - CURRENT_DATE)::int AS days_until_expiry "
        "FROM licenses l WHERE l.active = TRUE "
        "ORDER BY l.expiry_date ASC NULLS LAST, l.name ASC")
    trim_any = False
    trim_all_unused = True
    out = []
    for r in rows:
        total = r["seats_total"]
        used = r["used"]
        inactive = r["inactive"]
        inactive_unused = r["inactive_unused"]
        expiry = r["expiry_date"]
        currency = r["currency"]
        over = max(used - total, 0)
        if over > 0:
            out.append(item(
                r["id"], "LICENSES",
                f"{r['name']} is {plural(over, 'seat', 'seats')} over",
                f"{used} people assigned to {total} paid seats",
                "Fix seats",
                f"/licenses?open={r['id']}",
                expiry))
            continue
        free = max(total - used, 0)
        saving = (free + inactive) * r["cost_per_seat"]
        # Prototype: renewal today..today+30 (daysUntil >= 0 && <= 30),
        # delta computed in SQL against CURRENT_DATE like every other rule.
        days_until_expiry = r["days_until_expiry"]
        renews_soon = days_until_expiry is not None and 0 <= days_until_expiry <= 30
        if saving > 0.0 and renews_soon:
            # The saving counts free + ALL inactive seats, so "unused"
            # is honest only when every inactive seat has last_used_at
            # evidence. Free-only (inactive == inactive_unused == 0)
            # satisfies that vacuously; a mixed license does not.
            basis = "unused" if inactive_unused == inactive else "assigned"
            trim_any = True
            if basis != "unused":
                trim_all_unused = False
            renews = fmt_short(expiry) if expiry is not None else ""
            if basis == "unused":
                why = (f"Renews {renews}, {fmt_money_currency(saving, currency)} "
                       "a year on unused seats")
            else:
                why = (f"Renews {renews}, {fmt_money_currency(saving, currency)} "
                       "a year on seats assigned over 60 days ago")
            s = item(
                r["id"], "LICENSES",
                f"Trim {r['name']} before it renews",
                why, "Review seats",
                f"/licenses?open={r['id']}",
                expiry)
            s.item["savings"] = saving
            s.item["savings_currency"] = normalize_currency(currency)
            s.item["savings_basis"] = basis
            out.append(s)
    return out, trim_any, trim_all_unused


def _warranty(db: Db) -> list[Scored]:
    # WARRANTY — prototype: active assets with 0 <= daysUntil <= 14.
    rows = db.fetch_all(
        "SELECT a.id, a.name, a.asset_tag, a.status, u.name AS owner_name, "
        "a.warranty_expiry, "
        "(a.warranty_expiry - CURRENT_DATE)::int AS days_until "
        "FROM assets a LEFT JOIN users u ON u.id = a.assigned_to_user_id "
        "WHERE a.status <> 'RETIRED' AND a.warranty_expiry IS NOT NULL "
        "  AND a.warranty_expiry >= CURRENT_DATE "
        "  AND a.warranty_expiry <= CURRENT_DATE + 14 "
        "ORDER BY a.warranty_expiry ASC, a.asset_tag ASC")
    out = []
    for r in rows:
        owner = r["owner_name"]
        why = f"{r['asset_tag']}, used by {owner}" if owner is not None else r["asset_tag"]
        out.append(item(
            r["id"], "WARRANTY",
            f"{r['name']} loses cover {relative_days(r['days_until'])}",
            why, "Extend or replace",
            f"/assets?search={encode_query_value(r['asset_tag'])}",
            r["warranty_expiry"]))
    return out


def _apps(db: Db) -> list[Scored]:
    # APPS — prototype: status New && risk High.
    rows = db.fetch_all(
        "SELECT id, name, users_count, risk_note FROM discovered_apps "
        "WHERE status = 'NEW' AND risk = 'HIGH' "
        "ORDER BY created_at ASC, name ASC")
    out = []
    for r in rows:
        users_phrase = plural(r["users_count"], "person", "people")
        note = r["risk_note"].strip()
        if not note:
            why = f"{users_phrase} using it"
        else:
            why = f"{users_phrase} using it, {lower_first(note)}"
        out.append(item(
            r["id"], "APPS",
            f"Decide on {r['name']}",
            why, "Review app",
            # The Opus apps page (F6) owns /apps; the open= deep link
            # mirrors /tickets?open= for that slice to consume.
            f"/apps?open={r['id']}",
            None))
    return out


def _upcoming(db: Db) -> list[dict]:
    """Next 14 days (inclusive), sorted by date: onboarding starts, license
    renewals, warranty expiries."""
    out: list[dict] = []

    rows = db.fetch_all(
        "SELECT id, event_type, person_name, start_date FROM onboarding_events "
        "WHERE status = 'OPEN' AND start_date IS NOT NULL "
        "  AND start_date >= CURRENT_DATE AND start_date <= CURRENT_DATE + 14 "
        "ORDER BY start_date ASC")
    for r in rows:
        if r["event_type"] == "OFFBOARDING":
            text = f"Last day for {r['person_name']}"
        else:
            text = f"{r['person_name']} starts"
        out.append({
            "date": r["start_date"],
            "kind": "ONBOARDING",
            "text": text,
            "link": f"/onboarding?tab={r['event_type']}&open={r['id']}",
        })

    rows = db.fetch_all(
        "SELECT id, name, expiry_date FROM licenses "
        "WHERE active = TRUE AND expiry_date IS NOT NULL "
        "  AND expiry_date >= CURRENT_DATE AND expiry_date <= CURRENT_DATE + 14 "
        "ORDER BY expiry_date ASC")
    for r in rows:
        out.append({
            "date": r["expiry_date"],
            "kind": "RENEWAL",
            "text": f"{r['name']} renews",
            "link": f"/licenses?open={r['id']}",
        })

    rows = db.fetch_all(
        "SELECT id, name, asset_tag, warranty_expiry FROM assets "
        "WHERE status <> 'RETIRED' AND warranty_expiry IS NOT NULL "
        "  AND warranty_expiry >= CURRENT_DATE "
        "  AND warranty_expiry <= CURRENT_DATE + 14 "
        "ORDER BY warranty_expiry ASC")
    for r in rows:
        out.append({
            "date": r["warranty_expiry"],
            "kind": "WARRANTY",
            "text": f"{r['name']} warranty ends",
            "link": f"/assets?search={encode_query_value(r['asset_tag'])}",
        })

    out.sort(key=lambda u: (u["date"], u["kind"], u["text"]))
    return out


@router.get("/today", dependencies=[STAFF])
def today(db: Db = DB):
    """GET /api/v1/insights/today — staff tier (route_layer)."""
    people = _people(db)
    tickets = _tickets(db)
    licenses, trim_any, trim_all_unused = _licenses(db)
    warranty = _warranty(db)
    apps = _apps(db)

    # Deterministic topic order: PEOPLE, TICKETS, LICENSES, WARRANTY, APPS,
    # then by due date ascending within each topic.
    items = []
    for block in (people, tickets, licenses, warranty, apps):
        items.extend(sort_scored(block))

    upcoming = _upcoming(db)

    # Basis behind every LICENSES saving in `items` (see module note):
    # "unused" only when there is ≥1 trim item and every trim item is
    # "unused", else "assigned".
    savings_basis = "unused" if trim_any and trim_all_unused else "assigned"
    return JsonOut({"items": items, "upcoming": upcoming,
                    "savings_basis": savings_basis})


# ── GET /overview ────────────────────────────────────────────────────────────


class OverviewParams(BaseModel):
    days: str | None = None


def parse_days(raw: str | None) -> int:
    """Resolved-window derivation shared by tickets_daily and
    tickets_by_type: the last `days` calendar days including today
    (dashboard velocity 7d = CURRENT_DATE-6 .. CURRENT_DATE)."""
    if raw is None:
        return 28
    if raw == "7":
        return 7
    if raw == "28":
        return 28
    raise AppError(422, "days must be one of: 7, 28")
