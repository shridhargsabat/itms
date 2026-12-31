import json
import uuid
from datetime import UTC, datetime

import pytest

from itms.db import Sql
from itms.errors import AppError
from itms.routes.apps import APP_SELECT, AppListQuery, DiscoveredApp, push_app_filters
from itms.wire import dumps, project

URL = "/api/v1/apps"


def test_search_injection_never_reaches_sql_text():
    for payload in ["' OR '1'='1", "'; DROP TABLE users; --", "%_\\"]:
        q = AppListQuery(search=payload)
        qb = Sql(APP_SELECT)
        push_app_filters(qb, q)
        assert payload not in qb.text, f"payload leaked into SQL: {qb.text}"


def test_app_list_invalid_status_filter_is_422(client, as_):
    with pytest.raises(AppError) as exc:
        push_app_filters(Sql(APP_SELECT), AppListQuery(status="bogus"))
    assert exc.value.status == 422
    r = client.get(f"{URL}?status=bogus", headers=as_("agent"))
    assert (r.status_code, r.json()) == (
        422, {"error": "status must be one of NEW, IN_REVIEW, APPROVED, BLOCKED"})


def test_enum_validation_defaults_and_422s():
    from itms.routes.apps import validate_risk, validate_status

    assert validate_risk(None) == "MEDIUM"
    assert validate_risk(" high ") == "HIGH"
    assert validate_risk("low") == "LOW"
    with pytest.raises(AppError) as exc:
        validate_risk("CRITICAL")
    assert exc.value.status == 422
    assert exc.value.message == "risk must be one of HIGH, MEDIUM, LOW"
    # Present-but-blank is a 422, not the default.
    with pytest.raises(AppError) as exc:
        validate_risk("  ")
    assert exc.value.status == 422

    assert validate_status(None) == "NEW"
    assert validate_status("in_review") == "IN_REVIEW"
    with pytest.raises(AppError) as exc:
        validate_status("PENDING")
    assert exc.value.status == 422
    assert exc.value.message == "status must be one of NEW, IN_REVIEW, APPROVED, BLOCKED"


def test_currency_validation_defaults_uppercase_and_422s():
    from itms.routes.apps import validate_currency, validate_currency_patch

    # Create: absent/blank -> INR, lowercase -> upper.
    assert validate_currency(None) == "INR"
    assert validate_currency("") == "INR"
    assert validate_currency("  ") == "INR"
    assert validate_currency("usd") == "USD"
    assert validate_currency(" eur ") == "EUR"
    for bad in ["US", "USDD", "U1D", "12€"]:
        with pytest.raises(AppError) as exc:
            validate_currency(bad)
        assert exc.value.status == 422, bad
        assert exc.value.message == "currency must be a 3-letter code"
    # Patch: absent/blank -> None (keep existing), valid -> normalized.
    assert validate_currency_patch(None) is None
    assert validate_currency_patch("") is None
    assert validate_currency_patch("gbp") == "GBP"
    with pytest.raises(AppError) as exc:
        validate_currency_patch("US")
    assert exc.value.status == 422


def test_name_money_and_count_validation():
    from itms.routes.apps import (
        validate_monthly_cost,
        validate_name,
        validate_users_count,
    )

    assert validate_name("  Acme  ") == "Acme"
    with pytest.raises(AppError) as exc:
        validate_name("   ")
    assert exc.value.status == 422
    with pytest.raises(AppError) as exc:
        validate_name("")
    assert exc.value.message == "name is required"

    assert validate_users_count(None) == 0
    assert validate_users_count(3) == 3
    with pytest.raises(AppError) as exc:
        validate_users_count(-1)
    assert exc.value.status == 422

    assert validate_monthly_cost(None) == 0.0
    assert validate_monthly_cost(9.5) == 9.5
    for bad in (-0.01, float("nan"), float("inf")):
        with pytest.raises(AppError) as exc:
            validate_monthly_cost(bad)
        assert exc.value.status == 422
        assert exc.value.message == "monthly_cost must be >= 0"


