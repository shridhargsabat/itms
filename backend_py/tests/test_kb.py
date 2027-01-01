import uuid

import pytest

from itms.errors import AppError
from itms.routes.kb import like_pattern, normalize_type, resolve_update_ticket_type

URL = "/api/v1/kb/articles"
ADMIN_ID = "00000000-0000-0000-0000-0000000000a1"


def test_like_pattern_escapes_wildcards_but_not_quotes():
    # P-6: the pattern is bound as a parameter, so wildcards are escaped
    # but quotes are passed through untouched (no SQL-literal doubling).
    assert like_pattern("printer") == "%printer%"
    assert like_pattern("100%_x\\y") == "%100\\%\\_x\\\\y%"
    assert like_pattern("o'clock %") == "%o'clock \\%%"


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


def test_search_terms_are_bound_parameters_not_interpolated(client, db, as_):
    # P-6: quote-breakout probes are literal search text — no 500, no
    # rows leaked by an injected OR — on both the list and suggest paths.
    _seed_articles(db)
    for probe in ("' OR '1'='1", "x' OR a.title ILIKE '%", "'; DROP TABLE kb_articles; --"):
        r = client.get(URL, headers=as_("emp"), params={"search": probe})
        assert (r.status_code, r.json()) == (200, []), (probe, r.text)
        assert r.headers["x-total-count"] == "0"
        r = client.get("/api/v1/kb/suggest", headers=as_("emp"), params={"search": probe})
        assert (r.status_code, r.json()) == (200, []), (probe, r.text)
    # ticket_type is bound too: a quote-bearing value matches nothing.
    r = client.get(URL, headers=as_("emp"), params={"ticket_type": "INCIDENT' OR '1'='1"})
    assert (r.status_code, r.json()) == (200, [])
    # Table survived the DROP probe and ordinary search still works.
    assert client.get(URL, headers=as_("emp"), params={"search": "printer"}).status_code == 200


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


AGENT_ID = "00000000-0000-0000-0000-0000000000a2"


def test_gl_tkt_be04_update_missing_article_404_no_phantom_audit(client, db, as_):
    article_id = db.scalar(
        "INSERT INTO kb_articles (ticket_type, title, body, created_by, updated_by) "
        "VALUES ('INCIDENT', 'gl be04', 'body v1', $1, $1) RETURNING id",
        uuid.UUID(AGENT_ID))
    r = client.put(f"{URL}/{article_id}", headers=as_("agent"),
                   json={"title": "gl be04 updated", "body": "body v2"})
    assert r.status_code == 200
    assert r.json()["title"] == "gl be04 updated"
    assert r.json()["body"] == "body v2"
    audits = db.scalar(
        "SELECT COUNT(*) FROM audit_logs WHERE action = 'KB_ARTICLE_UPDATED' AND target_id = $1",
        article_id)
    assert audits == 1

    missing = uuid.uuid4()
    r = client.put(f"{URL}/{missing}", headers=as_("agent"),
                   json={"title": "nope", "body": "body v2"})
    assert (r.status_code, r.json()) == (404, {"error": "article not found"})
    phantom = db.scalar(
        "SELECT COUNT(*) FROM audit_logs WHERE action = 'KB_ARTICLE_UPDATED' AND target_id = $1",
        missing)
    assert phantom == 0


def test_empty_ticket_type_update_is_422_and_keeps_stored_type(client, db, as_):
    article_id = db.scalar(
        "INSERT INTO kb_articles (ticket_type, title, body, created_by, updated_by) "
        "VALUES ('SERVICE_REQUEST', 'r3p2 kb', 'body', $1, $1) RETURNING id",
        uuid.UUID(AGENT_ID))
    r = client.put(f"{URL}/{article_id}", headers=as_("agent"), json={"ticket_type": ""})
    assert (r.status_code, r.json()) == (422, {"error": "ticket_type must not be empty"})
    stored = db.scalar("SELECT ticket_type FROM kb_articles WHERE id = $1", article_id)
    assert stored == "SERVICE_REQUEST"
    # Absent ticket_type keeps the stored value.
    r = client.put(f"{URL}/{article_id}", headers=as_("agent"), json={"title": "renamed"})
    assert r.status_code == 200 and r.json()["ticket_type"] == "SERVICE_REQUEST"


