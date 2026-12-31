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
