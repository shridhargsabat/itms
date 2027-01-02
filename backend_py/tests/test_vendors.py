import uuid
from datetime import UTC, date, datetime

import pytest

from itms.errors import AppError
from itms.routes.vendors import (
    CategoryBucket,
    Claim,
    DepartmentBucket,
    Vendor,
    VendorCoverage,
    require_admin,
    require_staff,
    validate_vendor,
)
from itms.wire import dumps, project

URL = "/api/v1/vendors"
CLAIMS_URL = "/api/v1/claims"


def _ts():
    return datetime(2026, 1, 1, tzinfo=UTC)


def _name(prefix="Vendor"):
    return f"{prefix}-{uuid.uuid4().hex[:12]}"


def test_vendor_serializes_snake_case():
    v = Vendor(
        id=uuid.UUID(int=1),
        name="Acme",
        contact_name="Jo",
        contact_email="jo@example.com",
        contact_phone="123",
        support_link="https://example.com",
        amc_expiry=date(2026, 12, 31),
        created_at=_ts(),
        updated_at=_ts(),
    )
    val = project(Vendor, v.model_dump())
    for key in (
        "id",
        "name",
        "contact_name",
        "contact_email",
        "contact_phone",
        "support_link",
        "amc_expiry",
        "created_at",
        "updated_at",
    ):
        assert key in val, f"missing snake_case key {key}"
    for key in (
        "contactName",
        "contactEmail",
        "contactPhone",
        "supportLink",
        "amcExpiry",
        "createdAt",
        "updatedAt",
    ):
        assert key not in val, f"unexpected camelCase key {key}"
    dumped = dumps(val)
    assert '"2026-12-31"' in dumped and '"2026-01-01T00:00:00Z"' in dumped


def test_claim_serializes_snake_case():
    c = Claim(
        id=uuid.UUID(int=2),
        vendor_id=uuid.UUID(int=1),
        asset_id=uuid.UUID(int=3),
        ticket_id=uuid.UUID(int=4),
        issue="broken",
        outcome=None,
        replacement=False,
        created_at=_ts(),
        asset_tag="AST-1",
        asset_name="Laptop",
        ticket_number="INC-1",
        vendor_name="Acme",
    )
    val = project(Claim, c.model_dump())
    for key in (
        "id",
        "vendor_id",
        "asset_id",
        "ticket_id",
        "issue",
        "outcome",
        "replacement",
        "created_at",
        "asset_tag",
        "asset_name",
        "ticket_number",
        "vendor_name",
    ):
        assert key in val, f"missing snake_case key {key}"
    for key in (
        "vendorId",
        "assetId",
        "ticketId",
        "createdAt",
        "assetTag",
        "assetName",
        "ticketNumber",
        "vendorName",
    ):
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
    r = client.post(
        URL,
        headers=as_("agent"),
        json={"name": f"  {name}  ", "contact_name": "Jo", "amc_expiry": "2027-03-31"},
    )
    assert r.status_code == 201, r.text
    row = r.json()
    assert row["name"] == name and row["contact_name"] == "Jo" and row["amc_expiry"] == "2027-03-31"
    assert row["contact_email"] is None and row["support_link"] is None
    audit = db.fetch_one(
        "SELECT actor_id, action, target_type, diff FROM audit_logs WHERE target_id = $1",
        uuid.UUID(row["id"]),
    )
    assert audit["action"] == "VENDOR_CREATED" and audit["target_type"] == "vendor"
    assert audit["diff"] == {"name": name}
    assert str(audit["actor_id"]).endswith("a2")  # agent seed user

    # Rescan T5: listing is staff-gated (same tier as create). A requester
    # gets 403 instead of vendor contacts; staff listing still works.
    r = client.get(URL, headers=as_("emp"))
    assert (r.status_code, r.json()) == (403, {"error": "IT support engineers and admins only"})
    rows = client.get(URL, headers=as_("agent")).json()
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
    r = client.put(
        f"{URL}/{made['id']}",
        headers=as_("agent"),
        json={"name": new_name, "contact_email": "a@b.c", "amc_expiry": "2028-01-01"},
    )
    assert r.status_code == 200 and r.json()["name"] == new_name and r.json()["amc_expiry"] == "2028-01-01"
    # PUT replaces (absent optionals become NULL), as Rust binds them all.
    assert r.json()["contact_name"] is None
    audit = db.fetch_one(
        "SELECT actor_id, action, diff FROM audit_logs WHERE target_id = $1 AND action = 'VENDOR_UPDATED'",
        uuid.UUID(made["id"]),
    )
    assert audit["diff"] == {"name": new_name} and str(audit["actor_id"]).endswith("a2")

    r = client.delete(f"{URL}/{made['id']}", headers=as_("agent"))
    assert (r.status_code, r.json()) == (403, {"error": "admins only"})
    assert client.delete(f"{URL}/nope", headers=as_("admin")).status_code == 400
    assert client.delete(f"{URL}/{made['id']}", headers=as_("admin")).status_code == 204
    audit = db.fetch_one(
        "SELECT actor_id, action, diff FROM audit_logs WHERE target_id = $1 AND action = 'VENDOR_DELETED'",
        uuid.UUID(made["id"]),
    )
    assert audit["diff"] == {"name": new_name} and audit["actor_id"] == admin_id
    r = client.delete(f"{URL}/{made['id']}", headers=as_("admin"))
    assert (r.status_code, r.json()) == (404, {"error": "vendor not found"})
    assert client.get(URL).status_code == 401


