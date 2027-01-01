import uuid
from pathlib import Path

from itms import role_tiers
from itms.routes.roles import normalize_role_code, role_audit_id, valid_tier

URL = "/api/v1/roles"


def test_normalize_role_code_accepts_upper_snake():
    assert normalize_role_code("OPS") == "OPS"
    assert normalize_role_code("  OPS_LEAD  ") == "OPS_LEAD"
    assert normalize_role_code("AB") == "AB"
    assert normalize_role_code("A" * 30) == "A" * 30
    assert normalize_role_code("OPS2") == "OPS2"


def test_normalize_role_code_rejects_bad_shapes():
    # Lowercase input is rejected, not silently uppercased.
    assert normalize_role_code("ops") is None
    assert normalize_role_code("Ops") is None
    assert normalize_role_code("") is None
    assert normalize_role_code("A") is None  # min 2 chars
    assert normalize_role_code("A" * 31) is None  # max 30 chars
    assert normalize_role_code("1OPS") is None  # must start with a letter
    assert normalize_role_code("_OPS") is None
    assert normalize_role_code("OPS-LEAD") is None
    assert normalize_role_code("OPS LEAD") is None


def test_valid_tier_matches_migration_check():
    assert valid_tier("admin")
    assert valid_tier("staff")
    assert valid_tier("requester")
    assert not valid_tier("ADMIN")
    assert not valid_tier("superadmin")
    assert not valid_tier("")


def test_audit_id_is_stable_and_code_specific():
    assert role_audit_id("OPS") == role_audit_id("OPS")
    assert role_audit_id("OPS") != role_audit_id("OPS_LEAD")
    assert role_audit_id("ADMIN") != uuid.UUID(int=0)


def test_create_role_validation_and_duplicate(client, db, as_):
    code = "OPS" + uuid.uuid4().hex[:6].upper()
    try:
        # Lowercase code -> 400 with the canonical message.
        r = client.post(URL, headers=as_("admin"), json={
            "code": "ops", "name": "Ops", "tier": "staff"})
        assert (r.status_code, r.json()) == (400, {
            "error": "code must be UPPER_SNAKE (2-30 chars, start with a letter)"})

        # Blank / overlong name -> 400.
        for name in ("", "   ", "x" * 101):
            r = client.post(URL, headers=as_("admin"), json={
                "code": code, "name": name, "tier": "staff"})
            assert (r.status_code, r.json()) == (400, {
                "error": "name must be non-empty and at most 100 characters"}), name

        # Overlong description -> 400.
        r = client.post(URL, headers=as_("admin"), json={
            "code": code, "name": "Ops", "description": "d" * 501, "tier": "staff"})
        assert (r.status_code, r.json()) == (400, {
            "error": "description must be at most 500 characters"})

        # Bad tier -> 400.
        r = client.post(URL, headers=as_("admin"), json={
            "code": code, "name": "Ops", "tier": "superadmin"})
        assert (r.status_code, r.json()) == (400, {
            "error": "tier must be admin, staff or requester"})

        # Happy path -> 201, trimmed, and the tier cache now knows the role.
        r = client.post(URL, headers=as_("admin"), json={
            "code": f"  {code}  ", "name": "  Ops  ",
            "description": " Ops crew ", "tier": "staff"})
        assert r.status_code == 201, r.text
        assert r.json() == {"code": code, "name": "Ops", "description": "Ops crew",
                            "tier": "staff", "is_system": False, "active": True,
                            "user_count": 0}
        assert role_tiers.tier_of(code) == "staff"

        # Duplicate -> 409.
        r = client.post(URL, headers=as_("admin"), json={
            "code": code, "name": "Ops again", "tier": "staff"})
        assert (r.status_code, r.json()) == (409, {"error": "role already exists"})

        # Built-in tier is immutable -> 400 (roles.rs test leg).
        r = client.patch(f"{URL}/AGENT", headers=as_("admin"), json={"tier": "admin"})
        assert (r.status_code, r.json()) == (400, {
            "error": "tier of a built-in role cannot be changed"})

        # Built-in cannot be deleted -> 409 (roles.rs test leg).
        r = client.delete(f"{URL}/EMPLOYEE", headers=as_("admin"))
        assert (r.status_code, r.json()) == (409, {
            "error": "built-in role cannot be deleted"})
    finally:
        db.execute("DELETE FROM audit_logs WHERE action LIKE 'ROLE_%' AND target_id = $1",
                   role_audit_id(code))
        db.execute("DELETE FROM roles WHERE code = $1", code)
        role_tiers.refresh(db)


