"""Ported Rust tests from backend/src/routes/comments.rs for routes/comments.py.

Pure helper tests keep the Rust names; DB handler/helper tests run against the
seeded test DB (conftest tokens admin/agent/emp/other).
"""

import asyncio
import itertools
import threading
import uuid

import psycopg
import pytest

from itms.auth_ctx import Principal
from itms.db import jsonb
from itms.errors import AppError
from itms.routes import comments as comments_mod
from itms.routes.comments import (
    ThreadListParams,
    _clean_file_name,
    _visible_upload,
    check_attachment_quota,
    lock_ticket_for_mutation,
    map_attachment_fk_violation,
    parse_thread_page,
    reject_when_closed,
    sanitize_content_type,
)

ADMIN = uuid.UUID("00000000-0000-0000-0000-0000000000a1")
AGENT = uuid.UUID("00000000-0000-0000-0000-0000000000a2")
EMP = uuid.UUID("00000000-0000-0000-0000-0000000000a3")
OTHER = uuid.UUID("00000000-0000-0000-0000-0000000000a4")


class _Rollback(Exception):
    pass


def make_user(db, role="EMPLOYEE", active=True):
    email = f"cmt-{uuid.uuid4().hex}@example.com"
    return db.scalar(
        "INSERT INTO users (name, email, role, department, password_hash, active) "
        "VALUES ('Cmt', $1, $2, 'IT', 'test-hash', $3) RETURNING id",
        email, role, active,
    )


_TICKET_N = itertools.count(7000)  # stay below INC-9001: test_ticket_rules assumes the max suffix is its own


def make_ticket(db, requester, status="OPEN", **cols):
    number = cols.pop("ticket_number", f"INC-{next(_TICKET_N)}")
    cols.setdefault("title", "t")
    cols.setdefault("description", "d")
    cols.setdefault("status", status)
    sql_cols = ["ticket_number", *cols.keys(), "requester_id"]
    sql_vals = [number, *cols.values(), requester]
    placeholders = ", ".join(f"${i + 1}" for i in range(len(sql_cols)))
    return db.scalar(
        f"INSERT INTO tickets ({', '.join(sql_cols)}) VALUES ({placeholders}) RETURNING id",
        *sql_vals,
    )


def make_attachment_row(db, ticket, uploader, size=10):
    key = f"cmt-{uuid.uuid4().hex}"
    return db.scalar(
        "INSERT INTO ticket_attachments (ticket_id, uploader_id, file_name, size_bytes, storage_key) "
        "VALUES ($1, $2, 'seed.bin', $3, $4) RETURNING id",
        ticket, uploader, size, key,
    )


# ---- slice 56-192 pure helpers (Rust names) ----


def test_content_type_allowlist_keeps_known_types():
    assert sanitize_content_type("application/pdf") == "application/pdf"
    assert sanitize_content_type("image/png") == "image/png"
    assert sanitize_content_type("text/csv") == "text/csv"


def test_content_type_normalizes_case_and_params():
    assert sanitize_content_type("Image/JPEG") == "image/jpeg"
    assert sanitize_content_type("text/plain; charset=utf-8") == "text/plain"
    assert sanitize_content_type("  application/pdf  ") == "application/pdf"


def test_content_type_falls_back_for_unknown_or_missing():
    # text/html is deliberately NOT allowlisted (reflected-MIME XSS risk).
    assert sanitize_content_type("text/html") == "application/octet-stream"
    assert sanitize_content_type("application/x-sh") == "application/octet-stream"
    assert sanitize_content_type("not a mime\ninjected: x") == "application/octet-stream"
    assert sanitize_content_type(None) == "application/octet-stream"
    assert sanitize_content_type("") == "application/octet-stream"


def test_thread_paging_defaults_caps_and_rejects_zero():
    assert parse_thread_page(ThreadListParams()) == (100, 0)
    assert parse_thread_page(ThreadListParams(limit="9999", offset="-5")) == (500, 0)
    with pytest.raises(AppError) as e:
        parse_thread_page(ThreadListParams(limit="0"))
    assert e.value.status == 422


def test_be13_thread_paging_rejects_garbage_with_422():
    # R2-BE-13 (#160): ?limit=abc / ?offset=abc are 422, not axum 400.
    p = ThreadListParams(limit="abc")
    assert p.limit == "abc"
    with pytest.raises(AppError):
        parse_thread_page(ThreadListParams(limit="abc", offset="abc"))
    for bad in ["abc", "10x", "1.5", "all", "-3", "0"]:
        with pytest.raises(AppError) as e:
            parse_thread_page(ThreadListParams(limit=bad))
        assert e.value.status == 422, f"limit={bad!r}"
    for bad in ["abc", "1.5", "10x"]:
        with pytest.raises(AppError) as e:
            parse_thread_page(ThreadListParams(offset=bad))
        assert e.value.status == 422, f"offset={bad!r}"
    # Empty/whitespace behave as absent (defaults).
    assert parse_thread_page(ThreadListParams(limit="", offset="   ")) == (100, 0)
    # Valid strings still work (trimmed).
    assert parse_thread_page(ThreadListParams(limit=" 25 ", offset=" 3 ")) == (25, 3)