def test_vendor_coverage_serializes_snake_case():
    cov = VendorCoverage(
        vendor_id=uuid.UUID(int=1),
        vendor_name="Dell India",
        amc_expiry=date(2027, 3, 31),
        total_assets=1,
        by_category=[{"category": "LAPTOP", "label": "Laptop", "count": 1}],
        by_location=[],
        unassigned_location=0,
        by_department=[{"department": "DESIGN", "count": 1}],
        unassigned_department=0,
        claims_total=0,
        claims_replacement=0,
        active_tickets=0,
    )
    val = project(VendorCoverage, cov.model_dump())
    for key in (
        "vendor_id",
        "vendor_name",
        "amc_expiry",
        "total_assets",
        "by_category",
        "by_location",
        "unassigned_location",
        "by_department",
        "unassigned_department",
        "claims_total",
        "claims_replacement",
        "active_tickets",
    ):
        assert key in val, f"missing snake_case key {key}"
    for key in ("vendorId", "vendorName", "totalAssets", "byCategory"):
        assert key not in val, f"unexpected camelCase key {key}"
    assert val["by_category"][0]["label"] == "Laptop"
    # Bucket models carry the Rust field names too.
    assert set(project(CategoryBucket, {"category": "LAPTOP", "label": "Laptop", "count": 1})) == {
        "category",
        "label",
        "count",
    }
    assert set(project(DepartmentBucket, {"department": "DESIGN", "count": 1})) == {"department", "count"}


