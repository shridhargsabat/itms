import math
import uuid

import pytest

from itms.errors import AppError
from itms.routes.assets import (
    assign_target_status,
    invalid_money,
    next_asset_tag,
    normalize_asset_currency,
    normalize_create_status,
    patch_asset_currency,
    resolve_import_status,
    search_pattern,
)

URL = "/api/v1/assets"


def _marker():
    return uuid.uuid4().hex


def _create_body(name, serial, **kw):
    body = {"name": name, "category": "LAPTOP", "serial_number": serial}
    body.update(kw)
    return body


def _seed_user(db, marker, label, active=True, role="ADMIN"):
    return db.fetch_one(
        "INSERT INTO users (name, email, role, department, password_hash, active) "
        "VALUES ($1, $2, $3, 'IT', 'test-hash', $4) RETURNING id",
        f"gl334-{label}-{marker}", f"gl334-{label}-{marker}@example.com", role, active,
    )["id"]


def _cleanup(db, marker, serial_prefix):
    db.execute("DELETE FROM audit_logs WHERE actor_id IN (SELECT id FROM users WHERE email LIKE $1)",
               f"%{marker}%")
    db.execute("DELETE FROM assets WHERE serial_number LIKE $1", f"{serial_prefix}{marker}%")
    db.execute("DELETE FROM users WHERE email LIKE $1", f"%{marker}%")


def test_search_pattern_escapes_wildcards():
    assert search_pattern("printer") == "%printer%"
    assert search_pattern("100%_x\\y") == "%100\\%\\_x\\\\y%"
    assert search_pattern("%") == "%\\%%"


def test_invalid_money_rejects_negative_and_non_finite():
    assert invalid_money(-0.01)
    assert invalid_money(math.nan)
    assert invalid_money(math.inf)
    assert not invalid_money(0.0)
    assert not invalid_money(42.5)


def test_normalize_create_status_defaults_and_rejects_garbage():
    assert normalize_create_status(None) == "IN_STOCK"
    assert normalize_create_status("") == "IN_STOCK"
    assert normalize_create_status("  ") == "IN_STOCK"
    assert normalize_create_status(" assigned ") == "ASSIGNED"
    assert normalize_create_status("MAINTENANCE") == "MAINTENANCE"
    with pytest.raises(AppError) as e:
        normalize_create_status("GARBAGE")
    assert e.value.status == 422
    assert e.value.message == "invalid status 'GARBAGE'"


def test_next_tag_uses_max_suffix_not_count():
    cases = [
        (3, 2, "AST-0004"),
        (1, 1, "AST-0002"),
        (9999, 5, "AST-10000"),
        (None, 0, "AST-0001"),
        (None, 3, "AST-0004"),
    ]
    for max_suffix, count, expected in cases:
        assert next_asset_tag(max_suffix, count) == expected


def test_assign_target_status_rejects_retired_assign():
    with pytest.raises(AppError) as e:
        assign_target_status("RETIRED", True)
    assert e.value.status == 422
    assert assign_target_status("RETIRED", False) == "RETIRED"
    assert assign_target_status("IN_STOCK", True) == "ASSIGNED"
    assert assign_target_status("ASSIGNED", False) == "IN_STOCK"
    assert assign_target_status("MAINTENANCE", True) == "ASSIGNED"


def test_asset_currency_validation_defaults_uppercase_and_422s():
    assert normalize_asset_currency(None) == "INR"
    assert normalize_asset_currency("") == "INR"
    assert normalize_asset_currency("usd") == "USD"
    assert normalize_asset_currency(" eur ") == "EUR"
    for bad in ("US", "USDD", "U1D"):
        with pytest.raises(AppError) as e:
            normalize_asset_currency(bad)
        assert e.value.status == 422
        assert e.value.message == "currency must be a 3-letter code"
    assert patch_asset_currency(None) is None
    assert patch_asset_currency("") is None
    assert patch_asset_currency("gbp") == "GBP"
    with pytest.raises(AppError) as e:
        patch_asset_currency("US")
    assert e.value.status == 422


def test_import_status_derives_assigned_and_rejects_inconsistent():
    ok_cases = [
        (None, True, "ASSIGNED"),
        ("IN_STOCK", True, "ASSIGNED"),
        ("ASSIGNED", True, "ASSIGNED"),
        (None, False, "IN_STOCK"),
        ("MAINTENANCE", False, "MAINTENANCE"),
        ("RETIRED", False, "RETIRED"),
    ]
    for explicit, has_assignee, expected in ok_cases:
        assert resolve_import_status(explicit, has_assignee) == expected
    for explicit, has_assignee in [
        ("ASSIGNED", False),
        ("MAINTENANCE", True),
        ("RETIRED", True),
        ("BOGUS", False),
    ]:
        with pytest.raises(ValueError):
            resolve_import_status(explicit, has_assignee)


def test_list_assets_defaults_to_100_rows(client, db, as_):
    marker = _marker()
    db.execute(
        "INSERT INTO assets (asset_tag, name, category, serial_number) "
        "SELECT 'AST24-' || $1 || '-' || g, 'ops24 ' || g, 'LAPTOP', "
        "'SER24-' || $1 || '-' || g FROM generate_series(1, 105) g",
        marker,
    )
    r = client.get(f"{URL}?search={marker}", headers=as_("agent"))
    assert r.status_code == 200
    rows = r.json()
    mine = [x for x in rows if x["serial_number"].startswith(f"SER24-{marker}-")]
    assert len(mine) == 100
    assert r.headers["x-total-count"] == "105"
    db.execute("DELETE FROM assets WHERE serial_number LIKE $1", f"SER24-{marker}-%")