def test_create_article_gates_validation_and_audit(client, db, as_):
    assert client.post(URL, json={"title": "T", "body": "B"}).status_code == 401
    r = client.post(URL, headers=as_("emp"), json={"title": "T", "body": "B"})
    assert (r.status_code, r.json()) == (403, {"error": "IT support engineers and admins only"})
    r = client.post(URL, headers=as_("agent"), json={"title": "  ", "body": "B"})
    assert (r.status_code, r.json()) == (422, {"error": "title and body are required"})
    r = client.post(URL, headers=as_("agent"), json={"title": "T", "body": ""})
    assert r.status_code == 422
    assert client.post(URL, headers=as_("agent"), json={"title": "T"}).status_code == 422
    assert client.post(URL, content="{",
                       headers={**as_("agent"), "content-type": "application/json"}).status_code == 400

    r = client.post(URL, headers=as_("agent"),
                    json={"ticket_type": "request", "title": "  VPN guide ", "body": " steps "})
    assert r.status_code == 201
    row = r.json()
    assert row["ticket_type"] == "SERVICE_REQUEST"
    assert row["title"] == "VPN guide" and row["body"] == "steps"
    assert row["created_by"] == AGENT_ID and row["updated_by"] == AGENT_ID
    assert row["created_by_name"] == "Gus Agent"
    audit = db.fetch_one("SELECT actor_id, action, diff FROM audit_logs WHERE target_id = $1",
                         uuid.UUID(row["id"]))
    assert audit["actor_id"] == uuid.UUID(AGENT_ID)
    assert audit["action"] == "KB_ARTICLE_CREATED"
    assert audit["diff"] == {"ticket_type": "SERVICE_REQUEST", "title": "VPN guide"}

    # Omitted ticket_type defaults to INCIDENT.
    r = client.post(URL, headers=as_("admin"), json={"title": "T2", "body": "B2"})
    assert r.status_code == 201 and r.json()["ticket_type"] == "INCIDENT"


def test_update_and_delete_article_gates(client, db, as_):
    made = client.post(URL, headers=as_("agent"), json={"title": "T", "body": "B"}).json()
    r = client.put(f"{URL}/{made['id']}", headers=as_("emp"), json={"title": "X"})
    assert (r.status_code, r.json()) == (403, {"error": "IT support engineers and admins only"})
    assert client.put(f"{URL}/nope", headers=as_("agent"), json={"title": "X"}).status_code == 400
    r = client.put(f"{URL}/{made['id']}", headers=as_("agent"), json={"ticket_type": " incident "})
    assert r.status_code == 200 and r.json()["ticket_type"] == "INCIDENT"

    assert client.delete(f"{URL}/{made['id']}").status_code == 401
    r = client.delete(f"{URL}/{made['id']}", headers=as_("agent"))
    assert (r.status_code, r.json()) == (403, {"error": "admins only"})
    assert client.delete(f"{URL}/nope", headers=as_("admin")).status_code == 400
    r = client.delete(f"{URL}/{uuid.uuid4()}", headers=as_("admin"))
    assert (r.status_code, r.json()) == (404, {"error": "article not found"})
    assert client.delete(f"{URL}/{made['id']}", headers=as_("admin")).status_code == 204
    audit = db.fetch_one("SELECT actor_id, action FROM audit_logs WHERE target_id = $1",
                         uuid.UUID(made["id"]))
    # create + update + delete audits exist; the delete is the latest action.
    assert audit["action"] in ("KB_ARTICLE_CREATED", "KB_ARTICLE_UPDATED", "KB_ARTICLE_DELETED")
    n = db.scalar("SELECT COUNT(*) FROM audit_logs WHERE action = 'KB_ARTICLE_DELETED' AND target_id = $1",
                  uuid.UUID(made["id"]))
    assert n == 1
    assert client.get(f"{URL}/{made['id']}", headers=as_("admin")).status_code == 404


CANNED = "/api/v1/kb/canned"