def test_closed_guard_blocks_mutations_but_allows_resolved():
    with pytest.raises(AppError) as e:
        reject_when_closed("CLOSED")
    assert e.value.status == 422
    reject_when_closed("RESOLVED")
    reject_when_closed("OPEN")


# ---- slice 56-192 DB helpers (Rust names) ----


def test_lock_helper_surfaces_closed_status_and_404s_missing(db):
    tid = make_ticket(db, make_user(db), status="CLOSED")
    with pytest.raises(_Rollback), db.begin() as tx:
        title, status = lock_ticket_for_mutation(tx, tid)
        assert title
        assert status == "CLOSED"
        with pytest.raises(AppError) as e:
            reject_when_closed(status)
        assert e.value.status == 422
        with pytest.raises(AppError) as e2:
            lock_ticket_for_mutation(tx, uuid.uuid4())
        assert (e2.value.status, e2.value.message) == (404, "ticket not found")
        raise _Rollback


def test_attachment_quota_count_returns_422_at_20_files(db):
    staff = make_user(db, "AGENT")
    tid = make_ticket(db, make_user(db))
    for _ in range(20):
        make_attachment_row(db, tid, staff, 10)
    with pytest.raises(AppError) as e, db.begin() as tx:
        check_attachment_quota(tx, tid, 10)
    assert e.value.status == 422
    assert "20" in e.value.message


def test_attachment_quota_bytes_returns_413_over_100mb(db):
    staff = make_user(db, "AGENT")
    tid = make_ticket(db, make_user(db))
    make_attachment_row(db, tid, staff, 100 * 1024 * 1024)
    with pytest.raises(AppError) as e, db.begin() as tx:
        check_attachment_quota(tx, tid, 1)
    assert e.value.status == 413


def test_attachment_quota_allows_headroom(db):
    staff = make_user(db, "AGENT")
    tid = make_ticket(db, make_user(db))
    make_attachment_row(db, tid, staff, 1024)
    with pytest.raises(_Rollback), db.begin() as tx:
        check_attachment_quota(tx, tid, 1024)
        raise _Rollback


def test_attachment_fk_violation_maps_to_404_and_422(db):
    staff = make_user(db, "AGENT")
    tid = make_ticket(db, make_user(db))

    def bad_insert(ticket_id, uploader_id):
        with pytest.raises(psycopg.Error) as e, db.begin() as tx:
            tx.execute(
                "INSERT INTO ticket_attachments (ticket_id, uploader_id, file_name, size_bytes, storage_key) "
                "VALUES ($1, $2, 'race.bin', 1, $3)",
                ticket_id, uploader_id, f"cmt-{uuid.uuid4().hex}",
            )
        return e.value

    # Ticket-delete race -> 404 (gone), not 500.
    assert map_attachment_fk_violation(bad_insert(uuid.uuid4(), staff)).status == 404
    # Vanished uploader -> 422 (stale actor), not 500.
    assert map_attachment_fk_violation(bad_insert(tid, uuid.uuid4())).status == 422


# ---- slice 194-240 list_comments ----


def _comments_url(tid):
    return f"/api/v1/tickets/{tid}/comments"


def test_thread_limit_garbage_returns_422(client, db, as_):
    tid = make_ticket(db, EMP)
    for limit in ["abc", "10x", "1.5"]:
        r = client.get(_comments_url(tid), headers=as_("agent"), params={"limit": limit})
        assert (r.status_code, r.json()) == (422, {"error": f"invalid limit: {limit} (expected a positive integer)"})
    r = client.get(_comments_url(tid), headers=as_("agent"), params={"offset": "abc"})
    assert (r.status_code, r.json()) == (422, {"error": "invalid offset: abc (expected an integer >= 0)"})


def test_list_comments_success_paging_and_visibility(client, db, as_):
    tid = make_ticket(db, EMP)
    db.execute("INSERT INTO ticket_comments (ticket_id, author_id, body) VALUES ($1, $2, 'one')", tid, AGENT)
    db.execute("INSERT INTO ticket_comments (ticket_id, author_id, body) VALUES ($1, $2, 'two')", tid, EMP)
    r = client.get(_comments_url(tid), headers=as_("emp"))
    assert r.status_code == 200
    rows = r.json()
    assert [c["body"] for c in rows] == ["one", "two"]
    assert rows[0]["author_name"] == "Gus Agent" and rows[0]["author_role"] == "AGENT"
    assert "x-total-count" not in r.headers  # Rust sets no total header on threads
    # Paging: limit/offset window, whitespace/empty -> defaults, cap 500.
    r = client.get(_comments_url(tid), headers=as_("emp"), params={"limit": "1", "offset": "1"})
    assert [c["body"] for c in r.json()] == ["two"]
    r = client.get(_comments_url(tid), headers=as_("emp"), params={"limit": "", "offset": "  "})
    assert len(r.json()) == 2
    # Outsider (non-participant employee) gets 404, never 403.
    r = client.get(_comments_url(tid), headers=as_("other"))
    assert (r.status_code, r.json()) == (404, {"error": "ticket not found"})
    # Staff on a missing ticket: visibility passes, existence 404s.
    r = client.get(_comments_url(uuid.uuid4()), headers=as_("admin"))
    assert (r.status_code, r.json()) == (404, {"error": "ticket not found"})
    # Bad path id + unauth.
    assert client.get("/api/v1/tickets/nope/comments", headers=as_("admin")).status_code == 422
    assert client.get(_comments_url(tid)).status_code == 401


