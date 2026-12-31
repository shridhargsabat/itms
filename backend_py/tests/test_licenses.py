import uuid
from datetime import UTC, datetime, timedelta

import pytest

from itms.db import Sql
from itms.errors import AppError
from itms.routes.licenses import (
    LICENSE_SELECT,
    LicenseQuery,
    invalid_money,
    push_license_filters,
    validate_money,
)

URL = "/api/v1/licenses"


def test_validate_money_rejects_negative_and_non_finite():
    assert invalid_money(-1.0)
    assert invalid_money(float("nan"))
    assert invalid_money(float("inf"))
    assert not invalid_money(0.0)
    validate_money("cost_total", None)
    validate_money("cost_total", 0.0)
    with pytest.raises(AppError) as exc:
        validate_money("cost_total", -5.0)
    assert exc.value.status == 422
    assert "cost_total must be >= 0" in exc.value.message


def _query_with(search=None, scope=None):
    return LicenseQuery(search=search, scope=scope)


def test_search_injection_never_reaches_sql_text():
    for payload in ["' OR '1'='1", "'; DROP TABLE users; --", "%_\\"]:
        qb = Sql(LICENSE_SELECT)
        push_license_filters(qb, _query_with(payload))
        assert payload not in qb.text


def test_invalid_scope_filter_is_422():
    with pytest.raises(AppError) as exc:
        push_license_filters(Sql("SELECT 1 FROM licenses l"), _query_with(scope="bogus"))
    assert exc.value.status == 422
    assert exc.value.message == "scope must be all, expired or expiring"


def test_injection_search_returns_no_rows_but_legit_search_works(client, db, as_):
    marker = uuid.uuid4().hex[:12]
    names = [f"r3p1 acme editor {uuid.uuid4().hex[:12]}", f"r3p1 acme viewer {uuid.uuid4().hex[:12]}"]
    wanted = f"r3p1 acme wanted {marker}"
    for name in [*names, wanted]:
        db.execute("INSERT INTO licenses (name) VALUES ($1)", name)
    try:
        r = client.get(f"{URL}?search=' OR '1'='1", headers=as_("admin"))
        assert r.status_code == 200
        assert r.headers["x-total-count"] == "0"
        r = client.get(f"{URL}?search={marker}", headers=as_("admin"))
        assert r.headers["x-total-count"] == "1"
    finally:
        db.execute("DELETE FROM licenses WHERE name = ANY($1)", [*names, wanted])


def _base_create(**over):
    body = {
        "name": "ok license",
        "vendor": None,
        "license_type": "SUBSCRIPTION",
        "seats_total": 5,
        "cost_per_seat": None,
        "cost_total": None,
        "currency": "INR",
        "expiry_date": None,
        "renewal_cost": None,
        "notes": None,
    }
    body.update(over)
    return body


def test_create_license_body_validation_is_422(client, as_):
    cases = [
        (_base_create(name="  "), "name is required"),
        (_base_create(license_type="BOGUS"), "license_type must be SUBSCRIPTION, PERPETUAL or OPEN_SOURCE"),
        (_base_create(seats_total=-1), "seats_total must be >= 0"),
        (_base_create(cost_per_seat=-5.0), "cost_per_seat must be >= 0"),
        (_base_create(cost_total=-5.0), "cost_total must be >= 0"),
        (_base_create(renewal_cost=-5.0), "renewal_cost must be >= 0"),
    ]
    for body, message in cases:
        r = client.post(URL, headers=as_("admin"), json=body)
        assert (r.status_code, r.json()) == (422, {"error": message}), body


def test_create_and_get_license(client, db, as_):
    marker = uuid.uuid4().hex[:12]
    r = client.post(URL, headers=as_("admin"), json=_base_create(
        name=f"  lic {marker}  ", vendor="  Acme ", license_type="subscription",
        seats_total=3, currency="", expiry_date="2030-01-15"))
    assert r.status_code == 201, r.text
    lic = r.json()
    assert (lic["name"], lic["vendor"], lic["license_type"], lic["currency"]) == (
        f"lic {marker}", "Acme", "SUBSCRIPTION", "INR")
    assert (lic["seats_total"], lic["seats_used"], lic["expiry_date"]) == (3, 0, "2030-01-15")
    oid = uuid.UUID(lic["id"])
    try:
        detail = client.get(f"{URL}/{oid}", headers=as_("admin"))
        assert detail.status_code == 200
        assert detail.json()["license"]["id"] == lic["id"]
        assert detail.json()["allocations"] == []
        assert client.get(f"{URL}/{oid}").status_code == 401
        assert client.get(f"{URL}/{oid}", headers=as_("emp")).status_code == 403
        missing = client.get(f"{URL}/{uuid.uuid4()}", headers=as_("admin"))
        assert (missing.status_code, missing.json()) == (404, {"error": "license not found"})
        audit_row = db.fetch_one(
            "SELECT actor_id, action, diff FROM audit_logs WHERE target_id = $1 AND action = 'LICENSE_CREATE'", oid)
        assert str(audit_row["actor_id"]).endswith("a1")
        assert audit_row["diff"] == {"name": f"lic {marker}", "seats": 3, "type": "SUBSCRIPTION"}
    finally:
        db.execute("DELETE FROM audit_logs WHERE target_id = $1", oid)
        db.execute("DELETE FROM licenses WHERE id = $1", oid)


