"""Port of backend/src/routes/reports.rs tests (same names).

Rust tests call handler functions directly; the Python ports call the HTTP
API with per-test users + sessions inserted the same way (shared scratch DB,
fresh identities keep the assertions absolute).
"""

import hashlib
import itertools
import uuid

from itms.db import jsonb
from itms.routes.reports import money_str, parse_days, team_summary
from itms.util import format_money

URL = "/api/v1/reports"


def create_user(db, role):
    """Rust create_user + a session row; returns (id, auth headers)."""
    uid = db.scalar(
        "INSERT INTO users (name, email, role, department, password_hash, active) "
        "VALUES ('R4 BE02', $1, $2, 'IT', 'test-hash', TRUE) RETURNING id",
        f"r4-be02-{uuid.uuid4().hex}@example.com", role)
    token = uuid.uuid4().hex * 2
    db.execute(
        "INSERT INTO sessions (user_id, token_hash, expires_at) "
        "VALUES ($1, $2, NOW() + INTERVAL '1 hour')",
        uid, hashlib.sha256(token.encode()).hexdigest())
    return uid, {"authorization": f"Bearer {token}"}


def make_ticket(db, number, title, requester):
    db.execute(
        "INSERT INTO tickets (ticket_number, title, description, requester_id) "
        "VALUES ($1, $2, 'd', $3)",
        number, title, requester)


def _repeat(client, headers):
    r = client.get(f"{URL}/repeat-incidents",
                   headers=headers, params={"days": 90, "min_count": 2})
    assert r.status_code == 200
    return r.json()


def test_r4_repeat_incidents_scoped_for_employee(client, db):
    # R4-BE-02 (#316): non-staff repeat-incidents aggregate only over tickets
    # visible to them; staff see all rows.
    owner_a, owner_a_h = create_user(db, "EMPLOYEE")
    owner_b, _owner_b_h = create_user(db, "EMPLOYEE")
    _outsider, outsider_h = create_user(db, "EMPLOYEE")
    _staff, staff_h = create_user(db, "AGENT")
    uniq = uuid.uuid4().hex
    title_a = f"shared-a-{uniq}"
    title_b = f"shared-b-{uniq}"
    for i in range(2):
        make_ticket(db, f"INC-R4A{uniq}{i}Z", title_a, owner_a)
        make_ticket(db, f"INC-R4B{uniq}{i}Z", title_b, owner_b)

    for_a = _repeat(client, owner_a_h)
    assert any(r["title"] == title_a and r["count"] == 2 for r in for_a), "owner sees own group"
    assert not any(r["title"] == title_b for r in for_a), "owner must not see other user's group"

    for_outsider = _repeat(client, outsider_h)
    assert not any(r["title"] in (title_a, title_b) for r in for_outsider), \
        "unrelated employee sees neither group"

    for_staff = _repeat(client, staff_h)
    assert any(r["title"] == title_a and r["count"] == 2 for r in for_staff), "staff sees group a"
    assert any(r["title"] == title_b and r["count"] == 2 for r in for_staff), "staff sees group b"

    # Cleanup (marker-scoped): the Rust test leaves these rows, but their
    # ticket numbers would win the max-suffix scan in the ticket-numbering
    # suite on the shared scratch DB.
    db.execute("DELETE FROM tickets WHERE ticket_number LIKE $1", f"%{uniq}%")
    db.execute("DELETE FROM sessions WHERE user_id = ANY($1)",
               [owner_a, owner_b, _outsider, _staff])
    db.execute("DELETE FROM users WHERE id = ANY($1)",
               [owner_a, owner_b, _outsider, _staff])


def test_money_str_is_inr_en_in_never_usd():
    # INR default: ₹ + en-IN grouping, 0 decimals when whole.
    assert money_str(1200.0) == "₹1,200"
    assert money_str(1234567.0) == "₹12,34,567"
    assert money_str(100000.0) == "₹1,00,000"
    assert money_str(0.0) == "₹0"
    # Fractional: ≤2 decimals (merged pin: not rounded-to-whole).
    assert money_str(1200.5) == "₹1,200.5"
    assert money_str(1200.55) == "₹1,200.55"
    assert money_str(1200.6) == "₹1,200.6"
    # Explicit currencies via the shared formatter money_str delegates to.
    assert format_money(1234567.0, "USD") == "$1,234,567"
    assert format_money(1234567.0, "EUR") == "EUR 12,34,567"