# ---- slice 242-386 create_comment ----


def _post_comment(client, as_, tid, body, who="agent"):
    return client.post(_comments_url(tid), headers=as_(who), json=body)


def test_closed_ticket_rejects_comment_create(client, db, as_):
    tid = make_ticket(db, EMP, status="CLOSED")
    r = _post_comment(client, as_, tid, {"body": "should not land"})
    assert r.status_code == 422 and "closed" in r.json()["error"]
    assert db.scalar("SELECT COUNT(*) FROM ticket_comments WHERE ticket_id = $1", tid) == 0


def test_open_ticket_accepts_comment_create_with_audit(client, db, as_):
    # Fresh requester: seeded EMP must not collect stray notifications (the
    # notifications suite counts EMP rows over this shared session DB).
    requester = make_user(db)
    tid = make_ticket(db, requester, title="hello subject")
    r = _post_comment(client, as_, tid, {"body": "  hello via tx path  "})
    assert r.status_code == 201
    c = r.json()
    assert c["ticket_id"] == str(tid) and c["body"] == "hello via tx path"
    assert c["author_id"] == str(AGENT) and c["author_name"] == "Gus Agent"
    assert db.scalar(
        "SELECT COUNT(*) FROM audit_logs WHERE action = 'TICKET_COMMENT' AND target_id = $1", tid) == 1
    audit = db.fetch_one("SELECT diff FROM audit_logs WHERE action = 'TICKET_COMMENT' AND target_id = $1", tid)
    assert audit["diff"] == {"subject": "hello subject", "comment": c["id"], "mentions": 0}
    # Requester (active participant) notified; author never self-notified.
    assert db.scalar("SELECT COUNT(*) FROM notifications WHERE user_id = $1 AND ref_id = $2", requester, tid) == 1
    assert db.scalar("SELECT COUNT(*) FROM notifications WHERE user_id = $1 AND ref_id = $2", AGENT, tid) == 0


def test_create_comment_validation(client, db, as_):
    tid = make_ticket(db, make_user(db))  # fresh requester: no seeded-user notifications
    r = _post_comment(client, as_, tid, {"body": "   "})
    assert (r.status_code, r.json()) == (422, {"error": "comment body is required"})
    r = _post_comment(client, as_, tid, {"body": "x" * 4001})
    assert (r.status_code, r.json()) == (422, {"error": "comment exceeds 4000 chars"})
    # 4000 multibyte chars fit (chars, not bytes).
    r = _post_comment(client, as_, tid, {"body": "é" * 4000})
    assert r.status_code == 201
    # Malformed JSON + missing field + no content-type are extractor rejections.
    r = client.post(_comments_url(tid), headers={**as_("agent"), "content-type": "application/json"}, content=b"{")
    assert r.status_code == 400
    r = _post_comment(client, as_, tid, {})
    assert r.status_code == 422
    r = client.post(_comments_url(tid), headers=as_("agent"), content=b"{}")
    assert r.status_code == 415
    # Outsider employee: 404 (visibility before body validation messages).
    r = _post_comment(client, as_, tid, {"body": "hi"}, who="other")
    assert (r.status_code, r.json()) == (404, {"error": "ticket not found"})
    # Unauth + bad path id.
    assert client.post(_comments_url(tid), json={"body": "hi"}).status_code == 401
    assert client.post("/api/v1/tickets/nope/comments", headers=as_("agent"), json={"body": "hi"}).status_code == 422


def test_mentions_inactive_user_rejected(client, db, as_):
    tid = make_ticket(db, EMP)
    inactive = make_user(db, active=False)
    r = _post_comment(client, as_, tid, {"body": "b", "mentions": [str(inactive)]})
    assert r.status_code == 422 and "inactive" in r.json()["error"]
    active = make_user(db)
    r = _post_comment(client, as_, tid, {"body": "b", "mentions": [str(active), str(inactive)]})
    assert r.status_code == 422
    assert db.scalar("SELECT COUNT(*) FROM ticket_comments WHERE ticket_id = $1", tid) == 0


def test_mentions_over_cap_rejected(client, db, as_):
    tid = make_ticket(db, EMP)
    ids = [str(make_user(db)) for _ in range(21)]
    r = _post_comment(client, as_, tid, {"body": "b", "mentions": ids})
    assert r.status_code == 422 and "20" in r.json()["error"]
    assert db.scalar("SELECT COUNT(*) FROM ticket_comments WHERE ticket_id = $1", tid) == 0


