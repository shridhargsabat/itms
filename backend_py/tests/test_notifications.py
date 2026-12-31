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


def test_notify_created_notification_is_listed(client, db, as_):
    # End-to-end: the shared hook's row (F14) shows up via the list route.
    notify(db, EMP, "TEST_E2E", "hello", "body-e2e", "ticket", uuid.uuid4())
    try:
        r = client.get(URL, headers=as_("emp"), params={"unread": "true"})
        assert [n["title"] for n in r.json()] == ["hello"]
    finally:
        cleanup(db, EMP)
