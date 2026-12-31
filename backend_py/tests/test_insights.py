import datetime as dt
import uuid
from datetime import UTC

from itms.db import jsonb
from itms.errors import AppError
from itms.routes.insights import (
    encode_query_value,
    fmt_money_currency,
    fmt_short,
    item,
    lower_first,
    parse_days,
    plural,
    relative_days,
    sort_scored,
)
from itms.util import format_amount


def test_plural_and_relative_match_prototype():
    assert plural(1, "seat", "seats") == "1 seat"
    assert plural(2, "seat", "seats") == "2 seats"
    assert plural(1, "person", "people") == "1 person"
    assert plural(3, "person", "people") == "3 people"
    assert plural(1, "step", "steps") == "1 step"
    assert relative_days(0) == "today"
    assert relative_days(1) == "in 1 day"
    assert relative_days(4) == "in 4 days"
    assert relative_days(-1) == "1 day ago"
    assert relative_days(-12) == "12 days ago"
    # >60 days collapses to months (prototype domain.ts:33).
    assert relative_days(61) == "in 2 months"
    assert format_amount(12000.0, True) == "12,000"
    assert format_amount(999.0, True) == "999"
    # en-IN grouping (was en-US): 1,23,456 not 123,456.
    assert format_amount(123456.0, True) == "1,23,456"
    assert format_amount(1234567.0, False) == "1,234,567"
    # why-text rendering per licence currency.
    assert fmt_money_currency(1200.0, "INR") == "₹1,200"
    assert fmt_money_currency(1200.0, "") == "₹1,200"
    assert fmt_money_currency(1234567.0, "INR") == "₹12,34,567"
    assert fmt_money_currency(1234567.0, "USD") == "$1,234,567"
    assert fmt_money_currency(1234567.0, "EUR") == "EUR 12,34,567"
    assert fmt_money_currency(96.0, "EUR") == "EUR 96"
    assert fmt_short(dt.date(2026, 12, 24)) == "24 Dec"
    # Day-first, no leading zero (R21/D24): "9 Jan", never "Jan 9".
    assert fmt_short(dt.date(2027, 1, 9)) == "9 Jan"
    assert encode_query_value("AST 1/+") == "AST%201%2F%2B"
    assert lower_first("Uses SSO") == "uses SSO"
    assert lower_first("") == ""


def test_sort_scored_puts_none_last():
    def d(day):
        return dt.date(2026, 12, day)

    sorted_items = sort_scored([
        item("none1", "APPS", "none1", "w", "a", "/x", None),
        item("late", "APPS", "late", "w", "a", "/x", d(20)),
        item("early", "APPS", "early", "w", "a", "/x", d(10)),
        item("none2", "APPS", "none2", "w", "a", "/x", None),
        item("mid", "APPS", "mid", "w", "a", "/x", d(15)),
    ])
    assert [i["key"] for i in sorted_items] == ["early", "mid", "late", "none1", "none2"]


def test_overview_invalid_days_is_422():
    for bad in ("3", "0", "31", "abc", ""):
        try:
            parse_days(bad)
        except AppError as e:
            assert e.status == 422, f"days={bad!r}"
            assert e.message == "days must be one of: 7, 28"
        else:
            raise AssertionError(f"days={bad!r} must be rejected")


def test_overview_window_parse_defaults_to_28():
    assert parse_days(None) == 28
    assert parse_days("7") == 7
    assert parse_days("28") == 28


URL = "/api/v1/insights"


def _mk_user(db, marker, label, name, role, dept):
    return db.scalar(
        "INSERT INTO users (name, email, role, department, password_hash, active) "
        "VALUES ($1, $2, $3, $4, 'test-hash', TRUE) RETURNING id",
        name, f"ins-{label}-{marker}@example.com", role, dept)


def _last_weekday():
    """Most recent weekday (Mon–Fri) on or before today (UTC) — always
    inside a 7-day window, so tickets_daily assertions are weekday-safe."""
    d = dt.datetime.now(UTC).date()
    while d.weekday() >= 5:
        d -= dt.timedelta(days=1)
    return d


