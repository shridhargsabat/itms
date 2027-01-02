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


def _fresh_ticket_number(db) -> str:
    # Start above the current MAX suffix: test_comments.py allocates from
    # count(7000) with no existence check, so this file must never take
    # INC-7000.. (review #652: UniqueViolation in that order).
    n = int(
        db.scalar(
            "SELECT COALESCE(MAX((substring(ticket_number FROM '([0-9]+)$'))::bigint), 0) FROM tickets"
        )
    ) + 1
    while True:
        cand = f"INC-{n}"
        if not db.scalar("SELECT EXISTS(SELECT 1 FROM tickets WHERE ticket_number = $1)", cand):
            return cand
        n += 1


def make_ticket(db, requester=ADMIN, ticket_type="INCIDENT", number=None, **cols):
    number = number or _fresh_ticket_number(db)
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


def _make_asset(db, assigned_to):
    tag = f"AST-{uuid.uuid4().hex[:8]}"
    return db.scalar(
        "INSERT INTO assets (asset_tag, name, category, serial_number, assigned_to_user_id) "
        "VALUES ($1, 'Probe', 'LAPTOP', $2, $3) RETURNING id",
        tag, f"SN-{uuid.uuid4().hex[:8]}", assigned_to), tag


def test_create_asset_ownership_nonstaff_422_own_ok_staff_any(client, db, as_):
    # T8: a non-staff requester may only link an asset assigned to them
    # (mirrors portal.py); staff may link any existing asset.
    others_asset, others_tag = _make_asset(db, OTHER)
    own_asset, own_tag = _make_asset(db, EMP)
    unassigned_asset, _ = _make_asset(db, None)

    r = client.post(URL, headers=as_("emp"),
                    json={"title": "others asset", "asset_id": str(others_asset)})
    assert r.status_code == 422, r.text
    assert r.json()["error"] == "asset not found"
    r = client.post(URL, headers=as_("emp"),
                    json={"title": "unassigned asset", "asset_id": str(unassigned_asset)})
    assert r.status_code == 422, r.text

    r = client.post(URL, headers=as_("emp"),
                    json={"title": "own asset", "asset_id": str(own_asset)})
    assert r.status_code == 201, r.text
    assert r.json()["asset_id"] == str(own_asset) and r.json()["asset_tag"] == own_tag

    for who in ("agent", "admin"):
        r = client.post(URL, headers=as_(who),
                        json={"title": f"staff {who} any asset", "asset_id": str(others_asset)})
        assert r.status_code == 201, (who, r.text)
        assert r.json()["asset_id"] == str(others_asset)
        assert r.json()["asset_tag"] == others_tag


def test_create_staff_on_behalf_notifies(client, db, as_):
    r = client.post(URL, headers=as_("admin"), json={
        "title": "behalf probe", "requester_id": str(EMP), "assignee_id": str(AGENT)})
    t = r.json()
    assert r.status_code == 201 and t["requester_id"] == str(EMP) and t["assignee_id"] == str(AGENT)
    kinds = {n["kind"] for n in db.fetch_all(
        "SELECT kind FROM notifications WHERE ref_id = $1", uuid.UUID(t["id"]))}
    assert kinds == {"TICKET_ASSIGNED", "TICKET_FILED"}


# ---- status ----


def _status(client, as_, tid, status, who="admin"):
    return client.patch(f"{URL}/{tid}/status", headers=as_(who), json={"status": status})


