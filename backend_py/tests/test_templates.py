import threading
import time
import uuid
from pathlib import Path

import psycopg

URL = "/api/v1/templates"
ROOT = Path(__file__).resolve().parents[2]


def _name(tag: str) -> str:
    return f"r2p2-{tag}-{uuid.uuid4().hex}"


def _create(client, as_, name, ticket_type=None, priority=None, description=None):
    body = {"name": name, "ticket_type": ticket_type, "priority": priority, "description": description}
    return client.post(URL, headers=as_("agent"), json={k: v for k, v in body.items() if v is not None})


def test_create_rejects_garbage_ticket_type_422(client, as_):
    r = _create(client, as_, _name("badtype"), ticket_type="GARBAGE")
    assert r.status_code == 422
    assert "invalid ticket_type" in r.json()["error"]


def test_create_rejects_garbage_priority_422(client, as_):
    r = _create(client, as_, _name("badprio"), priority="CRITICAL")
    assert r.status_code == 422
    assert "invalid priority" in r.json()["error"]


def test_create_duplicate_name_returns_409_without_audit_orphan(client, db, as_):
    name = _name("dupe")
    assert _create(client, as_, name).status_code == 201
    r = _create(client, as_, name)
    assert r.status_code == 409
    assert "already exists" in r.json()["error"]
    assert db.scalar("SELECT COUNT(*) FROM ticket_templates WHERE name = $1", name) == 1
    assert db.scalar(
        "SELECT COUNT(*) FROM audit_logs WHERE action = 'TEMPLATE_CREATED' AND diff->>'name' = $1", name) == 1


def test_create_normalizes_case_and_legacy_values(client, as_):
    r = _create(client, as_, _name("norm"), ticket_type="request", priority="high")
    assert r.status_code == 201
    assert r.json()["ticket_type"] == "SERVICE_REQUEST"
    assert r.json()["priority"] == "HIGH"


def _put(client, as_, tid, who="agent", **body):
    return client.put(f"{URL}/{tid}", headers=as_(who), json=body)


def _updated_audits(db, tid) -> int:
    return db.scalar(
        "SELECT COUNT(*) FROM audit_logs WHERE action = 'TEMPLATE_UPDATED' AND target_id = $1",
        uuid.UUID(str(tid)))


def test_update_rejects_empty_name_422(client, db, as_):
    name = _name("emptyupd")
    tid = _create(client, as_, name).json()["id"]
    r = _put(client, as_, tid, name="   ")
    assert r.status_code == 422
    assert db.scalar("SELECT name FROM ticket_templates WHERE id = $1", uuid.UUID(tid)) == name


def test_update_rejects_garbage_type_422(client, as_):
    tid = _create(client, as_, _name("updbadtype")).json()["id"]
    r = _put(client, as_, tid, ticket_type="NOPE")
    assert r.status_code == 422
    assert "invalid ticket_type" in r.json()["error"]


def test_update_rejects_garbage_priority_422(client, as_):
    tid = _create(client, as_, _name("updbadprio")).json()["id"]
    r = _put(client, as_, tid, priority="whenever")
    assert r.status_code == 422
    assert "invalid priority" in r.json()["error"]


def test_update_duplicate_name_returns_409(client, db, as_):
    name_a, name_b = _name("upddupe-a"), _name("upddupe-b")
    _create(client, as_, name_a)
    tid_b = _create(client, as_, name_b).json()["id"]
    r = _put(client, as_, tid_b, name=name_a)
    assert r.status_code == 409
    assert db.scalar("SELECT name FROM ticket_templates WHERE id = $1", uuid.UUID(tid_b)) == name_b


def test_update_rejects_blank_ticket_type_422(client, as_):
    tid = _create(client, as_, _name("blanktype")).json()["id"]
    for blank in ("", "   "):
        r = _put(client, as_, tid, ticket_type=blank)
        assert r.status_code == 422, repr(blank)
        assert r.json()["error"] == "ticket_type must not be empty", repr(blank)


def test_update_rejects_bogus_ticket_type_422(client, as_):
    tid = _create(client, as_, _name("bogustype")).json()["id"]
    assert _put(client, as_, tid, ticket_type="bogus").status_code == 422


