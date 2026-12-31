"""Port of backend/src/routes/dashboard.rs tests (same names).

Rust tests call the handler functions directly with a fresh DB user per
case; the Python ports call the HTTP API with a per-test user + session
inserted the same way (the scratch DB is shared across the suite, so a
fresh identity keeps the visibility assertions absolute).
"""

import hashlib
import uuid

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
    make_ticket(db, f"INC-R4E{uniq}0", emp, "HIGH", "NOW() - INTERVAL '1 hour'")
    make_ticket(db, f"INC-R4E{uniq}1", emp, "LOW", "NOW() + INTERVAL '2 days'")
    # other: 3 OPEN HIGH overdue — must not leak into emp metrics
    for i in range(3):
        make_ticket(db, f"INC-R4O{uniq}{i}", other, "HIGH", "NOW() - INTERVAL '1 hour'")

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