def test_create_asset_with_initial_assignee_status_matrix(client, db, as_):
    marker = _marker()
    target = _seed_user(db, marker, "target", True)
    inactive = _seed_user(db, marker, "inactive", False)
    created_ids = []
    try:
        # ASSIGNED + valid assignee -> 201 ASSIGNED
        r = client.post(URL, headers=as_("admin"), json=_create_body(
            f"ca-assigned-{marker}", f"SER-CA-{marker}-1", status="ASSIGNED",
            assigned_to_user_id=str(target)))
        assert r.status_code == 201, r.text
        created = r.json()
        assert created["status"] == "ASSIGNED"
        assert created["assigned_to_user_id"] == str(target)
        created_ids.append(created["id"])
        row = db.fetch_one("SELECT status, assigned_to_user_id FROM assets WHERE id = $1",
                           uuid.UUID(created["id"]))
        assert row["status"] == "ASSIGNED" and row["assigned_to_user_id"] == target
        diff = db.scalar(
            "SELECT diff FROM audit_logs WHERE target_id = $1 AND action = 'ASSET_CREATE' "
            "ORDER BY created_at DESC LIMIT 1", uuid.UUID(created["id"]))
        assert diff["new"]["assigned_to_user_id"] == str(target)

        # ASSIGNED + no assignee -> 422, nothing persisted
        serial2 = f"SER-CA-{marker}-2"
        r = client.post(URL, headers=as_("admin"), json=_create_body(
            f"ca-noassignee-{marker}", serial2, status="ASSIGNED"))
        assert (r.status_code, r.json()) == (422, {"error": "status ASSIGNED requires an assignee"})
        assert not db.scalar("SELECT EXISTS(SELECT 1 FROM assets WHERE serial_number = $1)", serial2)

        # IN_STOCK + assignee -> ASSIGNED
        r = client.post(URL, headers=as_("admin"), json=_create_body(
            f"ca-stock-{marker}", f"SER-CA-{marker}-3", status="IN_STOCK",
            assigned_to_user_id=str(target)))
        assert r.status_code == 201 and r.json()["status"] == "ASSIGNED"
        created_ids.append(r.json()["id"])

        # omitted status + assignee -> ASSIGNED
        r = client.post(URL, headers=as_("admin"), json=_create_body(
            f"ca-omitted-{marker}", f"SER-CA-{marker}-4", assigned_to_user_id=str(target)))
        assert r.status_code == 201 and r.json()["status"] == "ASSIGNED"
        created_ids.append(r.json()["id"])

        # unknown user -> 422 assign message
        r = client.post(URL, headers=as_("admin"), json=_create_body(
            f"ca-unknown-{marker}", f"SER-CA-{marker}-5", assigned_to_user_id=str(uuid.uuid4())))
        assert (r.status_code, r.json()) == (
            422, {"error": "assigned_to_user_id does not reference an existing active user"})

        # inactive user -> 422 same message
        r = client.post(URL, headers=as_("admin"), json=_create_body(
            f"ca-inactive-{marker}", f"SER-CA-{marker}-6", status="ASSIGNED",
            assigned_to_user_id=str(inactive)))
        assert (r.status_code, r.json()) == (
            422, {"error": "assigned_to_user_id does not reference an existing active user"})

        # MAINTENANCE / RETIRED + assignee -> 422, nothing persisted
        for status, n in (("MAINTENANCE", 7), ("RETIRED", 8)):
            serial = f"SER-CA-{marker}-{n}"
            r = client.post(URL, headers=as_("admin"), json=_create_body(
                f"ca-{status}-{marker}", serial, status=status, assigned_to_user_id=str(target)))
            assert (r.status_code, r.json()) == (
                422, {"error": f"status {status} is inconsistent with an assignee"})
            assert not db.scalar("SELECT EXISTS(SELECT 1 FROM assets WHERE serial_number = $1)", serial)

        # no assignee + IN_STOCK unchanged
        r = client.post(URL, headers=as_("admin"), json=_create_body(
            f"ca-plain-{marker}", f"SER-CA-{marker}-9", status="IN_STOCK"))
        assert r.status_code == 201
        assert r.json()["status"] == "IN_STOCK" and r.json()["assigned_to_user_id"] is None
        created_ids.append(r.json()["id"])
    finally:
        if created_ids:
            db.execute("DELETE FROM audit_logs WHERE target_id = ANY($1)",
                       [uuid.UUID(x) for x in created_ids])
        _cleanup(db, marker, "SER-CA-")


def test_create_asset_category_from_masters_and_stored_trimmed(client, db, as_):
    marker = _marker()
    try:
        bogus = f"NOPE346{marker[:8].upper()}"
        serial_bad = f"SER-CT05-{marker}-bad"
        r = client.post(URL, headers=as_("admin"), json=_create_body(
            f"badcat-346-{marker}", serial_bad, category=bogus))
        assert r.status_code == 422
        assert f"invalid category '{bogus}'" in r.json()["error"]
        assert not db.scalar("SELECT EXISTS(SELECT 1 FROM assets WHERE serial_number = $1)", serial_bad)

        serial_ok = f"SER-CT05-{marker}-ok"
        r = client.post(URL, headers=as_("admin"), json=_create_body(
            f"goodcat-346-{marker}", serial_ok, category="  LAPTOP  "))
        assert r.status_code == 201, r.text
        assert r.json()["category"] == "LAPTOP"
        assert db.scalar("SELECT category FROM assets WHERE id = $1",
                         uuid.UUID(r.json()["id"])) == "LAPTOP"
        db.execute("DELETE FROM audit_logs WHERE target_id = $1", uuid.UUID(r.json()["id"]))
    finally:
        db.execute("DELETE FROM assets WHERE serial_number LIKE $1", f"SER-CT05-{marker}%")


