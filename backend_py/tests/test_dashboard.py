"""Port of backend/src/routes/dashboard.rs tests (same names).

Rust tests call the handler functions directly with a fresh DB user per
case; the Python ports call the HTTP API with a per-test user + session
inserted the same way (the scratch DB is shared across the suite, so a
fresh identity keeps the visibility assertions absolute).
"""

import hashlib
import uuid

from itms.db import jsonb

URL = "/api/v1/dashboard"
EMP = uuid.UUID("00000000-0000-0000-0000-0000000000a3")


def create_user(db, role):
    """Rust create_user + a session row; returns (id, auth headers)."""
    uid = db.scalar(
        "INSERT INTO users (name, email, role, department, password_hash, active) "
        "VALUES ('R4 CT02', $1, $2, 'IT', 'test-hash', TRUE) RETURNING id",
        f"r4-ct02-{uuid.uuid4().hex}@example.com", role)
    token = uuid.uuid4().hex * 2
    db.execute(
        "INSERT INTO sessions (user_id, token_hash, expires_at) "
        "VALUES ($1, $2, NOW() + INTERVAL '1 hour')",
        uid, hashlib.sha256(token.encode()).hexdigest())
    return uid, {"authorization": f"Bearer {token}"}


def make_ticket(db, number, requester, priority, sla_expr):
    # sla_expr is a hardcoded internal fragment (never user input), as in Rust.
    db.execute(
        "INSERT INTO tickets (ticket_number, title, description, requester_id, status, priority, sla_due_at) "
        f"VALUES ($1, 'r4 ct02', 'd', $2, 'OPEN', $3, {sla_expr})",
        number, requester, priority)


def test_r4_dashboard_metrics_scoped_for_employee(client, db):
    emp, emp_h = create_user(db, "EMPLOYEE")
    other, _ = create_user(db, "EMPLOYEE")
    _staff, staff_h = create_user(db, "AGENT")
    uniq = uuid.uuid4().hex
    # emp: 2 OPEN (1 HIGH overdue, 1 LOW future due)
    # Trailing "Z": these rows must not feed next_ticket_number's MAX-suffix
    # scan on the shared session DB (same convention as test_kb.py).
    make_ticket(db, f"INC-R4E{uniq}0Z", emp, "HIGH", "NOW() - INTERVAL '1 hour'")
    make_ticket(db, f"INC-R4E{uniq}1Z", emp, "LOW", "NOW() + INTERVAL '2 days'")
    # other: 3 OPEN HIGH overdue — must not leak into emp metrics
    for i in range(3):
        make_ticket(db, f"INC-R4O{uniq}{i}Z", other, "HIGH", "NOW() - INTERVAL '1 hour'")

    r = client.get(f"{URL}/metrics", headers=emp_h)
    assert r.status_code == 200
    emp_metrics = r.json()
    assert emp_metrics["open_tickets"] == 2, "emp open = own visible only"
    assert emp_metrics["high_priority_count"] == 1
    assert emp_metrics["overdue_tickets"] == 1
    bucket_sum = sum(b["count"] for b in emp_metrics["tickets_by_priority"])
    assert bucket_sum == 2, "priority buckets scoped too"
    assert emp_metrics["open_tickets"] == bucket_sum

    r = client.get(f"{URL}/metrics", headers=staff_h)
    assert r.status_code == 200
    staff_metrics = r.json()
    assert staff_metrics["open_tickets"] >= emp_metrics["open_tickets"] + 3, \
        f"staff sees global incl. other's 3 (staff={staff_metrics['open_tickets']} emp={emp_metrics['open_tickets']})"
    assert staff_metrics["overdue_tickets"] >= emp_metrics["overdue_tickets"] + 3


def test_devices_in_service_counts_assigned_only(client, db, as_):
    uniq = uuid.uuid4().hex[:8]  # asset_tag is VARCHAR(50)
    try:
        before = client.get(f"{URL}/metrics", headers=as_("agent")).json()["devices_in_service"]
        for status, assignee in [
            ("ASSIGNED", EMP),
            ("IN_STOCK", None),
            ("MAINTENANCE", None),
            ("RETIRED", None),
        ]:
            db.execute(
                "INSERT INTO assets (asset_tag, name, category, serial_number, status, assigned_to_user_id) "
                "VALUES ($1, $2, 'LAPTOP', $3, $4, $5)",
                f"AST-DIS{uniq}-{status}", f"dis device {status}",
                f"DIS-{uniq}-{status}", status, assignee)
        after = client.get(f"{URL}/metrics", headers=as_("agent")).json()["devices_in_service"]
        assert after - before == 1, "only the ASSIGNED marker is in service"
    finally:
        db.execute("DELETE FROM assets WHERE asset_tag LIKE $1", f"AST-DIS{uniq}%")


def _velocity_sums(client, headers, range_):
    """(incidents, requests, resolved) point-vecs for one actor — Rust velocity_sums."""
    r = client.get(f"{URL}/velocity", headers=headers, params={"range": range_})
    assert r.status_code == 200
    points = r.json()["points"]
    return ([p["incidents"] for p in points],
            [p["requests"] for p in points],
            [p["resolved"] for p in points])


def _velocity_resolved(client, headers, range_):
    return _velocity_sums(client, headers, range_)[2]


def _status_audit(db, actor, tid, from_, to, days_ago=None):
    if days_ago is None:
        db.execute(
            "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff) "
            "VALUES ($1, 'TICKET_STATUS', 'ticket', $2, $3)",
            actor, tid, jsonb({"from": from_, "to": to}))
    else:
        db.execute(
            "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff, created_at) "
            "VALUES ($1, 'TICKET_STATUS', 'ticket', $2, $3, CURRENT_DATE - $4)",
            actor, tid, jsonb({"from": from_, "to": to}), days_ago)


