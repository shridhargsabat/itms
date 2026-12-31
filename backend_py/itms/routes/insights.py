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

from itms.app import Mount
from itms.util import format_money, rround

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
