import uuid

from itms.routes.users import normalize_email, role_is_active, role_of, search_pattern

URL = "/api/v1/users"
PW = "correcthorsebattery1"


def _marker():
    return uuid.uuid4().hex[:12]


def test_search_pattern_escapes_wildcards():
    # Rust users.rs:404-408
    assert search_pattern("  printer  ") == "%printer%"
    assert search_pattern("100%_x\\y") == "%100\\%\\_x\\\\y%"


def test_email_normalization_trims_lowercases_and_rejects():
    # Rust users.rs:465-472
    assert normalize_email("  Admin@Example.COM ") == "admin@example.com"
    assert normalize_email("a@b") == "a@b"
    assert normalize_email("no-at-sign") is None
    assert normalize_email("   ") is None
    assert normalize_email("") is None


def test_role_is_active_reads_role_master(db):
    # Rust users.rs:413-463 (DB-backed; seed applied by conftest migrations)
    assert role_is_active(db, "ADMIN")
    assert role_is_active(db, "AGENT")
    assert role_is_active(db, "EMPLOYEE")
    assert not role_is_active(db, "SUPERADMIN")
    assert not role_is_active(db, "admin")
    assert not role_is_active(db, "")
    code = "USR" + _marker().upper()
    db.execute("INSERT INTO roles (code, name, tier, active) VALUES ($1, 'Custom', 'staff', FALSE)", code)
    try:
        assert not role_is_active(db, code), "inactive role must fail"
        db.execute("UPDATE roles SET active = TRUE WHERE code = $1", code)
        assert role_is_active(db, code), "active role must pass"
    finally:
        db.execute("DELETE FROM roles WHERE code = $1", code)


def test_list_users_requires_staff_or_admin(client, as_):
    # T2 rescan fix: requester-tier accounts must not enumerate every user
    # (incl. inactive/other-department). Staff/admin keep search+paging;
    # employees use the department-scoped /portal/team directory instead.
    assert client.get(URL).status_code == 401
    assert client.get(URL, headers=as_("emp")).status_code == 403
    for who in ("agent", "admin"):
        r = client.get(URL, headers=as_(who))
        assert r.status_code == 200, who
        emails = {u["email"] for u in r.json()}
        assert "admin@parity.example" in emails


def test_list_users_filters_sort_and_pagination(client, db, as_):
    marker = _marker()
    for name, role, dept in (("Aaa One", "EMPLOYEE", "IT"), ("Aaa Two", "AGENT", "HR")):
        db.execute(
            "INSERT INTO users (name, email, role, department, password_hash) VALUES ($1,$2,$3,$4,'x')",
            f"zz{marker} {name}", f"zz{marker}-{role.lower()}@example.com", role, dept)
    try:
        # staff-tier search works (first leg as agent; the rest as admin)
        r = client.get(URL, headers=as_("agent"), params={"search": f"zz{marker}"})
        assert [u["name"] for u in r.json()] == [f"zz{marker} Aaa One", f"zz{marker} Aaa Two"]
        assert r.headers["x-total-count"] == "2"
        r = client.get(URL, headers=as_("admin"), params={"search": f"zz{marker}", "role": "AGENT"})
        assert [u["name"] for u in r.json()] == [f"zz{marker} Aaa Two"]
        r = client.get(URL, headers=as_("admin"), params={"search": f"zz{marker}", "department": "IT"})
        assert [u["name"] for u in r.json()] == [f"zz{marker} Aaa One"]
        r = client.get(URL, headers=as_("admin"),
                       params={"search": f"zz{marker}", "sort": "name", "order": "desc"})
        assert [u["name"] for u in r.json()] == [f"zz{marker} Aaa Two", f"zz{marker} Aaa One"]
        r = client.get(URL, headers=as_("admin"), params={"search": f"zz{marker}", "limit": 1, "offset": 1})
        assert [u["name"] for u in r.json()] == [f"zz{marker} Aaa Two"]
        assert r.headers["x-total-count"] == "2"
        # wildcard in search is literal, not a pattern
        r = client.get(URL, headers=as_("admin"), params={"search": "zz%"})
        assert r.json() == []
        # bad sort falls back to name; bad limit is a query rejection
        r = client.get(URL, headers=as_("admin"), params={"search": f"zz{marker}", "sort": "bogus"})
        assert r.status_code == 200 and r.json()[0]["name"] == f"zz{marker} Aaa One"
        assert client.get(URL, headers=as_("admin"), params={"limit": "abc"}).status_code == 400
    finally:
        db.execute("DELETE FROM users WHERE email LIKE $1", f"zz{marker}%")