def test_vendor_coverage_derives_breakdowns(client, db, as_):
    marker = uuid.uuid4().hex[:12]
    vendor_id = db.scalar(
        "INSERT INTO vendors (name, amc_expiry) VALUES ($1, '2027-03-31') RETURNING id", f"CovVendor-{marker}"
    )
    empty_id = db.scalar("INSERT INTO vendors (name) VALUES ($1) RETURNING id", f"CovEmpty-{marker}")
    design_id = db.scalar(
        "INSERT INTO users (name, email, role, department, password_hash, active) "
        "VALUES ('Cov User', $1, 'EMPLOYEE', 'DESIGN', 'test-hash', TRUE) RETURNING id",
        f"cov-design-{marker}@example.com",
    )
    hr_id = db.scalar(
        "INSERT INTO users (name, email, role, department, password_hash, active) "
        "VALUES ('Cov User', $1, 'EMPLOYEE', 'HR', 'test-hash', TRUE) RETURNING id",
        f"cov-hr-{marker}@example.com",
    )
    location_id = db.scalar(
        "INSERT INTO locations (site, building, floor, room) VALUES ($1, 'HQ', '', 'Rack Room') RETURNING id",
        f"Mumbai-{marker}",
    )
    assets = [
        ("LAPTOP", design_id, location_id),
        ("LAPTOP", design_id, location_id),
        ("CUSTOM_X", hr_id, None),
        ("MONITOR", None, None),
    ]
    for i, (category, assignee, location) in enumerate(assets):
        db.execute(
            "INSERT INTO assets (asset_tag, name, category, serial_number, vendor_id, "
            "assigned_to_user_id, location_id) VALUES ($1, $2, $3, $4, $5, $6, $7)",
            f"ASTCOV-{marker}-{i}",
            f"cov asset {i}",
            category,
            f"SNCOV-{marker}-{i}",
            vendor_id,
            assignee,
            location,
        )
    open_id = db.scalar(
        "INSERT INTO tickets (ticket_number, title, description, requester_id, status) "
        "VALUES ($1, 'cov ticket', 'cov', $2, 'OPEN') RETURNING id",
        f"INCCOV-{marker}-A",
        hr_id,
    )
    resolved_id = db.scalar(
        "INSERT INTO tickets (ticket_number, title, description, requester_id, status) "
        "VALUES ($1, 'cov ticket', 'cov', $2, 'RESOLVED') RETURNING id",
        f"INCCOV-{marker}-B",
        hr_id,
    )
    for ticket, replacement in ((open_id, True), (resolved_id, False), (None, False)):
        db.execute(
            "INSERT INTO vendor_claims (vendor_id, ticket_id, issue, replacement) "
            "VALUES ($1, $2, 'cov issue', $3)",
            vendor_id,
            ticket,
            replacement,
        )

    assert client.get(f"{URL}/{vendor_id}/coverage").status_code == 401
    # Rescan T5: coverage is staff-gated — a requester gets 403 on a valid
    # vendor id, while staff (agent/admin) coverage still works.
    r = client.get(f"{URL}/{vendor_id}/coverage", headers=as_("emp"))
    assert (r.status_code, r.json()) == (403, {"error": "IT support engineers and admins only"})
    r = client.get(f"{URL}/{vendor_id}/coverage", headers=as_("agent"))
    assert r.status_code == 200, r.text
    cov = r.json()
    assert cov["vendor_id"] == str(vendor_id)
    assert cov["vendor_name"] == f"CovVendor-{marker}"
    assert cov["amc_expiry"] == "2027-03-31"
    assert cov["total_assets"] == 4
    assert [(b["category"], b["label"], b["count"]) for b in cov["by_category"]] == [
        ("LAPTOP", "Laptop", 2),
        ("CUSTOM_X", "CUSTOM_X", 1),
        ("MONITOR", "Monitor", 1),
    ]
    assert cov["by_location"] == [
        {"location_id": str(location_id), "label": f"Mumbai-{marker} / HQ / Rack Room", "count": 2}
    ]
    assert cov["unassigned_location"] == 2
    assert [(b["department"], b["count"]) for b in cov["by_department"]] == [("DESIGN", 2), ("HR", 1)]
    assert cov["unassigned_department"] == 1
    assert cov["claims_total"] == 3 and cov["claims_replacement"] == 1
    assert cov["active_tickets"] == 1, "OPEN counts, RESOLVED does not"

    empty = client.get(f"{URL}/{empty_id}/coverage", headers=as_("agent")).json()
    assert empty["total_assets"] == 0 and empty["by_category"] == [] and empty["by_location"] == []
    assert empty["by_department"] == [] and empty["unassigned_location"] == 0
    assert empty["unassigned_department"] == 0 and empty["claims_total"] == 0
    assert empty["active_tickets"] == 0

    r = client.get(f"{URL}/{uuid.uuid4()}/coverage", headers=as_("agent"))
    assert (r.status_code, r.json()) == (404, {"error": "vendor not found"})
    assert client.get(f"{URL}/nope/coverage", headers=as_("agent")).status_code == 400


def test_requester_cannot_list_vendors_or_view_coverage(client, db, as_):
    # Rescan T5 regression: a requester (emp) is 403 on both reads, while
    # staff (agent) and admin still list vendors and view coverage.
    marker = uuid.uuid4().hex[:12]
    vendor_id = db.scalar(
        "INSERT INTO vendors (name) VALUES ($1) RETURNING id", f"GateVendor-{marker}"
    )
    r = client.get(URL, headers=as_("emp"))
    assert (r.status_code, r.json()) == (403, {"error": "IT support engineers and admins only"})
    r = client.get(f"{URL}/{vendor_id}/coverage", headers=as_("emp"))
    assert (r.status_code, r.json()) == (403, {"error": "IT support engineers and admins only"})
    # Gate runs before the lookup: an unknown id is 403 for a requester too.
    r = client.get(f"{URL}/{uuid.uuid4()}/coverage", headers=as_("emp"))
    assert r.status_code == 403
    for actor in ("agent", "admin"):
        r = client.get(URL, headers=as_(actor))
        assert r.status_code == 200, (actor, r.text)
        assert f"GateVendor-{marker}" in {v["name"] for v in r.json()}
        r = client.get(f"{URL}/{vendor_id}/coverage", headers=as_(actor))
        assert r.status_code == 200 and r.json()["vendor_id"] == str(vendor_id), (actor, r.text)