def test_status_walk_sla_audit_notify(client, db, as_):
    tid, _ = make_ticket(db, requester=EMP, assignee_id=AGENT, sla_due_at=datetime.now(UTC) - timedelta(days=1))
    r = _status(client, as_, tid, "IN_PROGRESS")
    assert r.status_code == 200 and r.json()["status"] == "IN_PROGRESS"
    r = _status(client, as_, tid, "RESOLVED")
    assert r.status_code == 200 and r.json()["sla_due_at"] is None  # SLA stops
    audits = [a["diff"] for a in db.fetch_all(
        "SELECT diff FROM audit_logs WHERE target_id = $1 AND action = 'TICKET_STATUS' ORDER BY created_at", tid)]
    assert audits == [{"from": "OPEN", "to": "IN_PROGRESS"}, {"from": "IN_PROGRESS", "to": "RESOLVED"}]
    notes = {(n["user_id"], n["kind"]) for n in db.fetch_all(
        "SELECT user_id, kind FROM notifications WHERE ref_id = $1", tid)}
    assert notes == {(EMP, "TICKET_STATUS"), (AGENT, "TICKET_STATUS")}


def test_status_rejections(client, db, as_):
    tid, _ = make_ticket(db, requester=EMP)
    r = _status(client, as_, tid, "OPEN")
    assert (r.status_code, r.json()) == (422, {"error": "ticket is already OPEN"})
    r = _status(client, as_, tid, "RESOLVED")  # two-step: illegal direct jump
    assert (r.status_code, r.json()) == (422, {"error": "illegal status transition: OPEN -> RESOLVED"})
    r = _status(client, as_, tid, "BOGUS")
    assert r.status_code == 422 and "invalid status" in r.json()["error"]
    r = _status(client, as_, tid, "CLOSED", who="emp")  # legal jump but non-staff gate first
    assert (r.status_code, r.json()) == (403, {"error": "IT support engineers and admins only"})
    r = _status(client, as_, uuid.uuid4(), "CLOSED")
    assert (r.status_code, r.json()) == (404, {"error": "ticket not found"})
    assert stored(db, tid, "status") == "OPEN"


def test_status_reopen_restarts_sla(client, db, as_):
    created = datetime.now(UTC) - timedelta(days=90)
    tid, _ = make_ticket(db, requester=EMP, created_at=created, status="CLOSED")
    r = _status(client, as_, tid, "OPEN")
    assert r.status_code == 200
    due = r.json()["sla_due_at"]
    assert due is not None and due > created.isoformat()


# ---- grant-seat ----


def _license(db, seats=5):
    return db.scalar(
        "INSERT INTO licenses (name, vendor, seats_total) VALUES ($1, 'V', $2) RETURNING id",
        f"SeatApp {uuid.uuid4().hex[:6]}", seats)


def test_grant_seat_happy_and_idempotent(client, db, as_):
    lic = _license(db)
    tid, _ = make_ticket(db, requester=EMP, license_id=lic)
    r = client.post(f"{URL}/{tid}/grant-seat", headers=as_("admin"))
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "RESOLVED"
    alloc = db.fetch_one(
        "SELECT id FROM license_allocations WHERE license_id = $1 AND user_id = $2 AND revoked_at IS NULL",
        lic, EMP)
    comments = db.fetch_all("SELECT body FROM ticket_comments WHERE ticket_id = $1", tid)
    assert len(comments) == 1 and "seat" in comments[0]["body"]
    audit_row = db.fetch_one(
        "SELECT diff FROM audit_logs WHERE target_id = $1 AND action = 'TICKET_SEAT_GRANTED'", tid)
    assert audit_row["diff"]["to"] == "RESOLVED" and audit_row["diff"]["already_held"] is False
    assert str(audit_row["diff"]["allocation_id"]) == str(alloc["id"])
    # repeat: idempotent no-op (no second comment/allocation)
    r2 = client.post(f"{URL}/{tid}/grant-seat", headers=as_("agent"))
    assert r2.status_code == 200 and r2.json()["status"] == "RESOLVED"
    assert db.scalar("SELECT COUNT(*) FROM ticket_comments WHERE ticket_id = $1", tid) == 1
    assert db.scalar("SELECT COUNT(*) FROM license_allocations WHERE license_id = $1", lic) == 1