def test_mentions_twenty_active_accepted(client, db, as_):
    tid = make_ticket(db, make_user(db))
    ids = [make_user(db) for _ in range(20)]
    # Duplicates dedupe before the cap/count checks (TBE-12).
    body = {"body": "b", "mentions": [str(ids[0]), str(ids[0])] + [str(i) for i in ids[1:]]}
    r = _post_comment(client, as_, tid, body)
    assert r.status_code == 201
    assert r.json()["ticket_id"] == str(tid)
    assert len(r.json()["mentions"]) == 20
    assert r.json()["mentions"] == sorted(str(i) for i in ids)
    # A mentioned user is notified.
    assert db.scalar("SELECT COUNT(*) FROM notifications WHERE user_id = $1 AND ref_id = $2", ids[1], tid) == 1


def test_mentions_nonexistent_still_rejected(client, db, as_):
    tid = make_ticket(db, EMP)
    r = _post_comment(client, as_, tid, {"body": "b", "mentions": [str(uuid.uuid4())]})
    assert r.status_code == 422 and "do not exist" in r.json()["error"]


def test_r4_inactive_assignee_and_prior_commenter_get_no_notification_or_email(client, db, as_):
    requester = make_user(db)
    inactive_assignee = make_user(db, "AGENT", active=False)
    inactive_commenter = make_user(db, active=False)
    tid = make_ticket(db, requester, assignee_id=inactive_assignee)
    db.execute("INSERT INTO ticket_comments (ticket_id, author_id, body) VALUES ($1, $2, 'seed from inactive')",
               tid, inactive_commenter)
    # The seeded agent (token "agent") authors the trigger comment.
    r = _post_comment(client, as_, tid, {"body": "r4 be05 trigger comment"})
    assert r.status_code == 201
    for uid in (inactive_assignee, inactive_commenter):
        assert db.scalar("SELECT COUNT(*) FROM notifications WHERE user_id = $1 AND ref_id = $2", uid, tid) == 0
        assert db.scalar(
            "SELECT COUNT(*) FROM pending_emails WHERE ref_id = $1 AND to_email IN (SELECT email FROM users WHERE id = $2)",
            tid, uid) == 0
    # Active requester still notified (in-app + email; @example.com is a real address).
    assert db.scalar("SELECT COUNT(*) FROM notifications WHERE user_id = $1 AND ref_id = $2", requester, tid) == 1
    assert db.scalar(
        "SELECT COUNT(*) FROM pending_emails WHERE ref_id = $1 AND to_email IN (SELECT email FROM users WHERE id = $2)",
        tid, requester) == 1
    # Author (seeded agent) never notifies themselves.
    assert db.scalar("SELECT COUNT(*) FROM notifications WHERE user_id = $1 AND ref_id = $2", AGENT, tid) == 0


# ---- slice 388-434 delete_comment ----


def _make_comment(db, tid, author=AGENT, body="seed"):
    return db.scalar(
        "INSERT INTO ticket_comments (ticket_id, author_id, body) VALUES ($1, $2, $3) RETURNING id",
        tid, author, body,
    )


def test_closed_ticket_rejects_comment_delete(client, db, as_):
    tid = make_ticket(db, EMP, status="CLOSED")
    cid = _make_comment(db, tid, author=ADMIN)
    r = client.delete(f"{_comments_url(tid)}/{cid}", headers=as_("admin"))
    assert r.status_code == 422 and "closed" in r.json()["error"]
    assert db.scalar("SELECT COUNT(*) FROM ticket_comments WHERE id = $1", cid) == 1


def test_open_ticket_accepts_comment_delete_with_audit(client, db, as_):
    tid = make_ticket(db, EMP, title="del subject")
    cid = _make_comment(db, tid, author=ADMIN, body="x" * 100)
    r = client.delete(f"{_comments_url(tid)}/{cid}", headers=as_("admin"))
    assert (r.status_code, r.content) == (204, b"")
    assert db.scalar("SELECT COUNT(*) FROM ticket_comments WHERE id = $1", cid) == 0
    audit = db.fetch_one(
        "SELECT diff FROM audit_logs WHERE action = 'TICKET_COMMENT_DELETE' AND target_id = $1", tid)
    # Audit stores only the first 80 chars (chars, not bytes).
    assert audit["diff"] == {"subject": "del subject", "body": "x" * 80}


