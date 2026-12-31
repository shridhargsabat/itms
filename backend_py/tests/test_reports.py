"""Port of backend/src/routes/reports.rs tests (same names).

Rust tests call handler functions directly; the Python ports call the HTTP
API with per-test users + sessions inserted the same way (shared scratch DB,
fresh identities keep the assertions absolute).
"""

import hashlib
import uuid

from itms.routes.reports import money_str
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
        make_ticket(db, f"INC-R4A{uniq}{i}", title_a, owner_a)
        make_ticket(db, f"INC-R4B{uniq}{i}", title_b, owner_b)

    for_a = _repeat(client, owner_a_h)
    assert any(r["title"] == title_a and r["count"] == 2 for r in for_a), "owner sees own group"
    assert not any(r["title"] == title_b for r in for_a), "owner must not see other user's group"

    for_outsider = _repeat(client, outsider_h)
    assert not any(r["title"] in (title_a, title_b) for r in for_outsider), \
        "unrelated employee sees neither group"

    for_staff = _repeat(client, staff_h)
    assert any(r["title"] == title_a and r["count"] == 2 for r in for_staff), "staff sees group a"
    assert any(r["title"] == title_b and r["count"] == 2 for r in for_staff), "staff sees group b"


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