def _seed(db, marker):
    """Seed marker rows for every today/overview rule + decoys (Rust
    insights_today_and_overview_rules seeding). Returns a namespace dict."""
    s = {"marker": marker, "weekday": _last_weekday(),
         "hour": dt.datetime.now(UTC).hour}
    s["req_name"] = f"Ins Req {marker}"
    s["requester"] = _mk_user(db, marker, "req", s["req_name"], "EMPLOYEE", "Ops")
    s["agent_name"] = f"Ins Agent {marker}"
    s["agent_dept"] = f"INSDEPT{marker}"
    s["agent"] = _mk_user(db, marker, "agent", s["agent_name"], "AGENT", s["agent_dept"])
    s["user2"] = _mk_user(db, marker, "u2", "Ins U2", "EMPLOYEE", "Ops")
    s["user3"] = _mk_user(db, marker, "u3", "Ins U3", "EMPLOYEE", "Ops")

    # ── tickets: overdue fires (any priority), HIGH due-today fires,
    # unique-type pair created on `weekday` assigned to the agent.
    s["overdue_title"] = f"Overdue ticket {marker}"
    db.execute(
        "INSERT INTO tickets (ticket_number, title, description, requester_id, status, priority, sla_due_at) "
        "VALUES ($1, $2, 'd', $3, 'OPEN', 'MEDIUM', NOW() - INTERVAL '1 hour')",
        f"INCINS{marker}O", s["overdue_title"], s["requester"])
    s["due_today_title"] = f"Due today ticket {marker}"
    if s["hour"] < 22:
        db.execute(
            "INSERT INTO tickets (ticket_number, title, description, requester_id, status, priority, sla_due_at) "
            "VALUES ($1, $2, 'd', $3, 'OPEN', 'HIGH', (date_trunc('day', NOW()) + INTERVAL '23 hours'))",
            f"INCINS{marker}D", s["due_today_title"], s["requester"])
    # Decoys: resolved-but-overdue, HIGH due tomorrow, MEDIUM due in 2d.
    for suffix, title, status, priority, sla in [
        ("R", f"Resolved decoy {marker}", "RESOLVED", "HIGH", "NOW() - INTERVAL '1 hour'"),
        ("T", f"Tomorrow decoy {marker}", "OPEN", "HIGH", "NOW() + INTERVAL '1 day'"),
        ("F", f"Future decoy {marker}", "OPEN", "MEDIUM", "NOW() + INTERVAL '2 days'"),
    ]:
        db.execute(
            "INSERT INTO tickets (ticket_number, title, description, requester_id, status, priority, sla_due_at) "
            f"VALUES ($1, $2, 'd', $3, '{status}', '{priority}', {sla})",
            f"INCINS{marker}{suffix}", title, s["requester"])
    # tickets_ticket_type_check (0026) limits types to a fixed enum,
    # so the by-type assertion uses a baseline delta on CHANGE.
    s["uniq_type"] = "CHANGE"
    s["daily_ticket"] = None
    for i in range(2):
        tid = db.scalar(
            "INSERT INTO tickets (ticket_number, title, description, requester_id, assignee_id, ticket_type, status, created_at) "
            "VALUES ($1, $2, 'd', $3, $4, $5, 'OPEN', ($6::date + INTERVAL '10 hours')) RETURNING id",
            f"INCINS{marker}U{i}", f"Uniq type ticket {marker} {i}",
            s["requester"], s["agent"], s["uniq_type"], s["weekday"])
        if i == 0:
            s["daily_ticket"] = tid
    # RESOLVED then CLOSED on the same weekday: velocity derivation
    # (and therefore insights `solved`) counts exactly one.
    for from_, to, hrs in [("OPEN", "RESOLVED", 11), ("RESOLVED", "CLOSED", 12)]:
        db.execute(
            "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff, created_at) "
            "VALUES ($1, 'TICKET_STATUS', 'ticket', $2, $3, ($4::date + ($5 || ' hours')::interval))",
            s["agent"], s["daily_ticket"], jsonb({"from": from_, "to": to}),
            s["weekday"], str(hrs))

    # ── onboarding: leaver ≤3d with steps fires; far leaver, done
    # leaver and joiner are PEOPLE decoys (joiner still upcoming).
    s["leaver_name"] = f"Leaver Fire {marker}"
    s["leaver_id"] = db.scalar(
        "INSERT INTO onboarding_events (event_type, person_name, person_email, start_date) "
        "VALUES ('OFFBOARDING', $1, $2, CURRENT_DATE + 2) RETURNING id",
        s["leaver_name"], f"leaver-fire-{marker}@example.com")
    for title, status in [("step a", "PENDING"), ("step b", "PENDING"), ("step c", "DONE")]:
        db.execute(
            "INSERT INTO onboarding_tasks (event_id, title, category, status) VALUES ($1, $2, 'OTHER', $3)",
            s["leaver_id"], f"{title} {marker}", status)
    far_leaver = db.scalar(
        "INSERT INTO onboarding_events (event_type, person_name, person_email, start_date) "
        "VALUES ('OFFBOARDING', $1, $2, CURRENT_DATE + 10) RETURNING id",
        f"Leaver Far {marker}", f"leaver-far-{marker}@example.com")
    db.execute("INSERT INTO onboarding_tasks (event_id, title, category, status) VALUES ($1, 'far step', 'OTHER', 'PENDING')", far_leaver)
    done_leaver = db.scalar(
        "INSERT INTO onboarding_events (event_type, person_name, person_email, start_date) "
        "VALUES ('OFFBOARDING', $1, $2, CURRENT_DATE + 1) RETURNING id",
        f"Leaver Done {marker}", f"leaver-done-{marker}@example.com")
    db.execute("INSERT INTO onboarding_tasks (event_id, title, category, status) VALUES ($1, 'done step', 'OTHER', 'DONE')", done_leaver)
    s["joiner_name"] = f"Joiner Soon {marker}"
    s["joiner_id"] = db.scalar(
        "INSERT INTO onboarding_events (event_type, person_name, person_email, start_date) "
        "VALUES ('ONBOARDING', $1, $2, CURRENT_DATE + 5) RETURNING id",
        s["joiner_name"], f"joiner-{marker}@example.com")
    db.execute("INSERT INTO onboarding_tasks (event_id, title, category, status) VALUES ($1, 'join step', 'OTHER', 'PENDING')", s["joiner_id"])

    # ── licenses: over-limit, trim (assigned basis), trim (unused
    # basis), trim (mixed evidence → assigned), trim (free-only →
    # unused), far-expiry decoy, department-cost license, inactive
    # department decoy, commitment license (expiry in month+2,
    # renewal_cost set).
    s["over_id"] = db.scalar(
        "INSERT INTO licenses (name, seats_total, cost_per_seat, expiry_date) "
        "VALUES ($1, 1, 100, CURRENT_DATE + 200) RETURNING id", f"OverLic {marker}")
    for u in (s["user2"], s["user3"]):
        db.execute("INSERT INTO license_allocations (license_id, user_id) VALUES ($1, $2)", s["over_id"], u)
    s["trim_id"] = db.scalar(
        "INSERT INTO licenses (name, seats_total, cost_per_seat, expiry_date) "
        "VALUES ($1, 3, 10, CURRENT_DATE + 10) RETURNING id", f"TrimLic {marker}")
    db.execute(
        "INSERT INTO license_allocations (license_id, user_id, assigned_at) "
        "VALUES ($1, $2, NOW() - INTERVAL '61 days')", s["trim_id"], s["user2"])
    s["unused_id"] = db.scalar(
        "INSERT INTO licenses (name, seats_total, cost_per_seat, expiry_date) "
        "VALUES ($1, 2, 50, CURRENT_DATE + 20) RETURNING id", f"UnusedLic {marker}")
    db.execute(
        "INSERT INTO license_allocations (license_id, user_id, assigned_at, last_used_at) "
        "VALUES ($1, $2, NOW() - INTERVAL '90 days', NOW() - INTERVAL '61 days')",
        s["unused_id"], s["user3"])
    # MixedLic: 2 inactive seats, only 1 with last_used_at evidence
    # (inactive=2, inactive_unused=1) → basis must be "assigned".
    s["mixed_id"] = db.scalar(
        "INSERT INTO licenses (name, seats_total, cost_per_seat, expiry_date) "
        "VALUES ($1, 4, 10, CURRENT_DATE + 12) RETURNING id", f"MixedLic {marker}")
    db.execute(
        "INSERT INTO license_allocations (license_id, user_id, assigned_at) "
        "VALUES ($1, $2, NOW() - INTERVAL '61 days')", s["mixed_id"], s["user2"])
    db.execute(
        "INSERT INTO license_allocations (license_id, user_id, assigned_at, last_used_at) "
        "VALUES ($1, $2, NOW() - INTERVAL '90 days', NOW() - INTERVAL '61 days')",
        s["mixed_id"], s["user3"])
    # FreeOnlyLic: no allocations at all (inactive=0,
    # inactive_unused=0) → basis "unused", saving is free seats only.
    db.scalar(
        "INSERT INTO licenses (name, seats_total, cost_per_seat, expiry_date) "
        "VALUES ($1, 3, 20, CURRENT_DATE + 15) RETURNING id", f"FreeOnlyLic {marker}")
    # FarLic carries no cost_per_seat: outside the 30d trim window it
    # must fire nothing, and a NULL cost keeps it out of the
    # commitments delta when +40d lands in the month+2 bucket.
    db.scalar(
        "INSERT INTO licenses (name, seats_total, expiry_date) "
        "VALUES ($1, 5, CURRENT_DATE + 40) RETURNING id", f"FarLic {marker}")
    s["dept_lic"] = db.scalar(
        "INSERT INTO licenses (name, seats_total, cost_per_seat, expiry_date) "
        "VALUES ($1, 5, 100, CURRENT_DATE + 200) RETURNING id", f"DeptLic {marker}")
    db.execute("INSERT INTO license_allocations (license_id, user_id) VALUES ($1, $2)", s["dept_lic"], s["agent"])
    # Second currency on the same fresh department: a 250-cost USD
    # seat must land in its own software_by_department row — never
    # summed into the INR 100 row (would read 350 before the fix).
    s["dept_usd_lic"] = db.scalar(
        "INSERT INTO licenses (name, seats_total, cost_per_seat, currency, expiry_date) "
        "VALUES ($1, 5, 250, 'USD', CURRENT_DATE + 200) RETURNING id", f"DeptUsdLic {marker}")
    db.execute("INSERT INTO license_allocations (license_id, user_id) VALUES ($1, $2)", s["dept_usd_lic"], s["agent"])
    # Inactive decoy for software_by_department: a 777-cost seat on
    # the same fresh department must NOT count toward yearly_cost.
    s["inactive_dept_lic"] = db.scalar(
        "INSERT INTO licenses (name, seats_total, cost_per_seat, expiry_date, active) "
        "VALUES ($1, 5, 777, CURRENT_DATE + 200, FALSE) RETURNING id", f"InactiveDeptLic {marker}")
    db.execute("INSERT INTO license_allocations (license_id, user_id) VALUES ($1, $2)", s["inactive_dept_lic"], s["agent"])
    db.scalar(
        "INSERT INTO licenses (name, seats_total, cost_per_seat, expiry_date, renewal_cost) "
        "VALUES ($1, 4, 10, date_trunc('month', CURRENT_DATE) + INTERVAL '2 months' + INTERVAL '14 days', 7000) RETURNING id",
        f"CommitLic {marker}")

    # ── assets: warranty fire (+14d), decoys (+15d, RETIRED, expired,
    # covered, null-expiry), commitment device (eol month+2, cost 5000).
    s["asset_tags"] = []

    def seed_asset(suffix, name, status, warranty, assigned, extra_cols="", extra_vals=""):
        tag = f"ASTINS{marker}{suffix}"
        db.scalar(
            "INSERT INTO assets (asset_tag, name, category, serial_number, status, assigned_to_user_id, warranty_expiry"
            f"{extra_cols}) VALUES ($1, $2, 'LAPTOP', $3, '{status}', $4, {warranty}{extra_vals}) RETURNING id",
            tag, name, f"SNINS{marker}{suffix}", assigned)
        s["asset_tags"].append(tag)
        return tag

    s["fire_tag"] = seed_asset("F", f"WarFire {marker}", "ASSIGNED", "CURRENT_DATE + 14", s["agent"])
    for suffix, name, status, warranty in [
        ("W", f"WarFar {marker}", "IN_STOCK", "CURRENT_DATE + 15"),
        ("R", f"WarRetired {marker}", "RETIRED", "CURRENT_DATE + 3"),
        ("E", f"WarExpired {marker}", "IN_STOCK", "CURRENT_DATE - 5"),
        ("C", f"WarCovered {marker}", "IN_STOCK", "CURRENT_DATE + 100"),
        ("N", f"WarNull {marker}", "IN_STOCK", "NULL"),
    ]:
        seed_asset(suffix, name, status, warranty, None)
    seed_asset("M", f"CommitDev {marker}", "IN_STOCK", "NULL", None,
               ", unit_cost, expected_eol",
               ", 5000, date_trunc('month', CURRENT_DATE) + INTERVAL '2 months' + INTERVAL '14 days'")

    # ── apps: NEW+HIGH fires; NEW+MEDIUM and APPROVED+HIGH decoys.
    for name, risk, status, users in [
        (f"FireApp {marker}", "HIGH", "NEW", 7),
        (f"MedApp {marker}", "MEDIUM", "NEW", 3),
        (f"OkApp {marker}", "HIGH", "APPROVED", 9),
    ]:
        db.execute(
            "INSERT INTO discovered_apps (name, users_count, risk_note, risk, status) "
            "VALUES ($1, $2, 'Stores client data', $3, $4)", name, users, risk, status)
    return s


