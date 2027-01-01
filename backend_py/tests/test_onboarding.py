import uuid

import pytest

from itms.db import Sql
from itms.errors import AppError
from itms.routes.onboarding import EventQuery, push_event_filters

URL = "/api/v1/onboarding"


def _event(db, admin_id, name, email=None, event_type="ONBOARDING"):
    return db.scalar(
        "INSERT INTO onboarding_events (event_type, person_name, person_email, created_by)"
        " VALUES ($1, $2, $3, $4) RETURNING id",
        event_type, name, email or "r3p1@example.com", admin_id)


def test_search_injection_never_reaches_sql_text():
    for payload in ["' OR '1'='1", "'; DROP TABLE users; --", "%_\\"]:
        qb = Sql("SELECT COUNT(*) FROM onboarding_events e")
        push_event_filters(qb, EventQuery(search=payload))
        assert payload not in qb.text, f"payload leaked into SQL: {qb.text}"


def test_invalid_event_filters_are_422():
    for q in (EventQuery(type="BOGUS"), EventQuery(status="BOGUS")):
        with pytest.raises(AppError) as exc:
            push_event_filters(Sql("SELECT 1 FROM onboarding_events e"), q)
        assert exc.value.status == 422


def test_injection_search_returns_no_rows_but_legit_search_works(client, db, as_):
    admin = uuid.UUID("00000000-0000-0000-0000-0000000000a1")
    uniq = uuid.uuid4().hex
    _event(db, admin, f"r3p1 alice Anderson {uniq}")
    _event(db, admin, "r3p1 bob Baker")

    r = client.get(URL, params={"search": "' OR '1'='1"}, headers=as_("admin"))
    assert r.status_code == 200 and r.headers["x-total-count"] == "0"

    r = client.get(URL, params={"search": uniq}, headers=as_("admin"))
    assert r.status_code == 200 and r.headers["x-total-count"] == "1"
    assert r.json()[0]["person_name"] == f"r3p1 alice Anderson {uniq}"


def test_list_filters_pagination_and_unauth(client, db, as_):
    admin = uuid.UUID("00000000-0000-0000-0000-0000000000a1")
    uniq = uuid.uuid4().hex[:10]
    _event(db, admin, f"pg {uniq} one", event_type="ONBOARDING")
    _event(db, admin, f"pg {uniq} two", event_type="OFFBOARDING")

    assert client.get(URL).status_code == 401
    # T5: list/detail are ADMIN-only (employee self-service is /portal/summary).
    assert client.get(URL, headers=as_("emp")).status_code == 403
    assert client.get(URL, headers=as_("agent")).status_code == 403
    r = client.get(URL, params={"search": f"pg {uniq}", "type": "BOGUS"}, headers=as_("admin"))
    assert (r.status_code, r.json()) == (422, {"error": "event_type must be ONBOARDING or OFFBOARDING"})
    r = client.get(URL, params={"search": f"pg {uniq}", "status": "BOGUS"}, headers=as_("admin"))
    assert (r.status_code, r.json()) == (422, {"error": "status must be OPEN or CLOSED"})

    r = client.get(URL, params={"search": f"pg {uniq}", "type": "ONBOARDING"}, headers=as_("admin"))
    assert r.headers["x-total-count"] == "1" and r.json()[0]["event_type"] == "ONBOARDING"

    # Rust serde renames to `type` only: `event_type=` is ignored, unfiltered.
    r = client.get(URL, params={"search": f"pg {uniq}", "event_type": "BOGUS"}, headers=as_("admin"))
    assert r.status_code == 200 and r.headers["x-total-count"] == "2"

    r = client.get(URL, params={"search": f"pg {uniq}", "limit": 1, "offset": 0}, headers=as_("admin"))
    assert r.headers["x-total-count"] == "2" and len(r.json()) == 1
    r = client.get(URL, params={"search": f"pg {uniq}", "limit": 1, "offset": 1}, headers=as_("admin"))
    assert r.headers["x-total-count"] == "2" and len(r.json()) == 1

    # bad path id: plain Path<Uuid> -> 400 text (axum default)
    assert client.get(f"{URL}/nope", headers=as_("admin")).status_code == 400
    assert client.get(f"{URL}/{uuid.uuid4()}", headers=as_("emp")).status_code == 403
    r = client.get(f"{URL}/{uuid.uuid4()}", headers=as_("admin"))
    assert (r.status_code, r.json()) == (404, {"error": "onboarding event not found"})


def test_get_event_returns_event_and_tasks(client, db, as_):
    admin = uuid.UUID("00000000-0000-0000-0000-0000000000a1")
    ev = _event(db, admin, "detail person")
    db.execute(
        "INSERT INTO onboarding_tasks (event_id, title, category) VALUES ($1, 'first task', 'ACCESS')", ev)
    r = client.get(f"{URL}/{ev}", headers=as_("emp"))
    assert r.status_code == 403  # T5: detail is ADMIN-only
    r = client.get(f"{URL}/{ev}", headers=as_("admin"))
    assert r.status_code == 200
    body = r.json()
    assert body["event"]["id"] == str(ev) and body["event"]["total_tasks"] == 1
    assert [t["title"] for t in body["tasks"]] == ["first task"]
    assert body["tasks"][0]["asset_tag"] is None