def test_r4_velocity_resolved_then_closed_counts_once(client, db):
    # R4-LG-03 (#326): IN_PROGRESS->RESOLVED on day-6 plus RESOLVED->CLOSED on
    # day-5 is ONE resolution, while a direct OPEN->CLOSED on day-5 still
    # counts. Deltas are taken per-bucket because the scratch DB is shared
    # and persists across runs.
    req, h = create_user(db, "EMPLOYEE")
    uniq = uuid.uuid4().hex
    before7 = _velocity_resolved(client, h, "7d")
    before30 = _velocity_resolved(client, h, "30d")

    # Ticket A: resolved day-6, closed day-5 (one lifecycle).
    a = db.scalar(
        "INSERT INTO tickets (ticket_number, title, description, requester_id, status) "
        "VALUES ($1, 'r4 lg03 a', 'd', $2, 'CLOSED') RETURNING id",
        f"INC-LG3A{uniq}Z", req)
    # Ticket B: direct OPEN->CLOSED on day-5.
    b = db.scalar(
        "INSERT INTO tickets (ticket_number, title, description, requester_id, status) "
        "VALUES ($1, 'r4 lg03 b', 'd', $2, 'CLOSED') RETURNING id",
        f"INC-LG3B{uniq}Z", req)
    for tid, from_, to, days_ago in [
        (a, "IN_PROGRESS", "RESOLVED", 6),
        (a, "RESOLVED", "CLOSED", 5),
        (b, "OPEN", "CLOSED", 5),
    ]:
        _status_audit(db, req, tid, from_, to, days_ago)

    after7 = _velocity_resolved(client, h, "7d")
    assert len(after7) == 7
    assert after7[0] - before7[0] == 1, "day-6: the RESOLVED transition counts once"
    assert after7[1] - before7[1] == 1, \
        "day-5: RESOLVED->CLOSED adds nothing, direct OPEN->CLOSED counts once"
    assert sum(after7) - sum(before7) == 2, "two lifecycles = two resolved points in 7d"

    after30 = _velocity_resolved(client, h, "30d")
    assert len(after30) == 4
    assert sum(after30) - sum(before30) == 2, "two lifecycles = two resolved points in 30d"


def test_gl_tkt_be03_velocity_scoped_for_employee(client, db):
    # GL-TKT-BE-03 (#347): EMPLOYEE velocity counts only visible tickets
    # (incidents, requests, AND resolved via the joined scope); staff see the
    # global delta. Deltas per-bucket because the scratch DB is shared.
    emp, emp_h = create_user(db, "EMPLOYEE")
    other, _other_h = create_user(db, "EMPLOYEE")
    _staff, staff_h = create_user(db, "AGENT")
    uniq = uuid.uuid4().hex

    def total(v):
        return sum(v)

    b_inc, b_req, b_res = _velocity_sums(client, emp_h, "7d")
    bs_inc, bs_req, bs_res = _velocity_sums(client, staff_h, "7d")

    # emp-visible today: 1 INCIDENT + 1 SERVICE_REQUEST + 1 resolved audit;
    # other-only today: 1 INCIDENT + 1 resolved audit (must not count for emp).
    emp_tid = db.scalar(
        "INSERT INTO tickets (ticket_number, title, description, requester_id, ticket_type, status) "
        "VALUES ($1, 'gl be03 emp inc', 'd', $2, 'INCIDENT', 'RESOLVED') RETURNING id",
        f"INC-BE03E{uniq}Z", emp)
    other_tid = db.scalar(
        "INSERT INTO tickets (ticket_number, title, description, requester_id, ticket_type, status) "
        "VALUES ($1, 'gl be03 other inc', 'd', $2, 'INCIDENT', 'RESOLVED') RETURNING id",
        f"INC-BE03O{uniq}Z", other)
    db.execute(
        "INSERT INTO tickets (ticket_number, title, description, requester_id, ticket_type, status) "
        "VALUES ($1, 'gl be03 emp req', 'd', $2, 'SERVICE_REQUEST', 'OPEN')",
        f"REQ-BE03E{uniq}", emp)
    for tid, actor in [(emp_tid, emp), (other_tid, other)]:
        _status_audit(db, actor, tid, "IN_PROGRESS", "RESOLVED")

    a_inc, a_req, a_res = _velocity_sums(client, emp_h, "7d")
    assert total(a_inc) - total(b_inc) == 1, "emp incidents: only own ticket"
    assert total(a_req) - total(b_req) == 1, "emp requests: only own ticket"
    assert total(a_res) - total(b_res) == 1, "emp resolved: only own ticket's audit row"

    as_inc, as_req, as_res = _velocity_sums(client, staff_h, "7d")
    assert total(as_inc) - total(bs_inc) == 2, "staff incidents: global incl. other's"
    assert total(as_req) - total(bs_req) == 1, "staff requests: global"
    assert total(as_res) - total(bs_res) == 2, "staff resolved: global incl. other's"


def test_invalid_range_is_422(client, as_):
    # R3-OPS-25 (#292): invalid `?range=` is 422 (tickets parity), not 400.
    # The invalid arm returns before any query runs. An empty range is also
    # invalid: Rust `unwrap_or("7d")` defaults only on absence.
    for bad in ("bogus", ""):
        r = client.get(f"{URL}/velocity", headers=as_("admin"), params={"range": bad})
        assert (r.status_code, r.json()) == (422, {"error": "range must be one of: 7d, 30d"})