def test_delete_comment_permissions_and_404s(client, db, as_):
    tid = make_ticket(db, EMP)
    cid = _make_comment(db, tid, author=AGENT)
    # Other employee who can see the ticket (requester) is neither author nor admin -> 403.
    r = client.delete(f"{_comments_url(tid)}/{cid}", headers=as_("emp"))
    assert (r.status_code, r.json()) == (403, {"error": "only the author or an admin can delete a comment"})
    # Author (agent) can delete.
    r = client.delete(f"{_comments_url(tid)}/{cid}", headers=as_("agent"))
    assert r.status_code == 204
    # Missing comment -> 404; comment on another ticket -> 404.
    r = client.delete(f"{_comments_url(tid)}/{uuid.uuid4()}", headers=as_("admin"))
    assert (r.status_code, r.json()) == (404, {"error": "comment not found"})
    tid2 = make_ticket(db, EMP)
    cid2 = _make_comment(db, tid2, author=AGENT)
    r = client.delete(f"{_comments_url(tid)}/{cid2}", headers=as_("admin"))
    assert (r.status_code, r.json()) == (404, {"error": "comment not found"})
    # Bad ids + unauth + outsider visibility (404 before lookup).
    assert client.delete(
        f"{_comments_url(tid)}/nope", headers=as_("admin")).status_code == 422
    assert client.delete(f"{_comments_url('nope')}/{cid2}", headers=as_("admin")).status_code == 422
    assert client.delete(f"{_comments_url(tid)}/{cid2}").status_code == 401
    r = client.delete(f"{_comments_url(tid2)}/{cid2}", headers=as_("other"))
    assert (r.status_code, r.json()) == (404, {"error": "ticket not found"})


# D3: the visibility dep is async (it awaits the multipart parser), so the
# synchronous visibility check must run off the event-loop thread, and an
# invisible ticket must short-circuit before any body is read.
def test_visible_upload_visibility_off_loop_and_before_body(monkeypatch):
    seen = {}

    def fake_ensure(db, ticket_id, actor, role):
        seen["thread"] = threading.get_ident()
        seen["args"] = (ticket_id, actor, role)
        raise AppError(404, "ticket not found")

    monkeypatch.setattr(comments_mod, "ensure_ticket_visible", fake_ensure)
    dep = _visible_upload().dependency
    tid = uuid.uuid4()

    class FakeRequest:
        def __init__(self):
            self.headers = {"content-type": "text/plain"}  # parser would 400 if reached
            self.path_params = {"ticket_id": str(tid)}

        def stream(self):
            raise AssertionError("body must not be read before visibility passes")

    async def run():
        loop_thread = threading.get_ident()
        with pytest.raises(AppError) as exc:
            await dep(request=FakeRequest(),
                      me=Principal(OTHER, "EMPLOYEE", "bearer", {}),
                      ticket_id=tid, db=object())
        assert exc.value.status == 404
        return loop_thread

    loop_thread = asyncio.run(run())
    assert seen["thread"] != loop_thread
    assert seen["args"] == (tid, OTHER, "EMPLOYEE")


# ---- slice 438-578 upload_attachment ----


def _att_url(tid):
    return f"/api/v1/tickets/{tid}/attachments"


def _upload(client, as_, tid, name="note.txt", data=b"hello", ctype="text/plain", who="agent"):
    return client.post(_att_url(tid), headers=as_(who), files={"file": (name, data, ctype)})


def test_upload_success_stores_file_and_audits(client, db, as_, tmp_path):
    tid = make_ticket(db, EMP, title="up subject")
    r = _upload(client, as_, tid)
    assert r.status_code == 201
    att = r.json()
    assert att["file_name"] == "note.txt" and att["size_bytes"] == 5
    assert att["content_type"] == "text/plain" and att["uploader_name"] == "Gus Agent"
    # On-disk path pattern: {UPLOAD_DIR}/{ticket_id}/{uuid}.bin
    assert att["storage_key"].startswith(f"{tid}/") and att["storage_key"].endswith(".bin")
    stored = tmp_path / att["storage_key"]
    assert stored.read_bytes() == b"hello"
    audit = db.fetch_one("SELECT diff FROM audit_logs WHERE action = 'TICKET_ATTACH' AND target_id = $1", tid)
    assert audit["diff"] == {"subject": "up subject", "file": "note.txt", "bytes": 5}


def test_upload_sanitizes_name_and_content_type(client, db, as_):
    # Control-char filtering is unit-checked (httpx percent-encodes raw control
    # bytes in filenames, so they cannot be exercised over HTTP verbatim).
    assert _clean_file_name("../../evil\x01name.pdf") == "evilname.pdf"
    assert _clean_file_name("..\\..\\evil\x7fname.pdf") == "evilname.pdf"
    assert _clean_file_name("\x02\x03") == ""
    tid = make_ticket(db, EMP)
    r = _upload(client, as_, tid, name="../../evilname.pdf", ctype="text/html")
    assert r.status_code == 201
    assert r.json()["file_name"] == "evilname.pdf"
    assert r.json()["content_type"] == "application/octet-stream"
    r = _upload(client, as_, tid, name="a" * 250 + ".pdf", ctype="Image/JPEG; charset=x")
    assert r.json()["file_name"] == "a" * 200
    assert r.json()["content_type"] == "image/jpeg"
    # Name that sanitizes to empty (basename of a trailing slash) -> 400.
    r = _upload(client, as_, tid, name="../")
    assert (r.status_code, r.json()) == (400, {"error": "invalid file name"})