def test_create_role_defaults_description_to_empty(client, db, as_):
    code = "DEF" + uuid.uuid4().hex[:6].upper()
    try:
        r = client.post(URL, headers=as_("admin"), json={
            "code": code, "name": "Defaulted", "tier": "requester"})
        assert r.status_code == 201, r.text
        assert r.json()["description"] == ""
        # Explicit null behaves the same (serde Option<String>).
        code2 = "DEF" + uuid.uuid4().hex[:6].upper()
        r = client.post(URL, headers=as_("admin"), json={
            "code": code2, "name": "NullDesc", "description": None, "tier": "requester"})
        assert (r.status_code, r.json()["description"]) == (201, "")
        db.execute("DELETE FROM roles WHERE code = $1", code2)
    finally:
        db.execute("DELETE FROM audit_logs WHERE action LIKE 'ROLE_%' AND target_id = $1",
                   role_audit_id(code))
        db.execute("DELETE FROM roles WHERE code = $1", code)
        role_tiers.refresh(db)


def test_list_roles_orders_by_tier_then_code(client, as_):
    r = client.get(URL, headers=as_("emp"))
    assert r.status_code == 200, r.text
    rows = r.json()
    assert [row["code"] for row in rows[:3]] == ["ADMIN", "AGENT", "EMPLOYEE"]
    by_code = {row["code"]: row for row in rows}
    assert by_code["AGENT"]["name"] == "IT Support Engineer"  # 0032 rename
    assert by_code["AGENT"]["is_system"] is True and by_code["AGENT"]["active"] is True
    assert by_code["ADMIN"]["user_count"] == 1
    assert by_code["EMPLOYEE"]["user_count"] >= 2


