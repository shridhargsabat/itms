"""Port of backend/src/routes/notifications.rs route tests (same names).

The `notify`/`truncate_chars` tests (Rust lines 30-130) were ported with the
F14 foundation in test_notify.py; this file covers the route slices
132-167 (list) and 169-210 (unread-count / mark read / mark all read).
"""

import uuid

from itms.shared.notify import notify

URL = "/api/v1/notifications"
EMP = uuid.UUID("00000000-0000-0000-0000-0000000000a3")
OTHER = uuid.UUID("00000000-0000-0000-0000-0000000000a4")


def seed(db, uid, title, read=False, days_ago=0):
    return db.scalar(
        "INSERT INTO notifications (user_id, kind, title, body, ref_type, ref_id, read_at, created_at) "
        "VALUES ($1, 'TEST', $2, 'body', 'ticket', $3, "
        "CASE WHEN $4 THEN NOW() - ($5 || ' days')::interval ELSE NULL END, "
        "NOW() - ($5 || ' days')::interval) RETURNING id",
        uid, title, uuid.uuid4(), read, str(days_ago),
    )


def cleanup(db, *uids):
    db.execute("DELETE FROM notifications WHERE user_id = ANY($1)", list(uids))


def test_list_notifications_scoped_paginated_and_unread_filter(client, db, as_):
    ids = [seed(db, EMP, "old read", read=True, days_ago=3),
           seed(db, EMP, "mid unread", days_ago=2),
           seed(db, EMP, "new unread", days_ago=1),
           seed(db, OTHER, "someone elses", days_ago=0)]
    try:
        r = client.get(URL, headers=as_("emp"))
        assert r.status_code == 200 and r.headers["x-total-count"] == "3"
        assert [n["title"] for n in r.json()] == ["new unread", "mid unread", "old read"]  # created_at DESC
        first = r.json()[0]
        assert first["id"] == str(ids[2]) and first["user_id"] == str(EMP)
        assert first["kind"] == "TEST" and first["body"] == "body" and first["ref_type"] == "ticket"
        assert first["read_at"] is None and first["created_at"] is not None
        assert r.json()[-1]["read_at"] is not None

        r = client.get(URL, headers=as_("emp"), params={"unread": "true"})
        assert r.headers["x-total-count"] == "2"
        assert [n["title"] for n in r.json()] == ["new unread", "mid unread"]
        # unread=false is NOT "unread only" (Rust checks `== Some(true)`)
        r = client.get(URL, headers=as_("emp"), params={"unread": "false"})
        assert r.headers["x-total-count"] == "3" and len(r.json()) == 3

        r = client.get(URL, headers=as_("emp"), params={"limit": 2, "offset": 2})
        assert r.headers["x-total-count"] == "3"
        assert [n["title"] for n in r.json()] == ["old read"]
        # limit clamps to min 1 like Rust page_params (limit=0 -> 1)
        r = client.get(URL, headers=as_("emp"), params={"limit": 0})
        assert len(r.json()) == 1 and r.headers["x-total-count"] == "3"
    finally:
        cleanup(db, EMP, OTHER)


def test_list_notifications_unauth_and_bad_query(client, as_):
    assert client.get(URL).status_code == 401
    assert client.get(URL, headers=as_("emp"), params={"limit": "abc"}).status_code == 400
    assert client.get(URL, headers=as_("emp"), params={"unread": "maybe"}).status_code == 400
    assert client.get(URL, headers=as_("emp"), params={"offset": "1.5"}).status_code == 400


def test_unread_count(client, db, as_):
    seed(db, EMP, "a")
    seed(db, EMP, "b", read=True)
    seed(db, EMP, "c")
    try:
        assert client.get(f"{URL}/unread-count").status_code == 401
        assert client.get(f"{URL}/unread-count", headers=as_("emp")).json() == {"unread": 2}
        assert client.get(f"{URL}/unread-count", headers=as_("other")).json() == {"unread": 0}
    finally:
        cleanup(db, EMP)