def test_empty_string_owner_parses_as_none_and_patch_clear_semantics():
    from itms.routes.apps import CreateAppRequest, UpdateAppRequest

    # Create: "" owner (cleared select) -> None, not a 422 UUID error.
    # (model_validate_json mirrors Rust's serde_json::from_value.)
    create = CreateAppRequest.model_validate_json('{"name": "Acme", "owner_id": ""}')
    assert create.owner_id is None

    owner = uuid.UUID(int=9)
    create = CreateAppRequest.model_validate_json(
        json.dumps({"name": "Acme", "owner_id": str(owner)}))
    assert create.owner_id == owner

    # Patch: absent = unchanged (not given), null/"" = given (clear).
    patch = UpdateAppRequest.model_validate_json('{"status": "APPROVED"}')
    assert not patch.given("owner_id")
    patch = UpdateAppRequest.model_validate_json('{"owner_id": ""}')
    assert patch.given("owner_id") and patch.owner_id is None
    patch = UpdateAppRequest.model_validate_json('{"owner_id": null}')
    assert patch.given("owner_id") and patch.owner_id is None
    patch = UpdateAppRequest.model_validate_json(
        json.dumps({"owner_id": str(owner)}))
    assert patch.given("owner_id") and patch.owner_id == owner


def test_create_validation_is_422_before_db(client, as_):
    base = {"name": "ok app"}
    cases = [
        ({**base, "name": "  "}, "name is required"),
        ({**base, "risk": "CRITICAL"}, "risk must be one of HIGH, MEDIUM, LOW"),
        ({**base, "status": "PENDING"},
         "status must be one of NEW, IN_REVIEW, APPROVED, BLOCKED"),
        ({**base, "monthly_cost": -1.0}, "monthly_cost must be >= 0"),
        ({**base, "users_count": -2}, "users_count must be >= 0"),
        ({**base, "currency": "US"}, "currency must be a 3-letter code"),
    ]
    for body, message in cases:
        r = client.post(URL, headers=as_("agent"), json=body)
        assert (r.status_code, r.json()) == (422, {"error": message}), body


