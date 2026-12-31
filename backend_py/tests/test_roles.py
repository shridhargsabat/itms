import uuid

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
