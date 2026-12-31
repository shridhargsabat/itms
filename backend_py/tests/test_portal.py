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


def mk_license_expiry(db, marker, label, seats_total=5, expiry_offset_days=None, active=True):
    return db.scalar(
        "INSERT INTO licenses (name, vendor, license_type, seats_total, expiry_date, active) "
        "VALUES ($1, 'B5Vendor', 'SUBSCRIPTION', $2, "
        "CASE WHEN $3::int IS NULL THEN NULL ELSE CURRENT_DATE + $3 END, $4) RETURNING id",
        f"b5 lic {label} {marker}", seats_total, expiry_offset_days, active)


def cleanup(db, marker, license_ids=()):
    pat = f"%{marker}%"
    db.execute("DELETE FROM ticket_comments WHERE ticket_id IN "
               "(SELECT id FROM tickets WHERE ticket_number LIKE $1 OR title LIKE $1)", pat)
    db.execute("DELETE FROM notifications WHERE ref_id IN "
               "(SELECT id FROM tickets WHERE ticket_number LIKE $1 OR title LIKE $1)", pat)
    db.execute("DELETE FROM audit_logs WHERE target_id = ANY($1::uuid[]) OR actor_id IN "
               "(SELECT id FROM users WHERE email LIKE $2)",
               list(license_ids), f"b5-%-{marker}@example.com")
    db.execute("DELETE FROM tickets WHERE ticket_number LIKE $1 OR title LIKE $1", pat)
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


def test_portal_licenses_pending_and_release_self_scoped(client, db):
    marker = uuid.uuid4().hex
    a = mk_user(db, marker, "a")
    b = mk_user(db, marker, "b")
    ha, hb = mk_session(db, a, marker, "a"), mk_session(db, b, marker, "b")
    lic = mk_license(db, marker, "shared")
    for user in (a, b):
        db.execute("INSERT INTO license_allocations (license_id, user_id) VALUES ($1, $2)", lic, user)
    ticket_a = mk_ticket(db, marker, "pa", a, "OPEN", lic)
    ticket_b = mk_ticket(db, marker, "pb", b, "OPEN", lic)
    try:
        va = client.get(f"{URL}/licenses", headers=ha).json()
        assert len(va["mine"]) == 1
        cat_a = next(c for c in va["catalogue"] if c["id"] == str(lic))
        assert cat_a["pending_request_ticket_id"] == str(ticket_a)
        assert cat_a["seats_used"] == 2 and cat_a["free_seats"] == 3
        vb = client.get(f"{URL}/licenses", headers=hb).json()
        cat_b = next(c for c in vb["catalogue"] if c["id"] == str(lic))
        assert cat_b["pending_request_ticket_id"] == str(ticket_b)
        # Release revokes ONLY mine.
        r = client.post(f"{URL}/licenses/{lic}/release", headers=ha)
        assert r.status_code == 200 and r.json()["user_id"] == str(a)
        row = db.fetch_one(
            "SELECT bool_and(revoked_at IS NOT NULL) FILTER (WHERE user_id = $2) AS a_rev, "
            "bool_and(revoked_at IS NOT NULL) FILTER (WHERE user_id = $3) AS b_rev "
            "FROM license_allocations WHERE license_id = $1", lic, a, b)
        a_revoked, b_revoked = row["a_rev"], row["b_rev"]
        assert a_revoked and not b_revoked, "B's seat must stay active"
        assert db.scalar("SELECT COUNT(*) FROM audit_logs WHERE action = 'PORTAL_SEAT_RELEASED' "
                         "AND actor_id = $1 AND target_id = $2", a, lic) == 1
        err = client.post(f"{URL}/licenses/{lic}/release", headers=ha)
        assert (err.status_code, err.json()["error"]) == (404, "no active seat on this license")
    finally:
        cleanup(db, marker, [lic])


