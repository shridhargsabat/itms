"""Ported Rust tests from backend/src/routes/intake.rs for routes/intake.py.

Pure tests keep the Rust names. DB handler tests call the HTTP API (seeded
tokens/settings from conftest: intake_token="parity-intake",
allowlist="@parity.example") or the plain ``intake_email_core`` the route
delegates to (for the concurrency tests, mirroring the Rust handler calls).
The token/allowlist predicate tests live in test_intake_gate.py (F16).
"""
import uuid

import pytest

from itms.db import jsonb
from itms.errors import AppError
from itms.limits import Attempts
from itms.routes.intake import (
    EmailIntakeInput,
    clean_subject,
    create_intake_ticket,
    duplicate_response,
    extract_ticket_number,
    intake_email_core,
    is_ticket_participant,
    normalize_thread_key,
    resolve_or_create_sender,
    truncate_with_marker,
    try_insert_ingest,
    validate_intake_lengths,
)
from itms.settings import Settings

URL = "/api/v1/intake/email"
TOKEN_HEADERS = {"x-intake-token": "parity-intake"}


def _input(subject="ok", from_email="a@b.c", **over):
    kw = {"message_id": "m1", "thread_key": None, "from_email": from_email,
          "from_name": None, "subject": subject, "body": "b"}
    kw.update(over)
    return EmailIntakeInput(**kw)


# ---- slice 190-319: subject/ref helpers + length prechecks ----


def test_ref_scan_is_case_insensitive_and_req_aware():
    assert extract_ticket_number("Re: [INC-0042] printer down") == "INC-0042"
    assert extract_ticket_number("re: [inc-123] slow pc") == "INC-123"
    assert extract_ticket_number("Re: [REQ-2026-0007] laptop") == "REQ-2026-0007"
    assert extract_ticket_number("req-1 quick q") == "REQ-1"
    assert extract_ticket_number("no reference here") is None
    assert extract_ticket_number("INC- without digits") is None
    # trailing dash is not part of the reference
    assert extract_ticket_number("[INC-42-] x") == "INC-42"


def test_clean_subject_strips_lowercase_tags():
    assert clean_subject("[inc-0042] printer down") == "printer down"
    assert clean_subject("Re: [REQ-2026-1] hi") == "hi"
    assert clean_subject("plain subject") == "plain subject"


def test_be12_extract_requires_non_alnum_boundary():
    # R2-BE-12 (#159): PRINC-123 must not match as INC-123.
    assert extract_ticket_number("PRINC-123") is None
    assert extract_ticket_number("MYREQ-1") is None
    assert extract_ticket_number("XINC-5") is None
    assert extract_ticket_number("abcINC-7") is None
    assert extract_ticket_number("1INC-9") is None
    # Valid boundaries still match: start, space, bracket, paren, colon.
    assert extract_ticket_number("INC-123") == "INC-123"
    assert extract_ticket_number("see INC-42 please") == "INC-42"
    assert extract_ticket_number("[INC-1] hi") == "INC-1"
    assert extract_ticket_number("(REQ-7)") == "REQ-7"
    assert extract_ticket_number("Re:INC-5") == "INC-5"
    # First *valid* reference wins when an embedded one precedes it.
    assert extract_ticket_number("PRINC-123 and INC-456") == "INC-456"


def test_be12_clean_strips_short_tags_on_digit_run():
    # R2-BE-12 (#159): short tags strip; non-digit tags stay.
    assert clean_subject("[INC-1] hi") == "hi"
    assert clean_subject("[REQ-1] hi") == "hi"
    assert clean_subject("[inc-42] x") == "x"
    assert clean_subject("Re: [INC-7] help") == "help"
    assert clean_subject("[INC-] z") == "[INC-] z"
    assert clean_subject("[INC-ABC] z") == "[INC-ABC] z"
    assert clean_subject("[URGENT] hi") == "[URGENT] hi"
    assert clean_subject("[REQ-2026-0001] laptop") == "laptop"


def test_truncate_marks_and_fits():
    assert truncate_with_marker("short", 4000) == "short"
    exact = "x" * 4000
    assert len(truncate_with_marker(exact, 4000)) == 4000
    long = "y" * 5000
    out = truncate_with_marker(long, 4000)
    assert len(out) == 4000
    assert out.endswith("… [message truncated]")