def test_update_and_delete_role(client, db, as_):
    code = "UPD" + uuid.uuid4().hex[:6].upper()
    marker = uuid.uuid4().hex[:8]
    email = f"roles-assignee-{marker}@example.com"
    try:
        r = client.post(URL, headers=as_("admin"), json={
            "code": code, "name": "Ops", "tier": "staff"})
        assert r.status_code == 201, r.text

        # Unknown code -> 404 (path param is a string, never a UUID parse error).
        r = client.patch(f"{URL}/NOPE99", headers=as_("admin"), json={"name": "X"})
        assert (r.status_code, r.json()) == (404, {"error": "role not found"})
        r = client.delete(f"{URL}/NOPE99", headers=as_("admin"))
        assert (r.status_code, r.json()) == (404, {"error": "role not found"})

        # Field validation mirrors create.
        r = client.patch(f"{URL}/{code}", headers=as_("admin"), json={"name": "  "})
        assert (r.status_code, r.json()) == (400, {
            "error": "name must be non-empty and at most 100 characters"})
        r = client.patch(f"{URL}/{code}", headers=as_("admin"),
                         json={"description": "d" * 501})
        assert (r.status_code, r.json()) == (400, {
            "error": "description must be at most 500 characters"})
        r = client.patch(f"{URL}/{code}", headers=as_("admin"), json={"tier": "nope"})
        assert (r.status_code, r.json()) == (400, {
            "error": "tier must be admin, staff or requester"})

        # Built-in cannot be deactivated; same-tier patch is allowed.
        r = client.patch(f"{URL}/AGENT", headers=as_("admin"), json={"active": False})
        assert (r.status_code, r.json()) == (400, {
            "error": "built-in roles cannot be deactivated"})
        r = client.patch(f"{URL}/AGENT", headers=as_("admin"), json={"tier": "staff"})
        assert r.status_code == 200, r.text

        # Happy patch: trimmed name/description, tier change refreshes the cache.
        r = client.patch(f"{URL}/{code}", headers=as_("admin"), json={
            "name": " Ops Leads ", "description": " Crew leads ", "tier": "admin"})
        assert r.status_code == 200, r.text
        assert r.json() == {"code": code, "name": "Ops Leads", "description": "Crew leads",
                            "tier": "admin", "is_system": False, "active": True,
                            "user_count": 0}
        assert role_tiers.tier_of(code) == "admin"

        # Assigned role: deactivation and deletion both 409 with the count.
        db.execute("INSERT INTO users (name, email, role, department, password_hash) "
                   "VALUES ($1, $2, $3, 'IT', 'test-hash')", f"assignee-{marker}", email, code)
        r = client.patch(f"{URL}/{code}", headers=as_("admin"), json={"active": False})
        assert (r.status_code, r.json()) == (409, {
            "error": "role is assigned to 1 users — reassign them first"})
        r = client.delete(f"{URL}/{code}", headers=as_("admin"))
        assert (r.status_code, r.json()) == (409, {
            "error": "role is assigned to 1 users — reassign them first"})
        db.execute("DELETE FROM users WHERE email = $1", email)

        # Unassigned now: deactivate works (cache drops it), delete works (204).
        r = client.patch(f"{URL}/{code}", headers=as_("admin"), json={"active": False})
        assert (r.status_code, r.json()["active"]) == (200, False)
        assert role_tiers.tier_of(code) is None
        r = client.delete(f"{URL}/{code}", headers=as_("admin"))
        assert r.status_code == 204, r.text
        assert role_tiers.tier_of(code) is None
        r = client.delete(f"{URL}/{code}", headers=as_("admin"))
        assert (r.status_code, r.json()) == (404, {"error": "role not found"})
    finally:
        db.execute("DELETE FROM users WHERE email = $1", email)
        db.execute("DELETE FROM audit_logs WHERE action LIKE 'ROLE_%' AND target_id = $1",
                   role_audit_id(code))
        db.execute("DELETE FROM roles WHERE code = $1", code)
        role_tiers.refresh(db)


def test_rename_staff_role_migration_0032_updates_display_name_only():
    # Port of rename_staff_role_migration_tests in roles.rs: the rename ships
    # only in 0032 (0030 is checksummed on prod and must not be edited), and
    # the user-facing copy follows suit.
    root = Path(__file__).resolve().parents[2]
    sql = (root / "backend_py" / "migrations" / "0032_rename_staff_role.sql").read_text()
    assert "UPDATE roles" in sql
    assert "'IT Support Engineer'" in sql
    assert "WHERE code = 'AGENT'" in sql
    assert "is_system" in sql
    roles_0030 = (root / "backend_py" / "migrations" / "0030_roles.sql").read_text()
    assert "IT Support Engineer" not in roles_0030

    routes = root / "backend_py" / "itms" / "routes"
    shared = root / "backend_py" / "itms" / "shared"
    old_copy = [
        ("kb.py", "agents and admins only"),
        ("templates.py", "agents and admins only"),
        ("vendors.py", "agents and admins only"),
        ("tickets.py", "agents and admins only"),
        ("requests.py", "only agents can reassign"),
        ("requests.py", "only agents can approve"),
        ("requests.py", "only agents can reject"),
        ("requests.py", "only the requester or agents can edit"),
    ]
    for fname, old in old_copy:
        assert old not in (routes / fname).read_text(), f"{fname} still carries: {old}"
    for fname in ("kb.py", "templates.py", "vendors.py", "tickets.py"):
        assert "IT support engineers and admins only" in (routes / fname).read_text()
    assert "assignee must be an agent or admin" not in (shared / "ticket_rules.py").read_text()
    assert "assignee must be an IT support engineer or admin" in (shared / "ticket_rules.py").read_text()
    requests_src = (routes / "requests.py").read_text()
    assert "only IT support engineers can reassign" in requests_src
    assert "only IT support engineers can approve" in requests_src
    assert "only IT support engineers can reject" in requests_src
    assert "only the requester or IT support engineers can edit this request" in requests_src
    assert "an IT support engineer" in requests_src