# ── create ────────────────────────────────────────────────────────────────


def _create(client, as_, **kw):
    body = {"event_type": "ONBOARDING", "person_name": "New Joiner",
            "person_email": "joiner@parity.example"}
    body.update(kw)
    return client.post(URL, headers=as_("admin"), json=body)


def test_create_validations_and_gates(client, db, as_):
    assert client.post(URL, json={}).status_code == 401
    r = client.post(URL, headers=as_("emp"), json={"event_type": "ONBOARDING",
                                                   "person_name": "A", "person_email": "a@b.c"})
    assert r.status_code == 403  # ADMIN-only
    r = client.post(URL, content="{",
                    headers={**as_("emp"), "content-type": "application/json"})
    assert r.status_code == 403  # gate before body parse

    r = _create(client, as_, event_type="X")
    assert (r.status_code, r.json()) == (400, {"error": "event_type must be ONBOARDING or OFFBOARDING"})
    r = _create(client, as_, person_name="  ")
    assert (r.status_code, r.json()) == (400, {"error": "person_name and person_email are required"})
    r = _create(client, as_, person_email="")
    assert (r.status_code, r.json()) == (400, {"error": "person_name and person_email are required"})
    r = _create(client, as_, tasks=[{"title": "  ", "category": "ACCESS"}])
    assert (r.status_code, r.json()) == (400, {"error": "task titles cannot be empty"})
    r = _create(client, as_, tasks=[{"title": "T", "category": "NOPE"}])
    assert (r.status_code, r.json()) == (400, {"error": "invalid task category"})
    r = _create(client, as_, tasks=[{"title": "T", "category": "ACCESS", "asset_id": str(uuid.uuid4())}])
    assert (r.status_code, r.json()) == (422, {"error": "invalid asset_id"})
    r = _create(client, as_, tasks=[{"title": "T", "category": "LICENSE", "license_id": str(uuid.uuid4())}])
    assert (r.status_code, r.json()) == (422, {"error": "invalid license_id"})
    # malformed JSON + missing field + no content-type (axum Json rejections)
    r = client.post(URL, headers={**as_("admin"), "content-type": "application/json"},
                    content="{")
    assert r.status_code == 400
    r = client.post(URL, headers=as_("admin"), json={"event_type": "ONBOARDING"})
    assert r.status_code == 422
    r = client.post(URL, headers=as_("admin"), content="{}")
    assert r.status_code == 415


def test_create_event_default_checklists_and_counts(client, db, as_):
    uniq = uuid.uuid4().hex[:10]
    r = _create(client, as_, person_name=f"def on {uniq}",
                person_email=f"defon-{uniq}@example.com", start_date="2026-01-05")
    assert r.status_code == 201
    ev = r.json()
    assert ev["total_tasks"] == 4 and ev["done_tasks"] == 0 and ev["status"] == "OPEN"
    assert ev["created_by"] == "00000000-0000-0000-0000-0000000000a1"
    detail = client.get(f"{URL}/{ev['id']}", headers=as_("admin")).json()
    assert [(t["title"], t["category"], t["due_date"]) for t in detail["tasks"]] == [
        ("Assign laptop/desktop from stock", "ASSET", "2026-01-05"),
        ("Create / verify email account", "ACCESS", "2026-01-05"),
        ("Grant shared drive & app access", "ACCESS", "2026-01-05"),
        ("Issue ID card & desk setup", "OTHER", "2026-01-05"),
    ]
    assert db.scalar("SELECT action FROM audit_logs WHERE target_id = $1 AND action = 'ONBOARDING_CREATE'",
                     uuid.UUID(ev["id"])) == "ONBOARDING_CREATE"

    r = _create(client, as_, event_type="OFFBOARDING", person_name=f"def off {uniq}",
                person_email=f"defoff-{uniq}@example.com", tasks=[])
    assert r.status_code == 201  # empty list -> default checklist
    detail = client.get(f"{URL}/{r.json()['id']}", headers=as_("admin")).json()
    assert [(t["title"], t["category"]) for t in detail["tasks"]] == [
        ("Collect company assets", "RETURN"),
        ("Revoke email & app access", "ACCESS"),
        ("Data wipe on returned devices", "DATA_WIPE"),
        ("Exit clearance sign-off", "OTHER"),
    ]

    # custom tasks are trimmed/uppercased, past-due counts as overdue on create
    r = _create(client, as_, person_name=f"cust {uniq}", person_email=f"cust-{uniq}@example.com",
                tasks=[{"title": "  overdue task  ", "category": " access ", "due_date": "2000-01-01"}])
    ev = r.json()
    assert (ev["total_tasks"], ev["done_tasks"], ev["overdue_tasks"]) == (1, 0, 1)
    detail = client.get(f"{URL}/{ev['id']}", headers=as_("admin")).json()
    assert detail["tasks"][0]["title"] == "overdue task"
    assert detail["tasks"][0]["category"] == "ACCESS"