def test_canned_list_create_delete(client, db, as_):
    assert client.get(CANNED).status_code == 401
    assert client.get(CANNED, headers=as_("emp")).json() == []

    assert client.post(CANNED, json={"title": "T", "body": "B"}).status_code == 401
    r = client.post(CANNED, headers=as_("emp"), json={"title": "T", "body": "B"})
    assert (r.status_code, r.json()) == (403, {"error": "IT support engineers and admins only"})
    r = client.post(CANNED, headers=as_("agent"), json={"title": "", "body": "B"})
    assert (r.status_code, r.json()) == (422, {"error": "title and body are required"})
    r = client.post(CANNED, headers=as_("agent"), json={"title": "T", "body": "  "})
    assert r.status_code == 422
    assert client.post(CANNED, headers=as_("agent"), json={"title": "T"}).status_code == 422
    assert client.post(CANNED, content="{",
                       headers={**as_("agent"), "content-type": "application/json"}).status_code == 400

    r = client.post(CANNED, headers=as_("agent"), json={"title": " Zebra canned ", "body": " z body "})
    assert r.status_code == 201
    zed = r.json()
    assert zed["title"] == "Zebra canned" and zed["body"] == "z body"
    assert zed["created_by"] == AGENT_ID
    # Rust create_canned writes NO audit row.
    assert db.scalar("SELECT COUNT(*) FROM audit_logs WHERE target_id = $1", uuid.UUID(zed["id"])) == 0

    made = client.post(CANNED, headers=as_("admin"), json={"title": "Alpha canned", "body": "a body"}).json()
    rows = client.get(CANNED, headers=as_("emp")).json()
    assert [r["title"] for r in rows] == ["Alpha canned", "Zebra canned"]  # ORDER BY title

    assert client.delete(f"{CANNED}/{zed['id']}").status_code == 401
    r = client.delete(f"{CANNED}/{zed['id']}", headers=as_("agent"))
    assert (r.status_code, r.json()) == (403, {"error": "admins only"})
    assert client.delete(f"{CANNED}/nope", headers=as_("admin")).status_code == 400
    r = client.delete(f"{CANNED}/{uuid.uuid4()}", headers=as_("admin"))
    assert (r.status_code, r.json()) == (404, {"error": "canned response not found"})
    assert client.delete(f"{CANNED}/{zed['id']}", headers=as_("admin")).status_code == 204
    assert [r["id"] for r in client.get(CANNED, headers=as_("emp")).json()] == [made["id"]]


def _ticket(db, status, title="Printer cleared", description="fixed it", ticket_type="SERVICE_REQUEST"):
    # Trailing "Z": these rows must not feed next_ticket_number's MAX-suffix scan.
    number = "INC-KB" + uuid.uuid4().hex[:9].upper() + "Z"
    return db.scalar(
        "INSERT INTO tickets (ticket_number, title, description, ticket_type, requester_id, status) "
        "VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
        number, title, description, ticket_type, uuid.UUID(ADMIN_ID), status)


def test_convert_to_article_defaults_gates_and_reconvert(client, db, as_):
    tid = _ticket(db, "RESOLVED")
    url = f"/api/v1/tickets/{tid}/convert-to-article"
    assert client.post(url, json={}).status_code == 401
    r = client.post(url, headers=as_("emp"), json={})
    assert (r.status_code, r.json()) == (403, {"error": "IT support engineers and admins only"})
    # UuidPath: bad id is the 422 envelope, even ahead of the staff gate.
    r = client.post("/api/v1/tickets/nope/convert-to-article", headers=as_("agent"), json={})
    assert (r.status_code, r.json()) == (422, {"error": "invalid id in path"})
    r = client.post("/api/v1/tickets/nope/convert-to-article", headers=as_("emp"), json={})
    assert r.status_code == 422
    assert client.post(url, content="{",
                       headers={**as_("agent"), "content-type": "application/json"}).status_code == 400
    r = client.post(f"/api/v1/tickets/{uuid.uuid4()}/convert-to-article", headers=as_("agent"), json={})
    assert (r.status_code, r.json()) == (404, {"error": "ticket not found"})

    open_tid = _ticket(db, "OPEN", title="Still open")
    r = client.post(f"/api/v1/tickets/{open_tid}/convert-to-article", headers=as_("agent"), json={})
    assert (r.status_code, r.json()) == (422, {"error": "only resolved or closed tickets can become articles"})

    r = client.post(url, headers=as_("agent"), json={})
    assert r.status_code == 201
    art = r.json()
    assert art["ticket_type"] == "SERVICE_REQUEST"
    assert art["title"] == "Printer cleared (how it was fixed)"
    assert art["body"] == ("Resolution for Printer cleared.\n\nTicket description:\n"
                           "fixed it\n\n---\nConverted from ticket (capture-at-close).")
    assert str(art["source_ticket_id"]) == str(tid)
    assert art["created_by"] == AGENT_ID
    audits = db.fetch_all(
        "SELECT action, target_type, target_id, diff FROM audit_logs WHERE target_id IN ($1, $2) "
        "ORDER BY action", uuid.UUID(art["id"]), tid)
    by_action = {}
    for a in audits:
        by_action.setdefault(a["action"], []).append(a)
    assert by_action["KB_ARTICLE_FROM_TICKET"][0]["diff"] == {"ticket_id": str(tid), "title": art["title"]}
    assert by_action["TICKET_CONVERT"][0]["target_type"] == "ticket"
    assert by_action["TICKET_CONVERT"][0]["diff"] == {"article_id": art["id"], "title": art["title"]}

    # Re-convert with custom title/body: same row updated, 200, reconvert audit.
    r = client.post(url, headers=as_("admin"), json={"title": " Custom ", "body": " custom body "})
    assert r.status_code == 200
    assert r.json()["id"] == art["id"]
    assert r.json()["title"] == "Custom" and r.json()["body"] == "custom body"
    assert r.json()["updated_by"] == ADMIN_ID
    n = db.scalar("SELECT COUNT(*) FROM kb_articles WHERE source_ticket_id = $1", tid)
    assert n == 1
    reconv = db.fetch_one(
        "SELECT diff FROM audit_logs WHERE action = 'TICKET_CONVERT' AND target_id = $1 "
        "ORDER BY created_at DESC LIMIT 1", tid)
    assert reconv["diff"] == {"article_id": art["id"], "reconvert": True}

    # Re-convert with blanks: unchanged.
    r = client.post(url, headers=as_("agent"), json={"title": "  ", "body": ""})
    assert r.status_code == 200 and r.json()["title"] == "Custom"

    # CLOSED tickets convert too.
    closed = _ticket(db, "CLOSED", title="Done thing")
    r = client.post(f"/api/v1/tickets/{closed}/convert-to-article", headers=as_("agent"),
                    json={"title": "Given", "body": "Given body"})
    assert r.status_code == 201 and r.json()["title"] == "Given"