def test_portal_licenses_catalogue_expiry_boundary(client, db):
    marker = uuid.uuid4().hex
    a = mk_user(db, marker, "a")
    ha = mk_session(db, a, marker, "a")
    expired = mk_license_expiry(db, marker, "yday", 5, -1, True)
    today = mk_license_expiry(db, marker, "today", 5, 0, True)
    future = mk_license_expiry(db, marker, "future", 5, 30, True)
    no_expiry = mk_license_expiry(db, marker, "noexp", 5, None, True)
    inactive = mk_license_expiry(db, marker, "inact", 5, 30, False)
    b = mk_user(db, marker, "b")
    db.execute("INSERT INTO license_allocations (license_id, user_id) VALUES ($1, $2)", expired, a)
    c = mk_user(db, marker, "c")
    for user in (b, c):
        db.execute("INSERT INTO license_allocations (license_id, user_id) VALUES ($1, $2)", today, user)
    try:
        v = client.get(f"{URL}/licenses", headers=ha).json()
        cat_ids = [r["id"] for r in v["catalogue"] if marker in r["name"]]
        assert str(today) in cat_ids and str(future) in cat_ids and str(no_expiry) in cat_ids
        assert str(expired) not in cat_ids and str(inactive) not in cat_ids
        today_row = next(r for r in v["catalogue"] if r["id"] == str(today))
        assert today_row["seats_used"] == 2 and today_row["free_seats"] == 3
        assert any(s["license_id"] == str(expired) for s in v["mine"]), "held seat stays in mine"
        apps = client.get(f"{URL}/apps", headers=ha, params={"q": marker}).json()
        names = [r["name"] for r in apps]
        assert any("today" in n and marker in n for n in names), names
        assert not any("yday" in n for n in names), names
    finally:
        cleanup(db, marker, [expired, today, future, no_expiry, inactive])


def test_portal_create_ticket_ignores_forged_requester_and_validates(client, db):
    marker = uuid.uuid4().hex
    a = mk_user(db, marker, "a")
    b = mk_user(db, marker, "b")
    ha = mk_session(db, a, marker, "a")
    asset_a = mk_asset(db, marker, "ca", a, "ASSIGNED")
    asset_b = mk_asset(db, marker, "cb", b, "ASSIGNED")
    lic = mk_license(db, marker, "cl")
    body = {"title": f"b5 portal ticket {marker}", "description": "help",
            "requester_id": str(b)}
    try:
        r = client.post(f"{URL}/tickets", headers=ha,
                        json={**body, "asset_id": str(asset_a), "license_id": str(lic)})
        assert r.status_code == 201, r.text
        created = r.json()
        assert created["requester_id"] == str(a), "forged requester ignored"
        assert created["asset_id"] == str(asset_a) and created["license_id"] == str(lic)
        assert created["status"] == "OPEN"
        err = client.post(f"{URL}/tickets", headers=ha, json={**body, "asset_id": str(asset_b)})
        assert err.status_code == 422 and "not assigned to you" in err.json()["error"]
        err = client.post(f"{URL}/tickets", headers=ha, json={**body, "license_id": str(uuid.uuid4())})
        assert err.status_code == 422 and "license not found" in err.json()["error"]
    finally:
        cleanup(db, marker, [lic])


def test_portal_status_actions_scope_and_whitelist(client, db):
    marker = uuid.uuid4().hex
    a = mk_user(db, marker, "a")
    b = mk_user(db, marker, "b")
    ha = mk_session(db, a, marker, "a")
    t_prog = mk_ticket(db, marker, "prog", a, "IN_PROGRESS")
    t_open = mk_ticket(db, marker, "open", a, "OPEN")
    t_b = mk_ticket(db, marker, "bt", b, "IN_PROGRESS")
    try:
        r = client.patch(f"{URL}/tickets/{t_prog}/status", headers=ha, json={"status": "RESOLVED"})
        assert r.status_code == 200 and r.json()["status"] == "RESOLVED", r.text
        assert db.scalar("SELECT COUNT(*) FROM audit_logs WHERE action = 'TICKET_STATUS' "
                         "AND actor_id = $1 AND target_id = $2", a, t_prog) == 1
        r = client.patch(f"{URL}/tickets/{t_prog}/status", headers=ha, json={"status": "OPEN"})
        assert r.status_code == 200 and r.json()["status"] == "OPEN"
        err = client.patch(f"{URL}/tickets/{t_open}/status", headers=ha, json={"status": "RESOLVED"})
        assert err.status_code == 422 and "illegal status transition" in err.json()["error"]
        err = client.patch(f"{URL}/tickets/{t_b}/status", headers=ha, json={"status": "RESOLVED"})
        assert err.status_code == 404
        err = client.patch(f"{URL}/tickets/{t_open}/status", headers=ha, json={"status": "IN_PROGRESS"})
        assert err.status_code == 422 and "RESOLVED (solved) or OPEN" in err.json()["error"]
    finally:
        cleanup(db, marker, [])