def test_mark_read_and_read_all_are_post_only_get_does_not_mutate(client, db, as_):
    # Port of Rust `mark_read_and_read_all_are_post_only_get_does_not_mutate`
    # (GL-TKT-BE-07, #347): GET must 405 and leave rows unread; POST must mark.
    first = seed(db, EMP, "first")
    second = seed(db, EMP, "second")
    try:
        r = client.get(f"{URL}/{first}/read", headers=as_("emp"))
        assert r.status_code == 405
        assert db.scalar("SELECT read_at FROM notifications WHERE id = $1", first) is None

        r = client.post(f"{URL}/{first}/read", headers=as_("emp"))
        assert r.status_code == 204
        assert db.scalar("SELECT read_at FROM notifications WHERE id = $1", first) is not None

        r = client.get(f"{URL}/read-all", headers=as_("emp"))
        assert r.status_code == 405
        assert db.scalar("SELECT read_at FROM notifications WHERE id = $1", second) is None

        r = client.post(f"{URL}/read-all", headers=as_("emp"))
        assert r.status_code == 204
        assert db.scalar("SELECT read_at FROM notifications WHERE id = $1", second) is not None
    finally:
        cleanup(db, EMP)


def test_mark_read_not_found_idempotent_and_own_only(client, db, as_):
    nid = seed(db, EMP, "mine")
    try:
        # bad path id -> plain Path<Uuid> 400
        assert client.post(f"{URL}/nope/read", headers=as_("emp")).status_code == 400
        # another user's notification -> 404 envelope
        r = client.post(f"{URL}/{nid}/read", headers=as_("other"))
        assert (r.status_code, r.json()) == (404, {"error": "notification not found"})
        # unknown id -> 404
        r = client.post(f"{URL}/{uuid.uuid4()}/read", headers=as_("emp"))
        assert (r.status_code, r.json()) == (404, {"error": "notification not found"})
        # unauth -> 401
        assert client.post(f"{URL}/{nid}/read").status_code == 401
        assert client.post(f"{URL}/read-all").status_code == 401
        # marking twice stays 204 and keeps the FIRST read_at (COALESCE)
        assert client.post(f"{URL}/{nid}/read", headers=as_("emp")).status_code == 204
        read_at = db.scalar("SELECT read_at FROM notifications WHERE id = $1", nid)
        assert client.post(f"{URL}/{nid}/read", headers=as_("emp")).status_code == 204
        assert db.scalar("SELECT read_at FROM notifications WHERE id = $1", nid) == read_at
    finally:
        cleanup(db, EMP)


def test_mark_all_read_only_touches_own_unread(client, db, as_):
    mine = seed(db, EMP, "mine unread")
    mine_read = seed(db, EMP, "mine read", read=True)
    theirs = seed(db, OTHER, "theirs unread")
    try:
        assert client.post(f"{URL}/read-all", headers=as_("emp")).status_code == 204
        assert db.scalar("SELECT read_at FROM notifications WHERE id = $1", mine) is not None
        assert db.scalar("SELECT read_at FROM notifications WHERE id = $1", theirs) is None
        assert client.get(f"{URL}/unread-count", headers=as_("other")).json() == {"unread": 1}
        assert db.scalar("SELECT read_at FROM notifications WHERE id = $1", mine_read) is not None
    finally:
        cleanup(db, EMP, OTHER)


def test_notify_created_notification_is_listed(client, db, as_):
    # End-to-end: the shared hook's row (F14) shows up via the list route.
    notify(db, EMP, "TEST_E2E", "hello", "body-e2e", "ticket", uuid.uuid4())
    try:
        r = client.get(URL, headers=as_("emp"), params={"unread": "true"})
        assert [n["title"] for n in r.json()] == ["hello"]
    finally:
        cleanup(db, EMP)