def test_upload_validation_errors(client, db, as_):
    tid = make_ticket(db, EMP)
    # No file field at all (multipart with another field).
    r = client.post(_att_url(tid), headers=as_("agent"), files={"other": ("x.txt", b"hi", "text/plain")})
    assert (r.status_code, r.json()) == (400, {"error": "missing file field"})
    # Text field named file (no filename param, raw multipart) -> missing file field.
    raw = b'--X\r\nContent-Disposition: form-data; name="file"\r\n\r\njust text\r\n--X--\r\n'
    r = client.post(_att_url(tid), headers={**as_("agent"), "content-type": "multipart/form-data; boundary=X"},
                    content=raw)
    assert (r.status_code, r.json()) == (400, {"error": "missing file field"})
    # Empty file body.
    r = _upload(client, as_, tid, data=b"")
    assert (r.status_code, r.json()) == (400, {"error": "file is empty"})
    # Not multipart at all.
    r = client.post(_att_url(tid), headers=as_("agent"), content=b"{}")
    assert r.status_code == 400
    # Outsider: visibility 404 happens before parser errors would surface in Rust;
    # here a valid oversize-free upload as outsider still 404s.
    r = _upload(client, as_, tid, who="other")
    assert (r.status_code, r.json()) == (404, {"error": "ticket not found"})
    # Unauth + bad path id.
    assert client.post(_att_url(tid), files={"file": ("x.txt", b"hi", "text/plain")}).status_code == 401
    assert client.post("/api/v1/tickets/nope/attachments", headers=as_("agent"),
                       files={"file": ("x.txt", b"hi", "text/plain")}).status_code == 422


def test_upload_invisible_ticket_visibility_precedes_body_parse(client, db, as_):
    # D3: visibility 404 wins over every body shape — absent body, a
    # non-multipart body the parser would 400, and an oversize multipart
    # body the parser would 413.
    tid = make_ticket(db, EMP)
    r = client.post(_att_url(tid), headers=as_("other"))
    assert (r.status_code, r.json()) == (404, {"error": "ticket not found"})
    r = client.post(_att_url(tid), headers={**as_("other"), "content-type": "text/plain"},
                    content=b"not multipart")
    assert (r.status_code, r.json()) == (404, {"error": "ticket not found"})
    big = b"x" * (10 * 1024 * 1024 + 1)
    r = _upload(client, as_, tid, data=big, who="other")
    assert (r.status_code, r.json()) == (404, {"error": "ticket not found"})


def test_upload_oversize_file_413_with_byte_count(client, db, as_):
    tid = make_ticket(db, EMP)
    big = b"x" * (10 * 1024 * 1024 + 1)
    r = _upload(client, as_, tid, data=big)
    assert (r.status_code, r.json()) == (413, {"error": "file exceeds 10 MB limit (10485761 bytes)"})
    assert db.scalar("SELECT COUNT(*) FROM ticket_attachments WHERE ticket_id = $1", tid) == 0


def test_upload_closed_ticket_and_quota(client, db, as_, tmp_path):
    closed = make_ticket(db, EMP, status="CLOSED")
    r = _upload(client, as_, closed)
    assert r.status_code == 422 and "closed" in r.json()["error"]
    # Count quota: 20 files seeded -> 422 before any file is written.
    tid = make_ticket(db, EMP)
    for _ in range(20):
        make_attachment_row(db, tid, AGENT, 10)
    before = {p.name for p in tmp_path.rglob("*")}
    r = _upload(client, as_, tid)
    assert (r.status_code, r.json()) == (422, {"error": "attachment limit reached: ticket already has 20 files"})
    assert {p.name for p in tmp_path.rglob("*")} == before  # no orphan file left behind
    # Byte quota: 100 MB seeded -> 413.
    tid2 = make_ticket(db, EMP)
    make_attachment_row(db, tid2, AGENT, 100 * 1024 * 1024)
    r = _upload(client, as_, tid2)
    assert (r.status_code, r.json()) == (413, {"error": "attachment quota exceeded: ticket already stores 100 MB"})


# ---- slice 580-682 delete_attachment + download_attachment ----


def test_closed_ticket_rejects_attachment_delete(client, db, as_):
    tid = make_ticket(db, EMP, status="CLOSED")
    aid = make_attachment_row(db, tid, ADMIN, 128)
    r = client.delete(f"{_att_url(tid)}/{aid}", headers=as_("admin"))
    assert r.status_code == 422 and "closed" in r.json()["error"]
    assert db.scalar("SELECT COUNT(*) FROM ticket_attachments WHERE id = $1", aid) == 1