def test_length_prechecks_reject_overlong_fields():
    validate_intake_lengths(_input())
    err = _err_of(_input("s" * 256))
    assert err.status == 422 and err.message == "subject exceeds 255 characters"
    err = _err_of(_input(from_email=f"{'a' * 300}@b.c"))
    assert err.status == 422 and err.message == "from_email exceeds 255 characters"
    err = _err_of(_input(message_id="m" * 321))
    assert err.status == 422 and err.message == "message_id exceeds 320 characters"
    err = _err_of(_input(from_name="n" * 121))
    assert err.status == 422 and err.message == "from_name exceeds 120 characters"
    err = _err_of(_input(thread_key="k" * 321))
    assert err.status == 422 and err.message == "thread_key exceeds 320 characters"


def _err_of(body) -> AppError:
    with pytest.raises(AppError) as excinfo:
        validate_intake_lengths(body)
    return excinfo.value


def test_thread_key_normalizes_blank_to_none():
    # R2-BE-10 (#143): trim + empty-as-None for lookup and insert.
    assert normalize_thread_key(None) is None
    assert normalize_thread_key("") is None
    assert normalize_thread_key("   ") is None
    assert normalize_thread_key("\t\n ") is None
    assert normalize_thread_key("  k  ") == "k"
    assert normalize_thread_key("a b") == "a b"


# ---- throttle (Rust wave1a_tests::token_throttle_*) ----


def test_token_throttle_caps_at_max_then_window_expires():
    attempts = Attempts()
    now = 1000.0
    window = 60
    for _ in range(60):
        assert attempts.hit("intake:127.0.0.1", 60, window, now=now)
    assert not attempts.hit("intake:127.0.0.1", 60, window, now=now), (
        "hit TOKEN_THROTTLE_MAX in-window must be denied")
    # A different bucket (other IP / endpoint prefix) is independent.
    assert attempts.hit("sla-escalate:127.0.0.1", 60, window, now=now)
    assert attempts.hit("intake:10.0.0.9", 60, window, now=now)
    # After the window slides past, the original bucket accepts again.
    assert attempts.hit("intake:127.0.0.1", 60, window, now=now + window + 1)


# ---- slice 321-445: sender resolution + ingest claim (DB) ----


def _unique_email(tag: str) -> str:
    return f"{tag}-{uuid.uuid4().hex}@parity.example"


def _create_user(db, email: str, active: bool, role: str = "EMPLOYEE") -> uuid.UUID:
    return db.scalar(
        "INSERT INTO users (name, email, role, department, password_hash, active) "
        "VALUES ('Intake Tester', $1, $2, 'IT', 'test-hash', $3) RETURNING id",
        email, role, active)


class _Rollback(Exception):
    pass


def test_ingest_claim_is_idempotent_under_conflict(db):
    # Deterministic ON CONFLICT unit coverage (no threads): the second
    # claim of the same Message-ID reports false instead of erroring.
    email = _unique_email("claim")
    body = _input(from_email=email, message_id=f"claim-{uuid.uuid4().hex}",
                  subject="s", body="b")
    with pytest.raises(_Rollback), db.begin() as tx:
        assert try_insert_ingest(tx, body, None, email, "TICKET")
        assert not try_insert_ingest(tx, body, None, email, "TICKET")
        raise _Rollback  # mirror Rust tx.rollback()


def test_resolve_or_create_sender_autocreates_and_rejects_inactive(db):
    email = _unique_email("resolve")
    with db.begin() as tx:
        uid = resolve_or_create_sender(tx, email, "  Resol Ver  ")
        assert resolve_or_create_sender(tx, email, None) == uid
    row = db.fetch_one("SELECT name, role, department, active FROM users WHERE id = $1", uid)
    assert row == {"name": "Resol Ver", "role": "EMPLOYEE", "department": "IT", "active": True}
    assert db.scalar(
        "SELECT COUNT(*) FROM audit_logs WHERE action = 'USER_CREATE' AND actor_id IS NULL "
        "AND target_id = $1 AND diff->>'source' = 'email_intake'", uid) == 1
    # name falls back to the local part when from_name is blank
    email2 = _unique_email("resolve2")
    with db.begin() as tx:
        uid2 = resolve_or_create_sender(tx, email2, "   ")
    assert db.scalar("SELECT name FROM users WHERE id = $1", uid2) == email2.split("@")[0]
    # inactive existing sender -> 403, never reused/reactivated
    inactive = _create_user(db, _unique_email("resolveinactive"), False)
    with pytest.raises(AppError) as excinfo, db.begin() as tx:
        resolve_or_create_sender(tx, db.scalar("SELECT email FROM users WHERE id = $1", inactive), None)
    assert excinfo.value.status == 403 and "inactive" in excinfo.value.message