def test_team_summary_never_claims_zero_percent_without_sla_data():
    # (solved, median, with_sla, on_time) -> summary. The audit case:
    # 1 solved ticket with no sla_due_at — column is Null ("–"), so
    # the banner must say "no on-time data", not "0% on time".
    cases = [
        ((0, None, 0, 0), "No tickets were solved in this period."),
        ((1, 2.0, 0, 0), "1 ticket solved, with no on-time data."),
        ((3, 2.0, 0, 0), "3 tickets solved, with no on-time data."),
        ((1, 2.0, 1, 1), "1 ticket solved, 100% on time."),
        ((4, 2.0, 4, 1), "4 tickets solved, 25% on time."),
    ]
    for agg, expected in cases:
        assert team_summary(agg) == expected, f"agg: {agg!r}"
    # And a genuine 0% (denominator present, none on time) still reads 0%.
    assert team_summary((2, None, 2, 0)) == "2 tickets solved, 0% on time."


def test_b3_parse_days_and_error_ordering(client, as_):
    from itms.errors import AppError

    assert parse_days(None) == 28
    assert parse_days("7") == 7
    assert parse_days("28") == 28
    for bad in ("3", "0", "31", "abc", ""):
        try:
            parse_days(bad)
        except AppError as e:
            assert e.status == 422, f"days={bad!r}"
            assert e.message == "days must be one of: 7, 28"
        else:
            raise AssertionError(f"days={bad!r} should have raised")
    # Unknown id → 404 before the days parse (bad days must not mask it).
    r = client.get(f"{URL}/nope", headers=as_("agent"), params={"days": "99"})
    assert (r.status_code, r.json()) == (404, {"error": "unknown report"})
    # Known id + invalid days → 422.
    r = client.get(f"{URL}/team-performance", headers=as_("agent"), params={"days": "99"})
    assert (r.status_code, r.json()) == (422, {"error": "days must be one of: 7, 28"})


def _b3_call(client, as_, report_id, days=None):
    params = {} if days is None else {"days": days}
    r = client.get(f"{URL}/{report_id}", headers=as_("agent"), params=params)
    assert r.status_code == 200, r.text
    return r.json()


def _b3_find(resp, idx, needle):
    for row in resp["rows"]:
        if row[idx] == needle:
            return row
    raise AssertionError(f"row with {needle!r} at col {idx} must exist")


def _day_first(offset_days=0):
    from datetime import UTC, datetime, timedelta

    return (datetime.now(UTC).date() + timedelta(days=offset_days)).strftime("%-d %b %Y")