# ── update / delete event, add task ───────────────────────────────────────


def test_update_and_delete_event(client, db, as_):
    ev = _create(client, as_, person_name="upd person", person_email="upd@example.com",
                 start_date="2026-03-01", notes="old notes").json()
    eid = ev["id"]

    assert client.patch(f"{URL}/{eid}", headers=as_("emp"), json={}).status_code == 403
    assert client.patch(f"{URL}/{eid}", json={}).status_code == 401
    assert client.patch(f"{URL}/nope", headers=as_("admin"), json={}).status_code == 400
    r = client.patch(f"{URL}/{uuid.uuid4()}", headers=as_("admin"), json={})
    assert (r.status_code, r.json()) == (404, {"error": "onboarding event not found"})
    r = client.patch(f"{URL}/{eid}", headers=as_("admin"), json={"status": "BOGUS"})
    assert (r.status_code, r.json()) == (400, {"error": "status must be OPEN or CLOSED"})
    r = client.patch(f"{URL}/{eid}", headers=as_("admin"), json={"status": "open"})
    assert r.status_code == 400  # exact match, no case folding in Rust

    r = client.patch(f"{URL}/{eid}", headers=as_("admin"),
                     json={"person_name": "renamed", "notes": None, "start_date": None})
    assert r.status_code == 200
    body = r.json()
    assert body["person_name"] == "renamed" and body["notes"] is None and body["start_date"] is None
    assert body["total_tasks"] == 4  # real counts, not the 0 placeholders

    # absent fields leave values untouched
    r = client.patch(f"{URL}/{eid}", headers=as_("admin"), json={"status": "CLOSED"})
    assert r.json()["status"] == "CLOSED" and r.json()["person_name"] == "renamed"

    assert client.delete(f"{URL}/{eid}", headers=as_("emp")).status_code == 403
    assert client.delete(f"{URL}/{eid}").status_code == 401
    assert client.delete(f"{URL}/{eid}", headers=as_("admin")).status_code == 204
    r = client.delete(f"{URL}/{eid}", headers=as_("admin"))
    assert (r.status_code, r.json()) == (404, {"error": "onboarding event not found"})
    row = db.fetch_one("SELECT action, diff FROM audit_logs WHERE target_id = $1 AND action = 'ONBOARDING_DELETE'",
                       uuid.UUID(eid))
    assert row["diff"] == {"event_type": "ONBOARDING", "person": "renamed"}


def test_add_task_validations_and_gates(client, db, as_):
    ev = _create(client, as_, person_name="addtask person").json()
    eid = ev["id"]

    assert client.post(f"{URL}/{eid}/tasks", json={}).status_code == 401
    r = client.post(f"{URL}/{eid}/tasks", headers=as_("emp"),
                    json={"title": "x", "category": "ACCESS"})
    assert r.status_code == 403
    r = client.post(f"{URL}/{eid}/tasks", headers=as_("admin"),
                    json={"title": "  ", "category": "ACCESS"})
    assert (r.status_code, r.json()) == (400, {"error": "title is required"})
    r = client.post(f"{URL}/{eid}/tasks", headers=as_("admin"),
                    json={"title": "x", "category": "NOPE"})
    assert (r.status_code, r.json()) == (400, {"error": "invalid category"})
    r = client.post(f"{URL}/{uuid.uuid4()}/tasks", headers=as_("admin"),
                    json={"title": "x", "category": "ACCESS"})
    assert (r.status_code, r.json()) == (404, {"error": "onboarding event not found"})
    r = client.post(f"{URL}/{eid}/tasks", headers=as_("admin"),
                    json={"title": "x", "category": "ASSET", "asset_id": str(uuid.uuid4())})
    assert (r.status_code, r.json()) == (422, {"error": "invalid asset_id"})
    r = client.post(f"{URL}/{eid}/tasks", headers=as_("admin"),
                    json={"title": "x", "category": "LICENSE", "license_id": str(uuid.uuid4())})
    assert (r.status_code, r.json()) == (422, {"error": "invalid license_id"})
    assert client.post(f"{URL}/nope/tasks", headers=as_("admin"),
                       json={"title": "x", "category": "ACCESS"}).status_code == 400

    r = client.post(f"{URL}/{eid}/tasks", headers=as_("admin"),
                    json={"title": "  extra task ", "category": " access ", "asset_id": ""})
    assert r.status_code == 201
    task = r.json()
    assert task["title"] == "extra task" and task["category"] == "ACCESS"
    assert task["event_id"] == eid and task["status"] == "PENDING" and task["asset_tag"] is None
    assert task["asset_id"] is None  # "" normalized to None