def test_duplicate_response_shape(db):
    email = _unique_email("dupresp")
    mid = f"dupresp-{uuid.uuid4().hex}"
    body = _input(from_email=email, message_id=mid, subject="s", body="b")
    with db.begin() as tx:
        assert try_insert_ingest(tx, body, None, email, "TICKET")
    assert duplicate_response(db, mid) == {"duplicate": True, "kind": "TICKET"}
    assert duplicate_response(db, f"missing-{uuid.uuid4().hex}") == {"duplicate": True}


# ---- slice 447-545: shared new-ticket insert + participant scope (DB) ----


def _fresh_ticket_number(db) -> str:
    # Suffixes stay below 9001: test_ticket_rules asserts next == INC-9004
    # after inserting INC-9001/INC-9003 on this shared session DB, so a
    # committed ticket with a larger suffix (or 9001/9003 itself) breaks it.
    n = 7000
    while True:
        cand = f"INC-{n}"
        if not db.scalar("SELECT EXISTS(SELECT 1 FROM tickets WHERE ticket_number = $1)", cand):
            return cand
        n += 1


def _make_ticket(db, requester, number=None, **cols):
    number = number or _fresh_ticket_number(db)
    cols.setdefault("title", "t")
    cols.setdefault("description", "d")
    sql_cols = ["ticket_number", *cols.keys(), "requester_id"]
    sql_vals = [number, *cols.values(), requester]
    placeholders = ", ".join(f"${i + 1}" for i in range(len(sql_cols)))
    tid = db.scalar(
        f"INSERT INTO tickets ({', '.join(sql_cols)}) VALUES ({placeholders}) RETURNING id",
        *sql_vals)
    return tid, number


def test_create_intake_ticket_allocates_claims_and_audits(db):
    email = _unique_email("createticket")
    requester = _create_user(db, email, True)
    mid = f"create-{uuid.uuid4().hex}"
    body = _input(from_email=email, message_id=mid, subject="printer down", body="help")
    with db.begin() as tx:
        claimed = create_intake_ticket(tx, requester, "printer down", "help", body, email, None)
    assert claimed is not None
    tid, number = claimed
    assert number.startswith("INC-") and len(number) >= 8
    row = db.fetch_one(
        "SELECT ticket_type, priority, status, source, sla_due_at FROM tickets WHERE id = $1", tid)
    assert row["ticket_type"] == "INCIDENT" and row["priority"] == "MEDIUM"
    assert row["status"] == "OPEN" and row["source"] == "EMAIL" and row["sla_due_at"] is not None
    ingest = db.fetch_one(
        "SELECT kind, ticket_id, body FROM email_ingest WHERE message_id = $1", mid)
    assert ingest == {"kind": "TICKET", "ticket_id": tid, "body": "help"}
    diff = db.scalar(
        "SELECT diff FROM audit_logs WHERE action = 'TICKET_EMAIL_INTAKE' AND target_id = $1", tid)
    assert diff == {"message_id": mid, "from": email, "number": number}
    # quarantined variant carries the quarantine diff keys
    mid2 = f"createq-{uuid.uuid4().hex}"
    body2 = _input(from_email=email, message_id=mid2, subject="s", body="b")
    with db.begin() as tx:
        claimed2 = create_intake_ticket(tx, requester, "q title", "b", body2, email, "INC-0042")
    diff2 = db.scalar(
        "SELECT diff FROM audit_logs WHERE action = 'TICKET_EMAIL_INTAKE' AND target_id = $1",
        claimed2[0])
    assert diff2["quarantined_from"] == "INC-0042"
    assert diff2["quarantine_reason"] == "sender is not a participant of the cited ticket/request"


