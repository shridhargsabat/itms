import uuid
from datetime import datetime, timedelta, timezone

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
    utc_today = datetime.now(timezone.utc).date()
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
        assert client.get(f"{URL}/alerts", headers=as_("emp")).status_code == 403
        assert client.get(f"{URL}/alerts").status_code == 401
    finally:
        for oid in ids.values():
            db.execute("DELETE FROM licenses WHERE id = $1", oid)

