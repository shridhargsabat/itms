"""Ported Rust tests from backend/src/routes/portal.rs for routes/portal.py.

DB handler tests call the HTTP API with a minted session per probe user
(sha256 token hash, 1h expiry) instead of the Rust handler functions.
Marker-scoped cleanup mirrors the Rust ``cleanup`` helper.
"""

import hashlib
import uuid

URL = "/api/v1/portal"


def mk_user(db, marker, label, role="EMPLOYEE", department="ENG", active=True):
    return db.scalar(
        "INSERT INTO users (name, email, role, department, password_hash, active) "
        "VALUES ($1, $2, $3, $4, 'test-hash', $5) RETURNING id",
        f"b5-{label}-{marker}", f"b5-{label}-{marker}@example.com",
        role, department, active)


def mk_session(db, user_id, marker, label):
    token = f"b5-{label}-{marker}-{uuid.uuid4().hex}"
    db.execute(
        "INSERT INTO sessions (user_id, token_hash, expires_at) "
        "VALUES ($1, $2, NOW() + INTERVAL '1 hour')",
        user_id, hashlib.sha256(token.encode()).hexdigest())
    return {"authorization": f"Bearer {token}"}


def mk_asset(db, marker, label, assigned, status):
    return db.scalar(
        "INSERT INTO assets (asset_tag, name, category, serial_number, status, "
        "assigned_to_user_id) VALUES ($1, $2, 'LAPTOP', $3, $4, $5) RETURNING id",
        f"B5-{marker}-{label}", f"b5 asset {label} {marker}",
        f"B5SN-{marker}-{label}", status, assigned)


def mk_license(db, marker, label, seats_total=5):
    return db.scalar(
        "INSERT INTO licenses (name, vendor, license_type, seats_total, active) "
        "VALUES ($1, 'B5Vendor', 'SUBSCRIPTION', $2, TRUE) RETURNING id",
        f"b5 lic {label} {marker}", seats_total)


def mk_ticket(db, marker, label, requester, status, license_id=None):
    return db.scalar(
        "INSERT INTO tickets (ticket_number, title, description, ticket_type, "
        "priority, status, source, requester_id, license_id) "
        "VALUES ($1, $2, 'd', 'INCIDENT', 'MEDIUM', $3, 'PORTAL', $4, $5) RETURNING id",
        f"B5T-{marker}-{label}", f"b5 ticket {label} {marker}",
        status, requester, license_id)


def cleanup(db, marker, license_ids=()):
    pat = f"%{marker}%"
    db.execute("DELETE FROM ticket_comments WHERE ticket_id IN "
               "(SELECT id FROM tickets WHERE ticket_number LIKE $1)", pat)
    db.execute("DELETE FROM notifications WHERE ref_id IN "
               "(SELECT id FROM tickets WHERE ticket_number LIKE $1)", pat)
    db.execute("DELETE FROM audit_logs WHERE target_id = ANY($1::uuid[]) OR actor_id IN "
               "(SELECT id FROM users WHERE email LIKE $2)",
               list(license_ids), f"b5-%-{marker}@example.com")
    db.execute("DELETE FROM tickets WHERE ticket_number LIKE $1", pat)
    db.execute("DELETE FROM license_allocations WHERE license_id = ANY($1::uuid[])", list(license_ids))
    db.execute("DELETE FROM licenses WHERE id = ANY($1::uuid[])", list(license_ids))
    db.execute("DELETE FROM onboarding_events WHERE person_email LIKE $1", f"%{marker}@example.com")
    db.execute("DELETE FROM assets WHERE asset_tag LIKE $1", pat)
    db.execute("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)",
               f"%{marker}@example.com")
    db.execute("DELETE FROM users WHERE email LIKE $1", f"%{marker}@example.com")


def test_summary_and_assets_are_self_scoped(client, db):
    marker = uuid.uuid4().hex
    a = mk_user(db, marker, "a")
    b = mk_user(db, marker, "b")
    ha, hb = mk_session(db, a, marker, "a"), mk_session(db, b, marker, "b")
    asset_a = mk_asset(db, marker, "aa", a, "ASSIGNED")
    mk_asset(db, marker, "ar", a, "RETIRED")
    asset_b = mk_asset(db, marker, "bb", b, "ASSIGNED")
    lic_a, lic_b = mk_license(db, marker, "la"), mk_license(db, marker, "lb")
    for lic, user in ((lic_a, a), (lic_b, b)):
        db.execute("INSERT INTO license_allocations (license_id, user_id) VALUES ($1, $2)", lic, user)
    ticket_a = mk_ticket(db, marker, "ta", a, "OPEN")
    mk_ticket(db, marker, "td", a, "RESOLVED")
    ticket_b = mk_ticket(db, marker, "tb", b, "OPEN")
    a_email = db.scalar("SELECT email FROM users WHERE id = $1", a)
    event_id = db.scalar(
        "INSERT INTO onboarding_events (event_type, person_name, person_email, start_date) "
        "VALUES ('ONBOARDING', 'New Joiner', $1, CURRENT_DATE) RETURNING id", a_email)
    db.execute("INSERT INTO onboarding_tasks (event_id, title, category) VALUES ($1, $2, 'ACCESS')",
               event_id, f"b5 task {marker}")
    try:
        v = client.get(f"{URL}/summary", headers=ha).json()
        assert v["user"]["id"] == str(a)
        device_ids = [d["id"] for d in v["devices"]]
        assert device_ids == [str(asset_a)], "A sees only own non-retired device"
        assert str(asset_b) not in device_ids
        assert len(v["seats"]) == 1 and v["seats"][0]["license_id"] == str(lic_a)
        assert v["open_requests"] == 1, "only A's OPEN ticket counts"
        recent = [t["id"] for t in v["recent_tickets"]]
        assert str(ticket_a) in recent and str(ticket_b) not in recent
        assert v["onboarding"]["event_type"] == "ONBOARDING"
        assert len(v["onboarding"]["tasks"]) == 1
        assert marker in v["onboarding"]["tasks"][0]["title"]

        vb = client.get(f"{URL}/summary", headers=hb).json()
        assert vb["onboarding"] is None, "event is A's, not B's"
        assert vb["seats"][0]["license_id"] == str(lic_b)

        assets = client.get(f"{URL}/assets", headers=ha).json()
        assert len(assets) == 1 and assets[0]["id"] == str(asset_a)
    finally:
        cleanup(db, marker, [lic_a, lic_b])