def test_grant_seat_rejections(client, db, as_):
    tid, _ = make_ticket(db, requester=EMP)
    r = client.post(f"{URL}/{tid}/grant-seat", headers=as_("admin"))
    assert (r.status_code, r.json()["error"]) == (
        422, "ticket has no license_id — link a license before granting a seat")
    r = client.post(f"{URL}/{tid}/grant-seat", headers=as_("emp"))
    assert r.status_code == 403
    closed, _ = make_ticket(db, requester=EMP, license_id=_license(db), status="CLOSED")
    r = client.post(f"{URL}/{closed}/grant-seat", headers=as_("admin"))
    assert (r.status_code, r.json()["error"]) == (
        422, "ticket is closed — reopen it before granting a seat")
    r = client.post(f"{URL}/{uuid.uuid4()}/grant-seat", headers=as_("admin"))
    assert r.status_code == 404
    full = _license(db, seats=0)
    ftid, _ = make_ticket(db, requester=EMP, license_id=full)
    r = client.post(f"{URL}/{ftid}/grant-seat", headers=as_("admin"))
    assert r.status_code == 409


# ---- update (PATCH /tickets/{id}) ----


def _patch(client, as_, tid, body, who="admin"):
    return client.patch(f"{URL}/{tid}", headers=as_(who), json=body)


def test_patch_blank_ticket_type_rejected_on_change_ticket(client, db, as_):
    for raw in ("", "   "):
        tid, _ = make_ticket(db, ticket_type="CHANGE")
        r = _patch(client, as_, tid, {"ticket_type": raw})
        assert r.status_code == 422 and "ticket_type" in r.json()["error"]
        assert stored(db, tid, "ticket_type") == "CHANGE"


def test_patch_without_ticket_type_leaves_type_unchanged(client, db, as_):
    tid, _ = make_ticket(db, ticket_type="CHANGE")
    r = _patch(client, as_, tid, {"title": "renamed title"})
    assert r.status_code == 200 and r.json()["ticket_type"] == "CHANGE"
    assert r.json()["title"] == "renamed title"
    assert stored(db, tid, "ticket_type") == "CHANGE"


def test_patch_valid_ticket_type_still_applies(client, db, as_):
    tid, _ = make_ticket(db, ticket_type="CHANGE")
    r = _patch(client, as_, tid, {"ticket_type": "problem"})
    assert r.status_code == 200 and r.json()["ticket_type"] == "PROBLEM"
    assert stored(db, tid, "ticket_type") == "PROBLEM"


def test_update_description_cap_enforced_at_boundary(client, db, as_):
    tid, _ = make_ticket(db, description="d")
    r = _patch(client, as_, tid, {"description": "y" * (MAX_DESCRIPTION_CHARS + 1)})
    assert r.status_code == 422 and "description exceeds" in r.json()["error"]
    assert stored(db, tid, "description") == "d"
    r = _patch(client, as_, tid, {"description": "y" * MAX_DESCRIPTION_CHARS})
    assert r.status_code == 200 and len(r.json()["description"]) == MAX_DESCRIPTION_CHARS
    assert len(stored(db, tid, "description")) == MAX_DESCRIPTION_CHARS


def test_update_noop_and_closed_and_gate(client, db, as_):
    tid, _ = make_ticket(db, title="same")
    before = db.fetch_one("SELECT updated_at FROM tickets WHERE id = $1", tid)
    r = _patch(client, as_, tid, {"title": "same"})
    assert r.status_code == 200
    after = db.fetch_one("SELECT updated_at FROM tickets WHERE id = $1", tid)
    assert after["updated_at"] == before["updated_at"]
    assert db.scalar("SELECT COUNT(*) FROM audit_logs WHERE target_id = $1", tid) == 0
    # non-staff gate and 404
    assert _patch(client, as_, tid, {"title": "x"}, who="emp").status_code == 403
    assert _patch(client, as_, uuid.uuid4(), {"title": "x"}).status_code == 404
    # closed immutable
    closed, _ = make_ticket(db, status="CLOSED")
    r = _patch(client, as_, closed, {"title": "nope"})
    assert (r.status_code, r.json()) == (422, {"error": "ticket is closed — reopen it before editing"})
    # blank title 422
    r = _patch(client, as_, tid, {"title": "  "})
    assert (r.status_code, r.json()) == (422, {"error": "title is required"})