def _seed_asset(db, marker, i, status="IN_STOCK", name=None):
    return db.fetch_one(
        "INSERT INTO assets (asset_tag, name, category, serial_number, status) "
        "VALUES ($1, $2, 'LAPTOP', $3, $4) RETURNING id",
        f"GL334-{marker}-{i}", name or f"asset-334-{marker}-{i}", f"SER-334-{marker}-{i}", status,
    )["id"]


def test_assign_guards_and_actor_attribution(client, db, as_):
    marker = _marker()
    admin_id = uuid.UUID("00000000-0000-0000-0000-0000000000a1")
    actor = _seed_user(db, marker, "actor", True)
    target = _seed_user(db, marker, "target", True)
    inactive = _seed_user(db, marker, "inactive", False)
    retired = _seed_asset(db, marker, 1, "RETIRED")
    stock = _seed_asset(db, marker, 2, "IN_STOCK")
    try:
        r = client.patch(f"{URL}/{retired}/assign", headers=as_("admin"),
                         json={"assigned_to_user_id": str(target)})
        assert r.status_code == 422
        row = db.fetch_one("SELECT status, assigned_to_user_id FROM assets WHERE id = $1", retired)
        assert row["status"] == "RETIRED" and row["assigned_to_user_id"] is None

        r = client.patch(f"{URL}/{stock}/assign", headers=as_("admin"),
                         json={"assigned_to_user_id": str(inactive)})
        assert r.status_code == 422
        assert db.scalar("SELECT assigned_to_user_id FROM assets WHERE id = $1", stock) is None

        r = client.patch(f"{URL}/{stock}/assign", headers=as_("admin"),
                         json={"assigned_to_user_id": str(target)})
        assert r.status_code == 200, r.text
        assert r.json()["status"] == "ASSIGNED"
        # actor is the seeded admin-token user (a1), as in the Rust test Extension(actor) is the caller
        assert db.scalar(
            "SELECT actor_id FROM audit_logs WHERE target_id = $1 AND action = 'ASSET_ASSIGN' "
            "ORDER BY created_at DESC LIMIT 1", stock) == admin_id
        assert db.scalar(
            "SELECT actor_id FROM asset_lifecycle_events WHERE asset_id = $1 "
            "ORDER BY created_at DESC LIMIT 1", stock) == admin_id

        r = client.post(URL, headers=as_("admin"), json=_create_body(
            f"created-333-{marker}", f"SER-334-{marker}-9"))
        assert r.status_code == 201
        created_id = uuid.UUID(r.json()["id"])
        assert db.scalar(
            "SELECT actor_id FROM audit_logs WHERE target_id = $1 AND action = 'ASSET_CREATE' "
            "ORDER BY created_at DESC LIMIT 1", created_id) == admin_id
        db.execute("DELETE FROM audit_logs WHERE target_id = $1", created_id)
    finally:
        db.execute("DELETE FROM audit_logs WHERE target_id = ANY($1)", [retired, stock])
        db.execute("DELETE FROM asset_lifecycle_events WHERE asset_id = ANY($1)", [retired, stock])
        db.execute("DELETE FROM assets WHERE serial_number LIKE $1", f"SER-334-{marker}-%")
        db.execute("DELETE FROM users WHERE email LIKE $1", f"gl334-%-{marker}@example.com")
        assert actor != target  # both seeded, cleanup below covers both


def test_patch_blank_required_text_rejected(client, db, as_):
    marker = _marker()
    asset = _seed_asset(db, marker, 7, "IN_STOCK")
    orig = db.fetch_one("SELECT name, category, serial_number FROM assets WHERE id = $1", asset)
    try:
        for field, body in [
            ("name", {"name": "   "}),
            ("category", {"category": ""}),
            ("serial_number", {"serial_number": "  "}),
        ]:
            r = client.patch(f"{URL}/{asset}", headers=as_("admin"), json=body)
            assert r.status_code == 422, (field, r.text)
            assert f"{field} must not be empty" in r.json()["error"]
            now = db.fetch_one("SELECT name, category, serial_number FROM assets WHERE id = $1", asset)
            assert dict(now) == dict(orig)
        r = client.patch(f"{URL}/{asset}", headers=as_("admin"),
                         json={"name": f"renamed-346-{marker}"})
        assert r.status_code == 200 and r.json()["name"] == f"renamed-346-{marker}"
    finally:
        db.execute("DELETE FROM audit_logs WHERE target_id = $1", asset)
        db.execute("DELETE FROM assets WHERE id = $1", asset)