def test_claim_input_tolerates_empty_string_uuids():
    from itms.routes.vendors import ClaimInput

    # JSON path (what the wire uses; Rust used serde_json::from_value).
    inp = ClaimInput.model_validate_json(
        '{"vendor_id": "00000000-0000-0000-0000-000000000001", "asset_id": "", '
        '"ticket_id": "  ", "issue": "screen flickers"}'
    )
    assert inp.asset_id is None and inp.ticket_id is None and inp.replacement is False
    with_asset = ClaimInput.model_validate_json(
        '{"vendor_id": "00000000-0000-0000-0000-000000000001", '
        '"asset_id": "00000000-0000-0000-0000-000000000009", "issue": "screen flickers"}'
    )
    assert with_asset.asset_id == uuid.UUID(int=9)


def test_create_claim_rejects_unknown_asset_and_ticket(client, db, as_):
    marker = uuid.uuid4().hex[:12]
    vendor_id = db.scalar("INSERT INTO vendors (name) VALUES ($1) RETURNING id", f"ClaimVendor-{marker}")
    asset_id = db.scalar(
        "INSERT INTO assets (asset_tag, name, category, serial_number) "
        "VALUES ($1, 'claim asset', 'LAPTOP', $2) RETURNING id",
        f"ASTCLM-{marker}",
        f"SNCLM-{marker}",
    )
    actor_id = db.scalar("SELECT id FROM users WHERE email = 'agent@parity.example'")
    ticket_id = db.scalar(
        "INSERT INTO tickets (ticket_number, title, description, requester_id, status) "
        "VALUES ($1, 'claim ticket', 'cov', $2, 'OPEN') RETURNING id",
        f"INC-{marker}",
        actor_id,
    )
    random_id = uuid.uuid4()

    def claim(**kw):
        body = {"vendor_id": str(vendor_id), "issue": "r3p2 claim issue"}
        body.update(kw)
        return body

    r = client.post(CLAIMS_URL, headers=as_("agent"), json=claim(asset_id=str(random_id)))
    assert (r.status_code, r.json()) == (422, {"error": "asset not found"})
    r = client.post(CLAIMS_URL, headers=as_("agent"), json=claim(ticket_id=str(random_id)))
    assert (r.status_code, r.json()) == (422, {"error": "ticket not found"})
    r = client.post(
        CLAIMS_URL,
        headers=as_("agent"),
        json=claim(asset_id=str(asset_id), ticket_id=str(ticket_id), outcome="fixed", replacement=True),
    )
    assert r.status_code == 201, r.text
    created = r.json()
    assert created["asset_id"] == str(asset_id) and created["ticket_id"] == str(ticket_id)
    assert created["asset_tag"] == f"ASTCLM-{marker}" and created["ticket_number"] == f"INC-{marker}"
    assert created["vendor_name"] == f"ClaimVendor-{marker}" and created["replacement"] is True
    audit = db.fetch_one(
        "SELECT actor_id, action, target_type, diff FROM audit_logs WHERE target_id = $1",
        uuid.UUID(created["id"]),
    )
    assert audit["action"] == "CLAIM_CREATED" and audit["target_type"] == "vendor_claim"
    assert audit["diff"] == {"vendor": f"ClaimVendor-{marker}", "issue": "r3p2 claim issue"}
    assert audit["actor_id"] == actor_id