def test_apps_crud_list_and_check_cycle(client, db, as_):
    marker = uuid.uuid4().hex
    agent_id = uuid.UUID("00000000-0000-0000-0000-0000000000a2")
    owner_id = uuid.UUID("00000000-0000-0000-0000-0000000000a3")

    # Unknown owner -> 422, never a 500 FK violation.
    r = client.post(URL, headers=as_("agent"), json={
        "name": f"B1bogus-{marker}", "owner_id": str(uuid.uuid4())})
    assert (r.status_code, r.json()) == (422, {"error": "owner not found"})

    # Create with defaults + explicit fields.
    r = client.post(URL, headers=as_("agent"), json={
        "name": f"B1App-{marker}", "purpose": "team chat", "uses_ai": True,
        "users_count": 7, "monthly_cost": 12.5, "risk": "high",
        "risk_note": "stores prompts", "owner_id": str(owner_id)})
    assert r.status_code == 201
    app = r.json()
    assert app["risk"] == "HIGH", "risk normalized to uppercase"
    assert app["status"] == "NEW", "status defaults to NEW"
    assert app["source"] == "Manual"
    assert app["monthly_cost"] == 12.5
    assert app["currency"] == "INR", "absent currency defaults to INR on create"
    assert app["users_count"] == 7
    assert app["owner_id"] == str(owner_id)
    aid = app["id"]

    # Audit row carries the real actor.
    row = db.fetch_one(
        "SELECT actor_id, action, diff FROM audit_logs "
        "WHERE target_id = $1 AND action = 'APP_CREATED'", uuid.UUID(aid))
    assert row["actor_id"] == agent_id and row["action"] == "APP_CREATED"
    assert row["diff"] == {"name": app["name"], "status": "NEW", "risk": "HIGH"}

    # List: search finds it, status filter narrows, total header counts.
    r = client.get(URL, params={"search": marker}, headers=as_("agent"))
    assert r.status_code == 200 and r.headers["x-total-count"] == "1"
    r = client.get(URL, params={"search": marker, "status": "BLOCKED"}, headers=as_("agent"))
    assert r.headers["x-total-count"] == "0"

    # Invalid status filter -> 422.
    r = client.get(URL, params={"status": "bogus"}, headers=as_("agent"))
    assert r.status_code == 422

    r = client.patch(f"{URL}/{aid}", headers=as_("agent"), json={
        "status": "blocked", "currency": "usd", "owner_id": None})
    assert r.status_code == 200
    updated = r.json()
    assert updated["status"] == "BLOCKED"
    assert updated["currency"] == "USD", "patch currency normalized to uppercase"
    assert updated["owner_id"] is None
    assert updated["name"] == app["name"], "absent fields keep stored values"

    # GET /apps/{id} returns the same row incl. currency; unknown -> 404.
    r = client.get(f"{URL}/{aid}", headers=as_("agent"))
    assert r.json()["currency"] == "USD"
    r = client.get(f"{URL}/{uuid.uuid4()}", headers=as_("agent"))
    assert (r.status_code, r.json()) == (404, {"error": "app not found"})

    # Patch with empty currency keeps the stored value; invalid -> 422.
    r = client.patch(f"{URL}/{aid}", headers=as_("agent"), json={"currency": ""})
    assert r.json()["currency"] == "USD", "empty patch currency keeps existing value"
    r = client.patch(f"{URL}/{aid}", headers=as_("agent"), json={"currency": "US"})
    assert (r.status_code, r.json()) == (422, {"error": "currency must be a 3-letter code"})

    # Patch unknown owner -> 422; patch missing id -> 404.
    r = client.patch(f"{URL}/{aid}", headers=as_("agent"),
                     json={"owner_id": str(uuid.uuid4())})
    assert (r.status_code, r.json()) == (422, {"error": "owner not found"})
    r = client.patch(f"{URL}/{uuid.uuid4()}", headers=as_("agent"), json={})
    assert (r.status_code, r.json()) == (404, {"error": "app not found"})

    # /check: one row per app status + one license row, sorted by name.
    for suffix, purpose, status in [("InReview", "notes", "IN_REVIEW"),
                                    ("New", "chat", "NEW"),
                                    ("Approved", "docs", "APPROVED")]:
        db.execute("INSERT INTO discovered_apps (name, purpose, status) VALUES ($1, $2, $3)",
                   f"B1Chk{suffix}-{marker}", purpose, status)
    lic = db.scalar(
        "INSERT INTO licenses (name, license_type, active) "
        "VALUES ($1, 'SUBSCRIPTION', TRUE) RETURNING id", f"B1ChkLicense-{marker}")

    r = client.get(f"{URL}/check", params={"q": marker}, headers=as_("emp"))
    assert r.status_code == 200
    rows = r.json()
    by_name = {row["name"]: row for row in rows}

    def expect(needle, verdict, reason, what):
        row = next((v for k, v in by_name.items() if needle in k.lower()), None)
        assert row is not None, f"missing check row for {needle}: {rows!r}"
        assert row["verdict"] == verdict, f"verdict for {needle}"
        assert row["reason"] == reason, f"reason for {needle}"
        assert row["what"] == what, f"what for {needle}"

    expect("approved", "YES", "Approved for work.", "docs")
    expect("inreview", "NOT_YET", "IT is checking it now.", "notes")
    expect("new", "NOT_YET", "Nobody has checked it yet.", "chat")
    expect("b1app", "NO", "Please stop using it.", "team chat")
    expect("license", "YES", "Approved for work.", "Subscription")
    names = [row["name"] for row in rows]
    assert names == sorted(names), "check rows sorted by name ascending"

    # Delete: 204 + row gone; second delete -> 404.
    r = client.delete(f"{URL}/{aid}", headers=as_("admin"))
    assert r.status_code == 204
    assert not db.scalar("SELECT EXISTS(SELECT 1 FROM discovered_apps WHERE id = $1)",
                         uuid.UUID(aid))
    r = client.delete(f"{URL}/{aid}", headers=as_("admin"))
    assert (r.status_code, r.json()) == (404, {"error": "app not found"})

    # Cleanup (apps are deleted by the flow above except check seeds).
    db.execute("DELETE FROM discovered_apps WHERE name LIKE $1", f"%{marker}%")
    db.execute("DELETE FROM licenses WHERE id = $1", lic)
    db.execute("DELETE FROM audit_logs WHERE target_id = $1", uuid.UUID(aid))