def test_update_priority_assignee_asset(client, db, as_):
    asset = db.scalar(
        "INSERT INTO assets (asset_tag, name, category, serial_number) VALUES ($1, 'Lap', 'LAPTOP', $2) RETURNING id",
        f"AST-{uuid.uuid4().hex[:8]}", f"SN-{uuid.uuid4().hex[:8]}")
    tid, _ = make_ticket(db, requester=EMP, priority="LOW")
    r = _patch(client, as_, tid, {"priority": "urgent", "assignee_id": str(AGENT), "asset_id": str(asset)})
    assert r.status_code == 200, r.text
    t = r.json()
    assert t["priority"] == "URGENT" and t["assignee_id"] == str(AGENT) and t["asset_id"] == str(asset)
    assert t["sla_due_at"] is not None
    actions = {a["action"]: a["diff"] for a in db.fetch_all(
        "SELECT action, diff FROM audit_logs WHERE target_id = $1", tid)}
    assert actions["TICKET_PRIORITY"] == {"from": "LOW", "to": "URGENT"}
    assert actions["TICKET_ASSIGN"]["assignee_name"] == "Gus Agent"
    assert actions["TICKET_ASSET"] == {"from": None, "to": str(asset)}
    assert db.scalar(
        "SELECT COUNT(*) FROM notifications WHERE ref_id = $1 AND kind = 'TICKET_ASSIGNED' AND user_id = $2",
        tid, AGENT) == 1
    # invalid assignee / asset
    r = _patch(client, as_, tid, {"assignee_id": str(EMP)})
    assert r.status_code == 422 and "assignee must be" in r.json()["error"]
    r = _patch(client, as_, tid, {"asset_id": str(uuid.uuid4())})
    assert (r.status_code, r.json()) == (422, {"error": "asset not found"})
    # clear assignee via explicit null, then via empty string on asset
    r = _patch(client, as_, tid, {"assignee_id": None})
    assert r.status_code == 200 and r.json()["assignee_id"] is None
    r = _patch(client, as_, tid, {"asset_id": ""})
    assert r.status_code == 200 and r.json()["asset_id"] is None
    # absent assignee leaves it (still None after clear), title edit audit
    r = _patch(client, as_, tid, {"title": "edited"})
    assert r.status_code == 200 and r.json()["assignee_id"] is None
    edit = db.fetch_one(
        "SELECT diff FROM audit_logs WHERE target_id = $1 AND action = 'TICKET_EDIT' ORDER BY created_at DESC", tid)
    assert edit["diff"] == {"title": {"from": "t", "to": "edited"}}


# ---- export ----


def test_export_csv_staff_only(client, db, as_):
    _, number = make_ticket(db, requester=EMP, title="=formula,title", description="d,esc")
    r = client.get(f"{URL}/export?search={number}", headers=as_("admin"))
    assert r.status_code == 200
    assert r.headers["content-type"] == "text/csv; charset=utf-8"
    assert r.headers["content-disposition"] == 'attachment; filename="tickets.csv"'
    lines = r.text.splitlines()
    assert lines[0] == "ticket_number,title,description,ticket_type,priority,status,requester,assignee,asset_tag,asset_name,created_at,updated_at"
    assert number in lines[1]
    assert "'=formula" in lines[1]  # csv_safe prefix
    assert '"d,esc"' in lines[1]  # csv quoting
    assert lines[1].split(",")[-2].endswith("+00:00")  # chrono to_rfc3339 form
    # non-staff dump is forbidden; bad sort still 422 (after the staff gate)
    assert client.get(f"{URL}/export", headers=as_("emp")).status_code == 403
    assert client.get(f"{URL}/export?sort=sla", headers=as_("admin")).status_code == 422
    # unauth
    assert client.get(f"{URL}/export").status_code == 401
