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
    is_ticket_participant,
    normalize_thread_key,
    resolve_or_create_sender,
    truncate_with_marker,
    try_insert_ingest,
    validate_intake_lengths,
)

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


def _create_user(db, email: str, active: bool) -> uuid.UUID:
    return db.scalar(
        "INSERT INTO users (name, email, role, department, password_hash, active) "
        "VALUES ('Intake Tester', $1, 'EMPLOYEE', 'IT', 'test-hash', $2) RETURNING id",
        email, active)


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


def _make_ticket(db, requester, number=None, **cols):
    number = number or f"INC-9{uuid.uuid4().int % 10**9:09d}"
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