# ── update_task: validations, transactional rollback, asset leg ───────────


def _user(db, marker, label, role="EMPLOYEE"):
    email = f"b6-{label}-{marker}@example.com"
    uid = db.scalar(
        "INSERT INTO users (name, email, role, department, password_hash, active)"
        " VALUES ($1, $2, $3, 'IT', 'test-hash', TRUE) RETURNING id",
        f"b6-{label}-{marker}", email, role)
    return uid, email


def _asset(db, marker, label, status="IN_STOCK", assigned=None):
    return db.scalar(
        "INSERT INTO assets (asset_tag, name, category, serial_number, status, assigned_to_user_id)"
        " VALUES ($1, $2, 'LAPTOP', $3, $4, $5) RETURNING id",
        f"B6-{marker}-{label}", f"b6 asset {label} {marker}", f"SER-B6-{marker}-{label}",
        status, assigned)


def _event_row(db, marker, event_type, email, by):
    return db.scalar(
        "INSERT INTO onboarding_events (event_type, person_name, person_email, created_by)"
        " VALUES ($1, $2, $3, $4) RETURNING id",
        event_type, f"b6 person {marker}", email, by)


def _task_row(db, event, category="ACCESS", asset_id=None, license_id=None, title="b6 task"):
    return db.scalar(
        "INSERT INTO onboarding_tasks (event_id, title, category, asset_id, license_id)"
        " VALUES ($1, $2, $3, $4, $5) RETURNING id",
        event, title, category, asset_id, license_id)


def _flip(client, as_, task, status, who="admin"):
    return client.patch(f"{URL}/tasks/{task}", headers=as_(who), json={"status": status})


def _types(body):
    return [e["type"] for e in body["effects"]]


def test_update_task_validation_and_add_task_fk_checks(client, db, as_):
    admin = uuid.UUID("00000000-0000-0000-0000-0000000000a1")
    ev = _event(db, admin, "r3p2 event")
    task = db.scalar(
        "INSERT INTO onboarding_tasks (event_id, title, category) VALUES ($1, 'r3p2 task', 'ACCESS') RETURNING id", ev)
    random = uuid.uuid4()

    r = client.patch(f"{URL}/tasks/{task}", headers=as_("admin"), json={"category": "bogus"})
    assert (r.status_code, r.json()) == (422, {"error": "invalid category"})
    assert db.scalar("SELECT category FROM onboarding_tasks WHERE id = $1", task) == "ACCESS"

    r = client.patch(f"{URL}/tasks/{task}", headers=as_("admin"), json={"title": "   "})
    assert (r.status_code, r.json()) == (422, {"error": "title must not be empty"})

    r = client.patch(f"{URL}/tasks/{task}", headers=as_("admin"), json={"asset_id": str(random)})
    assert (r.status_code, r.json()) == (422, {"error": "invalid asset_id"})
    r = client.patch(f"{URL}/tasks/{task}", headers=as_("admin"), json={"license_id": str(random)})
    assert (r.status_code, r.json()) == (422, {"error": "invalid license_id"})
    r = client.patch(f"{URL}/tasks/{task}", headers=as_("admin"), json={"status": "BOGUS"})
    assert (r.status_code, r.json()) == (400, {"error": "status must be PENDING or DONE"})
    r = client.patch(f"{URL}/tasks/{uuid.uuid4()}", headers=as_("admin"), json={"status": "DONE"})
    assert (r.status_code, r.json()) == (404, {"error": "onboarding task not found"})
    assert client.patch(f"{URL}/tasks/nope", headers=as_("admin"),
                        json={"status": "DONE"}).status_code == 400
    assert client.patch(f"{URL}/tasks/{task}", json={"status": "DONE"}).status_code == 401

    # explicit null / "" clears asset_id, due_date, note (double_option)
    asset = _asset(db, uuid.uuid4().hex[:8], "clear")
    t2 = _task_row(db, ev, "ASSET", asset_id=asset)
    r = client.patch(f"{URL}/tasks/{t2}", headers=as_("admin"),
                     json={"asset_id": "", "due_date": None, "note": "n"})
    assert r.status_code == 200 and r.json()["task"]["asset_id"] is None
    assert r.json()["task"]["note"] == "n"

    # valid field updates trim/uppercase
    r = client.patch(f"{URL}/tasks/{task}", headers=as_("admin"),
                     json={"title": "  renamed task ", "category": " other "})
    assert r.status_code == 200
    assert r.json()["task"]["title"] == "renamed task"
    assert r.json()["task"]["category"] == "OTHER"
    assert r.json()["effects"] == []


