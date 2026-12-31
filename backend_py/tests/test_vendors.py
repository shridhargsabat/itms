import uuid
from datetime import UTC, date, datetime

import pytest

from itms.errors import AppError
from itms.routes.vendors import Claim, Vendor, require_admin, require_staff, validate_vendor
from itms.wire import dumps, project

URL = "/api/v1/vendors"
CLAIMS_URL = "/api/v1/claims"


def _ts():
    return datetime(2026, 1, 1, tzinfo=UTC)


def _name(prefix="Vendor"):
    return f"{prefix}-{uuid.uuid4().hex[:12]}"


def test_vendor_serializes_snake_case():
    v = Vendor(
        id=uuid.UUID(int=1), name="Acme", contact_name="Jo", contact_email="jo@example.com",
        contact_phone="123", support_link="https://example.com", amc_expiry=date(2026, 12, 31),
        created_at=_ts(), updated_at=_ts())
    val = project(Vendor, v.model_dump())
    for key in ("id", "name", "contact_name", "contact_email", "contact_phone", "support_link",
                "amc_expiry", "created_at", "updated_at"):
        assert key in val, f"missing snake_case key {key}"
    for key in ("contactName", "contactEmail", "contactPhone", "supportLink", "amcExpiry",
                "createdAt", "updatedAt"):
        assert key not in val, f"unexpected camelCase key {key}"
    dumped = dumps(val)
    assert '"2026-12-31"' in dumped and '"2026-01-01T00:00:00Z"' in dumped


def test_claim_serializes_snake_case():
    c = Claim(
        id=uuid.UUID(int=2), vendor_id=uuid.UUID(int=1), asset_id=uuid.UUID(int=3),
        ticket_id=uuid.UUID(int=4), issue="broken", outcome=None, replacement=False,
        created_at=_ts(), asset_tag="AST-1", asset_name="Laptop", ticket_number="INC-1",
        vendor_name="Acme")
    val = project(Claim, c.model_dump())
    for key in ("id", "vendor_id", "asset_id", "ticket_id", "issue", "outcome", "replacement",
                "created_at", "asset_tag", "asset_name", "ticket_number", "vendor_name"):
        assert key in val, f"missing snake_case key {key}"
    for key in ("vendorId", "assetId", "ticketId", "createdAt", "assetTag", "assetName",
                "ticketNumber", "vendorName"):
        assert key not in val, f"unexpected camelCase key {key}"


def test_require_staff_fails_closed_on_unknown_roles():
    for role in ("EMPLOYEE", "UNKNOWN_ROLE", "", "admin", "agent"):
        with pytest.raises(AppError) as e:
            require_staff(role)
        assert e.value.status == 403, f"role={role!r}"
        assert e.value.message == "IT support engineers and admins only"
    require_staff("AGENT")
    require_staff("ADMIN")
    # Admin gate likewise: staff tier does not pass.
    with pytest.raises(AppError) as e:
        require_admin("AGENT")
    assert e.value.status == 403
    assert e.value.message == "admins only"
    require_admin("ADMIN")


def test_vendor_name_cap_is_bytes_not_chars():
    # Rust String::len() is bytes: 61 two-byte chars = 122 bytes > 120.
    with pytest.raises(AppError) as e:
        validate_vendor(_name_input("é" * 61))
    assert (e.value.status, e.value.message) == (400, "vendor name too long (max 120)")
    validate_vendor(_name_input("é" * 60))  # exactly 120 bytes passes
    validate_vendor(_name_input("x" * 120))
    with pytest.raises(AppError) as e:
        validate_vendor(_name_input("   "))
    assert (e.value.status, e.value.message) == (400, "vendor name is required")
    with pytest.raises(AppError) as e:
        validate_vendor(_name_input(""))
    assert e.value.message == "vendor name is required"


def _name_input(name):
    from itms.routes.vendors import VendorInput

    return VendorInput(name=name)