def test_claims_list_filters_pagination_and_delete(client, db, as_):
    marker = uuid.uuid4().hex[:12]
    vendor_id = db.scalar("INSERT INTO vendors (name) VALUES ($1) RETURNING id", f"ListVendor-{marker}")
    other_id = db.scalar("INSERT INTO vendors (name) VALUES ($1) RETURNING id", f"ListOther-{marker}")
    asset_id = db.scalar(
        "INSERT INTO assets (asset_tag, name, category, serial_number) "
        "VALUES ($1, 'list asset', 'LAPTOP', $2) RETURNING id",
        f"ASTLST-{marker}",
        f"SNLST-{marker}",
    )
    ids = []
    for i in range(3):
        r = client.post(
            CLAIMS_URL,
            headers=as_("agent"),
            json={"vendor_id": str(vendor_id), "asset_id": str(asset_id), "issue": f" issue {i} "},
        )
        assert r.status_code == 201, r.text
        assert r.json()["issue"] == f"issue {i}"  # trimmed on insert
        ids.append(r.json()["id"])
    assert (
        client.post(
            CLAIMS_URL, headers=as_("agent"), json={"vendor_id": str(other_id), "issue": "other vendor"}
        ).status_code
        == 201
    )

    assert client.get(CLAIMS_URL).status_code == 401
    # Wave scan T2: listing is staff-gated (same tier as create). A
    # requester-tier session gets 403 on a schema-valid request, with the
    # staff-gate message, instead of enumerating every claim.
    r = client.get(CLAIMS_URL, headers=as_("emp"), params={"vendor_id": str(vendor_id)})
    assert (r.status_code, r.json()) == (403, {"error": "IT support engineers and admins only"})
    r = client.get(CLAIMS_URL, headers=as_("emp"), params={"asset_id": str(asset_id)})
    assert r.status_code == 403
    r = client.get(CLAIMS_URL, headers=as_("emp"))
    assert r.status_code == 403
    # Staff (agent) and admin listing/filtering/pagination still work.
    r = client.get(CLAIMS_URL, headers=as_("agent"), params={"vendor_id": str(vendor_id)})
    assert r.status_code == 200 and r.headers["x-total-count"] == "3"
    assert [c["id"] for c in r.json()] == list(reversed(ids)), "created_at DESC"
    r = client.get(
        CLAIMS_URL, headers=as_("agent"), params={"vendor_id": str(vendor_id), "limit": 2, "offset": 2}
    )
    assert r.headers["x-total-count"] == "3" and [c["id"] for c in r.json()] == [ids[0]]
    r = client.get(CLAIMS_URL, headers=as_("agent"), params={"asset_id": str(asset_id)})
    assert r.headers["x-total-count"] == "3"
    r = client.get(
        CLAIMS_URL, headers=as_("agent"), params={"vendor_id": str(vendor_id), "asset_id": str(uuid.uuid4())}
    )
    assert r.json() == [] and r.headers["x-total-count"] == "0"
    r = client.get(CLAIMS_URL, headers=as_("admin"), params={"vendor_id": str(vendor_id)})
    assert r.status_code == 200 and r.headers["x-total-count"] == "3"
    # Default limit 50; limit clamps via page_params.
    r = client.get(CLAIMS_URL, headers=as_("agent"), params={"vendor_id": str(vendor_id), "limit": 0})
    assert len(r.json()) == 1  # clamped to 1
    assert client.get(CLAIMS_URL, headers=as_("agent"), params={"vendor_id": "nope"}).status_code == 400
    assert client.get(CLAIMS_URL, headers=as_("agent"), params={"limit": "abc"}).status_code == 400

    # Create gates / distinct 4xx messages.
    r = client.post(CLAIMS_URL, headers=as_("emp"), json={"vendor_id": str(vendor_id), "issue": "x"})
    assert (r.status_code, r.json()) == (403, {"error": "IT support engineers and admins only"})
    r = client.post(CLAIMS_URL, headers=as_("agent"), json={"vendor_id": str(vendor_id), "issue": "  "})
    assert (r.status_code, r.json()) == (400, {"error": "issue description is required"})
    r = client.post(CLAIMS_URL, headers=as_("agent"), json={"vendor_id": str(uuid.uuid4()), "issue": "x"})
    assert (r.status_code, r.json()) == (400, {"error": "vendor not found"})
    # Empty-string asset/ticket selects parse as None over the wire too.
    r = client.post(
        CLAIMS_URL,
        headers=as_("agent"),
        json={"vendor_id": str(vendor_id), "asset_id": "", "ticket_id": "  ", "issue": "blank ids"},
    )
    assert r.status_code == 201 and r.json()["asset_id"] is None and r.json()["ticket_id"] is None
    blank_id = r.json()["id"]

    # Delete: admin only, 404 once gone, attributed audit with {} diff.
    r = client.delete(f"{CLAIMS_URL}/{blank_id}", headers=as_("agent"))
    assert (r.status_code, r.json()) == (403, {"error": "admins only"})
    assert client.delete(f"{CLAIMS_URL}/nope", headers=as_("admin")).status_code == 400
    assert client.delete(f"{CLAIMS_URL}/{blank_id}", headers=as_("admin")).status_code == 204
    audit = db.fetch_one(
        "SELECT actor_id, action, diff FROM audit_logs WHERE target_id = $1 AND action = 'CLAIM_DELETED'",
        uuid.UUID(blank_id),
    )
    assert audit["diff"] == {}
    assert str(audit["actor_id"]).endswith("a1")
    r = client.delete(f"{CLAIMS_URL}/{blank_id}", headers=as_("admin"))
    assert (r.status_code, r.json()) == (404, {"error": "claim not found"})