def test_create_asset_validation_vendor_fk_and_duplicate_serial(client, db, as_):
    marker = _marker()
    created_ids = []
    try:
        def bad_create(**kw):
            body = _create_body(f"r3p2-{marker}", kw.pop("serial_number"))
            body.update(kw)
            return client.post(URL, headers=as_("admin"), json=body)

        r = bad_create(serial_number=f"SER-P2-{marker}-noname", name="   ")
        assert (r.status_code, r.json()) == (422, {"error": "name must not be empty"})

        r = bad_create(serial_number=f"SER-P2-{marker}-nocat", category="  ")
        assert (r.status_code, r.json()) == (422, {"error": "category must not be empty"})

        serial_bad_status = f"SER-P2-{marker}-badstatus"
        r = bad_create(serial_number=serial_bad_status, status="GARBAGE")
        assert (r.status_code, r.json()) == (422, {"error": "invalid status 'GARBAGE'"})
        assert not db.scalar("SELECT EXISTS(SELECT 1 FROM assets WHERE serial_number = $1)", serial_bad_status)

        serial_vendor = f"SER-P2-{marker}-vendor"
        r = bad_create(serial_number=serial_vendor, vendor_id=str(uuid.uuid4()))
        assert (r.status_code, r.json()) == (422, {"error": "invalid vendor_id"})
        assert not db.scalar("SELECT EXISTS(SELECT 1 FROM assets WHERE serial_number = $1)", serial_vendor)

        serial_bad_cur = f"SER-P2-{marker}-badcur"
        r = bad_create(serial_number=serial_bad_cur, currency="US1")
        assert (r.status_code, r.json()) == (422, {"error": "currency must be a 3-letter code"})
        assert not db.scalar("SELECT EXISTS(SELECT 1 FROM assets WHERE serial_number = $1)", serial_bad_cur)

        # also: negative unit_cost 422 (create handler money guard)
        r = bad_create(serial_number=f"SER-P2-{marker}-negcost", unit_cost=-1)
        assert (r.status_code, r.json()) == (422, {"error": "unit_cost must be >= 0"})

        serial_dup = f"SER-P2-{marker}-dup"
        r = client.post(URL, headers=as_("admin"), json=_create_body(f"r3p2-first-{marker}", serial_dup))
        assert r.status_code == 201
        assert r.json()["currency"] == "INR", "absent currency defaults to INR on create"
        created_ids.append(r.json()["id"])

        r = client.post(URL, headers=as_("admin"), json=_create_body(f"r3p2-second-{marker}", serial_dup))
        assert (r.status_code, r.json()) == (409, {"error": "serial_number already exists"})

        other_serial = f"SER-P2-{marker}-other"
        r = client.post(URL, headers=as_("admin"), json=_create_body(f"r3p2-other-{marker}", other_serial))
        assert r.status_code == 201
        other_id = r.json()["id"]
        created_ids.append(other_id)

        r = client.patch(f"{URL}/{other_id}", headers=as_("admin"), json={"serial_number": serial_dup})
        assert (r.status_code, r.json()) == (409, {"error": "serial_number already exists"})

        r = client.patch(f"{URL}/{other_id}", headers=as_("admin"), json={"currency": "eur"})
        assert r.status_code == 200 and r.json()["currency"] == "EUR"
        r = client.get(f"{URL}/{other_id}", headers=as_("agent"))
        assert r.status_code == 200 and r.json()["currency"] == "EUR"
        r = client.get(f"{URL}/{uuid.uuid4()}", headers=as_("agent"))
        assert r.status_code == 404

        r = client.patch(f"{URL}/{other_id}", headers=as_("admin"), json={"currency": "US"})
        assert (r.status_code, r.json()) == (422, {"error": "currency must be a 3-letter code"})
        r = client.patch(f"{URL}/{other_id}", headers=as_("admin"), json={"currency": ""})
        assert r.status_code == 200 and r.json()["currency"] == "EUR", "empty patch currency keeps existing"
    finally:
        if created_ids:
            db.execute("DELETE FROM audit_logs WHERE target_id = ANY($1)",
                       [uuid.UUID(x) for x in created_ids])
        db.execute("DELETE FROM assets WHERE serial_number LIKE $1", f"SER-P2-{marker}-%")


def test_extend_warranty_adds_twelve_months_from_max(client, db, as_):
    from datetime import UTC, datetime, timedelta

    marker = _marker()
    today = datetime.now(UTC).date()
    actor = _seed_user(db, marker, "actor", True)
    ids = []
    try:
        for label, before, base in [
            ("lapsed", today - timedelta(days=10), today),
            ("live", today + timedelta(days=400), today + timedelta(days=400)),
            ("none", None, today),
        ]:
            aid = db.fetch_one(
                "INSERT INTO assets (asset_tag, name, category, serial_number, status, warranty_expiry) "
                "VALUES ($1, $2, 'LAPTOP', $3, 'IN_STOCK', $4) RETURNING id",
                f"B4W-{marker}-{label}", f"b4w asset {label} {marker}", f"SER-B4W-{marker}-{label}", before,
            )["id"]
            ids.append(aid)
            r = client.post(f"{URL}/{aid}/extend-warranty", headers=as_("admin"))
            assert r.status_code == 200, (label, r.text)
            expected = db.scalar("SELECT ($1::date + INTERVAL '12 months')::date", base)
            got = r.json()["warranty_expiry"]
            assert got == expected.isoformat(), (label, got, expected)
            admin_id = uuid.UUID("00000000-0000-0000-0000-0000000000a1")
            assert db.scalar(
                "SELECT COUNT(*) FROM audit_logs WHERE target_id = $1 AND action = 'WARRANTY_EXTENDED' AND actor_id = $2",
                aid, admin_id) == 1
        r = client.post(f"{URL}/{uuid.uuid4()}/extend-warranty", headers=as_("admin"))
        assert r.status_code == 404
    finally:
        if ids:
            db.execute("DELETE FROM audit_logs WHERE target_id = ANY($1)", ids)
            db.execute("DELETE FROM assets WHERE id = ANY($1)", ids)
        db.execute("DELETE FROM users WHERE email LIKE $1", f"%{marker}%")
        db.execute("DELETE FROM users WHERE id = $1", actor)


def test_extend_warranty_gate_unauth_employee_admin(client, db, as_):
    marker = _marker()
    aid = db.fetch_one(
        "INSERT INTO assets (asset_tag, name, category, serial_number, status, warranty_expiry) "
        "VALUES ($1, $2, 'LAPTOP', $3, 'IN_STOCK', NULL) RETURNING id",
        f"B4W-{marker}-gate", f"b4w asset gate {marker}", f"SER-B4W-{marker}-gate",
    )["id"]
    try:
        assert client.post(f"{URL}/{aid}/extend-warranty").status_code == 401
        assert client.post(f"{URL}/{aid}/extend-warranty", headers=as_("emp")).status_code == 403
        assert client.post(f"{URL}/{aid}/extend-warranty", headers=as_("admin")).status_code == 200
    finally:
        db.execute("DELETE FROM audit_logs WHERE target_id = $1", aid)
        db.execute("DELETE FROM assets WHERE id = $1", aid)


