import uuid

from itms.db import jsonb
from itms.routes.audit import audit_sort

URL = "/api/v1/audit/log"
ADMIN_ID = uuid.UUID("00000000-0000-0000-0000-0000000000a1")
AGENT_ID = uuid.UUID("00000000-0000-0000-0000-0000000000a2")


def test_audit_sort_whitelist_and_fallback():
    assert audit_sort("created_at") == "al.created_at"
    assert audit_sort("actor_name") == "u.name"
    assert audit_sort("action") == "al.action"
    assert audit_sort("target_type") == "al.target_type"
    assert audit_sort("target_id") == "al.target_id"
    # Unknown values silently fall back (audit.rs:31-40) — never an error.
    assert audit_sort("bogus") == "al.created_at"
    assert audit_sort("created_at DESC; DROP TABLE audit_logs") == "al.created_at"
    assert audit_sort("") == "al.created_at"


def _seed_rows(db):
    """Three oldest rows in the DB (2020 timestamps) so ASC/DESC paging is deterministic."""
    targets = [uuid.uuid4() for _ in range(3)]
    db.execute("DELETE FROM audit_logs WHERE action IN ('AAA_FIRST', 'BBB_SECOND', 'CCC_THIRD')")
    rows = [
        (ADMIN_ID, "AAA_FIRST", "widget", targets[0], {"old": {}, "new": {"n": 1}}, "2020-01-01T00:00:00Z"),
        (AGENT_ID, "BBB_SECOND", "widget", targets[1], {"old": {}, "new": {"n": 2}}, "2020-01-02T00:00:00Z"),
        (None, "CCC_THIRD", "gadget", targets[2], {"old": {}, "new": {"n": 3}}, "2020-01-03T00:00:00Z"),
    ]
    for actor, action, ttype, target, diff, at in rows:
        db.execute(
            "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff, created_at)"
            " VALUES ($1, $2, $3, $4, $5, $6::timestamptz)",
            actor, action, ttype, target, jsonb(diff), at)
    return targets


def test_requires_auth(client, as_):
    r = client.get(URL)
    assert (r.status_code, r.json()) == (401, {"error": "authentication required"})


def test_forbidden_for_non_staff(client, as_):
    r = client.get(URL, headers=as_("emp"))
    assert (r.status_code, r.json()) == (403, {"error": "staff role required"})


def test_staff_can_list_with_actor_name_and_total(client, db, as_):
    targets = _seed_rows(db)
    total = db.scalar("SELECT COUNT(*) FROM audit_logs")
    for who in ("agent", "admin"):
        r = client.get(f"{URL}?sort=created_at&order=asc&limit=3&offset=0", headers=as_(who))
        assert r.status_code == 200
        assert r.headers["x-total-count"] == str(total)
        body = r.json()
        assert [b["action"] for b in body] == ["AAA_FIRST", "BBB_SECOND", "CCC_THIRD"]
        assert [b["target_id"] for b in body] == [str(t) for t in targets]
        assert body[0]["actor_id"] == str(ADMIN_ID) and body[0]["actor_name"] == "Ada Admin"
        assert body[1]["actor_name"] == "Gus Agent"
        assert body[2]["actor_id"] is None and body[2]["actor_name"] is None
        assert body[0]["diff"] == {"old": {}, "new": {"n": 1}}
        assert body[0]["created_at"] == "2020-01-01T00:00:00Z"


def test_pagination_limit_offset_and_clamps(client, db, as_):
    _seed_rows(db)
    total = db.scalar("SELECT COUNT(*) FROM audit_logs")
    r = client.get(f"{URL}?sort=created_at&order=asc&limit=2&offset=1", headers=as_("agent"))
    assert r.status_code == 200 and r.headers["x-total-count"] == str(total)
    assert [b["action"] for b in r.json()] == ["BBB_SECOND", "CCC_THIRD"]
    # page_params clamps: limit 0 -> 1 row, negative offset -> 0.
    r = client.get(f"{URL}?sort=created_at&order=asc&limit=0&offset=-5", headers=as_("agent"))
    assert [b["action"] for b in r.json()] == ["AAA_FIRST"]
    # Default limit is 20 (audit.rs:50): seed 25 newer rows, expect exactly 20 back.
    for i in range(25):
        db.execute(
            "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff, created_at)"
            " VALUES ($1, $2, 'bulk', $3, '{}', '2021-01-01T00:00:00Z'::timestamptz + make_interval(secs => $4))",
            ADMIN_ID, f"BULK_{i:02d}", uuid.uuid4(), i)
    r = client.get(URL, headers=as_("agent"))
    assert r.status_code == 200 and len(r.json()) == 20


def test_unknown_sort_falls_back_to_created_at(client, db, as_):
    _seed_rows(db)
    r = client.get(f"{URL}?sort=bogus&order=asc&limit=3", headers=as_("agent"))
    assert r.status_code == 200
    assert [b["action"] for b in r.json()] == ["AAA_FIRST", "BBB_SECOND", "CCC_THIRD"]


def test_order_only_asc_is_ascending(client, db, as_):
    _seed_rows(db)
    # Rust: order_sql is ASC only for exactly "asc"; anything else is DESC.
    for order in ("ASC", "foo", ""):
        r = client.get(f"{URL}?sort=created_at&order={order}&limit=3", headers=as_("agent"))
        # DESC puts the newest (2020-01-03) first; other rows from other tests are newer still,
        # so only assert our AAA row is not first.
        actions = [b["action"] for b in r.json()]
        assert r.status_code == 200 and actions[0] != "AAA_FIRST"
    r = client.get(f"{URL}?sort=action&order=asc&limit=100", headers=as_("agent"))
    actions = [b["action"] for b in r.json() if b["action"] in ("AAA_FIRST", "BBB_SECOND", "CCC_THIRD")]
    assert actions == ["AAA_FIRST", "BBB_SECOND", "CCC_THIRD"]


def test_bad_limit_is_400_text(client, as_):
    r = client.get(f"{URL}?limit=abc", headers=as_("agent"))
    assert r.status_code == 400 and r.headers["content-type"].startswith("text/plain")