def test_verdict_mapping_covers_every_status():
    from itms.routes.apps import app_verdict

    assert app_verdict("APPROVED") == ("YES", "Approved for work.")
    assert app_verdict("BLOCKED") == ("NO", "Please stop using it.")
    assert app_verdict("IN_REVIEW") == ("NOT_YET", "IT is checking it now.")
    assert app_verdict("NEW") == ("NOT_YET", "Nobody has checked it yet.")
    # Unknown status never claims YES.
    assert app_verdict("BOGUS")[0] == "NOT_YET"


def test_license_type_label_matches_frontend_mapping():
    from itms.routes.apps import license_type_label

    # N9: mirrors frontend `licenseTypeLabel` (opus/ui.tsx) exactly.
    assert license_type_label("SUBSCRIPTION") == "Subscription"
    assert license_type_label("PERPETUAL") == "Perpetual"
    assert license_type_label("OPEN_SOURCE") == "Open source"
    assert license_type_label("PER_USER") == "Per user"
    assert license_type_label("  SUBSCRIPTION  ") == "Subscription"
    assert license_type_label("file sharing") == "file sharing"


def test_check_empty_q_returns_empty_without_db(client, as_):
    for params in ({}, {"q": ""}, {"q": "   "}):
        r = client.get(f"{URL}/check", params=params, headers=as_("emp"))
        assert r.status_code == 200 and r.json() == []


def test_router_gates_401_403_and_check_open_to_employee(client, db, as_):
    marker = uuid.uuid4().hex
    probe = db.scalar(
        "INSERT INTO discovered_apps (name, status) VALUES ($1, 'NEW') RETURNING id",
        f"GateProbe-{marker}")

    # Unauthenticated: 401 on staff routes AND on /check.
    assert client.get(URL).status_code == 401
    assert client.get(f"{URL}/check", params={"q": "x"}).status_code == 401
    assert client.post(URL, json={"name": "x"}).status_code == 401

    # Employee: 403 on list/create/patch/delete, 200 on /check.
    assert client.get(URL, headers=as_("emp")).status_code == 403
    r = client.post(URL, headers=as_("emp"), json={"name": f"GateEmp-{marker}"})
    assert r.status_code == 403
    r = client.patch(f"{URL}/{probe}", headers=as_("emp"), json={"status": "APPROVED"})
    assert r.status_code == 403
    assert client.delete(f"{URL}/{probe}", headers=as_("emp")).status_code == 403
    r = client.get(f"{URL}/check", params={"q": f"GateProbe-{marker}"}, headers=as_("emp"))
    assert r.status_code == 200
    rows = r.json()
    assert len(rows) == 1 and rows[0]["verdict"] == "NOT_YET"

    # Staff (AGENT): list ok, delete still 403 (admin-only layer).
    r = client.get(URL, params={"search": marker}, headers=as_("agent"))
    assert r.status_code == 200
    assert client.delete(f"{URL}/{probe}", headers=as_("agent")).status_code == 403

    # Admin: delete lands (204).
    assert client.delete(f"{URL}/{probe}", headers=as_("admin")).status_code == 204

    db.execute("DELETE FROM audit_logs WHERE target_id = $1", probe)
    db.execute("DELETE FROM discovered_apps WHERE id = $1", probe)


def test_app_serializes_snake_case():
    ts = datetime(2026, 1, 1, tzinfo=UTC)
    app = DiscoveredApp(
        id=uuid.UUID(int=1), name="Acme", purpose="chat", uses_ai=True,
        users_count=7, monthly_cost=12.5, currency="USD", source="Manual",
        risk="HIGH", risk_note="note", status="NEW", owner_id=uuid.UUID(int=2),
        created_at=ts, updated_at=ts)
    val = json.loads(dumps(project(DiscoveredApp, app.model_dump())))
    for key in ["id", "name", "purpose", "uses_ai", "users_count", "monthly_cost",
                "currency", "source", "risk", "risk_note", "status", "owner_id",
                "created_at", "updated_at"]:
        assert key in val, f"missing snake_case key {key}"
    for key in ["usesAi", "usersCount", "monthlyCost", "riskNote", "ownerId"]:
        assert key not in val, f"unexpected camelCase key {key}"
    assert val["monthly_cost"] == 12.5
    assert val["currency"] == "USD"
    assert val["created_at"] == "2026-01-01T00:00:00Z"