def test_create_and_list_vendors(client, db, as_):
    admin_id = db.scalar("SELECT id FROM users WHERE email = 'admin@parity.example'")
    name = _name()
    r = client.post(URL, headers=as_("agent"),
                    json={"name": f"  {name}  ", "contact_name": "Jo", "amc_expiry": "2027-03-31"})
    assert r.status_code == 201, r.text
    row = r.json()
    assert row["name"] == name and row["contact_name"] == "Jo" and row["amc_expiry"] == "2027-03-31"
    assert row["contact_email"] is None and row["support_link"] is None
    audit = db.fetch_one(
        "SELECT actor_id, action, target_type, diff FROM audit_logs WHERE target_id = $1",
        uuid.UUID(row["id"]))
    assert audit["action"] == "VENDOR_CREATED" and audit["target_type"] == "vendor"
    assert audit["diff"] == {"name": name}
    assert str(audit["actor_id"]).endswith("a2")  # agent seed user

    rows = client.get(URL, headers=as_("emp")).json()
    assert name in {r["name"] for r in rows}
    names = [r["name"] for r in rows]
    assert names == sorted(names), "ORDER BY name"

    assert client.get(URL).status_code == 401
    r = client.post(URL, headers=as_("emp"), json={"name": _name()})
    assert (r.status_code, r.json()) == (403, {"error": "IT support engineers and admins only"})
    r = client.post(URL, headers=as_("agent"), json={"name": "  "})
    assert (r.status_code, r.json()) == (400, {"error": "vendor name is required"})
    r = client.post(URL, headers=as_("agent"), json={"name": "é" * 61})
    assert (r.status_code, r.json()) == (400, {"error": "vendor name too long (max 120)"})
    r = client.post(URL, headers=as_("agent"), json={"name": name})
    assert (r.status_code, r.json()) == (409, {"error": "vendor name already exists"})
    assert client.post(URL, headers=as_("agent"), json={}).status_code == 422
    assert admin_id is not None


def test_duplicate_vendor_name_is_409(client, as_):
    name = _name("DupVendor")
    r = client.post(URL, headers=as_("agent"), json={"name": name})
    assert r.status_code == 201
    r = client.post(URL, headers=as_("agent"), json={"name": name})
    assert (r.status_code, r.json()) == (409, {"error": "vendor name already exists"})
    other = client.post(URL, headers=as_("agent"), json={"name": _name("DupOther")}).json()
    r = client.put(f"{URL}/{other['id']}", headers=as_("agent"), json={"name": name})
    assert (r.status_code, r.json()) == (409, {"error": "vendor name already exists"})


def test_update_and_delete_vendor(client, db, as_):
    admin_id = db.scalar("SELECT id FROM users WHERE email = 'admin@parity.example'")
    made = client.post(URL, headers=as_("agent"), json={"name": _name()}).json()
    r = client.put(f"{URL}/{made['id']}", headers=as_("emp"), json={"name": "X"})
    assert (r.status_code, r.json()) == (403, {"error": "IT support engineers and admins only"})
    assert client.put(f"{URL}/nope", headers=as_("agent"), json={"name": "X"}).status_code == 400
    r = client.put(f"{URL}/{uuid.uuid4()}", headers=as_("agent"), json={"name": "X"})
    assert (r.status_code, r.json()) == (404, {"error": "vendor not found"})
    r = client.put(f"{URL}/{made['id']}", headers=as_("agent"), json={"name": "  "})
    assert (r.status_code, r.json()) == (400, {"error": "vendor name is required"})
    new_name = _name("Renamed")
    r = client.put(f"{URL}/{made['id']}", headers=as_("agent"),
                   json={"name": new_name, "contact_email": "a@b.c", "amc_expiry": "2028-01-01"})
    assert r.status_code == 200 and r.json()["name"] == new_name and r.json()["amc_expiry"] == "2028-01-01"
    # PUT replaces (absent optionals become NULL), as Rust binds them all.
    assert r.json()["contact_name"] is None
    audit = db.fetch_one(
        "SELECT actor_id, action, diff FROM audit_logs WHERE target_id = $1 AND action = 'VENDOR_UPDATED'",
        uuid.UUID(made["id"]))
    assert audit["diff"] == {"name": new_name} and str(audit["actor_id"]).endswith("a2")

    r = client.delete(f"{URL}/{made['id']}", headers=as_("agent"))
    assert (r.status_code, r.json()) == (403, {"error": "admins only"})
    assert client.delete(f"{URL}/nope", headers=as_("admin")).status_code == 400
    assert client.delete(f"{URL}/{made['id']}", headers=as_("admin")).status_code == 204
    audit = db.fetch_one(
        "SELECT actor_id, action, diff FROM audit_logs WHERE target_id = $1 AND action = 'VENDOR_DELETED'",
        uuid.UUID(made["id"]))
    assert audit["diff"] == {"name": new_name} and audit["actor_id"] == admin_id
    r = client.delete(f"{URL}/{made['id']}", headers=as_("admin"))
    assert (r.status_code, r.json()) == (404, {"error": "vendor not found"})
    assert client.get(URL).status_code == 401