def test_create_and_import_survive_non_max_delete(client, db, as_):
    marker = _marker()
    def serial(i):
        return f"SER-246-{marker}-{i}"
    try:
        for i, tag in [(1, "AST-900001"), (2, "AST-900002"), (3, "AST-900003")]:
            db.execute(
                "INSERT INTO assets (asset_tag, name, category, serial_number) VALUES ($1, $2, 'LAPTOP', $3)",
                tag, f"asset-246-{marker}-{i}", serial(i))
        db.execute("DELETE FROM assets WHERE asset_tag = 'AST-900002' AND serial_number = $1", serial(2))
        r = client.post(URL, headers=as_("admin"), json=_create_body(f"created-246-{marker}", serial(4)))
        assert r.status_code == 201, r.text
        assert r.json()["asset_tag"] == "AST-900004"
        csv_text = ("name,category,serial_number,currency\n"
                    f"imported-246-{marker},LAPTOP,{serial(5)},USD\n")
        r = client.post(f"{URL}/import", headers=as_("admin"), content=csv_text.encode())
        assert r.status_code == 200, r.text
        assert r.json()["imported"] == 1 and r.json()["failed"] == []
        row = db.fetch_one("SELECT asset_tag, currency FROM assets WHERE serial_number = $1", serial(5))
        assert row["asset_tag"] == "AST-900005"
        assert row["currency"] == "USD"
    finally:
        db.execute("DELETE FROM assets WHERE serial_number LIKE $1", f"SER-246-{marker}-%")


def test_import_derives_assigned_status_and_attributes_audit(client, db, as_):
    marker = _marker()
    actor = _seed_user(db, marker, "actor", True)
    target = _seed_user(db, marker, "target", True)
    target_email = db.scalar("SELECT email FROM users WHERE id = $1", target)
    serial_ok = f"SER-335-{marker}-1"
    serial_bad = f"SER-335-{marker}-2"
    csv_text = (
        "name,category,serial_number,assigned_to,status,asset_tag\n"
        f"imported-335-{marker},LAPTOP,{serial_ok},{target_email},,GL335-{marker}-1\n"
        f"bad-335-{marker},LAPTOP,{serial_bad},,ASSIGNED,GL335-{marker}-2\n"
    )
    try:
        r = client.post(f"{URL}/import", headers=as_("admin"), content=csv_text.encode())
        assert r.status_code == 200, r.text
        result = r.json()
        assert result["imported"] == 1
        assert len(result["failed"]) == 1
        row = db.fetch_one(
            "SELECT status, assigned_to_user_id FROM assets WHERE serial_number = $1", serial_ok)
        assert row["status"] == "ASSIGNED" and row["assigned_to_user_id"] == target
        admin_id = uuid.UUID("00000000-0000-0000-0000-0000000000a1")
        assert db.scalar(
            "SELECT EXISTS(SELECT 1 FROM audit_logs WHERE actor_id = $1 AND action = 'ASSET_IMPORT')",
            admin_id)
    finally:
        db.execute("DELETE FROM audit_logs WHERE actor_id = $1 AND action = 'ASSET_IMPORT'",
                   uuid.UUID("00000000-0000-0000-0000-0000000000a1"))
        db.execute("DELETE FROM assets WHERE serial_number LIKE $1", f"SER-335-{marker}-%")
        db.execute("DELETE FROM users WHERE email LIKE $1", f"gl334-%-{marker}@example.com")
        assert actor is not None


def test_import_rejects_infinite_unit_cost(client, db, as_):
    marker = _marker()
    serial_inf = f"SER-INF-{marker}-1"
    serial_ok = f"SER-INF-{marker}-2"
    serial_badcur = f"SER-INF-{marker}-3"
    csv_text = (
        "name,category,serial_number,unit_cost,currency\n"
        f"inf-360-{marker},LAPTOP,{serial_inf},inf,INR\n"
        f"ok-360-{marker},LAPTOP,{serial_ok},12.5,usd\n"
        f"badcur-360-{marker},LAPTOP,{serial_badcur},1,US\n"
    )
    try:
        r = client.post(f"{URL}/import", headers=as_("admin"), content=csv_text.encode())
        assert r.status_code == 200, r.text
        result = r.json()
        assert result["imported"] == 1
        assert len(result["failed"]) == 2
        assert "invalid unit_cost 'inf'" in result["failed"][0]["error"]
        assert "invalid currency 'US'" in result["failed"][1]["error"]
        assert not db.scalar("SELECT EXISTS(SELECT 1 FROM assets WHERE serial_number = $1)", serial_inf)
        assert db.scalar("SELECT unit_cost FROM assets WHERE serial_number = $1", serial_ok) == 12.5
        assert db.scalar("SELECT currency FROM assets WHERE serial_number = $1", serial_ok) == "USD"
        assert not db.scalar("SELECT EXISTS(SELECT 1 FROM assets WHERE serial_number = $1)", serial_badcur)
    finally:
        db.execute("DELETE FROM audit_logs WHERE actor_id = $1 AND action = 'ASSET_IMPORT'",
                   uuid.UUID("00000000-0000-0000-0000-0000000000a1"))
        db.execute("DELETE FROM assets WHERE serial_number LIKE $1", f"SER-INF-{marker}-%")