def test_create_intake_ticket_lost_claim_returns_none(db):
    email = _unique_email("createlost")
    requester = _create_user(db, email, True)
    mid = f"lost-{uuid.uuid4().hex}"
    body = _input(from_email=email, message_id=mid, subject="s", body="b")
    with pytest.raises(_Rollback), db.begin() as tx:
        assert try_insert_ingest(tx, body, None, email, "TICKET")  # concurrent winner
        assert create_intake_ticket(tx, requester, "t", "b", body, email, None) is None
        raise _Rollback


def test_is_ticket_participant_scope(db):
    requester = _create_user(db, _unique_email("partreq"), True)
    assignee = _create_user(db, _unique_email("partasg"), True)
    commenter = _create_user(db, _unique_email("partcom"), True)
    mentioned = _create_user(db, _unique_email("partmen"), True)
    outsider = _create_user(db, _unique_email("partout"), True)
    tid, _ = _make_ticket(db, requester, assignee_id=assignee)
    db.execute(
        "INSERT INTO ticket_comments (ticket_id, author_id, body, mentions) VALUES ($1, $2, $3, $4)",
        tid, commenter, "seed", jsonb([str(mentioned)]))
    with db.begin() as tx:
        assert is_ticket_participant(tx, tid, requester)
        assert is_ticket_participant(tx, tid, assignee)
        assert is_ticket_participant(tx, tid, commenter)
        assert is_ticket_participant(tx, tid, mentioned)
        assert not is_ticket_participant(tx, tid, outsider)


# ---- slices 547-802 (+804-834): handler gates/branches (DB, via HTTP) ----

CORE_SETTINGS = Settings(database_url="unused", intake_token="parity-intake",
                         intake_sender_allowlist="@parity.example")


def _payload(from_email, subject, body="b", **over):
    payload = {"message_id": f"m-{uuid.uuid4().hex}", "from_email": from_email,
               "from_name": "Intake Tester", "subject": subject, "body": body}
    payload.update(over)
    return payload


def _post(client, payload, headers=None):
    return client.post(URL, json=payload, headers=TOKEN_HEADERS if headers is None else headers)


def _count(db, sql, *args):
    return db.scalar(sql, *args)


def _long_body(marker: str) -> str:
    # Long body (over 600 chars) with a unique marker — proves retention
    # beyond the 500-char audit excerpt and the 120-char notify snippet.
    pad = "Lorem ipsum dolor sit amet, consectetur adipiscing elit. " * 14
    return f"{marker}\n{pad}"


def _make_request(db, requester, number=None, **cols):
    if number is None:
        # Small suffixes only: the requests allocator takes MAX(suffix)+1 over
        # REQ-<year>-* on this shared DB, so a huge random suffix here breaks
        # test_requests' request_number format assertion downstream.
        number = f"REQ-2026-{uuid.uuid4().int % 900 + 100:06d}"
        while db.scalar("SELECT EXISTS(SELECT 1 FROM service_requests WHERE request_number = $1)",
                        number):
            number = f"REQ-2026-{uuid.uuid4().int % 900 + 100:06d}"
    catalog = db.scalar("SELECT id FROM request_catalog_items WHERE code = 'PASSWORD_RESET'")
    cols.setdefault("subject", "s")
    sql_cols = ["request_number", "catalog_item_id", *cols.keys(), "requester_id"]
    sql_vals = [number, catalog, *cols.values(), requester]
    placeholders = ", ".join(f"${i + 1}" for i in range(len(sql_cols)))
    rid = db.scalar(
        f"INSERT INTO service_requests ({', '.join(sql_cols)}) VALUES ({placeholders}) RETURNING id",
        *sql_vals)
    return rid, number


def test_intake_handler_throttles_full_bucket_with_429(db):
    # GL-TKT-BE-06 handler wiring: a full per-IP bucket 429s before the
    # token gate or any DB work.
    attempts = Attempts()
    for _ in range(60):
        assert attempts.hit("intake:127.0.0.1", 60, 60)
    body = _input(from_email="alice@parity.example", subject="hi", body="b")
    with pytest.raises(AppError) as excinfo:
        intake_email_core(db, attempts, CORE_SETTINGS, {"x-intake-token": "irrelevant"},
                          "127.0.0.1", body)
    assert excinfo.value.status == 429
    assert excinfo.value.message == "too many requests — try again shortly"