def test_b3_reports_suite_rules(client, db, as_):
    marker = uuid.uuid4().hex

    # ── users
    def mk_user(name, email, role):
        return db.scalar(
            "INSERT INTO users (name, email, role, department, password_hash, active) "
            "VALUES ($1, $2, $3, 'IT', 'test-hash', TRUE) RETURNING id",
            name, email, role)

    agent_name = f"B3 Agent {marker}"
    agent = mk_user(agent_name, f"b3-agent-{marker}@example.com", "AGENT")
    emp_name = f"B3 Emp {marker}"
    employee = mk_user(emp_name, f"b3-emp-{marker}@example.com", "EMPLOYEE")

    # ── baselines for global-count reports measured before seeding.
    base_problems = _b3_call(client, as_, "problem-types", "28")
    base_change = next(
        (r for r in base_problems["rows"] if r[0] == "CHANGE"),
        ["CHANGE", 0, 0, None, 0, 0])
    # Baseline CHANGE solved-event hours (shared scratch DB carries
    # other suites' rows): the seeded 8h/16h median assertion merges
    # these with the seed hours instead of assuming an empty bucket.
    base_change_hours = [r["h"] for r in db.fetch_all(
        "SELECT (EXTRACT(EPOCH FROM (a.created_at - t.created_at)) / 3600.0)::double precision AS h "
        "FROM audit_logs a JOIN tickets t ON t.id = a.target_id "
        "WHERE a.action = 'TICKET_STATUS' AND a.target_type = 'ticket' "
        "  AND (a.diff->>'to' = 'RESOLVED' "
        "       OR (a.diff->>'to' = 'CLOSED' AND a.diff->>'from' IS DISTINCT FROM 'RESOLVED')) "
        "  AND a.created_at::date >= CURRENT_DATE - 27 "
        "  AND CASE WHEN t.ticket_type = 'REQUEST' THEN 'SERVICE_REQUEST' ELSE t.ticket_type END = 'CHANGE'")]

    # ── tickets (CHANGE): t1 on-time 8h, t2 late 16h (+RESOLVED→CLOSED
    # decoy audit), t3 open+overdue, t4 old solved decoy (40d out).
    ticket_ids = []
    for suffix, status, sla_expr, created_expr in [
        ("1", "RESOLVED", "NOW() + INTERVAL '5 hours'", "NOW() - INTERVAL '10 hours'"),
        ("2", "RESOLVED", "NOW() - INTERVAL '30 hours'", "NOW() - INTERVAL '20 hours'"),
        ("3", "OPEN", "NOW() - INTERVAL '30 minutes'", "NOW() - INTERVAL '1 hour'"),
        ("4", "RESOLVED", "NOW() - INTERVAL '38 days'", "NOW() - INTERVAL '40 days'"),
    ]:
        tid = db.scalar(
            "INSERT INTO tickets (ticket_number, title, description, requester_id, "
            f"assignee_id, ticket_type, status, sla_due_at, created_at) "
            f"VALUES ($1, $2, 'd', $3, $4, 'CHANGE', '{status}', {sla_expr}, {created_expr}) RETURNING id",
            f"INCB3{marker}{suffix}", f"B3 ticket {marker} {suffix}", employee, agent)
        ticket_ids.append(tid)
    for tid, diff, ago in [
        (ticket_ids[0], {"from": "OPEN", "to": "RESOLVED"}, "NOW() - INTERVAL '2 hours'"),
        (ticket_ids[1], {"from": "OPEN", "to": "RESOLVED"}, "NOW() - INTERVAL '4 hours'"),
        (ticket_ids[1], {"from": "RESOLVED", "to": "CLOSED"}, "NOW() - INTERVAL '3 hours'"),
        (ticket_ids[3], {"from": "OPEN", "to": "RESOLVED"}, "NOW() - INTERVAL '39 days'"),
    ]:
        db.execute(
            "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff, created_at) "
            f"VALUES ($1, 'TICKET_STATUS', 'ticket', $2, $3, {ago})",
            agent, tid, jsonb(diff))

    # ══ team-performance ══
    tp = _b3_call(client, as_, "team-performance", "28")
    assert tp["id"] == "team-performance"
    assert tp["title"] == "Team performance"
    assert tp["group"] == "Tickets"
    assert tp["dated"] is True
    # Day-first en-GB date (R21/D24): "up to 30 Dec 2026", never
    # month-first "Dec 30, 2026" (+1d covers a midnight-boundary run).
    assert tp["generated_for"] in (
        f"Last 28 days, up to {_day_first(0)}", f"Last 28 days, up to {_day_first(1)}"), tp["generated_for"]
    col_names = [(c["name"], c["type"]) for c in tp["columns"]]
    assert col_names == [
        ("Agent", "text"),
        ("Solved", "number"),
        ("Typical hours to solve (median)", "number"),
        ("Solved on time", "percent"),
        ("Open now", "number"),
    ]
    my_row = _b3_find(tp, 0, agent_name)
    assert my_row == [agent_name, 2, 12, 50, 1], \
        "8h on-time + 16h late (RESOLVED→CLOSED decoy and 40d decoy excluded), 1 open"
    assert all(r[0] != emp_name for r in tp["rows"]), "employee-tier user must not appear"
    assert "% on time." in tp["summary"], tp["summary"]
    # 7d window still contains the recent seeds; the 40d decoy stays out.
    tp7 = _b3_call(client, as_, "team-performance", "7")
    assert _b3_find(tp7, 0, agent_name)[1] == 2
    assert tp7["generated_for"] in (
        f"Last 7 days, up to {_day_first(0)}", f"Last 7 days, up to {_day_first(1)}"), tp7["generated_for"]

    # ══ problem-types ══
    pt = _b3_call(client, as_, "problem-types", "28")
    assert pt["group"] == "Tickets"
    assert pt["dated"] is True
    change = _b3_find(pt, 0, "CHANGE")
    assert change[1] - (base_change[1] or 0) == 3, "opened +3"
    assert change[2] - (base_change[2] or 0) == 2, "solved +2"
    # Expected median = median(baseline CHANGE hours + seeded ~8h/~16h);
    # seed hours are NOW()-relative so allow ±1h slack on the rounding.
    merged_hours = sorted([*base_change_hours, 8.0, 16.0])
    n = len(merged_hours)
    expected_median = (merged_hours[n // 2] if n % 2 == 1
                       else (merged_hours[n // 2 - 1] + merged_hours[n // 2]) / 2.0)
    got_median = change[3]
    assert got_median is not None and abs(got_median - expected_median) <= 1.0, \
        f"median {got_median} vs expected {expected_median} (baseline {len(base_change_hours)}h + seeds 8h/16h)"
    assert change[4] - (base_change[4] or 0) == 1, "open now +1"
    assert change[5] - (base_change[5] or 0) == 1, "overdue now +1"
    assert "new tickets." in pt["summary"], pt["summary"]
    # Dated reports sort by Opened desc (first row has max opened).
    opened_vals = [r[1] for r in pt["rows"]]
    assert all(a >= b for a, b in itertools.pairwise(opened_vals)), f"opened desc: {opened_vals}"

    # ── assets
    tag1 = f"B3REG{marker}A"
    tag2 = f"B3REG{marker}B"
    tag3 = f"B3REG{marker}C"
    asset_name = f"B3 Reg Asset {marker}"
    db.execute(
        "INSERT INTO assets (asset_tag, name, category, serial_number, status, assigned_to_user_id, "
        "purchase_date, unit_cost, warranty_expiry, expected_eol) "
        "VALUES ($1, $2, 'LAPTOP', $3, 'ASSIGNED', $4, '2024-01-15', 1200, CURRENT_DATE + 200, "
        "CURRENT_DATE + INTERVAL '6 months')",
        tag1, asset_name, f"B3SN{marker}A", employee)
    db.execute(
        "INSERT INTO assets (asset_tag, name, category, serial_number, status, expected_eol) "
        "VALUES ($1, $2, 'MONITOR', $3, 'RETIRED', CURRENT_DATE + INTERVAL '1 month')",
        tag2, f"B3 Ret Asset {marker}", f"B3SN{marker}B")
    db.execute(
        "INSERT INTO assets (asset_tag, name, category, serial_number, status, warranty_expiry, expected_eol) "
        "VALUES ($1, $2, 'LAPTOP', $3, 'IN_STOCK', CURRENT_DATE - 10, CURRENT_DATE + INTERVAL '13 months')",
        tag3, f"B3 Far Asset {marker}", f"B3SN{marker}C")

    # ══ asset-register ══
    ar = _b3_call(client, as_, "asset-register")
    assert ar["group"] == "Devices"
    assert ar["dated"] is False
    assert ar["generated_for"] in (f"As of {_day_first(0)}", f"As of {_day_first(1)}"), ar["generated_for"]
    a1 = _b3_find(ar, 0, tag1)
    assert a1[1] == "LAPTOP"
    assert a1[2] == asset_name
    assert a1[4] == emp_name
    assert a1[5] == "ASSIGNED"
    assert a1[6] == "2024-01-15"
    assert a1[7] == 1200.0
    assert isinstance(a1[8], str) and len(a1[8]) == 10, f"cover ends date: {a1!r}"
    a2 = _b3_find(ar, 0, tag2)
    assert a2[4] is None, "unassigned stays null"
    assert a2[6] is None, "bought null stays null"
    assert a2[7] is None, "price null stays null"
    assert a2[8] is None, "cover null stays null"
    assert "including retired ones." in ar["summary"], ar["summary"]

    # ══ replacement-plan ══
    # Baseline = the same eligible set minus this test's seeded tags
    # (Rust measures it via the endpoint before seeding the assets).
    base_replace_cost = db.scalar(
        "SELECT COALESCE(SUM(COALESCE(unit_cost, 0)), 0)::double precision FROM assets "
        "WHERE status <> 'RETIRED' AND expected_eol IS NOT NULL "
        "AND expected_eol <= (CURRENT_DATE + INTERVAL '12 months')::date "
        "AND asset_tag NOT LIKE $1", f"%{marker}%")
    base_replace_len = db.scalar(
        "SELECT COUNT(*) FROM assets WHERE status <> 'RETIRED' AND expected_eol IS NOT NULL "
        "AND expected_eol <= (CURRENT_DATE + INTERVAL '12 months')::date "
        "AND asset_tag NOT LIKE $1", f"%{marker}%")
    rp = _b3_call(client, as_, "replacement-plan")
    assert rp["group"] == "Devices"
    r1 = _b3_find(rp, 0, tag1)
    assert r1[2] == emp_name
    assert r1[4] == "Covered", "warranty +200d > 90d"
    assert r1[5] == 1200.0
    assert all(r[0] != tag2 for r in rp["rows"]), "RETIRED excluded"
    assert all(r[0] != tag3 for r in rp["rows"]), "eol >12mo excluded"
    expected_summary = (
        f"{'1 device' if base_replace_len + 1 == 1 else f'{base_replace_len + 1} devices'} "
        f"to replace. They cost {money_str(base_replace_cost + 1200.0)} when bought.")
    assert rp["summary"] == expected_summary

    # ── license: 4 seats @100, 2 assigned (1 aging), 1 revoked decoy.
    lic_name = f"B3Lic {marker}"
    lic_id = db.scalar(
        "INSERT INTO licenses (name, seats_total, cost_per_seat, expiry_date) "
        "VALUES ($1, 4, 100, CURRENT_DATE + 30) RETURNING id", lic_name)
    lic_expiry = db.scalar("SELECT expiry_date::text FROM licenses WHERE id = $1", lic_id)
    for user, assigned_expr, revoked_expr in [
        (employee, "NOW() - INTERVAL '70 days'", "NULL"),
        (agent, "NOW()", "NULL"),
        (agent, "NOW() - INTERVAL '70 days'", "NOW() - INTERVAL '1 day'"),
    ]:
        db.execute(
            "INSERT INTO license_allocations (license_id, user_id, assigned_at, revoked_at) "
            f"VALUES ($1, $2, {assigned_expr}, {revoked_expr})", lic_id, user)

    # ══ license-usage ══
    lu = _b3_call(client, as_, "license-usage")
    assert lu["group"] == "Software"
    lrow = _b3_find(lu, 0, lic_name)
    assert lrow == [lic_name, 4, 2, 1, 2, 0, lic_expiry, 400.0, 300.0], \
        "assigned 2 (revoked excluded), aging 1 (assigned 70d ago), free 2, yearly 400, could save (2+1)*100"
    assert "could be saved on free or aging (60+ days) seats." in lu["summary"], lu["summary"]
    assert "unused" not in lu["summary"], f"honesty: summary must not claim unused: {lu['summary']}"
    assert any(c["name"] == "Aging 60d+" for c in lu["columns"])
    saves = [r[8] for r in lu["rows"]]
    assert all(a >= b for a, b in itertools.pairwise(saves)), "could-save desc"

    # ── onboarding: Late / Complete / In progress + ONBOARDING decoy.
    late_name = f"B3 Late {marker}"
    late_id = db.scalar(
        "INSERT INTO onboarding_events (event_type, person_name, person_email, start_date) "
        "VALUES ('OFFBOARDING', $1, $2, CURRENT_DATE - 1) RETURNING id",
        late_name, f"b3-late-{marker}@example.com")
    for cat, status in [
        ("ASSET", "PENDING"), ("LICENSE", "PENDING"), ("ACCESS", "DONE"),
        ("OTHER", "PENDING"), ("OTHER", "PENDING"), ("RETURN", "DONE"),
    ]:
        db.execute(
            "INSERT INTO onboarding_tasks (event_id, title, category, status) VALUES ($1, $2, $3, $4)",
            late_id, f"b3 task {marker}", cat, status)
    complete_name = f"B3 Complete {marker}"
    complete_id = db.scalar(
        "INSERT INTO onboarding_events (event_type, person_name, person_email, start_date) "
        "VALUES ('OFFBOARDING', $1, $2, CURRENT_DATE - 5) RETURNING id",
        complete_name, f"b3-complete-{marker}@example.com")
    db.execute(
        "INSERT INTO onboarding_tasks (event_id, title, category, status) VALUES ($1, 'b3 done', 'ASSET', 'DONE')",
        complete_id)
    prog_name = f"B3 Progress {marker}"
    prog_id = db.scalar(
        "INSERT INTO onboarding_events (event_type, person_name, person_email, start_date) "
        "VALUES ('OFFBOARDING', $1, $2, CURRENT_DATE + 5) RETURNING id",
        prog_name, f"b3-prog-{marker}@example.com")
    db.execute(
        "INSERT INTO onboarding_tasks (event_id, title, category, status) VALUES ($1, 'b3 pend', 'OTHER', 'PENDING')",
        prog_id)
    joiner_name = f"B3 Joiner {marker}"
    db.execute(
        "INSERT INTO onboarding_events (event_type, person_name, person_email, start_date) "
        "VALUES ('ONBOARDING', $1, $2, CURRENT_DATE - 2)",
        joiner_name, f"b3-joiner-{marker}@example.com")

    # ══ leaver-check ══
    yesterday = db.scalar("SELECT (CURRENT_DATE - 1)::text")
    lc = _b3_call(client, as_, "leaver-check")
    assert lc["group"] == "People"
    late_row = _b3_find(lc, 0, late_name)
    assert late_row == [late_name, yesterday, 1, 1, 2, "Late"], \
        "ASSET open 1, LICENSE open 1 (ACCESS done), OTHER+RETURN open 2 (RETURN done)"
    complete_row = _b3_find(lc, 0, complete_name)
    assert complete_row[2:] == [0, 0, 0, "Complete"]
    prog_row = _b3_find(lc, 0, prog_name)
    assert prog_row[5] == "In progress"
    assert all(r[0] != joiner_name for r in lc["rows"]), "ONBOARDING excluded"
    assert "left with steps still open." in lc["summary"], lc["summary"]

    # ══ app-risk ══ (baseline measured before seeding the apps)
    base_apps = _b3_call(client, as_, "app-risk")
    base_waiting = sum(1 for r in base_apps["rows"] if r[5] in ("NEW", "IN_REVIEW"))
    high_name = f"B3 High {marker}"
    med_name = f"B3 Med {marker}"
    low_name = f"B3 Low {marker}"
    for name, risk, status, ai, owner in [
        (high_name, "HIGH", "NEW", True, employee),
        (med_name, "MEDIUM", "IN_REVIEW", False, None),
        (low_name, "LOW", "APPROVED", False, None),
    ]:
        db.execute(
            "INSERT INTO discovered_apps (name, purpose, uses_ai, users_count, monthly_cost, "
            "risk, risk_note, status, owner_id) VALUES ($1, 'B3 purpose', $2, 7, 10, $3, 'B3 concern', $4, $5)",
            name, ai, risk, status, owner)
    apr = _b3_call(client, as_, "app-risk")
    assert apr["group"] == "Software"

    def _pos(needle):
        return next(i for i, r in enumerate(apr["rows"]) if r[0] == needle)

    assert _pos(high_name) < _pos(med_name) < _pos(low_name), "HIGH→MEDIUM→LOW"
    hrow = apr["rows"][_pos(high_name)]
    assert hrow == [high_name, "B3 purpose", "Yes", "HIGH", "B3 concern",
                    "NEW", 7, 120.0, emp_name], "yearly = monthly 10 × 12, owner resolved"
    lrow2 = apr["rows"][_pos(low_name)]
    assert lrow2[2] == "No"
    assert lrow2[8] is None, "ownerless stays null"
    assert apr["summary"] == f"{base_waiting + 2} of {len(base_apps['rows']) + 3} apps still need a decision."

    # ── cleanup (marker-scoped)
    db.execute("DELETE FROM audit_logs WHERE target_id IN "
               "(SELECT id FROM tickets WHERE ticket_number LIKE $1)", f"%{marker}%")
    db.execute("DELETE FROM tickets WHERE ticket_number LIKE $1", f"%{marker}%")
    db.execute("DELETE FROM onboarding_events WHERE person_email LIKE $1", f"%{marker}%")
    db.execute("DELETE FROM licenses WHERE name LIKE $1", f"%{marker}%")
    db.execute("DELETE FROM assets WHERE asset_tag LIKE $1", f"%{marker}%")
    db.execute("DELETE FROM discovered_apps WHERE name LIKE $1", f"%{marker}%")
    db.execute("DELETE FROM users WHERE email LIKE $1", f"%{marker}%")


def test_b3_router_gates_401_403_200_404_422(client, db, as_):
    # Router gates through HTTP: unauth 401, employee 403, staff 200 on a
    # suite report; staff unknown id 404; staff bad days 422.
    path = f"{URL}/asset-register"
    r = client.get(path)
    assert r.status_code == 401, "unauth"
    r = client.get(path, headers=as_("emp"))
    assert r.status_code == 403, "employee"
    r = client.get(path, headers=as_("agent"))
    assert r.status_code == 200, "staff"
    body = r.json()
    assert body["id"] == "asset-register"
    assert body["group"] == "Devices"
    assert body["dated"] is False
    assert isinstance(body["columns"], list) and isinstance(body["rows"], list)
    r = client.get(f"{URL}/nope", headers=as_("agent"))
    assert r.status_code == 404, "staff unknown id"
    r = client.get(f"{URL}/team-performance", headers=as_("agent"), params={"days": "99"})
    assert r.status_code == 422, "staff bad days"