def test_import_preloads_assignees_and_caps_rows(client, db, as_):
    marker = _marker()
    actor = _seed_user(db, marker, "actor", True)
    assignee = _seed_user(db, marker, "assignee", True, role="EMPLOYEE")
    assignee_email = db.scalar("SELECT email FROM users WHERE id = $1", assignee)
    csv_text = (
        "name,category,serial_number,assigned_to\n"
        f"ops27 one,LAPTOP,SER27-{marker}-1,{assignee_email}\n"
        f"ops27 two,LAPTOP,SER27-{marker}-2,{assignee_email.upper()}\n"
        f"ops27 three,LAPTOP,SER27-{marker}-3,ghost-{marker}@example.com\n"
    )
    try:
        r = client.post(f"{URL}/import", headers=as_("admin"), content=csv_text.encode())
        assert r.status_code == 200, r.text
        result = r.json()
        assert result["imported"] == 2
        assert len(result["failed"]) == 1
        assert result["failed"][0]["row"] == 4
        assert "unknown user email" in result["failed"][0]["error"]
        assigned = [row["assigned_to_user_id"] for row in db.fetch_all(
            "SELECT assigned_to_user_id FROM assets WHERE serial_number LIKE $1 ORDER BY serial_number",
            f"SER27-{marker}-%")]
        assert assigned == [assignee, assignee]

        big = "name,category,serial_number\n" + "".join(
            f"cap,LAPTOP,SERCAP-{marker}-{i}\n" for i in range(10001))
        r = client.post(f"{URL}/import", headers=as_("admin"), content=big.encode())
        assert (r.status_code, r.json()) == (422, {"error": "too many rows (max 10000)"})
    finally:
        db.execute("DELETE FROM assets WHERE serial_number LIKE $1 OR serial_number LIKE $2",
                   f"SER27-{marker}-%", f"SERCAP-{marker}-%")
        db.execute("DELETE FROM audit_logs WHERE actor_id = $1 AND action = 'ASSET_IMPORT'",
                   uuid.UUID("00000000-0000-0000-0000-0000000000a1"))
        db.execute("DELETE FROM users WHERE id IN ($1, $2)", actor, assignee)


def test_export_csv_contains_currency_column_and_values(client, db, as_):
    marker = _marker()
    serial = f"SER-EXP-{marker}-1"
    try:
        r = client.post(URL, headers=as_("admin"), json=_create_body(
            f"exp-cur-{marker}", serial, unit_cost=42.0, currency="usd"))
        assert r.status_code == 201 and r.json()["currency"] == "USD"
        r = client.get(f"{URL}/export?search={marker}", headers=as_("agent"))
        assert r.status_code == 200, r.text
        assert r.headers["content-type"] == "text/csv; charset=utf-8"
        assert r.headers["content-disposition"] == 'attachment; filename="assets.csv"'
        text = r.text
        lines = text.splitlines()
        assert ",unit_cost,currency,expected_eol," in lines[0]
        row = next(l for l in lines if serial in l)
        assert ",42.00,USD," in row
    finally:
        db.execute("DELETE FROM assets WHERE serial_number = $1", serial)


def test_bulk_delete_removes_document_files(client, db, as_, tmp_path):
    marker = _marker()
    actor = _seed_user(db, marker, "actor", True)
    asset_id = db.fetch_one(
        "INSERT INTO assets (asset_tag, name, category, serial_number) VALUES ($1, 'ops28 asset', 'LAPTOP', $2) RETURNING id",
        f"AST28-{marker}", f"SER28-{marker}")["id"]
    doc_path = tmp_path / f"itms_ops28_{marker}.pdf"
    doc_path.write_bytes(b"%PDF-fake")
    db.execute(
        "INSERT INTO asset_documents (asset_id, filename, content_type, size_bytes, storage_path, uploaded_by) "
        "VALUES ($1, 'inv.pdf', 'application/pdf', 9, $2, $3)",
        asset_id, str(doc_path), actor)
    try:
        assert doc_path.exists()
        r = client.request("DELETE", f"{URL}/bulk", headers=as_("admin"), json={"ids": [str(asset_id)]})
        assert r.status_code == 200, r.text
        assert r.json() == {"updated": 1}
        assert not doc_path.exists(), "document file removed with the asset"
        assert db.scalar("SELECT COUNT(*) FROM assets WHERE id = $1", asset_id) == 0
    finally:
        db.execute("DELETE FROM audit_logs WHERE actor_id = $1 AND action = 'ASSET_BULK_DELETE'", actor)
        db.execute("DELETE FROM users WHERE id = $1", actor)