def test_license_alerts_buckets_and_scope(client, db, as_):
    marker = uuid.uuid4().hex[:12]
    utc_today = datetime.now(UTC).date()
    ids = {}
    try:
        for label, delta, active in [
            ("expired", -1, True), ("d10", 10, True), ("d45", 45, True),
            ("d80", 80, True), ("d120", 120, True), ("inactive-expired", -5, False),
        ]:
            ids[label] = db.scalar(
                "INSERT INTO licenses (name, seats_total, expiry_date, active) VALUES ($1, 1, $2, $3) RETURNING id",
                f"alert {label} {marker}", utc_today + timedelta(days=delta), active)
        r = client.get(f"{URL}/alerts", headers=as_("admin"))
        assert r.status_code == 200, r.text
        payload = r.json()
        names = {k: {x["name"] for x in v if marker in x["name"]} for k, v in payload.items()}
        assert names["expired"] == {f"alert expired {marker}"}
        assert names["expiring_30"] == {f"alert d10 {marker}"}
        assert names["expiring_60"] == {f"alert d10 {marker}", f"alert d45 {marker}"}
        assert names["expiring_90"] == {
            f"alert d10 {marker}", f"alert d45 {marker}", f"alert d80 {marker}"}
        r = client.get(f"{URL}/alerts?scope=expired", headers=as_("admin"))
        mine = {k: [x for x in v if marker in x["name"]] for k, v in r.json().items()}
        assert mine["expiring_30"] == [] and len(mine["expired"]) == 1
        r = client.get(f"{URL}/alerts?scope=expiring", headers=as_("admin"))
        mine = {k: [x for x in v if marker in x["name"]] for k, v in r.json().items()}
        assert mine["expired"] == [] and len(mine["expiring_90"]) == 3
        bad = client.get(f"{URL}/alerts?scope=bogus", headers=as_("admin"))
        assert (bad.status_code, bad.json()) == (
            422, {"error": "scope must be all, expired or expiring"})
        empty = client.get(f"{URL}/alerts?scope=", headers=as_("admin"))
        assert (empty.status_code, empty.json()) == (
            422, {"error": "scope must be all, expired or expiring"})
        assert client.get(f"{URL}/alerts", headers=as_("emp")).status_code == 403
        assert client.get(f"{URL}/alerts").status_code == 401
    finally:
        for oid in ids.values():
            db.execute("DELETE FROM licenses WHERE id = $1", oid)


EMP_ID = uuid.UUID("00000000-0000-0000-0000-0000000000a3")


def test_update_license_body_validation_is_422(client, db, as_):
    marker = uuid.uuid4().hex[:12]
    lic = client.post(URL, headers=as_("admin"), json=_base_create(
        name=f"lic422 license {marker}", seats_total=1)).json()
    oid = uuid.UUID(lic["id"])
    db.execute("INSERT INTO license_allocations (license_id, user_id) VALUES ($1, $2)", oid, EMP_ID)
    try:
        cases = [
            ({"cost_per_seat": -5.0}, "cost_per_seat must be >= 0"),
            ({"license_type": "bogus"}, "license_type must be SUBSCRIPTION, PERPETUAL or OPEN_SOURCE"),
            ({"name": "   "}, "name is required"),
            ({"seats_total": 0}, "cannot reduce seats below 1 assigned"),
        ]
        for body, message in cases:
            r = client.patch(f"{URL}/{oid}", headers=as_("admin"), json=body)
            assert (r.status_code, r.json()) == (422, {"error": message}), body
        assert db.scalar("SELECT name FROM licenses WHERE id = $1", oid) == f"lic422 license {marker}"
    finally:
        db.execute("DELETE FROM license_allocations WHERE license_id = $1", oid)
        db.execute("DELETE FROM audit_logs WHERE target_id = $1", oid)
        db.execute("DELETE FROM licenses WHERE id = $1", oid)