def test_failed_asset_move_rolls_back_task_flip(client, db, as_):
    marker = uuid.uuid4().hex[:12]
    actor, _ = _user(db, marker, "actor")
    person, person_email = _user(db, marker, "person")
    asset = _asset(db, marker, "laptop")
    event = _event_row(db, marker, "ONBOARDING", person_email, actor)
    task = _task_row(db, event, "ASSET", asset_id=asset, title="issue laptop")

    fn = f"ops22_fail_{marker}"
    trg = f"ops22_fail_trg_{marker}"
    db.execute(f"CREATE OR REPLACE FUNCTION {fn}() RETURNS trigger AS $$"
               " BEGIN RAISE EXCEPTION 'ops22 forced failure'; END; $$ LANGUAGE plpgsql")
    db.execute(f"CREATE TRIGGER {trg} BEFORE INSERT ON asset_lifecycle_events"
               f" FOR EACH ROW WHEN (NEW.asset_id = '{asset}') EXECUTE FUNCTION {fn}()")
    # trigger/function names carry user-free marker hex + fixed asset uuid from DB
    try:
        r = _flip(client, as_, task, "DONE")
        assert r.status_code == 500, r.text
        row = db.fetch_one("SELECT status, completed_at FROM onboarding_tasks WHERE id = $1", task)
        assert row["status"] == "PENDING" and row["completed_at"] is None
        arow = db.fetch_one("SELECT status, assigned_to_user_id FROM assets WHERE id = $1", asset)
        assert arow["status"] == "IN_STOCK" and arow["assigned_to_user_id"] is None
        assert db.scalar("SELECT COUNT(*) FROM asset_lifecycle_events WHERE asset_id = $1", asset) == 0
    finally:
        db.execute(f"DROP TRIGGER IF EXISTS {trg} ON asset_lifecycle_events")
        db.execute(f"DROP FUNCTION IF EXISTS {fn}()")

    r = _flip(client, as_, task, "DONE")
    assert r.status_code == 200, r.text
    assert r.json()["task"]["status"] == "DONE"
    assert _types(r.json()) == ["ASSET_ASSIGNED"]
    arow = db.fetch_one("SELECT status, assigned_to_user_id FROM assets WHERE id = $1", asset)
    assert arow["status"] == "ASSIGNED" and arow["assigned_to_user_id"] == person
    assert db.scalar("SELECT COUNT(*) FROM asset_lifecycle_events WHERE asset_id = $1"
                     " AND to_status = 'ASSIGNED'", asset) == 1


def test_offboarding_asset_task_releases_and_reopen_is_noop(client, db, as_):
    marker = uuid.uuid4().hex[:12]
    actor, _ = _user(db, marker, "actor")
    person, email = _user(db, marker, "person")
    asset = _asset(db, marker, "off", status="ASSIGNED", assigned=person)
    event = _event_row(db, marker, "OFFBOARDING", email, actor)
    task = _task_row(db, event, "RETURN", asset_id=asset)

    body = _flip(client, as_, task, "DONE").json()
    assert _types(body) == ["ASSET_RELEASED"]
    arow = db.fetch_one("SELECT status, assigned_to_user_id FROM assets WHERE id = $1", asset)
    assert arow["status"] == "IN_STOCK" and arow["assigned_to_user_id"] is None
    assert db.scalar("SELECT COUNT(*) FROM asset_lifecycle_events WHERE asset_id = $1"
                     " AND to_status = 'IN_STOCK'", asset) == 1
    assert db.scalar("SELECT COUNT(*) FROM audit_logs WHERE target_id = $1"
                     " AND action = 'ONBOARDING_ASSET_RELEASED'", asset) == 1

    body = _flip(client, as_, task, "PENDING").json()
    assert _types(body) == []
    arow = db.fetch_one("SELECT status, assigned_to_user_id FROM assets WHERE id = $1", asset)
    assert arow["status"] == "IN_STOCK" and arow["assigned_to_user_id"] is None

    body = _flip(client, as_, task, "DONE").json()
    assert _types(body) == ["SKIPPED"]
    assert "is not assigned" in body["effects"][0]["detail"]
    assert db.scalar("SELECT COUNT(*) FROM asset_lifecycle_events WHERE asset_id = $1"
                     " AND to_status = 'IN_STOCK'", asset) == 1

    # lowercase status input is normalized by trim+uppercase
    r = client.patch(f"{URL}/tasks/{task}", headers=as_("admin"), json={"status": " pending "})
    assert r.status_code == 200 and r.json()["task"]["status"] == "PENDING"