def test_failed_bulk_status_leaves_no_phantom_history_or_partial_update(client, db, as_):
    marker = _marker()
    _seed_user(db, marker, "actor", True)
    target = _seed_user(db, marker, "target", True)
    a1 = _seed_asset(db, marker, 21, "IN_STOCK")
    a2 = _seed_asset(db, marker, 22, "IN_STOCK")
    # seeds use GL334 tags/serials with these i values; ensure unique by marker above
    try:
        db.execute("DROP TRIGGER IF EXISTS ops21_fail_trg ON audit_logs")
        db.execute(
            "CREATE OR REPLACE FUNCTION ops21_fail() RETURNS trigger AS $$ "
            "BEGIN RAISE EXCEPTION 'ops21 forced failure'; END; $$ LANGUAGE plpgsql")
        db.execute(
            "CREATE TRIGGER ops21_fail_trg BEFORE INSERT ON audit_logs "
            "FOR EACH ROW WHEN (NEW.action = 'ASSET_BULK_STATUS') EXECUTE FUNCTION ops21_fail()")
        r = client.patch(f"{URL}/bulk/status", headers=as_("admin"),
                         json={"ids": [str(a1), str(a2)], "status": "MAINTENANCE"})
        assert r.status_code == 500, r.text
        for aid in (a1, a2):
            assert db.scalar("SELECT status FROM assets WHERE id = $1", aid) == "IN_STOCK"
            assert db.scalar(
                "SELECT COUNT(*) FROM asset_lifecycle_events WHERE asset_id = $1 AND note = 'bulk status change'",
                aid) == 0
        db.execute("DROP TRIGGER IF EXISTS ops21_fail_trg ON audit_logs")
        db.execute("DROP FUNCTION IF EXISTS ops21_fail()")

        r = client.patch(f"{URL}/bulk/status", headers=as_("admin"),
                         json={"ids": [str(a1), str(a2)], "status": "MAINTENANCE"})
        assert r.status_code == 200 and r.json() == {"updated": 2}, r.text
        assert db.scalar(
            "SELECT COUNT(*) FROM asset_lifecycle_events WHERE asset_id = ANY($1) AND note = 'bulk status change'",
            [a1, a2]) == 2

        r = client.patch(f"{URL}/bulk/assign", headers=as_("admin"),
                         json={"ids": [str(a1), str(a2)], "assigned_to_user_id": str(target)})
        assert r.status_code == 200 and r.json() == {"updated": 2}, r.text
        row = db.fetch_one("SELECT status, assigned_to_user_id FROM assets WHERE id = $1", a1)
        assert row["status"] == "ASSIGNED" and row["assigned_to_user_id"] == target
    finally:
        db.execute("DROP TRIGGER IF EXISTS ops21_fail_trg ON audit_logs")
        db.execute("DROP FUNCTION IF EXISTS ops21_fail()")
        db.execute("DELETE FROM asset_lifecycle_events WHERE asset_id = ANY($1)", [a1, a2])
        db.execute("DELETE FROM audit_logs WHERE actor_id = $1 AND action LIKE 'ASSET_BULK%'",
                   uuid.UUID("00000000-0000-0000-0000-0000000000a1"))
        db.execute("DELETE FROM assets WHERE id = ANY($1)", [a1, a2])
        db.execute("DELETE FROM users WHERE email LIKE $1", f"ops21-%-{marker}@example.com")
        db.execute("DELETE FROM users WHERE email LIKE $1", f"gl334-%-{marker}@example.com")


def _cleanup_import(db, marker, *serial_prefixes):
    db.execute("DELETE FROM audit_logs WHERE actor_id = $1 AND action = 'ASSET_IMPORT'",
               uuid.UUID("00000000-0000-0000-0000-0000000000a1"))
    for prefix in serial_prefixes:
        db.execute("DELETE FROM assets WHERE serial_number LIKE $1", f"{prefix}{marker}%")


def test_import_skips_blank_lines_leading_middle_trailing(client, db, as_):
    # D1: blank lines (before header, between rows, trailing) are skipped,
    # and failed-row numbers count real records only (header is row 1).
    marker = _marker()
    csv_text = (
        "\n"
        "name,category,serial_number\n"
        f"blank-ok-1-{marker},LAPTOP,SER-BLANK-{marker}-1\n"
        "\n"
        f"blank-bad-{marker},NOPE,SER-BLANK-{marker}-2\n"
        f"blank-ok-3-{marker},LAPTOP,SER-BLANK-{marker}-3\n"
        "\n"
    )
    try:
        r = client.post(f"{URL}/import", headers=as_("admin"), content=csv_text.encode())
        assert r.status_code == 200, r.text
        result = r.json()
        assert result["imported"] == 2
        assert len(result["failed"]) == 1
        assert result["failed"][0]["row"] == 3
        assert "unknown category 'NOPE'" in result["failed"][0]["error"]
        for serial in (f"SER-BLANK-{marker}-1", f"SER-BLANK-{marker}-3"):
            assert db.scalar("SELECT EXISTS(SELECT 1 FROM assets WHERE serial_number = $1)", serial)
        assert not db.scalar(
            "SELECT EXISTS(SELECT 1 FROM assets WHERE serial_number = $1)",
            f"SER-BLANK-{marker}-2")
    finally:
        _cleanup_import(db, marker, "SER-BLANK-")


def test_import_bom_lenient_quotes_and_long_field(client, db, as_):
    # D7: BOM stripped by utf-8-sig, non-strict quoting tolerated, and a
    # field past csv's old 131072-char cap parses (body limit still gates).
    marker = _marker()
    blob = "x" * 140_000
    try:
        body = (
            "\ufeffname,category,serial_number,specs\n"
            f'"ab"c-{marker},LAPTOP,SER-BOM-{marker}-1,"{{""blob"":""{blob}""}}"\n'
        ).encode()
        r = client.post(f"{URL}/import", headers=as_("admin"), content=body)
        assert r.status_code == 200, r.text
        result = r.json()
        assert result == {"imported": 1, "failed": []}, result
        row = db.fetch_one("SELECT name, specs FROM assets WHERE serial_number = $1",
                           f"SER-BOM-{marker}-1")
        assert row["name"] == f"abc-{marker}"
        assert row["specs"]["blob"] == blob

        # Unterminated quote consumes to EOF as one field: a per-row
        # failure (missing columns), not a whole-file error.
        body = f'name,category,serial_number\n"open-{marker},LAPTOP,SER-BOM-{marker}-2\n'.encode()
        r = client.post(f"{URL}/import", headers=as_("admin"), content=body)
        assert r.status_code == 200, r.text
        assert r.json()["imported"] == 0 and len(r.json()["failed"]) == 1
    finally:
        _cleanup_import(db, marker, "SER-BOM-")