def test_grant_seat_allocates_resolves_comments_idempotent(client, db):
    marker = uuid.uuid4().hex
    staff = mk_user(db, marker, "staff", role="AGENT", department="IT")
    a = mk_user(db, marker, "a")
    hs = mk_session(db, staff, marker, "staff")
    ha = mk_session(db, a, marker, "a")
    lic = mk_license(db, marker, "grant")
    lic_name = db.scalar("SELECT name FROM licenses WHERE id = $1", lic)
    ticket = mk_ticket(db, marker, "gt", a, "OPEN", lic)
    ticket_no_lic = mk_ticket(db, marker, "gn", a, "OPEN", None)
    try:
        err = client.post(f"/api/v1/tickets/{ticket}/grant-seat", headers=ha)
        assert err.status_code == 403
        err = client.post(f"/api/v1/tickets/{ticket_no_lic}/grant-seat", headers=hs)
        assert err.status_code == 422 and "no license_id" in err.json()["error"]
        r = client.post(f"/api/v1/tickets/{ticket}/grant-seat", headers=hs)
        assert r.status_code == 200 and r.json()["status"] == "RESOLVED", r.text
        assert r.json()["license_id"] == str(lic)
        assert db.scalar("SELECT COUNT(*) FROM license_allocations WHERE license_id = $1 "
                         "AND user_id = $2 AND revoked_at IS NULL", lic, a) == 1
        comment = db.scalar("SELECT body FROM ticket_comments WHERE ticket_id = $1 "
                            "AND author_id = $2 ORDER BY created_at DESC LIMIT 1", ticket, staff)
        assert comment == f"You now have a {lic_name} seat. Sign in with your work account."
        assert db.scalar("SELECT COUNT(*) FROM audit_logs WHERE action = 'TICKET_SEAT_GRANTED' "
                         "AND actor_id = $1 AND target_id = $2", staff, ticket) == 1
        r2 = client.post(f"/api/v1/tickets/{ticket}/grant-seat", headers=hs)
        assert r2.status_code == 200 and r2.json()["status"] == "RESOLVED"
        assert db.scalar("SELECT COUNT(*) FROM license_allocations WHERE license_id = $1 "
                         "AND user_id = $2 AND revoked_at IS NULL", lic, a) == 1
        assert db.scalar("SELECT COUNT(*) FROM ticket_comments WHERE ticket_id = $1 "
                         "AND author_id = $2", ticket, staff) == 1
    finally:
        cleanup(db, marker, [lic])


def test_portal_team_scoping_and_tier_contacts(client, db):
    marker = uuid.uuid4().hex
    a = mk_user(db, marker, "a", department="ENG")
    b = mk_user(db, marker, "b", department="ENG")
    c = mk_user(db, marker, "c", department="HR")
    staff = mk_user(db, marker, "staff", role="AGENT", department="HR")
    admin = mk_user(db, marker, "admin", role="ADMIN", department="IT")
    inactive_staff = mk_user(db, marker, "idead", role="AGENT", department="ENG", active=False)
    ha = mk_session(db, a, marker, "a")
    loc1 = db.scalar("INSERT INTO locations (site, building) VALUES ($1, 'B1') RETURNING id",
                     f"F12Site-{marker}")
    loc2 = db.scalar("INSERT INTO locations (site, building) VALUES ($1, 'B2') RETURNING id",
                     f"F12Other-{marker}")
    asset_b = mk_asset(db, marker, "tb1", b, "ASSIGNED")
    db.execute("UPDATE assets SET location_id = $1 WHERE id = $2", loc1, asset_b)
    asset_admin1 = mk_asset(db, marker, "ta1", admin, "ASSIGNED")
    asset_admin2 = mk_asset(db, marker, "ta2", admin, "ASSIGNED")
    db.execute("UPDATE assets SET location_id = $1 WHERE id = $2", loc1, asset_admin1)
    db.execute("UPDATE assets SET location_id = $1 WHERE id = $2", loc2, asset_admin2)
    b_email = db.scalar("SELECT email FROM users WHERE id = $1", b)
    db.execute("INSERT INTO onboarding_events (event_type, person_name, person_email, start_date) "
               "VALUES ('OFFBOARDING', 'Leaver', $1, '2099-01-01')", b_email)
    try:
        v = client.get(f"{URL}/team", headers=ha).json()
        assert v["department"] == "ENG"
        colleagues = [p["id"] for p in v["colleagues"]]
        assert str(b) in colleagues and str(a) not in colleagues
        assert str(c) not in colleagues and str(inactive_staff) not in colleagues
        contacts = [p["id"] for p in v["it_contacts"]]
        assert str(staff) in contacts and str(admin) in contacts
        assert str(a) not in contacts and str(inactive_staff) not in contacts
        agent_name = db.scalar("SELECT name FROM roles WHERE code = 'AGENT'")
        employee_name = db.scalar("SELECT name FROM roles WHERE code = 'EMPLOYEE'")
        brow = next(p for p in v["colleagues"] if p["id"] == str(b))
        assert brow["role_code"] == "EMPLOYEE" and brow["role"] == employee_name
        assert brow["site"] == f"F12Site-{marker} / B1"
        assert brow["next_move"] == {"kind": "OFFBOARDING", "date": "2099-01-01"}
        srow = next(p for p in v["it_contacts"] if p["id"] == str(staff))
        assert srow["role_code"] == "AGENT" and srow["role"] == agent_name
        assert srow["site"] is None and srow["next_move"] is None
        arow = next(p for p in v["it_contacts"] if p["id"] == str(admin))
        assert arow["site"] is None, "two distinct locations -> no single site"
    finally:
        cleanup(db, marker, [])
        db.execute("DELETE FROM locations WHERE site LIKE $1", f"%{marker}%")