def test_update_and_delete_license(client, db, as_):
    marker = uuid.uuid4().hex[:12]
    lic = client.post(URL, headers=as_("admin"), json=_base_create(
        name=f"upd lic {marker}", vendor="Acme", seats_total=2,
        cost_per_seat=10.0, expiry_date="2030-06-01", notes="keep?")).json()
    oid = uuid.UUID(lic["id"])
    try:
        # double_option nulls clear; single_option absent fields are kept.
        r = client.patch(f"{URL}/{oid}", headers=as_("admin"), json={
            "name": f"  renamed {marker} ", "vendor": None, "cost_per_seat": None,
            "expiry_date": None, "notes": None, "currency": " usd ", "seats_total": 4})
        assert r.status_code == 200, r.text
        body = r.json()
        assert (body["name"], body["vendor"], body["cost_per_seat"], body["expiry_date"],
                body["notes"], body["currency"], body["seats_total"]) == (
            f"renamed {marker}", None, None, None, None, "USD", 4)
        assert body["license_type"] == "SUBSCRIPTION"
        audit_row = db.fetch_one(
            "SELECT actor_id, diff FROM audit_logs WHERE target_id = $1 AND action = 'LICENSE_UPDATE'"
            " ORDER BY created_at DESC LIMIT 1", oid)
        assert str(audit_row["actor_id"]).endswith("a1")
        assert audit_row["diff"] == {"name": f"upd lic {marker}"}
        r = client.patch(f"{URL}/{oid}", headers=as_("admin"), json={"active": False})
        assert r.json()["active"] is False
        missing = client.patch(f"{URL}/{uuid.uuid4()}", headers=as_("admin"), json={"name": "x"})
        assert (missing.status_code, missing.json()) == (404, {"error": "license not found"})
        assert client.patch(f"{URL}/{oid}", headers=as_("emp"), json={}).status_code == 403
        assert client.delete(f"{URL}/{oid}").status_code == 401
        gone = client.delete(f"{URL}/{oid}", headers=as_("admin"))
        assert gone.status_code == 204 and gone.content == b""
        again = client.delete(f"{URL}/{oid}", headers=as_("admin"))
        assert (again.status_code, again.json()) == (404, {"error": "license not found"})
        assert db.fetch_one(
            "SELECT diff FROM audit_logs WHERE target_id = $1 AND action = 'LICENSE_DELETE'", oid)["diff"] == {
            "name": f"renamed {marker}"}
    finally:
        db.execute("DELETE FROM audit_logs WHERE target_id = $1", oid)
        db.execute("DELETE FROM licenses WHERE id = $1", oid)


OTHER_ID = uuid.UUID("00000000-0000-0000-0000-0000000000a4")
INACTIVE_ID = uuid.UUID("00000000-0000-0000-0000-0000000000a5")


