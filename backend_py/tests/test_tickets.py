"""Ported Rust tests from backend/src/routes/tickets.rs for routes/tickets.py.

Pure tests keep the Rust names; DB handler tests call the HTTP API (seeded
tokens from conftest) instead of the Rust handler functions.
"""

import uuid
from datetime import UTC, datetime, timedelta

import pytest

from itms.db import jsonb
from itms.errors import AppError
from itms.routes.tickets import require_staff, resolve_requester_id
from itms.shared.ticket_rules import MAX_DESCRIPTION_CHARS

URL = "/api/v1/tickets"
ADMIN = uuid.UUID("00000000-0000-0000-0000-0000000000a1")
AGENT = uuid.UUID("00000000-0000-0000-0000-0000000000a2")
EMP = uuid.UUID("00000000-0000-0000-0000-0000000000a3")
OTHER = uuid.UUID("00000000-0000-0000-0000-0000000000a4")


def make_ticket(db, requester=ADMIN, ticket_type="INCIDENT", number=None, **cols):
    number = number or f"INC-9{uuid.uuid4().int % 10**9:09d}"
    cols.setdefault("title", "t")
    cols.setdefault("description", "d")
    cols.setdefault("ticket_type", ticket_type)
    sql_cols = ["ticket_number", *cols.keys(), "requester_id"]
    sql_vals = [number, *cols.values(), requester]
    placeholders = ", ".join(f"${i + 1}" for i in range(len(sql_cols)))
    tid = db.scalar(
        f"INSERT INTO tickets ({', '.join(sql_cols)}) VALUES ({placeholders}) RETURNING id",
        *sql_vals,
    )
    return tid, number


def stored(db, tid, col):
    return db.scalar(f"SELECT {col} FROM tickets WHERE id = $1", tid)


# ---- pure helper tests (Rust names) ----


def test_update_gate_denies_non_staff():
    require_staff("ADMIN")
    require_staff("AGENT")
    for role in ("EMPLOYEE", "", "SUPERADMIN"):
        with pytest.raises(AppError) as e:
            require_staff(role)
        assert (e.value.status, e.value.message) == (403, "IT support engineers and admins only")


def test_non_staff_requester_forced_to_actor():
    actor, other = uuid.uuid4(), uuid.uuid4()
    assert resolve_requester_id("EMPLOYEE", other, actor) == actor
    assert resolve_requester_id("EMPLOYEE", None, actor) == actor
    assert resolve_requester_id("BOGUS", other, actor) == actor
    assert resolve_requester_id("AGENT", other, actor) == other
    assert resolve_requester_id("ADMIN", other, actor) == other
    assert resolve_requester_id("ADMIN", None, actor) == actor


# ---- list ----


def test_overdue_garbage_returns_422(client, as_):
    for bad in ("maybe", "yes", "2", "on"):
        r = client.get(f"{URL}?overdue={bad}", headers=as_("admin"))
        assert r.status_code == 422, bad
        assert "overdue" in r.json()["error"]


def test_overdue_bool_forms_accepted(client, db, as_):
    _, number = make_ticket(db, sla_due_at=datetime.now(UTC) - timedelta(days=1))
    _, calm = make_ticket(db)
    for raw in (None, "", "true", "FALSE", "1", "0"):
        q = f"{URL}?limit=all" + ("" if raw is None else f"&overdue={raw}")
        r = client.get(q, headers=as_("admin"))
        assert r.status_code == 200, raw
        numbers = {t["ticket_number"] for t in r.json()}
        assert number in numbers, raw  # overdue ticket always reaches the handler
        assert (calm in numbers) == (raw not in ("true", "1")), raw

def test_sla_due_at_sorts_nulls_last_asc_and_desc(client, db, as_):
    now = datetime.now(UTC)
    _, early = make_ticket(db, sla_due_at=now - timedelta(days=30))
    _, late = make_ticket(db, sla_due_at=now + timedelta(days=365))
    _, undated = make_ticket(db)
    ours = {early, late, undated}

    def order(direction):
        r = client.get(f"{URL}?limit=all&sort=sla_due_at&order={direction}", headers=as_("admin"))
        return [t["ticket_number"] for t in r.json() if t["ticket_number"] in ours]

    assert order("asc") == [early, late, undated]
    assert order("desc") == [late, early, undated]