def test_list_users_omitted_limit_defaults_to_100(client, db, as_):
    # T2 rescan fix: no limit must not dump the whole table (default page 100,
    # total still reports the full filtered count, offset paging still works).
    marker = _marker()
    for i in range(105):
        db.execute(
            "INSERT INTO users (name, email, role, department, password_hash) "
            "VALUES ($1,$2,'EMPLOYEE','IT','x')",
            f"zz{marker} Bulk {i:03d}", f"zz{marker}-bulk{i:03d}@example.com")
    try:
        r = client.get(URL, headers=as_("admin"), params={"search": f"zz{marker}"})
        assert r.status_code == 200
        assert len(r.json()) == 100
        assert r.headers["x-total-count"] == "105"
        r = client.get(URL, headers=as_("agent"), params={"search": f"zz{marker}", "offset": 100})
        assert len(r.json()) == 5
        assert r.headers["x-total-count"] == "105"
    finally:
        db.execute("DELETE FROM users WHERE email LIKE $1", f"zz{marker}%")


def test_create_user_defaults_and_normalization(client, db, as_):
    marker = _marker()
    r = client.post(URL, headers=as_("admin"), json={
        "email": f"  New{marker}@Example.COM ", "name": "  New Person  ", "password": PW})
    assert r.status_code == 201
    body = r.json()
    assert body["email"] == f"new{marker}@example.com"
    assert body["name"] == "New Person"
    assert body["role"] == "EMPLOYEE" and body["department"] == "IT" and body["active"] is True
    uid = body["id"]
    try:
        row = db.fetch_one("SELECT actor_id, action, diff FROM audit_logs WHERE target_id = $1", uuid.UUID(uid))
        assert row["action"] == "USER_CREATE" and str(row["actor_id"]).endswith("a1")
        assert row["diff"] == {"old": {}, "new": {"email": body["email"], "name": "New Person",
                                                   "role": "EMPLOYEE", "department": "IT"}}
        # duplicate (normalized) email -> 409
        r = client.post(URL, headers=as_("admin"), json={
            "email": body["email"].upper(), "name": "Dup", "password": PW})
        assert (r.status_code, r.json()) == (409, {"error": "email already exists"})
    finally:
        db.execute("DELETE FROM audit_logs WHERE target_id = $1", uuid.UUID(uid))
        db.execute("DELETE FROM sessions WHERE user_id = $1", uuid.UUID(uid))
        db.execute("DELETE FROM users WHERE id = $1", uuid.UUID(uid))


def test_create_user_validation_and_gates(client, as_):
    marker = _marker()
    good = {"email": f"v{marker}@example.com", "name": "V", "password": PW}
    assert client.post(URL, json=good).status_code == 401
    assert client.post(URL, headers=as_("emp"), json=good).status_code == 403
    assert client.post(URL, headers=as_("agent"), json=good).status_code == 403
    r = client.post(URL, headers=as_("admin"), json={**good, "email": "nope"})
    assert (r.status_code, r.json()) == (400, {"error": "valid email and name required"})
    r = client.post(URL, headers=as_("admin"), json={**good, "name": "   "})
    assert (r.status_code, r.json()) == (400, {"error": "valid email and name required"})
    r = client.post(URL, headers=as_("admin"), json={**good, "role": "SUPERADMIN"})
    assert (r.status_code, r.json()) == (400, {"error": "role must be an active role from the role master"})
    r = client.post(URL, headers=as_("admin"), json={**good, "role": "admin"})
    assert r.status_code == 400
    r = client.post(URL, headers=as_("admin"), json={**good, "password": "short"})
    assert (r.status_code, r.json()) == (400, {"error": "password must be at least 12 characters"})
    # malformed JSON / missing field / wrong content-type (axum extractor parity)
    r = client.post(URL, headers={**as_("admin"), "content-type": "application/json"},
                    content="{")
    assert r.status_code == 400
    r = client.post(URL, headers=as_("admin"), json={"email": "x@y.z"})
    assert r.status_code == 422
    r = client.post(URL, headers=as_("admin"), content="{}")
    assert r.status_code == 415