def test_onboarding_asset_task_assigns_and_missing_user_skips(client, db, as_):
    marker = uuid.uuid4().hex[:12]
    actor, _ = _user(db, marker, "actor")
    person, email = _user(db, marker, "joiner")
    asset = _asset(db, marker, "on")
    event = _event_row(db, marker, "ONBOARDING", email, actor)
    task = _task_row(db, event, "ASSET", asset_id=asset)

    body = _flip(client, as_, task, "DONE").json()
    assert _types(body) == ["ASSET_ASSIGNED"]
    arow = db.fetch_one("SELECT status, assigned_to_user_id FROM assets WHERE id = $1", asset)
    assert arow["status"] == "ASSIGNED" and arow["assigned_to_user_id"] == person
    assert db.scalar("SELECT COUNT(*) FROM audit_logs WHERE target_id = $1"
                     " AND action = 'ONBOARDING_ASSET_ASSIGNED'", asset) == 1
    hist = db.fetch_one("SELECT from_status, note FROM asset_lifecycle_events WHERE asset_id = $1", asset)
    assert hist["from_status"] == "IN_STOCK"
    assert hist["note"] == f"auto-assigned via onboarding checklist → b6-joiner-{marker}"

    body = _flip(client, as_, task, "PENDING").json()
    assert _types(body) == []
    assert db.scalar("SELECT assigned_to_user_id FROM assets WHERE id = $1", asset) == person

    body = _flip(client, as_, task, "DONE").json()
    assert _types(body) == ["SKIPPED"]
    assert "already assigned" in body["effects"][0]["detail"]
    assert db.scalar("SELECT COUNT(*) FROM asset_lifecycle_events WHERE asset_id = $1"
                     " AND to_status = 'ASSIGNED'", asset) == 1

    ghost = f"b6-ghost-{marker}@example.com"
    asset2 = _asset(db, marker, "ghost")
    event2 = _event_row(db, marker, "ONBOARDING", ghost, actor)
    task2 = _task_row(db, event2, "ASSET", asset_id=asset2)
    body = _flip(client, as_, task2, "DONE").json()
    assert _types(body) == ["SKIPPED"]
    assert "no active ITMS user" in body["effects"][0]["detail"]
    arow = db.fetch_one("SELECT status, assigned_to_user_id FROM assets WHERE id = $1", asset2)
    assert arow["status"] == "IN_STOCK" and arow["assigned_to_user_id"] is None


# ── update_task license leg, delete_task, overdue count ───────────────────


def _license(db, marker, label, seats=5, active=True):
    return db.scalar(
        "INSERT INTO licenses (name, vendor, license_type, seats_total, active)"
        " VALUES ($1, 'B6 Vendor', 'SUBSCRIPTION', $2, $3) RETURNING id",
        f"b6-license-{label}-{marker}", seats, active)


def _active_seats(db, lic, user):
    return db.scalar("SELECT COUNT(*) FROM license_allocations"
                     " WHERE license_id = $1 AND user_id = $2 AND revoked_at IS NULL", lic, user)


def test_license_tasks_revoke_allocate_and_skip_over_limit(client, db, as_):
    marker = uuid.uuid4().hex[:12]
    actor, _ = _user(db, marker, "actor")
    person, email = _user(db, marker, "seatholder")
    lic = _license(db, marker, "main", seats=5)
    db.execute("INSERT INTO license_allocations (license_id, user_id) VALUES ($1, $2)", lic, person)

    ev_off = _event_row(db, marker, "OFFBOARDING", email, actor)
    task_off = _task_row(db, ev_off, "LICENSE", license_id=lic)
    body = _flip(client, as_, task_off, "DONE").json()
    assert _types(body) == ["SEAT_REVOKED"]
    assert _active_seats(db, lic, person) == 0
    assert db.scalar("SELECT COUNT(*) FROM audit_logs WHERE target_id = $1"
                     " AND action = 'ONBOARDING_SEAT_REVOKED'", lic) == 1

    ev_on = _event_row(db, marker, "ONBOARDING", email, actor)
    task_on = _task_row(db, ev_on, "LICENSE", license_id=lic)
    body = _flip(client, as_, task_on, "DONE").json()
    assert _types(body) == ["SEAT_ASSIGNED"]
    assert _active_seats(db, lic, person) == 1
    assert db.scalar("SELECT COUNT(*) FROM audit_logs WHERE target_id = $1"
                     " AND action = 'ONBOARDING_SEAT_ASSIGNED'", lic) == 1

    body = _flip(client, as_, task_on, "PENDING").json()
    assert _types(body) == []
    assert _active_seats(db, lic, person) == 1  # reopening must not revoke

    # re-complete: duplicate seat -> SKIPPED (capacity not reached)
    body = _flip(client, as_, task_on, "DONE").json()
    assert _types(body) == ["SKIPPED"]
    assert "already has a seat" in body["effects"][0]["detail"]

    full = _license(db, marker, "full", seats=0)
    ev_full = _event_row(db, marker, "ONBOARDING", email, actor)
    task_full = _task_row(db, ev_full, "LICENSE", license_id=full)
    body = _flip(client, as_, task_full, "DONE").json()
    assert _types(body) == ["SKIPPED"]
    assert "no seats left" in body["effects"][0]["detail"]
    assert db.scalar("SELECT COUNT(*) FROM license_allocations WHERE license_id = $1", full) == 0

    inactive = _license(db, marker, "inactive", seats=5, active=False)
    ev_in = _event_row(db, marker, "ONBOARDING", email, actor)
    task_in = _task_row(db, ev_in, "LICENSE", license_id=inactive)
    body = _flip(client, as_, task_in, "DONE").json()
    assert _types(body) == ["SKIPPED"]
    assert "is inactive" in body["effects"][0]["detail"]

    ghost = f"b6-ghostlic-{marker}@example.com"
    ev_ghost = _event_row(db, marker, "ONBOARDING", ghost, actor)
    task_ghost = _task_row(db, ev_ghost, "LICENSE", license_id=lic)
    body = _flip(client, as_, task_ghost, "DONE").json()
    assert _types(body) == ["SKIPPED"]
    assert "no active ITMS user" in body["effects"][0]["detail"]
    assert _active_seats(db, lic, person) == 1

    # offboarding with no active seat -> SKIPPED nothing to revoke
    ev_off2 = _event_row(db, marker, "OFFBOARDING", email, actor)
    task_off2 = _task_row(db, ev_off2, "LICENSE", license_id=full)
    body = _flip(client, as_, task_off2, "DONE").json()
    assert _types(body) == ["SKIPPED"]
    assert "nothing to revoke" in body["effects"][0]["detail"]