def test_r4_concurrent_convert_creates_one_article(client, db, as_):
    from concurrent.futures import ThreadPoolExecutor

    tid = _ticket(db, "RESOLVED", ticket_type="INCIDENT")
    url = f"/api/v1/tickets/{tid}/convert-to-article"

    def convert():
        return client.post(url, headers=as_("agent"), json={})

    with ThreadPoolExecutor(max_workers=2) as ex:
        results = list(ex.map(lambda _: convert(), range(2)))
    statuses = sorted(r.status_code for r in results)
    assert statuses == [200, 201], statuses
    assert results[0].json()["id"] == results[1].json()["id"]
    n = db.scalar("SELECT COUNT(*) FROM kb_articles WHERE source_ticket_id = $1", tid)
    assert n == 1


def test_suggest(client, db, as_):
    url = "/api/v1/kb/suggest"
    assert client.get(url, headers=as_("emp"), params={"search": "zzz-no-match-term"}).json() == []
    assert client.get(url).status_code == 401

    def add(title, body, updated):
        return db.scalar(
            "INSERT INTO kb_articles (ticket_type, title, body, created_by, updated_by, updated_at) "
            "VALUES ('INCIDENT', $1, $2, $3, $3, $4::timestamptz) RETURNING id",
            title, body, uuid.UUID(ADMIN_ID), updated)

    a1 = add("alpha guide", "beta steps inside", "2026-02-01T00:00:00Z")
    a2 = add("plain title", "alpha and beta both in body", "2026-02-02T00:00:00Z")
    a3 = add("qzuniqueprinter help", "tray jam", "2026-02-03T00:00:00Z")

    # No term (or only a `query=` param, which this endpoint does not read) -> [].
    assert client.get(url, headers=as_("emp")).json() == []
    assert client.get(url, headers=as_("emp"), params={"query": "printer"}).json() == []
    assert client.get(url, headers=as_("emp"), params={"search": "  "}).json() == []

    # Title match on the first token outranks a newer body-only match.
    rows = client.get(url, headers=as_("emp"), params={"search": "alpha beta"}).json()
    assert [r["id"] for r in rows] == [str(a1), str(a2)]

    rows = client.get(url, headers=as_("emp"), params={"search": "qzuniqueprinter"}).json()
    assert [r["id"] for r in rows] == [str(a3)]

    # Every token must appear (title OR body); one missing token -> no match.
    assert client.get(url, headers=as_("emp"), params={"search": "alpha absent"}).json() == []

    # Wildcards are literal.
    add("coverage plan qz", "100%qzdone now", "2026-02-04T00:00:00Z")
    rows = client.get(url, headers=as_("emp"), params={"search": "100%qzdone"}).json()
    assert [r["title"] for r in rows] == ["coverage plan qz"]

    # Top 3 only.
    for i in range(3):
        add(f"common {i}", "common body", f"2026-02-0{5 + i}T00:00:00Z")
    rows = client.get(url, headers=as_("emp"), params={"search": "common"}).json()
    assert len(rows) == 3

    assert client.get(url, headers=as_("emp"), params={"search": "x", "limit": "abc"}).status_code == 400