def test_import_overlong_value_is_row_failure_not_midfile_500(client, db, as_):
    # P-4: name varchar(255) overflow is a failed row; rows before and
    # after still import (single tx + per-row savepoint) and the audit
    # row is written.
    marker = _marker()
    admin_id = uuid.UUID("00000000-0000-0000-0000-0000000000a1")
    csv_text = (
        "name,category,serial_number\n"
        f"ok-before-{marker},LAPTOP,SER-OVER-{marker}-1\n"
        f"{'y' * 300},LAPTOP,SER-OVER-{marker}-2\n"
        f"ok-after-{marker},LAPTOP,SER-OVER-{marker}-3\n"
    )
    try:
        r = client.post(f"{URL}/import", headers=as_("admin"), content=csv_text.encode())
        assert r.status_code == 200, r.text
        result = r.json()
        assert result["imported"] == 2
        assert len(result["failed"]) == 1
        assert result["failed"][0]["row"] == 3
        assert "too long" in result["failed"][0]["error"]
        for serial in (f"SER-OVER-{marker}-1", f"SER-OVER-{marker}-3"):
            assert db.scalar("SELECT EXISTS(SELECT 1 FROM assets WHERE serial_number = $1)", serial)
        assert not db.scalar(
            "SELECT EXISTS(SELECT 1 FROM assets WHERE serial_number = $1)",
            f"SER-OVER-{marker}-2")
        audit_rows = db.fetch_all(
            "SELECT diff FROM audit_logs WHERE actor_id = $1 AND action = 'ASSET_IMPORT'", admin_id)
        assert audit_rows and audit_rows[-1]["diff"] == {"imported": 2, "failed": 1}
    finally:
        _cleanup_import(db, marker, "SER-OVER-")


def test_import_duplicate_serial_midfile_does_not_poison_transaction(client, db, as_):
    # Savepoint guard: a duplicate-serial row aborts its subtransaction;
    # the following valid row must still import.
    marker = _marker()
    csv_text = (
        "name,category,serial_number\n"
        f"first-{marker},LAPTOP,SER-DUPMID-{marker}-1\n"
        f"dupe-{marker},LAPTOP,SER-DUPMID-{marker}-1\n"
        f"after-{marker},LAPTOP,SER-DUPMID-{marker}-2\n"
    )
    try:
        r = client.post(f"{URL}/import", headers=as_("admin"), content=csv_text.encode())
        assert r.status_code == 200, r.text
        result = r.json()
        assert result["imported"] == 2
        assert len(result["failed"]) == 1
        assert result["failed"][0]["row"] == 3
        assert result["failed"][0]["error"] == "serial_number already exists"
        assert db.scalar("SELECT COUNT(*) FROM assets WHERE serial_number LIKE $1",
                         f"SER-DUPMID-{marker}-%") == 2
    finally:
        _cleanup_import(db, marker, "SER-DUPMID-")


def test_asset_register_reads_require_staff(client, db, as_):
    marker = _marker()
    aid = _seed_asset(db, marker, 31, "IN_STOCK")
    try:
        for path in ("", f"/{aid}", "/export", "/alerts", f"/{aid}/lifecycle", f"/{aid}/moves"):
            r = client.get(f"{URL}{path}", headers=as_("emp"))
            assert (r.status_code, r.json()) == (403, {"error": "staff role required"}), path
            assert client.get(f"{URL}{path}").status_code == 401, path
        for path in ("", f"/{aid}", "/export", "/alerts", f"/{aid}/lifecycle", f"/{aid}/moves"):
            r = client.get(f"{URL}{path}", headers=as_("agent"))
            assert r.status_code == 200, (path, r.text)
        # Admin writes still work behind the read gate.
        r = client.post(URL, headers=as_("admin"), json=_create_body(
            f"gate-write-{marker}", f"SER-GATE-{marker}-1"))
        assert r.status_code == 201, r.text
        db.execute("DELETE FROM audit_logs WHERE target_id = $1", uuid.UUID(r.json()["id"]))
        db.execute("DELETE FROM assets WHERE id = $1", uuid.UUID(r.json()["id"]))
    finally:
        db.execute("DELETE FROM assets WHERE id = $1", aid)


def test_scan_audit_requires_staff(client, db, as_):
    marker = _marker()
    aid = _seed_asset(db, marker, 32, "IN_STOCK")
    try:
        before_events = db.scalar(
            "SELECT COUNT(*) FROM asset_lifecycle_events WHERE asset_id = $1 AND note = 'QR scan audit'", aid)
        before_audit = db.scalar(
            "SELECT COUNT(*) FROM audit_logs WHERE target_id = $1 AND action = 'ASSET_SCAN_AUDIT'", aid)
        r = client.post(f"{URL}/{aid}/scan-audit", headers=as_("emp"))
        assert (r.status_code, r.json()) == (403, {"error": "staff role required"})
        assert client.post(f"{URL}/{aid}/scan-audit").status_code == 401
        # The denied scans wrote nothing.
        assert db.scalar(
            "SELECT COUNT(*) FROM asset_lifecycle_events WHERE asset_id = $1 AND note = 'QR scan audit'",
            aid) == before_events
        assert db.scalar(
            "SELECT COUNT(*) FROM audit_logs WHERE target_id = $1 AND action = 'ASSET_SCAN_AUDIT'",
            aid) == before_audit
        r = client.post(f"{URL}/{aid}/scan-audit", headers=as_("agent"))
        assert r.status_code == 200, r.text
        assert r.json()["asset_tag"] == f"GL334-{marker}-32"
        assert db.scalar(
            "SELECT COUNT(*) FROM asset_lifecycle_events WHERE asset_id = $1 AND note = 'QR scan audit'",
            aid) == before_events + 1
        assert db.scalar(
            "SELECT COUNT(*) FROM audit_logs WHERE target_id = $1 AND action = 'ASSET_SCAN_AUDIT'",
            aid) == before_audit + 1
    finally:
        db.execute("DELETE FROM asset_lifecycle_events WHERE asset_id = $1", aid)
        db.execute("DELETE FROM audit_logs WHERE target_id = $1", aid)
        db.execute("DELETE FROM assets WHERE id = $1", aid)