def _mk_user(db, marker, label, role="EMPLOYEE"):
    return db.fetch_one(
        "INSERT INTO users (name, email, role, department, password_hash, active) "
        "VALUES ($1,$2,$3,'IT','test-hash',TRUE) RETURNING id",
        f"sec01-{label}-{marker}", f"sec01-{label}-{marker}@example.com", role)["id"]


def _seed_session(db, user_id):
    db.execute("INSERT INTO sessions (user_id, token_hash, expires_at) "
               "VALUES ($1,$2, NOW() + INTERVAL '1 hour')",
               user_id, f"sec01-{uuid.uuid4().hex}")


def _session_count(db, user_id):
    return db.scalar("SELECT COUNT(*) FROM sessions WHERE user_id = $1", user_id)


def _cleanup_users(db, ids):
    db.execute("DELETE FROM sessions WHERE user_id = ANY($1)", ids)
    db.execute("DELETE FROM audit_logs WHERE target_id = ANY($1) AND action = 'USER_UPDATE'", ids)
    db.execute("DELETE FROM users WHERE id = ANY($1)", ids)


def test_password_deactivate_and_role_change_revoke_sessions(client, db, as_):
    # Rust users.rs:515-657 (r3_sec01_session_revoke_tests), via HTTP PATCH.
    marker = _marker()
    victim = _mk_user(db, marker, "victim")
    try:
        _seed_session(db, victim)
        r = client.patch(f"{URL}/{victim}", headers=as_("admin"),
                         json={"name": f"sec01 renamed {marker}"})
        assert r.status_code == 200, r.text
        assert _session_count(db, victim) == 1, "name edit must not revoke"

        r = client.patch(f"{URL}/{victim}", headers=as_("admin"),
                         json={"password": f"sec01-new-pw-{marker}"})
        assert r.status_code == 200, r.text
        assert _session_count(db, victim) == 0, "password change must revoke sessions"

        _seed_session(db, victim)
        r = client.patch(f"{URL}/{victim}", headers=as_("admin"), json={"active": False})
        assert r.status_code == 200, r.text
        assert _session_count(db, victim) == 0, "deactivation must revoke sessions"
        r = client.patch(f"{URL}/{victim}", headers=as_("admin"), json={"active": True})
        assert r.status_code == 200, r.text
        assert _session_count(db, victim) == 0, "reactivation must not resurrect sessions"

        _seed_session(db, victim)
        r = client.patch(f"{URL}/{victim}", headers=as_("admin"), json={"role": "AGENT"})
        assert r.status_code == 200, r.text
        assert _session_count(db, victim) == 0, "role change must revoke sessions"
    finally:
        _cleanup_users(db, [victim])


def test_password_change_revokes_sessions(client, db, as_):
    marker = _marker()
    victim = _mk_user(db, marker, "pwrevoke")
    try:
        _seed_session(db, victim)
        r = client.patch(f"{URL}/{victim}", headers=as_("admin"),
                         json={"password": f"brand-new-pw-{marker}"})
        assert r.status_code == 200 and _session_count(db, victim) == 0
        row = db.fetch_one(
            "SELECT diff FROM audit_logs WHERE target_id = $1 AND action = 'USER_UPDATE' ORDER BY created_at DESC",
            victim)
        assert row["diff"]["new"]["password_changed"] is True
    finally:
        _cleanup_users(db, [victim])


def test_deactivation_revokes_sessions(client, db, as_):
    marker = _marker()
    victim = _mk_user(db, marker, "deactrevoke")
    try:
        _seed_session(db, victim)
        r = client.patch(f"{URL}/{victim}", headers=as_("admin"), json={"active": False})
        assert r.status_code == 200 and r.json()["active"] is False
        assert _session_count(db, victim) == 0
    finally:
        _cleanup_users(db, [victim])