def test_task_add_delete_and_completion_require_admin(client, db, as_):
    admin = uuid.UUID("00000000-0000-0000-0000-0000000000a1")
    ev = _event(db, admin, "r3p1 carol")
    task = db.scalar(
        "INSERT INTO onboarding_tasks (event_id, title, category) VALUES ($1, 'r3p1 revoke access', 'ACCESS') RETURNING id", ev)

    r = client.post(f"{URL}/{ev}/tasks", headers=as_("emp"),
                    json={"title": "sneaky", "category": "ACCESS"})
    assert r.status_code == 403
    r = client.delete(f"{URL}/tasks/{task}", headers=as_("emp"))
    assert r.status_code == 403
    r = _flip(client, as_, task, "DONE", who="emp")
    # T1: completion is ADMIN-only now (was open to any authenticated user);
    # the denied flip must leave the task PENDING.
    assert r.status_code == 403
    assert db.scalar("SELECT status FROM onboarding_tasks WHERE id = $1", task) == "PENDING"
    r = _flip(client, as_, task, "DONE", who="admin")
    assert r.status_code == 200 and r.json()["task"]["status"] == "DONE"

    task2 = db.scalar(
        "INSERT INTO onboarding_tasks (event_id, title, category) VALUES ($1, 'r3p1 temp', 'ACCESS') RETURNING id", ev)
    r = client.delete(f"{URL}/tasks/{task2}", headers=as_("admin"))
    assert r.status_code == 204
    r = client.delete(f"{URL}/tasks/{task2}", headers=as_("admin"))
    assert (r.status_code, r.json()) == (404, {"error": "onboarding task not found"})
    assert client.delete(f"{URL}/tasks/nope", headers=as_("admin")).status_code == 400
    assert client.delete(f"{URL}/tasks/{task}").status_code == 401
    row = db.fetch_one("SELECT diff FROM audit_logs WHERE target_id = $1 AND action = 'ONBOARDING_TASK_DELETE'",
                       task2)
    assert row["diff"] == {"title": "r3p1 temp"}


def test_detail_and_update_return_real_task_counts(client, db, as_):
    marker = uuid.uuid4().hex[:12]
    admin = uuid.UUID("00000000-0000-0000-0000-0000000000a1")
    email = f"d2-{marker}@example.com"
    ev = db.scalar(
        "INSERT INTO onboarding_events (event_type, person_name, person_email, created_by)"
        " VALUES ('ONBOARDING', $1, $2, $3) RETURNING id",
        f"d2 person {marker}", email, admin)
    for title, due_sql, status in [
            ("d2 done task", "CURRENT_DATE - INTERVAL '1 day'", "DONE"),
            ("d2 overdue task", "CURRENT_DATE - INTERVAL '1 day'", "PENDING"),
            ("d2 future task", "CURRENT_DATE + INTERVAL '30 days'", "PENDING"),
            ("d2 nodue task", "NULL", "PENDING")]:
        db.execute(f"INSERT INTO onboarding_tasks (event_id, title, category, due_date, status)"
                   f" VALUES ($1, $2, 'ACCESS', {due_sql}, $3)", ev, f"{title} {marker}", status)

    detail = client.get(f"{URL}/{ev}", headers=as_("admin")).json()
    assert detail["event"]["total_tasks"] == 4
    assert detail["event"]["done_tasks"] == 1
    assert detail["event"]["overdue_tasks"] == 1
    assert len(detail["tasks"]) == 4

    updated = client.patch(f"{URL}/{ev}", headers=as_("admin"),
                           json={"person_name": f"d2 renamed {marker}"}).json()
    assert (updated["total_tasks"], updated["done_tasks"], updated["overdue_tasks"]) == (4, 1, 1)

    r = client.get(f"{URL}/{uuid.uuid4()}", headers=as_("admin"))
    assert r.status_code == 404

    # create_event consistent: past-due PENDING task created now is overdue.
    yesterday = db.scalar("SELECT (CURRENT_DATE - INTERVAL '1 day')::date")
    r = _create(client, as_, person_name=f"d2 created {marker}",
                person_email=f"d2-created-{marker}@example.com",
                tasks=[{"title": "d2 created overdue", "category": "ACCESS",
                        "due_date": str(yesterday)}])
    assert r.status_code == 201
    created = r.json()
    assert (created["total_tasks"], created["done_tasks"], created["overdue_tasks"]) == (1, 0, 1)