def test_intake_gates_missing_and_wrong_token(client):
    payload = _payload("alice@parity.example", "hi")
    r = _post(client, payload, headers={})
    assert r.status_code == 401 and r.json() == {"error": "invalid intake token"}
    r = _post(client, payload, headers={"x-intake-token": "wrong"})
    assert r.status_code == 401 and r.json() == {"error": "invalid intake token"}


def test_intake_non_allowlisted_sender_403(client):
    r = _post(client, _payload("eve@other.example", "hi"))
    assert r.status_code == 403 and r.json() == {"error": "sender not allowed"}


def test_intake_validation_runs_before_token_gate(client):
    # Rust order: from_email/message_id/length checks precede the token gate.
    r = _post(client, _payload("not-an-email", "hi"), headers={})
    assert r.status_code == 422 and r.json() == {"error": "from_email is required"}
    r = _post(client, _payload("alice@parity.example", "s" * 256), headers={})
    assert r.status_code == 422 and r.json() == {"error": "subject exceeds 255 characters"}


def test_intake_malformed_body_rejected(client):
    r = client.post(URL, content="{", headers={**TOKEN_HEADERS, "content-type": "application/json"})
    assert r.status_code == 400  # axum Json rejection: unparseable JSON
    r = client.post(URL, json={"message_id": "x"}, headers=TOKEN_HEADERS)
    assert r.status_code == 422  # missing fields: serde deserialize rejection


def test_inactive_sender_new_ticket_rejected(client, db):
    email = _unique_email("inactive-new")
    sender = _create_user(db, email, False)
    r = _post(client, _payload(email, "printer down", "please help with my printer"))
    assert r.status_code == 403 and "inactive" in r.json()["error"]
    # Nothing created: no ticket, no ingest row, no audit row — and the
    # sender stays inactive (no auto-reactivation).
    assert _count(db, "SELECT COUNT(*) FROM tickets WHERE requester_id = $1", sender) == 0
    assert _count(db, "SELECT COUNT(*) FROM email_ingest WHERE from_email = $1", email) == 0
    assert _count(db, "SELECT COUNT(*) FROM audit_logs WHERE actor_id = $1", sender) == 0
    assert db.scalar("SELECT active FROM users WHERE id = $1", sender) is False


def test_inactive_sender_ticket_reply_rejected(client, db):
    email = _unique_email("inactive-reply")
    sender = _create_user(db, email, False)
    tid, number = _make_ticket(db, sender)
    r = _post(client, _payload(email, f"[{number}] still broken", "any update?"))
    assert r.status_code == 403 and "inactive" in r.json()["error"]
    assert _count(db, "SELECT COUNT(*) FROM ticket_comments WHERE author_id = $1", sender) == 0
    assert _count(db, "SELECT COUNT(*) FROM email_ingest WHERE ticket_id = $1", tid) == 0


def test_inactive_sender_request_reply_rejected(client, db):
    email = _unique_email("inactive-req")
    sender = _create_user(db, email, False)
    _rid, number = _make_request(db, sender)
    r = _post(client, _payload(email, f"[{number}] ping", "any update?"))
    assert r.status_code == 403 and "inactive" in r.json()["error"]
    assert _count(db, "SELECT COUNT(*) FROM email_ingest WHERE from_email = $1", email) == 0


def test_request_reply_persists_full_body(client, db):
    email = _unique_email("req-body")
    sender = _create_user(db, email, True)
    rid, number = _make_request(db, sender)
    marker = f"REQBODY-{uuid.uuid4().hex}"
    full = _long_body(marker)
    assert len(full) > 600
    payload = _payload(email, f"[{number}] details", full)
    r = _post(client, payload)
    assert r.status_code == 200 and r.json()["kind"] == "request_reply"
    assert r.json()["request_id"] == str(rid) and r.json()["request_number"] == number
    assert db.scalar("SELECT body FROM email_ingest WHERE message_id = $1",
                     payload["message_id"]) == full
    # Excerpt behavior unchanged: audit keeps the 500-char prefix.
    excerpt = db.scalar(
        "SELECT diff->>'excerpt' FROM audit_logs WHERE action = 'REQUEST_EMAIL_REPLY' "
        "AND diff->>'message_id' = $1", payload["message_id"])
    assert excerpt == full.strip()[:500]