def test_delete_attachment_success_permissions_and_404s(client, db, as_, tmp_path):
    tid = make_ticket(db, EMP, title="att del subject")
    att = _upload(client, as_, tid, who="emp").json()
    aid, key = att["id"], att["storage_key"]
    stored = tmp_path / key
    assert stored.exists()
    # Requester is the uploader here; a different participant (agent) is neither -> 403.
    r = client.delete(f"{_att_url(tid)}/{aid}", headers=as_("agent"))
    assert (r.status_code, r.json()) == (403, {"error": "only the uploader or an admin can delete an attachment"})
    assert stored.exists()
    # Admin can delete; file removed after commit; audit written.
    r = client.delete(f"{_att_url(tid)}/{aid}", headers=as_("admin"))
    assert (r.status_code, r.content) == (204, b"")
    assert not stored.exists()
    assert db.scalar("SELECT COUNT(*) FROM ticket_attachments WHERE id = $1", uuid.UUID(aid)) == 0
    audit = db.fetch_one("SELECT diff FROM audit_logs WHERE action = 'TICKET_ATTACH_DELETE' AND target_id = $1", tid)
    assert audit["diff"] == {"subject": "att del subject", "file": "note.txt"}
    # Missing / wrong-ticket / bad ids / unauth / outsider.
    r = client.delete(f"{_att_url(tid)}/{uuid.uuid4()}", headers=as_("admin"))
    assert (r.status_code, r.json()) == (404, {"error": "attachment not found"})
    att2 = _upload(client, as_, tid, who="emp").json()
    tid2 = make_ticket(db, EMP)
    r = client.delete(f"{_att_url(tid2)}/{att2['id']}", headers=as_("admin"))
    assert (r.status_code, r.json()) == (404, {"error": "attachment not found"})
    assert client.delete(f"{_att_url(tid)}/nope", headers=as_("admin")).status_code == 422
    assert client.delete(f"{_att_url(tid)}/{att2['id']}").status_code == 401
    r = client.delete(f"{_att_url(tid)}/{att2['id']}", headers=as_("other"))
    assert (r.status_code, r.json()) == (404, {"error": "ticket not found"})


def _download_url(aid):
    return f"/api/v1/attachments/{aid}/download"


def test_download_attachment_success_and_headers(client, db, as_, tmp_path):
    tid = make_ticket(db, EMP)
    att = _upload(client, as_, tid, who="emp").json()
    r = client.get(_download_url(att["id"]), headers=as_("emp"))
    assert r.status_code == 200
    assert r.content == b"hello"
    assert r.headers["content-type"] == "text/plain"
    assert r.headers["content-disposition"] == 'attachment; filename="note.txt"'
    assert r.headers["content-length"] == "5"
    # Staff can download too.
    assert client.get(_download_url(att["id"]), headers=as_("agent")).status_code == 200
    # Outsider employee: ticket visibility 404.
    r = client.get(_download_url(att["id"]), headers=as_("other"))
    assert (r.status_code, r.json()) == (404, {"error": "ticket not found"})
    # Missing attachment, bad id, unauth.
    r = client.get(_download_url(uuid.uuid4()), headers=as_("admin"))
    assert (r.status_code, r.json()) == (404, {"error": "attachment not found"})
    assert client.get(_download_url("nope"), headers=as_("admin")).status_code == 422
    assert client.get(_download_url(att["id"])).status_code == 401


def test_download_resanitizes_stored_values(client, db, as_, tmp_path):
    tid = make_ticket(db, EMP)
    # Pre-hardening row: dangerous stored MIME is re-sanitized on download.
    key = f"{tid}/seed-html.bin"
    (tmp_path / f"{tid}").mkdir(parents=True, exist_ok=True)
    (tmp_path / key).write_bytes(b"<script>x</script>")
    aid = db.scalar(
        "INSERT INTO ticket_attachments (ticket_id, uploader_id, file_name, content_type, size_bytes, storage_key) "
        "VALUES ($1, $2, 'evil\"quote.html', 'text/html', 18, $3) RETURNING id", tid, AGENT, key)
    r = client.get(_download_url(aid), headers=as_("agent"))
    assert r.status_code == 200
    assert r.headers["content-type"] == "application/octet-stream"
    assert r.headers["content-disposition"] == 'attachment; filename="evil_quote.html"'
    # Non-visible-ASCII name -> bare 'attachment' disposition (HeaderValue parse fallback).
    key2 = f"{tid}/seed-pdf.bin"
    (tmp_path / key2).write_bytes(b"<script>x</script>")
    aid2 = db.scalar(
        "INSERT INTO ticket_attachments (ticket_id, uploader_id, file_name, content_type, size_bytes, storage_key) "
        "VALUES ($1, $2, 'प.pdf', 'application/pdf', 18, $3) RETURNING id", tid, AGENT, key2)
    r = client.get(_download_url(aid2), headers=as_("agent"))
    assert r.headers["content-disposition"] == "attachment"
    assert r.headers["content-type"] == "application/pdf"


