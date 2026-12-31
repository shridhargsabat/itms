import uuid

import pytest

from itms.errors import AppError
from itms.routes.kb import normalize_type, resolve_update_ticket_type, search_filter, suggest_token

URL = "/api/v1/kb/articles"
ADMIN_ID = "00000000-0000-0000-0000-0000000000a1"


def test_search_filter_escapes_wildcards_and_quotes():
    assert search_filter("printer") == (
        "(a.title ILIKE '%printer%' ESCAPE '\\' OR a.body ILIKE '%printer%' ESCAPE '\\')"
    )
    assert search_filter("100%_x\\y") == (
        "(a.title ILIKE '%100\\%\\_x\\\\y%' ESCAPE '\\' OR a.body ILIKE '%100\\%\\_x\\\\y%' ESCAPE '\\')"
    )
    assert search_filter("o'clock %") == (
        "(a.title ILIKE '%o''clock \\%%' ESCAPE '\\' OR a.body ILIKE '%o''clock \\%%' ESCAPE '\\')"
    )
    assert suggest_token("a_b%") == "a\\_b\\%"


def test_resolve_update_ticket_type_rejects_empty_keeps_absent():
    for empty in ("", "   "):
        with pytest.raises(AppError) as ei:
            resolve_update_ticket_type(empty, "SERVICE_REQUEST")
        assert ei.value.status == 422
        assert ei.value.message == "ticket_type must not be empty"
    assert resolve_update_ticket_type(None, "SERVICE_REQUEST") == "SERVICE_REQUEST"
    assert resolve_update_ticket_type(" request ", "INCIDENT") == "SERVICE_REQUEST"


def test_normalize_type_defaults_and_legacy_alias():
    assert normalize_type(None) == "INCIDENT"
    assert normalize_type("") == "INCIDENT"
    assert normalize_type("  ") == "INCIDENT"
    assert normalize_type("request") == "SERVICE_REQUEST"
    assert normalize_type(" incident ") == "INCIDENT"
    assert normalize_type("problem") == "PROBLEM"


def _seed_articles(db):
    rows = [
        ("INCIDENT", "Printer jam fix", "Clear the tray", "2026-01-01T00:00:00Z"),
        ("REQUEST", "Legacy request article", "old body", "2026-01-02T00:00:00Z"),
        ("SERVICE_REQUEST", "New request article", "100% coverage", "2026-01-03T00:00:00Z"),
    ]
    ids = []
    for tt, title, body, ts in rows:
        ids.append(db.scalar(
            "INSERT INTO kb_articles (ticket_type, title, body, created_by, updated_by, created_at, updated_at) "
            "VALUES ($1, $2, $3, $4, $4, $5::timestamptz, $5::timestamptz) RETURNING id",
            tt, title, body, uuid.UUID(ADMIN_ID), ts))
    return ids


def test_list_articles_filters_pagination_and_total(client, db, as_):
    _seed_articles(db)
    r = client.get(URL)
    assert r.status_code == 401
    r = client.get(URL, headers=as_("emp"))
    assert r.status_code == 200
    assert r.headers["x-total-count"] == "3"
    titles = [a["title"] for a in r.json()]
    assert titles == ["New request article", "Legacy request article", "Printer jam fix"]  # updated_at DESC
    assert r.json()[0]["created_by_name"] == "Ada Admin"

    r = client.get(URL, headers=as_("emp"), params={"ticket_type": "REQUEST"})
    assert [a["ticket_type"] for a in r.json()] == ["SERVICE_REQUEST", "REQUEST"]
    assert r.headers["x-total-count"] == "2"

    r = client.get(URL, headers=as_("emp"), params={"ticket_type": "ALL"})
    assert r.headers["x-total-count"] == "3"

    r = client.get(URL, headers=as_("emp"), params={"ticket_type": "INCIDENT", "limit": 1, "offset": 0})
    assert len(r.json()) == 1 and r.headers["x-total-count"] == "1"

    r = client.get(URL, headers=as_("emp"), params={"search": "printer"})
    assert [a["title"] for a in r.json()] == ["Printer jam fix"]

    # '%' is a literal now, not a wildcard: only the "100% coverage" body matches.
    r = client.get(URL, headers=as_("emp"), params={"search": "100%"})
    assert [a["title"] for a in r.json()] == ["New request article"]

    r = client.get(URL, headers=as_("emp"), params={"search": "no-such-term"})
    assert r.json() == [] and r.headers["x-total-count"] == "0"


def test_get_article(client, db, as_):
    ids = _seed_articles(db)
    r = client.get(f"{URL}/{ids[0]}", headers=as_("emp"))
    assert r.status_code == 200
    row = r.json()
    assert row["title"] == "Printer jam fix"
    assert row["ticket_type"] == "INCIDENT"
    assert row["source_ticket_id"] is None
    assert row["created_by_name"] == "Ada Admin"
    assert row["updated_by_name"] == "Ada Admin"

    r = client.get(f"{URL}/{uuid.uuid4()}", headers=as_("emp"))
    assert (r.status_code, r.json()) == (404, {"error": "article not found"})
    assert client.get(f"{URL}/nope", headers=as_("emp")).status_code == 400
    assert client.get(f"{URL}/{ids[0]}").status_code == 401