def test_ticket_reply_persists_full_body(client, db):
    email = _unique_email("tkt-body")
    sender = _create_user(db, email, True)
    _tid, number = _make_ticket(db, sender)
    marker = f"TKTBODY-{uuid.uuid4().hex}"
    full = _long_body(marker)
    assert len(full) > 600
    payload = _payload(email, f"[{number}] update", full)
    r = _post(client, payload)
    assert r.status_code == 200 and r.json()["kind"] == "reply"
    assert db.scalar("SELECT body FROM email_ingest WHERE message_id = $1",
                     payload["message_id"]) == full


def test_new_ticket_persists_full_body(client, db):
    # Unknown allowlisted sender: auto-created (active) + ticket + body.
    email = _unique_email("new-body")
    marker = f"NEWBODY-{uuid.uuid4().hex}"
    full = _long_body(marker)
    assert len(full) > 600
    payload = _payload(email, "brand new issue", full)
    r = _post(client, payload)
    assert r.status_code == 200 and r.json()["kind"] == "ticket"
    assert db.scalar("SELECT body FROM email_ingest WHERE message_id = $1",
                     payload["message_id"]) == full
    assert db.scalar("SELECT active FROM users WHERE LOWER(email) = $1", email.lower()) is True


def test_sequential_double_delivery_returns_duplicate(client, db):
    email = _unique_email("dup-seq")
    payload = _payload(email, "double delivery", "help please")
    r1 = _post(client, payload)
    assert r1.status_code == 200 and r1.json()["kind"] == "ticket"
    r2 = _post(client, payload)
    assert r2.status_code == 200 and r2.json() == {"duplicate": True, "kind": "TICKET"}
    assert _count(db, "SELECT COUNT(*) FROM email_ingest WHERE message_id = $1",
                  payload["message_id"]) == 1