def test_role_change_revokes_sessions(client, db, as_):
    marker = _marker()
    victim = _mk_user(db, marker, "rolerevoke")
    try:
        _seed_session(db, victim)
        r = client.patch(f"{URL}/{victim}", headers=as_("admin"), json={"role": "AGENT"})
        assert r.status_code == 200 and r.json()["role"] == "AGENT"
        assert _session_count(db, victim) == 0
        # same-role patch is not a change -> no revocation
        _seed_session(db, victim)
        r = client.patch(f"{URL}/{victim}", headers=as_("admin"), json={"role": "AGENT"})
        assert r.status_code == 200 and _session_count(db, victim) == 1
    finally:
        _cleanup_users(db, [victim])


def test_update_user_validation_guards_and_gates(client, db, as_):
    marker = _marker()
    victim = _mk_user(db, marker, "upd")
    admin_id = db.scalar("SELECT id FROM users WHERE email = 'admin@parity.example'")
    seed_admin = _mk_user(db, marker, "seedadmin")
    db.execute("UPDATE users SET email = 'admin@itms.local' WHERE id = $1", seed_admin)
    try:
        base = f"{URL}/{victim}"
        assert client.patch(base, json={"name": "X"}).status_code == 401
        assert client.patch(base, headers=as_("emp"), json={"name": "X"}).status_code == 403
        r = client.patch(f"{URL}/nope", headers=as_("admin"), json={})
        assert r.status_code == 400  # plain Path<Uuid>: axum 400 text
        missing = uuid.uuid4()
        r = client.patch(f"{URL}/{missing}", headers=as_("admin"), json={"name": "X"})
        assert (r.status_code, r.json()) == (404, {"error": "user not found"})
        r = client.patch(base, headers=as_("admin"), json={"email": "no-at"})
        assert (r.status_code, r.json()) == (400, {"error": "valid email required"})
        r = client.patch(base, headers=as_("admin"), json={"role": "SUPERADMIN"})
        assert (r.status_code, r.json()) == (400, {"error": "role must be an active role from the role master"})
        r = client.patch(base, headers=as_("admin"), json={"password": "short"})
        assert (r.status_code, r.json()) == (400, {"error": "password must be at least 12 characters"})
        # self-lockout guards (actor = seed admin a1)
        r = client.patch(f"{URL}/{admin_id}", headers=as_("admin"), json={"role": "EMPLOYEE"})
        assert (r.status_code, r.json()) == (400, {"error": "cannot change your own role"})
        r = client.patch(f"{URL}/{admin_id}", headers=as_("admin"), json={"active": False})
        assert (r.status_code, r.json()) == (400, {"error": "cannot deactivate your own account"})
        # seed-admin guard takes precedence for admin@itms.local
        r = client.patch(f"{URL}/{seed_admin}", headers=as_("admin"), json={"active": False})
        assert (r.status_code, r.json()) == (400, {"error": "cannot disable the seed admin"})
        # duplicate email -> 409
        r = client.patch(base, headers=as_("admin"), json={"email": "admin@parity.example"})
        assert (r.status_code, r.json()) == (409, {"error": "email already exists"})
        # malformed body -> 400 (after gates; admin)
        r = client.patch(base, headers={**as_("admin"), "content-type": "application/json"}, content="{")
        assert r.status_code == 400
        # success: email normalized, name trimmed
        r = client.patch(base, headers=as_("admin"),
                         json={"email": f"  Up{marker}@EXAMPLE.com ", "name": "  Renamed  "})
        assert r.status_code == 200
        assert r.json()["email"] == f"up{marker}@example.com" and r.json()["name"] == "Renamed"
    finally:
        _cleanup_users(db, [victim, seed_admin])


def test_role_of_returns_role_or_none(db):
    admin_id = db.scalar("SELECT id FROM users WHERE email = 'admin@parity.example'")
    assert role_of(db, admin_id) == "ADMIN"
    assert role_of(db, uuid.uuid4()) is None
