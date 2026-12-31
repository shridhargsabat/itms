import uuid

from itms.routes.users import normalize_email, role_is_active, search_pattern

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


def test_list_users_open_to_any_authenticated(client, as_):
    assert client.get(URL).status_code == 401
    r = client.get(URL, headers=as_("emp"))
    assert r.status_code == 200
    emails = {u["email"] for u in r.json()}
    assert "admin@parity.example" in emails


def test_list_users_filters_sort_and_pagination(client, db, as_):
    marker = _marker()
    for name, role, dept in (("Aaa One", "EMPLOYEE", "IT"), ("Aaa Two", "AGENT", "HR")):
        db.execute(
            "INSERT INTO users (name, email, role, department, password_hash) VALUES ($1,$2,$3,$4,'x')",
            f"zz{marker} {name}", f"zz{marker}-{role.lower()}@example.com", role, dept)
    try:
        r = client.get(URL, headers=as_("emp"), params={"search": f"zz{marker}"})
        assert [u["name"] for u in r.json()] == [f"zz{marker} Aaa One", f"zz{marker} Aaa Two"]
        assert r.headers["x-total-count"] == "2"
        r = client.get(URL, headers=as_("emp"), params={"search": f"zz{marker}", "role": "AGENT"})
        assert [u["name"] for u in r.json()] == [f"zz{marker} Aaa Two"]
        r = client.get(URL, headers=as_("emp"), params={"search": f"zz{marker}", "department": "IT"})
        assert [u["name"] for u in r.json()] == [f"zz{marker} Aaa One"]
        r = client.get(URL, headers=as_("emp"),
                       params={"search": f"zz{marker}", "sort": "name", "order": "desc"})
        assert [u["name"] for u in r.json()] == [f"zz{marker} Aaa Two", f"zz{marker} Aaa One"]
        r = client.get(URL, headers=as_("emp"), params={"search": f"zz{marker}", "limit": 1, "offset": 1})
        assert [u["name"] for u in r.json()] == [f"zz{marker} Aaa Two"]
        assert r.headers["x-total-count"] == "2"
        # wildcard in search is literal, not a pattern
        r = client.get(URL, headers=as_("emp"), params={"search": "zz%"})
        assert r.json() == []
        # bad sort falls back to name; bad limit is a query rejection
        r = client.get(URL, headers=as_("emp"), params={"search": f"zz{marker}", "sort": "bogus"})
        assert r.status_code == 200 and r.json()[0]["name"] == f"zz{marker} Aaa One"
        assert client.get(URL, headers=as_("emp"), params={"limit": "abc"}).status_code == 400
    finally:
        db.execute("DELETE FROM users WHERE email LIKE $1", f"zz{marker}%")
