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
    for q in (EventQuery(event_type="BOGUS"), EventQuery(status="BOGUS")):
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
    r = client.get(URL, params={"search": f"pg {uniq}", "type": "BOGUS"}, headers=as_("emp"))
    assert (r.status_code, r.json()) == (422, {"error": "event_type must be ONBOARDING or OFFBOARDING"})
    r = client.get(URL, params={"search": f"pg {uniq}", "status": "BOGUS"}, headers=as_("emp"))
    assert (r.status_code, r.json()) == (422, {"error": "status must be OPEN or CLOSED"})

    r = client.get(URL, params={"search": f"pg {uniq}", "type": "ONBOARDING"}, headers=as_("emp"))
    assert r.headers["x-total-count"] == "1" and r.json()[0]["event_type"] == "ONBOARDING"

    r = client.get(URL, params={"search": f"pg {uniq}", "limit": 1, "offset": 0}, headers=as_("emp"))
    assert r.headers["x-total-count"] == "2" and len(r.json()) == 1
    r = client.get(URL, params={"search": f"pg {uniq}", "limit": 1, "offset": 1}, headers=as_("emp"))
    assert r.headers["x-total-count"] == "2" and len(r.json()) == 1

    # bad path id: plain Path<Uuid> -> 400 text (axum default)
    assert client.get(f"{URL}/nope", headers=as_("emp")).status_code == 400
    r = client.get(f"{URL}/{uuid.uuid4()}", headers=as_("emp"))
    assert (r.status_code, r.json()) == (404, {"error": "onboarding event not found"})


def test_get_event_returns_event_and_tasks(client, db, as_):
    admin = uuid.UUID("00000000-0000-0000-0000-0000000000a1")
    ev = _event(db, admin, "detail person")
    db.execute(
        "INSERT INTO onboarding_tasks (event_id, title, category) VALUES ($1, 'first task', 'ACCESS')", ev)
    r = client.get(f"{URL}/{ev}", headers=as_("emp"))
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
    detail = client.get(f"{URL}/{ev['id']}", headers=as_("emp")).json()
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
    detail = client.get(f"{URL}/{r.json()['id']}", headers=as_("emp")).json()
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
    detail = client.get(f"{URL}/{ev['id']}", headers=as_("emp")).json()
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
    r = client.patch(f"{URL}/tasks/{t2}", headers=as_("emp"),
                     json={"asset_id": "", "due_date": None, "note": "n"})
    assert r.status_code == 200 and r.json()["task"]["asset_id"] is None
    assert r.json()["task"]["note"] == "n"

    # valid field updates trim/uppercase
    r = client.patch(f"{URL}/tasks/{task}", headers=as_("emp"),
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
    r = client.patch(f"{URL}/tasks/{task}", headers=as_("emp"), json={"status": " pending "})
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