def _cleanup(db, s):
    marker = s["marker"]
    db.execute("DELETE FROM audit_logs WHERE target_id IN (SELECT id FROM tickets WHERE ticket_number LIKE $1)", f"%{marker}%")
    db.execute("DELETE FROM tickets WHERE ticket_number LIKE $1", f"%{marker}%")
    db.execute("DELETE FROM onboarding_events WHERE person_email LIKE $1", f"%{marker}%")
    db.execute("DELETE FROM licenses WHERE name LIKE $1", f"%{marker}%")
    db.execute("DELETE FROM assets WHERE asset_tag = ANY($1)", s["asset_tags"])
    db.execute("DELETE FROM discovered_apps WHERE name LIKE $1", f"%{marker}%")
    db.execute("DELETE FROM users WHERE email LIKE $1", f"%ins-%-{marker}@example.com")


def _find(resp, needle):
    return next((i for i in resp["items"] if needle in i["title"]), None)


def _pos(resp, needle):
    return next((n for n, i in enumerate(resp["items"]) if needle in i["title"]), None)


def test_insights_today_rules(client, db, as_):
    """Slice 206-457 (/today items): PEOPLE/TICKETS/LICENSES/WARRANTY/APPS
    rules + savings-basis staging (Rust insights_today_and_overview_rules,
    today half)."""
    marker = uuid.uuid4().hex
    s = _seed(db, marker)
    try:
        r = client.get(f"{URL}/today", headers=as_("agent"))
        assert r.status_code == 200
        resp = r.json()

        # PEOPLE
        p = _find(resp, f"Finish offboarding {s['leaver_name']}")
        assert p is not None, "leaver item fires"
        assert s["leaver_name"] in p["title"]
        assert p["topic"] == "PEOPLE"
        assert "2 steps left" in p["why"]
        assert p["action"] == "Open checklist"
        assert "tab=OFFBOARDING" in p["link"]
        assert p["key"] == str(s["leaver_id"])
        assert _find(resp, f"Leaver Far {marker}") is None, "far leaver must not fire"
        assert _find(resp, f"Leaver Done {marker}") is None, "all-done leaver must not fire"
        assert _find(resp, f"Joiner Soon {marker}") is None, "joiner is not a PEOPLE item"

        # TICKETS
        t = _find(resp, s["overdue_title"])
        assert t is not None, "overdue ticket fires"
        assert t["topic"] == "TICKETS"
        assert t["why"] == f"{s['req_name']}, reply overdue"
        assert t["action"] == "Reply"
        assert t["link"].startswith("/tickets?open=")
        if s["hour"] < 22:
            dt_item = _find(resp, s["due_today_title"])
            assert dt_item is not None, "HIGH due-today fires"
            assert dt_item["why"] == f"{s['req_name']}, due today"
        for decoy in ("Resolved decoy", "Tomorrow decoy", "Future decoy"):
            assert _find(resp, f"{decoy} {marker}") is None, f"{decoy} must not fire"

        # LICENSES
        over = _find(resp, f"OverLic {marker} is 1 seat over")
        assert over is not None, "over-limit fires"
        assert over["title"].startswith("OverLic")
        assert over["why"] == "2 people assigned to 1 paid seats"
        assert "savings_currency" not in over, "non-trim items carry no savings_currency"
        assert over["action"] == "Fix seats"
        trim = _find(resp, "Trim TrimLic")
        assert trim is not None, "trim (assigned) fires"
        assert trim["savings"] == 30.0, "free 2 + inactive 1, ×10"
        assert trim["savings_currency"] == "INR"
        assert "₹30 a year" in trim["why"], f"why renders ₹ en-IN: {trim['why']}"
        assert trim["savings_basis"] == "assigned"
        assert "assigned over 60 days ago" in trim["why"] and "unused" not in trim["why"], \
            f"honest wording: {trim['why']}"
        unused = _find(resp, "Trim UnusedLic")
        assert unused is not None, "trim (unused) fires"
        assert unused["savings"] == 100.0, "free 1 + inactive 1, ×50"
        assert unused["savings_basis"] == "unused"
        assert "unused seats" in unused["why"]
        # MixedLic: inactive=2 but only 1 seat has last_used_at evidence,
        # while the saving counts both — basis must be "assigned" and the
        # copy must not claim "unused".
        mixed = _find(resp, "Trim MixedLic")
        assert mixed is not None, "trim (mixed) fires"
        assert mixed["savings"] == 40.0, "free 2 + inactive 2, ×10"
        assert mixed["savings_basis"] == "assigned"
        assert "assigned over 60 days ago" in mixed["why"] and "unused" not in mixed["why"], \
            f"honest wording for mixed license: {mixed['why']}"
        # FreeOnlyLic: no allocations (inactive=0, inactive_unused=0) —
        # basis is vacuously "unused" and the copy must not talk about
        # seats assigned over 60 days ago.
        free_only = _find(resp, "Trim FreeOnlyLic")
        assert free_only is not None, "trim (free-only) fires"
        assert free_only["savings"] == 60.0, "free 3 + inactive 0, ×20"
        assert free_only["savings_basis"] == "unused"
        assert "unused seats" in free_only["why"] \
            and "assigned over 60 days ago" not in free_only["why"], \
            f"honest wording for free-only license: {free_only['why']}"
        assert _find(resp, f"FarLic {marker}") is None, "renewal >30d must not fire"
        # Top-level is all-or-any: TrimLic and MixedLic are "assigned",
        # so the top-level basis is "assigned" despite the unused items.
        assert resp["savings_basis"] == "assigned", \
            "any assigned trim item downgrades the top-level basis"

        # ── top-level basis staging (marker licenses only) ──
        # Delete the assigned-basis marker licenses (allocations cascade
        # with the license): every remaining marker trim item is
        # "unused", so the top-level basis flips to "unused". (Assumes
        # no other assigned-basis trim rows in this test DB, as the
        # Rust assertion did.)
        db.execute("DELETE FROM licenses WHERE name IN ($1, $2)",
                   f"TrimLic {marker}", f"MixedLic {marker}")
        staged = client.get(f"{URL}/today", headers=as_("agent")).json()
        assert _find(staged, "Trim UnusedLic") is not None, "unused item survives staging"
        assert _find(staged, "Trim FreeOnlyLic") is not None, "free-only item survives staging"
        assert staged["savings_basis"] == "unused", "all trim items unused -> unused"
        # Drop the free-only item and flip UnusedLic to assigned_at-only
        # evidence: now every marker trim item is "assigned".
        db.execute("DELETE FROM licenses WHERE name = $1", f"FreeOnlyLic {marker}")
        db.execute("UPDATE license_allocations SET last_used_at = NULL WHERE license_id = $1",
                   s["unused_id"])
        staged = client.get(f"{URL}/today", headers=as_("agent")).json()
        flipped = _find(staged, "Trim UnusedLic")
        assert flipped is not None, "flipped item still fires"
        assert flipped["savings_basis"] == "assigned"
        assert staged["savings_basis"] == "assigned", "all trim items assigned -> assigned"

        # WARRANTY
        w = _find(resp, f"WarFire {marker} loses cover in 14 days")
        assert w is not None, "warranty fires"
        assert w["title"].startswith("WarFire")
        assert s["fire_tag"] in w["why"]
        assert s["agent_name"] in w["why"], "why names owner"
        assert w["action"] == "Extend or replace"
        assert w["link"].startswith("/assets?search=") and s["fire_tag"] in w["link"]
        for decoy in ("WarFar", "WarRetired"):
            assert _find(resp, f"{decoy} {marker}") is None, f"{decoy} must not fire"

        # APPS
        a = _find(resp, f"Decide on FireApp {marker}")
        assert a is not None, "HIGH NEW app fires"
        assert a["why"] == "7 people using it, stores client data"
        assert a["action"] == "Review app"
        assert _find(resp, f"MedApp {marker}") is None, "MEDIUM must not fire"
        assert _find(resp, f"OkApp {marker}") is None, "APPROVED must not fire"

        # Topic order PEOPLE < TICKETS < LICENSES < WARRANTY < APPS.
        order = [
            _pos(resp, "Finish offboarding"),
            _pos(resp, s["overdue_title"]),
            _pos(resp, "is 1 seat over"),
            _pos(resp, "loses cover"),
            _pos(resp, "Decide on FireApp"),
        ]
        assert all(o is not None for o in order), f"all topics present: {order}"
        assert order == sorted(order), f"deterministic topic order violated: {order}"
    finally:
        _cleanup(db, s)


def test_insights_upcoming_rules(client, db, as_):
    """Slice 459-524 (upcoming): joiner, renewal, warranty inside 14d;
    far license out; sorted by date (Rust insights_today_and_overview_rules,
    upcoming half)."""
    marker = uuid.uuid4().hex
    s = _seed(db, marker)
    try:
        resp = client.get(f"{URL}/today", headers=as_("agent")).json()

        def up(needle, kind):
            return next((u for u in resp["upcoming"]
                         if u["kind"] == kind and needle in u["text"]), None)

        j = up(s["joiner_name"], "ONBOARDING")
        assert j is not None, "joiner upcoming"
        assert j["text"] == f"{s['joiner_name']} starts"
        assert "tab=ONBOARDING" in j["link"]
        assert up("TrimLic", "RENEWAL") is not None, "renewal upcoming"
        assert up("WarFire", "WARRANTY") is not None, "warranty upcoming"
        assert up(f"FarLic {marker}", "RENEWAL") is None, "far renewal not upcoming"
        dates = [u["date"] for u in resp["upcoming"]]
        assert dates == sorted(dates), "upcoming sorted by date"
    finally:
        _cleanup(db, s)