def test_unknown_sort_key_still_422(client, as_):
    r = client.get(f"{URL}?sort=sla", headers=as_("admin"))
    assert r.status_code == 422
    assert "invalid sort" in r.json()["error"] and "sla_due_at" in r.json()["error"]


def test_list_pagination_and_total_count(client, db, as_):
    ids = [make_ticket(db, title="page probe")[0] for _ in range(3)]
    r = client.get(f"{URL}?search=page%20probe&limit=2&offset=0", headers=as_("admin"))
    assert r.status_code == 200
    assert r.headers["x-total-count"] == "3" and len(r.json()) == 2
    r2 = client.get(f"{URL}?search=page%20probe&limit=2&offset=2", headers=as_("admin"))
    assert len(r2.json()) == 1 and r2.headers["x-total-count"] == "3"
    assert {t["id"] for t in r.json()} | {t["id"] for t in r2.json()} == {str(i) for i in ids}
    # limit=all -> total is the returned length
    rall = client.get(f"{URL}?search=page%20probe&limit=all", headers=as_("admin"))
    assert rall.headers["x-total-count"] == "3"


def test_list_invalid_params_422(client, as_):
    for q in ("limit=abc", "limit=0", "offset=abc", "order=sideways", "status=BOGUS",
              "priority=BOGUS", "type=BOGUS", "status=OPEN,BOGUS"):
        r = client.get(f"{URL}?{q}", headers=as_("admin"))
        assert r.status_code == 422, q


def test_list_nonstaff_scope(client, db, as_):
    mine, _ = make_ticket(db, requester=EMP, title="scope mine")
    _, _ = make_ticket(db, requester=ADMIN, title="scope staff")
    rows = client.get(f"{URL}?search=scope&limit=all", headers=as_("emp")).json()
    assert [t["id"] for t in rows] == [str(mine)]


# ---- get one ----


def test_get_ticket_success_and_404(client, db, as_):
    tid, number = make_ticket(db, requester=EMP)
    r = client.get(f"{URL}/{tid}", headers=as_("emp"))
    assert r.status_code == 200 and r.json()["ticket_number"] == number
    assert r.json()["requester_name"] == "Eve Employee"
    missing = client.get(f"{URL}/{uuid.uuid4()}", headers=as_("admin"))
    assert (missing.status_code, missing.json()) == (404, {"error": "ticket not found"})


def test_get_ticket_bad_id_and_unauth(client, as_):
    r = client.get(f"{URL}/not-a-uuid", headers=as_("admin"))
    assert (r.status_code, r.json()) == (422, {"error": "invalid id in path"})
    assert client.get(URL).status_code == 401


def test_mentioned_non_participant_can_view_unrelated_still_404(client, db, as_):
    # OTHER (seed) is mentioned; a fresh EMPLOYEE outsider is not.
    outsider = db.scalar(
        "INSERT INTO users (name, email, role, department, password_hash) "
        "VALUES ('Out', $1, 'EMPLOYEE', 'IT', 'x') RETURNING id",
        f"out-{uuid.uuid4().hex[:8]}@example.com")
    db.execute(
        "INSERT INTO sessions (user_id, token_hash, expires_at) "
        "VALUES ($1, encode(sha256(repeat('e', 64)::bytea), 'hex'), NOW() + INTERVAL '7 days')", outsider)
    outsider_h = {"authorization": "Bearer " + "e" * 64}
    tid, number = make_ticket(db, requester=EMP, title="r4 mentioned ticket")
    db.execute(
        "INSERT INTO ticket_comments (ticket_id, author_id, body, mentions) VALUES ($1, $2, $3, $4)",
        tid, AGENT, "you were mentioned here", jsonb([str(OTHER)]))
    assert client.get(f"{URL}/{tid}", headers=as_("other")).status_code == 200
    r = client.get(f"{URL}/{tid}", headers=outsider_h)
    assert (r.status_code, r.json()) == (404, {"error": "ticket not found"})
    seen = client.get(f"{URL}?search={number}", headers=as_("other")).json()
    assert any(t["id"] == str(tid) for t in seen)
    unseen = client.get(f"{URL}?search={number}", headers=outsider_h).json()
    assert not any(t["id"] == str(tid) for t in unseen)