def test_assign_and_revoke_seat(client, db, as_):
    marker = uuid.uuid4().hex[:12]
    name = f"seat lic {marker}"
    lic = client.post(URL, headers=as_("admin"), json=_base_create(name=name, seats_total=1)).json()
    oid = uuid.UUID(lic["id"])
    inactive_lic = client.post(URL, headers=as_("admin"), json=_base_create(
        name=f"seat inactive {marker}", seats_total=2)).json()
    inactive_oid = uuid.UUID(inactive_lic["id"])
    client.patch(f"{URL}/{inactive_oid}", headers=as_("admin"), json={"active": False})
    try:
        r = client.post(f"{URL}/{oid}/assign", headers=as_("admin"), json={"user_id": str(EMP_ID)})
        assert r.status_code == 201, r.text
        alloc = r.json()
        assert (alloc["user_id"], alloc["user_name"], alloc["user_email"], alloc["revoked_at"]) == (
            str(EMP_ID), "Eve Employee", "emp@parity.example", None)
        detail = client.get(f"{URL}/{oid}", headers=as_("admin")).json()
        assert detail["license"]["seats_used"] == 1
        assert [a["user_id"] for a in detail["allocations"]] == [str(EMP_ID)]

        dup = client.post(f"{URL}/{oid}/assign", headers=as_("admin"), json={"user_id": str(EMP_ID)})
        assert (dup.status_code, dup.json()) == (409, {"error": "user already has a seat on this license"})
        full = client.post(f"{URL}/{oid}/assign", headers=as_("admin"), json={"user_id": str(OTHER_ID)})
        assert (full.status_code, full.json()) == (409, {"error": f"no seats left on {name} (1/1 used)"})
        inact = client.post(f"{URL}/{inactive_oid}/assign", headers=as_("admin"),
                            json={"user_id": str(OTHER_ID)})
        assert (inact.status_code, inact.json()) == (422, {"error": "license is inactive"})
        bad_user = client.post(f"{URL}/{oid}/assign", headers=as_("admin"),
                               json={"user_id": str(INACTIVE_ID)})
        assert (bad_user.status_code, bad_user.json()) == (404, {"error": "user not found or inactive"})
        rand_user = client.post(f"{URL}/{oid}/assign", headers=as_("admin"),
                                json={"user_id": str(uuid.uuid4())})
        assert (rand_user.status_code, rand_user.json()) == (404, {"error": "user not found or inactive"})
        missing_lic = client.post(f"{URL}/{uuid.uuid4()}/assign", headers=as_("admin"),
                                  json={"user_id": str(EMP_ID)})
        assert (missing_lic.status_code, missing_lic.json()) == (404, {"error": "license not found"})
        assert client.post(f"{URL}/{oid}/assign", headers=as_("emp"),
                           json={"user_id": str(EMP_ID)}).status_code == 403
        assert client.post(f"{URL}/{oid}/assign", json={"user_id": str(EMP_ID)}).status_code == 401

        audit_row = db.fetch_one(
            "SELECT actor_id, diff FROM audit_logs WHERE target_id = $1 AND action = 'LICENSE_ASSIGN'", oid)
        assert str(audit_row["actor_id"]).endswith("a1")
        assert audit_row["diff"] == {"name": name, "user": "Eve Employee"}

        revoked = client.post(f"{URL}/{oid}/revoke", headers=as_("admin"), json={"user_id": str(EMP_ID)})
        assert revoked.status_code == 200, revoked.text
        assert revoked.json()["revoked_at"] is not None
        assert revoked.json()["user_name"] == "Eve Employee"
        again = client.post(f"{URL}/{oid}/revoke", headers=as_("admin"), json={"user_id": str(EMP_ID)})
        assert (again.status_code, again.json()) == (404, {"error": "no active seat for this user"})
        missing = client.post(f"{URL}/{uuid.uuid4()}/revoke", headers=as_("admin"),
                              json={"user_id": str(EMP_ID)})
        assert (missing.status_code, missing.json()) == (404, {"error": "license not found"})
        assert client.post(f"{URL}/{oid}/revoke", headers=as_("agent"),
                           json={"user_id": str(EMP_ID)}).status_code == 403
        audit_row = db.fetch_one(
            "SELECT actor_id, diff FROM audit_logs WHERE target_id = $1 AND action = 'LICENSE_REVOKE'", oid)
        assert str(audit_row["actor_id"]).endswith("a1")
        assert audit_row["diff"] == {"name": name, "user": "Eve Employee"}
        assert client.get(f"{URL}/{oid}", headers=as_("admin")).json()["license"]["seats_used"] == 0
    finally:
        for lic_id in (oid, inactive_oid):
            db.execute("DELETE FROM license_allocations WHERE license_id = $1", lic_id)
            db.execute("DELETE FROM audit_logs WHERE target_id = $1", lic_id)
            db.execute("DELETE FROM licenses WHERE id = $1", lic_id)


def test_license_alert_count(db):
    from itms.routes.licenses import license_alert_count

    marker = uuid.uuid4().hex[:12]
    before = license_alert_count(db)
    soon = db.scalar(
        "INSERT INTO licenses (name, seats_total, expiry_date, active) VALUES ($1, 1, CURRENT_DATE + 10, TRUE)"
        " RETURNING id", f"count soon {marker}")
    far = db.scalar(
        "INSERT INTO licenses (name, seats_total, expiry_date, active) VALUES ($1, 1, CURRENT_DATE + 120, TRUE)"
        " RETURNING id", f"count far {marker}")
    inactive = db.scalar(
        "INSERT INTO licenses (name, seats_total, expiry_date, active) VALUES ($1, 1, CURRENT_DATE + 10, FALSE)"
        " RETURNING id", f"count inactive {marker}")
    try:
        assert license_alert_count(db) == before + 1
    finally:
        for oid in (soon, far, inactive):
            db.execute("DELETE FROM licenses WHERE id = $1", oid)
    assert license_alert_count(db) == before