def test_download_missing_file_on_disk_500(client, db, as_):
    tid = make_ticket(db, EMP)
    aid = db.scalar(
        "INSERT INTO ticket_attachments (ticket_id, uploader_id, file_name, content_type, size_bytes, storage_key) "
        "VALUES ($1, $2, 'gone.bin', 'application/octet-stream', 3, $3) RETURNING id",
        tid, AGENT, f"{tid}/does-not-exist.bin")
    r = client.get(_download_url(aid), headers=as_("agent"))
    assert (r.status_code, r.json()) == (500, {"error": "stored file missing on disk"})


# ---- slice 686-762 ticket_timeline ----


def _timeline_url(tid):
    return f"/api/v1/tickets/{tid}/comments".replace("/comments", "/timeline")


def test_timeline_limit_garbage_returns_422(client, db, as_):
    tid = make_ticket(db, EMP)
    r = client.get(_timeline_url(tid), headers=as_("agent"), params={"limit": "abc"})
    assert (r.status_code, r.json()) == (422, {"error": "invalid limit: abc (expected a positive integer)"})
    r = client.get(_timeline_url(tid), headers=as_("agent"), params={"limit": "10", "offset": "0"})
    assert r.status_code == 200 and "comments" in r.json()


def test_timeline_shape_comments_changes_attachments(client, db, as_):
    tid = make_ticket(db, EMP, title="timeline subject")
    _make_comment(db, tid, author=AGENT, body="first")
    att = _upload(client, as_, tid).json()
    db.execute(
        "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff) "
        "VALUES ($1, 'TICKET_CREATE', 'ticket', $2, '{\"a\": 1}')", AGENT, tid)
    db.execute(
        "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff) "
        "VALUES (NULL, 'TICKET_SYSTEM', 'ticket', $1, '{}')", tid)
    db.execute(
        "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff) "
        "VALUES ($1, 'USER_LOGIN', 'ticket', $2, '{}')", AGENT, tid)
    r = client.get(_timeline_url(tid), headers=as_("emp"))
    assert r.status_code == 200
    body = r.json()
    assert [c["body"] for c in body["comments"]] == ["first"]
    changes = body["changes"]
    assert all(c["kind"] == "change" for c in changes)
    actions = [c["action"] for c in changes]
    assert "TICKET_COMMENT" not in actions  # direct-inserted seed comment writes no audit
    assert "TICKET_CREATE" in actions and "TICKET_ATTACH" in actions
    assert "USER_LOGIN" not in actions  # only TICKET_* / SLA_ESCALATE
    actors = {c["action"]: c["actor"] for c in changes}
    assert actors["TICKET_CREATE"] == "Gus Agent"
    assert actors["TICKET_SYSTEM"] == "System"
    assert [a["id"] for a in body["attachments"]] == [att["id"]]
    # Unauth + bad id + missing ticket (staff) + outsider.
    assert client.get(_timeline_url(tid)).status_code == 401
    assert client.get("/api/v1/tickets/nope/timeline", headers=as_("admin")).status_code == 422
    r = client.get(_timeline_url(uuid.uuid4()), headers=as_("admin"))
    assert (r.status_code, r.json()) == (404, {"error": "ticket not found"})
    r = client.get(_timeline_url(tid), headers=as_("other"))
    assert (r.status_code, r.json()) == (404, {"error": "ticket not found"})


def test_r4_timeline_returns_newest_window_ascending(client, db, as_):
    tid = make_ticket(db, EMP)
    ids = []
    for i in range(105):
        cid = db.scalar(
            "INSERT INTO ticket_comments (ticket_id, author_id, body, created_at) "
            "VALUES ($1, $2, $3, NOW() + $4::int * INTERVAL '1 minute') RETURNING id",
            tid, AGENT, f"c{i}", i)
        ids.append(cid)
    r = client.get(_timeline_url(tid), headers=as_("agent"), params={"limit": "10"})
    comments = r.json()["comments"]
    assert len(comments) == 10
    got = [c["id"] for c in comments]
    expected = [str(i) for i in ids[95:]]
    assert got == expected, "newest 10 (95..104) in ascending order, oldest excluded"
    ats = [c["created_at"] for c in comments]
    assert ats == sorted(ats)


def test_r4_mentioned_user_can_read_timeline_outsider_404(client, db, as_):
    tid = make_ticket(db, EMP)
    db.execute(
        "INSERT INTO ticket_comments (ticket_id, author_id, body, mentions) VALUES ($1, $2, 'hi there', $3)",
        tid, AGENT, jsonb([str(OTHER)]))
    r = client.get(_timeline_url(tid), headers=as_("other"))
    assert r.status_code == 200, "mentioned non-participant can read timeline"
    # The seeded 'other' user is now a participant only via the mention; a fresh
    # outsider with no relation still 404s.
    outsider = make_user(db)
    from itms.security import hash_token

    db.execute(
        "INSERT INTO sessions (user_id, token_hash, expires_at) "
        "VALUES ($1, $2, NOW() + INTERVAL '1 hour')",
        outsider, hash_token("f" * 64))
    r = client.get(_timeline_url(tid), headers={"authorization": f"Bearer {'f' * 64}"})
    assert (r.status_code, r.json()) == (404, {"error": "ticket not found"})