# ---- create ----


def test_create_description_cap_enforced_at_boundary(client, as_):
    for over in (MAX_DESCRIPTION_CHARS + 1, MAX_DESCRIPTION_CHARS + 100):
        r = client.post(URL, headers=as_("admin"),
                        json={"title": "cap probe", "description": "x" * over})
        assert r.status_code == 422, over
        assert "description exceeds" in r.json()["error"]
    r = client.post(URL, headers=as_("admin"),
                    json={"title": "cap probe unique", "description": "x" * MAX_DESCRIPTION_CHARS})
    assert r.status_code == 201
    assert len(r.json()["description"]) == MAX_DESCRIPTION_CHARS


def test_create_success_defaults_sla_audit(client, db, as_):
    r = client.post(URL, headers=as_("emp"), json={"title": "  laptop broken  "})
    assert r.status_code == 201, r.text
    t = r.json()
    assert t["title"] == "laptop broken" and t["description"] == ""
    assert (t["ticket_type"], t["priority"], t["status"], t["source"]) == ("INCIDENT", "MEDIUM", "OPEN", "PORTAL")
    assert t["requester_id"] == str(EMP) and t["sla_due_at"] is not None
    assert t["created_at"].endswith("Z")
    row = db.fetch_one("SELECT actor_id, action, diff FROM audit_logs WHERE target_id = $1", uuid.UUID(t["id"]))
    assert row["actor_id"] == EMP and row["action"] == "TICKET_CREATE"
    assert row["diff"]["new"]["ticket_number"] == t["ticket_number"]


def test_create_validation_422s(client, as_):
    cases = [
        ({"title": "  "}, "title is required"),
        ({"title": "x" * 256}, "title exceeds 255 characters"),
        ({"title": "ok", "priority": "BOGUS"}, "invalid priority"),
        ({"title": "ok", "ticket_type": "BOGUS"}, "invalid ticket_type"),
        ({"title": "ok", "asset_id": str(uuid.uuid4())}, "asset not found"),
        ({"title": "ok", "license_id": str(uuid.uuid4())}, "license not found"),
        ({"title": "ok", "requester_id": str(uuid.uuid4())}, "requester not found"),
        ({"title": "ok", "requester_id": str(ADMIN), "assignee_id": str(EMP)}, "assignee must be"),
    ]
    for body, msg in cases:
        who = "admin" if "requester_id" in body or "assignee_id" in body else "emp"
        r = client.post(URL, headers=as_(who), json=body)
        assert r.status_code == 422, (body, r.text)
        assert msg in r.json()["error"], (body, r.json())


def test_create_nonstaff_forced_requester_and_no_assignee(client, db, as_):
    r = client.post(URL, headers=as_("emp"), json={
        "title": "spoof probe", "requester_id": str(ADMIN), "assignee_id": str(AGENT),
        "asset_id": "", "priority": "high", "ticket_type": "request"})
    t = r.json()
    assert r.status_code == 201
    assert t["requester_id"] == str(EMP) and t["assignee_id"] is None and t["asset_id"] is None
    assert t["priority"] == "HIGH" and t["ticket_type"] == "SERVICE_REQUEST"


def test_create_staff_on_behalf_notifies(client, db, as_):
    r = client.post(URL, headers=as_("admin"), json={
        "title": "behalf probe", "requester_id": str(EMP), "assignee_id": str(AGENT)})
    t = r.json()
    assert r.status_code == 201 and t["requester_id"] == str(EMP) and t["assignee_id"] == str(AGENT)
    kinds = {n["kind"] for n in db.fetch_all(
        "SELECT kind FROM notifications WHERE ref_id = $1", uuid.UUID(t["id"]))}
    assert kinds == {"TICKET_ASSIGNED", "TICKET_FILED"}