def test_portal_apps_browse_all_and_search(client, db):
    marker = uuid.uuid4().hex
    a = mk_user(db, marker, "a")
    ha = mk_session(db, a, marker, "a")
    lic = mk_license(db, marker, "appscat")
    for label, status in (("ok", "APPROVED"), ("no", "BLOCKED"), ("rev", "IN_REVIEW"), ("new", "NEW")):
        db.execute("INSERT INTO discovered_apps (name, purpose, status) VALUES ($1, $2, $3)",
                   f"F12App{label}-{marker}", f"purpose {label}", status)
    try:
        def find(rows, needle):
            return next(r for r in rows if needle in r["name"].lower())

        all_rows = client.get(f"{URL}/apps", headers=ha).json()
        lic_row = find(all_rows, "appscat")
        assert lic_row["verdict"] == "YES" and lic_row["reason"] == "Approved for work."
        assert find(all_rows, "f12appok")["verdict"] == "YES"
        assert find(all_rows, "f12appno")["verdict"] == "NO"
        assert find(all_rows, "f12appno")["reason"] == "Please stop using it."
        assert find(all_rows, "f12apprev")["verdict"] == "NOT_YET"
        assert find(all_rows, "f12apprev")["reason"] == "IT is checking it now."
        assert find(all_rows, "f12appnew")["reason"] == "Nobody has checked it yet."
        assert find(all_rows, "f12appok")["what"] == "purpose ok"

        def marked(rows):
            return sorted(r["name"] for r in rows if marker in r["name"])

        ws = client.get(f"{URL}/apps", headers=ha, params={"q": "  "}).json()
        assert len(marked(all_rows)) == 5 and marked(ws) == marked(all_rows)
        hit = client.get(f"{URL}/apps", headers=ha, params={"q": marker}).json()
        assert all(marker in r["name"] for r in hit) and marked(hit) == marked(all_rows)
        miss = client.get(f"{URL}/apps", headers=ha, params={"q": f"nomatch-{marker}"}).json()
        assert miss == []
    finally:
        db.execute("DELETE FROM discovered_apps WHERE name LIKE $1", f"%{marker}%")
        cleanup(db, marker, [lic])


def test_portal_router_gates_401_200_403(client, db):
    marker = uuid.uuid4().hex
    emp = mk_user(db, marker, "emp")
    staff = mk_user(db, marker, "staff", role="AGENT", department="ENG")
    he = mk_session(db, emp, marker, "emp")
    hs = mk_session(db, staff, marker, "staff")
    lic = mk_license(db, marker, "gate")
    ticket = mk_ticket(db, marker, "gate", emp, "OPEN", lic)
    try:
        for path in ("summary", "assets", "licenses", "team", "apps"):
            assert client.get(f"{URL}/{path}").status_code == 401, path
            r = client.get(f"{URL}/{path}", headers=he)
            assert r.status_code == 200, (path, r.text)
        r = client.post(f"{URL}/tickets", headers=he,
                        json={"title": f"b5 http ticket {marker}", "description": "via portal"})
        assert r.status_code == 201, r.text
        assert r.json()["requester_id"] == str(emp)
        assert client.post(f"/api/v1/tickets/{ticket}/grant-seat", headers=he).status_code == 403
        r = client.post(f"/api/v1/tickets/{ticket}/grant-seat", headers=hs)
        assert r.status_code == 200 and r.json()["status"] == "RESOLVED", r.text
    finally:
        cleanup(db, marker, [lic])