def test_normal_update_still_200_with_audit(client, db, as_):
    tid = _create(client, as_, _name("normal"), ticket_type="SERVICE_REQUEST").json()["id"]
    assert _updated_audits(db, tid) == 0
    r = _put(client, as_, tid, name=_name("upd"))
    assert r.status_code == 200 and r.json()["id"] == tid
    assert _updated_audits(db, tid) == 1


def test_delete_racing_update_returns_404_without_phantom_audit(client, db, db_url, as_):
    tid = _create(client, as_, _name("race"), ticket_type="SERVICE_REQUEST").json()["id"]
    result = {}

    def do_update():
        result["r"] = _put(client, as_, tid, name=_name("upd"))

    with psycopg.connect(db_url) as conn:
        conn.execute("SELECT name FROM ticket_templates WHERE id = %s FOR UPDATE", (uuid.UUID(tid),)).fetchone()
        thread = threading.Thread(target=do_update)
        thread.start()
        time.sleep(0.5)
        assert thread.is_alive(), "update must block on the template row lock"
        conn.execute("DELETE FROM ticket_templates WHERE id = %s", (uuid.UUID(tid),))
        conn.commit()
    thread.join(timeout=15)
    assert not thread.is_alive()
    assert result["r"].status_code == 404
    assert _updated_audits(db, tid) == 0


def test_update_missing_template_returns_404_without_audit(client, db, as_):
    tid = uuid.uuid4()
    r = _put(client, as_, tid, name=_name("upd"))
    assert r.status_code == 404
    assert _updated_audits(db, tid) == 0


def test_blank_ticket_type_put_422_and_row_unchanged_db(client, db, as_):
    name = _name("blanktype")
    tid = _create(client, as_, name, ticket_type="SERVICE_REQUEST").json()["id"]
    r = _put(client, as_, tid, ticket_type="")
    assert r.status_code == 422
    assert r.json()["error"] == "ticket_type must not be empty"
    row = db.fetch_one("SELECT name, ticket_type FROM ticket_templates WHERE id = $1", uuid.UUID(tid))
    assert (row["name"], row["ticket_type"]) == (name, "SERVICE_REQUEST")
    assert _updated_audits(db, tid) == 0


def test_seed_ticket_templates_migration_is_idempotent_and_complete():
    sql = (ROOT / "backend_py" / "migrations" / "0031_seed_ticket_templates.sql").read_text()
    assert "ON CONFLICT (name) DO NOTHING" in sql, "must be idempotent"
    for name in [
        "New hire setup", "Laptop issue (not working / slow)", "Printer or scanner issue",
        "Access request", "Password reset or account locked", "Email / Outlook problem",
        "Software installation request", "Network or Wi-Fi down",
        "Asset return / offboarding", "Monitor or docking station not detected",
    ]:
        assert name in sql, f"missing template: {name}"
    assert sql.count("$tpl$") == 20, "10 dollar-quoted descriptions"


def test_delete_requires_admin_and_writes_audit(client, db, as_):
    name = _name("delgate")
    tid = _create(client, as_, name).json()["id"]
    r = client.delete(f"{URL}/{tid}", headers=as_("agent"))
    assert (r.status_code, r.json()) == (403, {"error": "admins only"})
    assert client.delete(f"{URL}/{tid}", headers=as_("admin")).status_code == 204
    assert db.scalar(
        "SELECT COUNT(*) FROM audit_logs WHERE action = 'TEMPLATE_DELETED' AND target_id = $1",
        uuid.UUID(tid)) == 1
    r = client.delete(f"{URL}/{tid}", headers=as_("admin"))
    assert (r.status_code, r.json()) == (404, {"error": "template not found"})


def test_list_active_only_filters_inactive(client, as_):
    name = _name("actonly")
    tid = _create(client, as_, name).json()["id"]
    assert _put(client, as_, tid, active=False).json()["active"] is False
    names = [r["name"] for r in client.get(f"{URL}?active_only=1", headers=as_("emp")).json()]
    assert name not in names
    names_all = [r["name"] for r in client.get(URL, headers=as_("emp")).json()]
    assert name in names_all
    # any value other than exactly "1" means no filtering
    names_other = [r["name"] for r in client.get(f"{URL}?active_only=yes", headers=as_("emp")).json()]
    assert name in names_other