def test_update_task_both_legs_and_overdue_count(client, db, as_):
    from itms.routes.onboarding import overdue_task_count

    marker = uuid.uuid4().hex[:12]
    actor, _ = _user(db, marker, "actor")
    person, email = _user(db, marker, "both")
    asset = _asset(db, marker, "both")
    lic = _license(db, marker, "both", seats=5)
    ev = _event_row(db, marker, "ONBOARDING", email, actor)
    task = _task_row(db, ev, "ASSET", asset_id=asset, license_id=lic)
    before = overdue_task_count(db)
    db.execute("INSERT INTO onboarding_tasks (event_id, title, category, due_date)"
               " VALUES ($1, 'b6 overdue', 'ACCESS', CURRENT_DATE - INTERVAL '1 day')", ev)

    body = _flip(client, as_, task, "DONE").json()
    assert _types(body) == ["ASSET_ASSIGNED", "SEAT_ASSIGNED"]
    assert _active_seats(db, lic, person) == 1
    diff = db.fetch_one("SELECT diff FROM audit_logs WHERE target_id = $1"
                        " AND action = 'ONBOARDING_TASK_UPDATE'", task)["diff"]
    assert [e["type"] for e in diff["effects"]] == ["ASSET_ASSIGNED", "SEAT_ASSIGNED"]

    # overdue count rises by the one past-due pending task, then falls on close
    assert overdue_task_count(db) == before + 1
    db.execute("UPDATE onboarding_events SET status = 'CLOSED' WHERE id = $1", ev)
    assert overdue_task_count(db) == before


def test_employee_reads_and_done_flip_denied_without_legs(client, db, as_):
    """T1+T5 regression: EMPLOYEE (and staff-tier AGENT) get 403 on the
    onboarding list/detail and on PATCH task DONE; no asset/license leg runs.
    ADMIN still lists/reads and completes the task with both legs firing."""
    marker = uuid.uuid4().hex[:12]
    actor, _ = _user(db, marker, "actor")
    person, email = _user(db, marker, "gateperson")
    asset = _asset(db, marker, "gate")
    lic = _license(db, marker, "gate", seats=5)
    ev = _event_row(db, marker, "ONBOARDING", email, actor)
    task = _task_row(db, ev, "ASSET", asset_id=asset, license_id=lic)

    for who in ("emp", "agent"):
        assert client.get(URL, headers=as_(who)).status_code == 403
        assert client.get(f"{URL}/{ev}", headers=as_(who)).status_code == 403
        r = _flip(client, as_, task, "DONE", who=who)
        assert r.status_code == 403
        # also denied when the same call tries to rewrite asset/license links
        r = client.patch(f"{URL}/tasks/{task}", headers=as_(who),
                         json={"status": "DONE", "asset_id": str(asset), "license_id": str(lic)})
        assert r.status_code == 403

    # nothing moved: task pending, asset in stock, no seat, no leg effects
    assert db.scalar("SELECT status FROM onboarding_tasks WHERE id = $1", task) == "PENDING"
    arow = db.fetch_one("SELECT status, assigned_to_user_id FROM assets WHERE id = $1", asset)
    assert arow["status"] == "IN_STOCK" and arow["assigned_to_user_id"] is None
    assert _active_seats(db, lic, person) == 0
    assert db.scalar("SELECT COUNT(*) FROM audit_logs WHERE action IN"
                     " ('ONBOARDING_ASSET_ASSIGNED', 'ONBOARDING_SEAT_ASSIGNED')"
                     " AND target_id IN ($1, $2)", asset, lic) == 0

    # ADMIN reads and completes; both legs fire exactly once.
    r = client.get(URL, params={"search": marker}, headers=as_("admin"))
    assert r.status_code == 200 and r.headers["x-total-count"] == "1"
    detail = client.get(f"{URL}/{ev}", headers=as_("admin"))
    assert detail.status_code == 200 and len(detail.json()["tasks"]) == 1

    body = _flip(client, as_, task, "DONE").json()
    assert _types(body) == ["ASSET_ASSIGNED", "SEAT_ASSIGNED"]
    arow = db.fetch_one("SELECT status, assigned_to_user_id FROM assets WHERE id = $1", asset)
    assert arow["status"] == "ASSIGNED" and arow["assigned_to_user_id"] == person
    assert _active_seats(db, lic, person) == 1