def test_concurrent_duplicate_deliveries_single_winner_no_500(db):
    import threading

    # Brand-new sender + brand-new message: both deliveries race through
    # the pre-check, user creation, and the Message-ID claim together.
    email = _unique_email("dup-race")
    mid = f"race-{uuid.uuid4().hex}"
    attempts = Attempts()
    results, errors = {}, {}

    def deliver(tag):
        try:
            results[tag] = intake_email_core(
                db, attempts, CORE_SETTINGS, dict(TOKEN_HEADERS), "127.0.0.1",
                _input(from_email=email, message_id=mid, subject="race me", body="race body"))
        except Exception as e:  # noqa: BLE001 - collected and asserted below
            errors[tag] = e

    threads = [threading.Thread(target=deliver, args=(i,)) for i in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(30)
    assert not errors, f"a delivery errored: {errors}"
    assert len(results) == 2
    dups = [o for o in results.values() if o.get("duplicate") is True]
    assert len(dups) == 1
    assert "kind" in dups[0]
    assert next(o for o in results.values() if not o.get("duplicate"))["kind"] == "ticket"
    assert _count(db, "SELECT COUNT(*) FROM email_ingest WHERE message_id = $1", mid) == 1
    assert _count(db, "SELECT COUNT(*) FROM users WHERE LOWER(email) = $1", email.lower()) == 1


def test_empty_message_id_rejected(client, db):
    for mid in ("", "   ", "\t\n "):
        r = _post(client, _payload(_unique_email("emptymid"), "s", "b", message_id=mid))
        assert r.status_code == 422 and "message_id" in r.json()["error"], mid
    assert _count(db, "SELECT COUNT(*) FROM email_ingest WHERE message_id = ''") == 0


def test_blank_thread_key_stored_as_null(client, db):
    payload = _payload(_unique_email("emptytk"), "thread test", "b", thread_key="   ")
    r = _post(client, payload)
    assert r.status_code == 200 and r.json()["kind"] == "ticket"
    assert db.scalar("SELECT thread_key FROM email_ingest WHERE message_id = $1",
                     payload["message_id"]) is None
    # Padded keys are trimmed on insert.
    payload2 = _payload(_unique_email("trimtk"), "thread test 2", "b",
                        thread_key="  tk-trim-target  ")
    r2 = _post(client, payload2)
    assert r2.status_code == 200 and r2.json()["kind"] == "ticket"
    assert db.scalar("SELECT thread_key FROM email_ingest WHERE message_id = $1",
                     payload2["message_id"]) == "tk-trim-target"


def test_blank_thread_key_does_not_link_threads(client, db):
    # Two deliveries with blank thread_keys must NOT thread together:
    # blank normalizes to None on lookup, so the second is a new ticket.
    email = _unique_email("nolink")
    r1 = _post(client, _payload(email, "original subject", "b", thread_key="   "))
    r2 = _post(client, _payload(email, "unrelated subject", "b2", thread_key=""))
    assert r1.json()["kind"] == "ticket" and r2.json()["kind"] == "ticket"
    assert r1.json()["ticket_id"] != r2.json()["ticket_id"]


def test_r4_concurrent_close_quarantines_reply(db):
    import threading

    email = _unique_email("r4close")
    sender = _create_user(db, email, True)
    tid, number = _make_ticket(db, sender, status="OPEN")
    # Hold the ticket row lock and close (uncommitted) — intake must block
    # on FOR UPDATE, then see CLOSED and quarantine after we commit.
    cm = db.begin()
    tx = cm.__enter__()
    tx.scalar("SELECT status FROM tickets WHERE id = $1 FOR UPDATE", tid)
    tx.execute("UPDATE tickets SET status = 'CLOSED' WHERE id = $1", tid)
    outcome = {}

    def deliver():
        try:
            outcome["value"] = intake_email_core(
                db, Attempts(), CORE_SETTINGS, dict(TOKEN_HEADERS), "127.0.0.1",
                _input(from_email=email, subject=f"[{number}] late reply",
                       body="reply during close race"))
        except Exception as e:  # noqa: BLE001 - collected and asserted below
            outcome["error"] = e

    thread = threading.Thread(target=deliver)
    thread.start()
    thread.join(0.5)
    assert thread.is_alive(), "intake must block on the ticket row lock"
    cm.__exit__(None, None, None)  # commit the close
    thread.join(30)
    assert not thread.is_alive()
    assert "error" not in outcome, outcome.get("error")
    out = outcome["value"]
    assert out["kind"] == "ticket" and "quarantined_from" in out
    assert _count(db, "SELECT COUNT(*) FROM ticket_comments WHERE ticket_id = $1", tid) == 0


def test_mentioned_user_email_reply_appends_outsider_quarantines(client, db):
    requester_email = _unique_email("gl336-requester")
    requester = _create_user(db, requester_email, True)
    mentioned_email = _unique_email("gl336-mentioned")
    mentioned = _create_user(db, mentioned_email, True)
    outsider_email = _unique_email("gl336-outsider")
    outsider = _create_user(db, outsider_email, True)
    tid, number = _make_ticket(db, requester, title="gl336 ticket", status="OPEN")
    # Seed comment mentions `mentioned` only — they are neither requester,
    # assignee, nor a prior commenter (portal parity R4-BE-01).
    db.execute(
        "INSERT INTO ticket_comments (ticket_id, author_id, body, mentions) VALUES ($1, $2, $3, $4)",
        tid, requester, "you were mentioned here", jsonb([str(mentioned)]))
    r = _post(client, _payload(mentioned_email, f"Re: [{number}] mentioned reply",
                               "mentioned reply body"))
    assert r.status_code == 200 and r.json()["kind"] == "reply", r.text
    assert r.json()["ticket_id"] == str(tid)
    assert _count(db, "SELECT COUNT(*) FROM ticket_comments WHERE author_id = $1", mentioned) == 1
    # A non-participant citing the same ticket still quarantines.
    r2 = _post(client, _payload(outsider_email, f"Re: [{number}] outsider reply",
                                "outsider reply body"))
    assert r2.status_code == 200 and r2.json()["kind"] == "ticket", r2.text
    assert "quarantined_from" in r2.json()
    assert r2.json()["ticket_id"] != str(tid)
    assert _count(db, "SELECT COUNT(*) FROM ticket_comments WHERE ticket_id = $1", tid) == 2
    assert _count(db, "SELECT COUNT(*) FROM ticket_comments WHERE ticket_id = $1 AND author_id = $2",
                  tid, outsider) == 0


def _seed_thread_ticket(db, tk: str):
    email = _unique_email("r4lg02")
    sender = _create_user(db, email, True)
    tid, _number = _make_ticket(db, sender, title="r4 lg02 seed", status="OPEN")
    db.execute(
        "INSERT INTO email_ingest (message_id, thread_key, ticket_id, from_email, from_name, subject, kind, body) "
        "VALUES ($1, $2, $3, $4, 'R4 LG02', 'seed subject', 'TICKET', 'seed body')",
        f"r4lg02-seed-{uuid.uuid4().hex}", tk, tid, email)
    return tid, email


def test_missing_citation_does_not_fall_back_to_thread_ticket(client, db):
    tk = f"r4lg02-k-{uuid.uuid4().hex}"
    tid, email = _seed_thread_ticket(db, tk)
    assert _count(db, "SELECT COUNT(*) FROM ticket_comments WHERE ticket_id = $1", tid) == 0
    # Explicit citation of a non-existent number + the thread key of a
    # DIFFERENT ticket: must take the no-target (new ticket) path.
    missing = _fresh_ticket_number(db)
    r = _post(client, _payload(email, f"Re: [{missing}] where is my ticket",
                               "r4 lg02 reply body", thread_key=tk))
    assert r.status_code == 200 and r.json()["kind"] == "ticket", r.text
    assert r.json()["ticket_id"] != str(tid)
    assert _count(db, "SELECT COUNT(*) FROM ticket_comments WHERE ticket_id = $1", tid) == 0


def test_no_citation_thread_key_still_routes_to_thread_ticket(client, db):
    tk = f"r4lg02-k2-{uuid.uuid4().hex}"
    tid, email = _seed_thread_ticket(db, tk)
    r = _post(client, _payload(email, "Re: seed subject", "r4 lg02 reply body", thread_key=tk))
    assert r.status_code == 200 and r.json()["kind"] == "reply", r.text
    assert r.json()["ticket_id"] == str(tid)
    assert _count(db, "SELECT COUNT(*) FROM ticket_comments WHERE ticket_id = $1", tid) == 1


def test_email_reply_skips_inactive_assignee_and_prior_commenter(client, db):
    # R4-BE-05 delta: the email-reply fan-out must skip inactive
    # participants just like the portal comments path.
    requester_email = _unique_email("r4be05-requester")
    requester = _create_user(db, requester_email, True)
    active_commenter = _create_user(db, _unique_email("r4be05-active"), True)
    inactive_assignee = _create_user(db, _unique_email("r4be05-assignee"), True, role="AGENT")
    inactive_commenter = _create_user(db, _unique_email("r4be05-inactive"), True)
    tid, number = _make_ticket(db, requester, title="r4 be05 intake", assignee_id=inactive_assignee)
    # Both soon-to-be-inactive users become participants while active.
    for author, seed in [(inactive_commenter, "seed from soon-inactive"),
                         (active_commenter, "seed from active")]:
        db.execute("INSERT INTO ticket_comments (ticket_id, author_id, body) VALUES ($1, $2, $3)",
                   tid, author, seed)
    for uid in (inactive_assignee, inactive_commenter):
        db.execute("UPDATE users SET active = FALSE WHERE id = $1", uid)
    assert _count(db, "SELECT COUNT(*) FROM ticket_comments WHERE ticket_id = $1", tid) == 2
    # The (still active) requester replies by email citing the ticket.
    r = _post(client, _payload(requester_email, f"Re: [{number}] any update?",
                               "r4 be05 reply body", thread_key=f"r4be05-k-{uuid.uuid4().hex}"))
    assert r.status_code == 200 and r.json()["kind"] == "reply", r.text
    assert r.json()["ticket_id"] == str(tid)
    assert _count(db, "SELECT COUNT(*) FROM ticket_comments WHERE ticket_id = $1", tid) == 3

    def notif_count(uid):
        return _count(db, "SELECT COUNT(*) FROM notifications WHERE user_id = $1 AND ref_id = $2",
                      uid, tid)

    def pending_count(uid):
        return _count(db, "SELECT COUNT(*) FROM pending_emails WHERE ref_id = $1 "
                           "AND to_email IN (SELECT email FROM users WHERE id = $2)", tid, uid)

    # Inactive assignee + inactive prior commenter: no in-app row, no email.
    for uid in (inactive_assignee, inactive_commenter):
        assert notif_count(uid) == 0
        assert pending_count(uid) == 0
    # Active participant recipient still gets exactly one of each.
    assert notif_count(active_commenter) == 1
    assert pending_count(active_commenter) == 1
    # Sender exclusion unchanged.
    assert notif_count(requester) == 0
