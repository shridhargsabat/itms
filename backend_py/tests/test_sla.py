"""Ported from backend/src/routes/sla.rs tests + handler coverage.

Helpers (sla_hours/format_overdue/sla_window_anchor/sla_due_for/set_sla_due)
live in itms/shared/sla_rules.py (F13) — imported, not re-ported here.
"""

import time
import uuid
from datetime import UTC, datetime, timedelta

import pytest

from itms.shared.sla_rules import (
    format_overdue,
    set_sla_due,
    sla_due_for,
    sla_hours,
    sla_window_anchor,
)

POLICY_URL = "/api/v1/sla/policy"
ESCALATE_URL = "/api/v1/sla/escalate"
TOKEN_HEADERS = {"x-intake-token": "parity-intake"}


def test_overdue_labels_use_minutes_hours_days():
    assert format_overdue(0) == "0m"
    assert format_overdue(59) == "59m"
    assert format_overdue(60) == "1h"
    assert format_overdue(61) == "1h"
    assert format_overdue(23 * 60 + 59) == "23h"
    assert format_overdue(24 * 60) == "1d"
    assert format_overdue(3 * 24 * 60 + 1) == "3d"
    assert format_overdue(-5) == "0m"


def test_policy_table_matches_documented_hours():
    assert sla_hours("URGENT") == 4
    assert sla_hours("HIGH") == 8
    assert sla_hours("MEDIUM") == 24
    assert sla_hours("LOW") == 72
    assert sla_hours("CRITICAL") is None


def test_r4_anchor_preserved_after_reopen_and_priority_change():
    # R4-LG-01 (#322) pure logic: create anchors at created_at; a reopen
    # re-anchors at now; later recomputes keep that anchor (never snap
    # back to created_at), applying only the new priority's hours.
    now = datetime.now(UTC)
    created = now - timedelta(days=10)
    reopen_now = now
    at_create = sla_window_anchor(False, reopen_now, None, created)
    assert at_create == created
    assert sla_due_for(at_create, "MEDIUM") == created + timedelta(hours=24)

    anchor = sla_window_anchor(True, reopen_now, created, created)
    assert anchor == reopen_now
    # OPEN -> IN_PROGRESS same priority: anchor unchanged -> due unchanged.
    assert sla_due_for(
        sla_window_anchor(False, datetime.now(UTC), anchor, created), "MEDIUM"
    ) == reopen_now + timedelta(hours=24)
    # Priority change while open: same anchor + new hours, NOT created+new.
    assert sla_due_for(
        sla_window_anchor(False, datetime.now(UTC), anchor, created), "HIGH"
    ) == reopen_now + timedelta(hours=8)
    assert sla_due_for(anchor, "HIGH") != created + timedelta(hours=8)


def test_policy_endpoint_returns_fixed_table(client, as_):
    expected = {
        "URGENT": {"hours": 4, "label": "4 hours"},
        "HIGH": {"hours": 8, "label": "8 hours"},
        "MEDIUM": {"hours": 24, "label": "24 hours"},
        "LOW": {"hours": 72, "label": "72 hours"},
    }
    for who in ("admin", "agent", "emp"):
        r = client.get(POLICY_URL, headers=as_(who))
        assert (r.status_code, r.json()) == (200, expected)


def test_policy_endpoint_requires_auth(client):
    r = client.get(POLICY_URL)
    assert r.status_code == 401


# ── escalate handler (sla.rs:64-207) ─────────────────────────────────────────


class _Rollback(Exception):
    pass


def _create_user(db, tag, role, active):
    email = f"r2-p2-sla-{tag}-{uuid.uuid4().hex}@example.com"
    return db.scalar(
        "INSERT INTO users (name, email, role, department, password_hash, active) "
        "VALUES ('R2 P2 SLA Tester', $1, $2, 'IT', 'test-hash', $3) RETURNING id",
        email, role, active,
    )


def _create_breached_ticket(db, number, title, requester, assignee, due_expr):
    # due_expr is a trusted literal SQL datetime expression (test-only).
    return db.scalar(
        "INSERT INTO tickets (ticket_number, title, description, requester_id, assignee_id, "
        f"status, sla_due_at) VALUES ($1, $2, 'sla test', $3, $4, 'OPEN', {due_expr}) RETURNING id",
        number, title, requester, assignee,
    )


def _notifications_for(db, user, tid):
    return db.scalar("SELECT COUNT(*) FROM notifications WHERE user_id = $1 AND ref_id = $2", user, tid)


def _is_stamped(db, tid):
    return db.scalar_optional("SELECT sla_escalated_at FROM tickets WHERE id = $1", tid) is not None


def test_escalate_requires_valid_token(client):
    for headers in ({}, {"x-intake-token": "wrong"}, {"x-intake-token": ""}):
        r = client.post(ESCALATE_URL, headers=headers)
        assert (r.status_code, r.json()) == (401, {"error": "invalid intake token"})


def test_escalate_malformed_body_ignored(client):
    # Rust handler extracts no body — a malformed payload is ignored.
    r = client.post(ESCALATE_URL, content="{", headers={**TOKEN_HEADERS, "content-type": "application/json"})
    assert r.status_code == 200
    assert set(r.json()) == {"escalated"}


def test_escalate_handler_throttles_full_bucket_with_429(client):
    # GL-TKT-BE-06 (#347): a full per-IP bucket 429s before the token gate
    # (wrong token would otherwise be 401) or any DB work. Rust seeded
    # "sla-escalate:127.0.0.1"; TestClient's peer host is "testclient".
    attempts = client.app.state.attempts
    now = time.monotonic()
    for key in ("sla-escalate:testclient", "sla-escalate:127.0.0.1"):
        attempts._hits[key] = [now] * 60
    r = client.post(ESCALATE_URL, headers={"x-intake-token": "irrelevant"})
    assert (r.status_code, r.json()) == (429, {"error": "too many requests — try again shortly"})


def test_inactive_assignee_falls_back_to_active_staff(client, db):
    uniq = uuid.uuid4().hex
    staff = _create_user(db, f"staff-{uniq}", "AGENT", True)
    inactive = _create_user(db, f"inact-{uniq}", "AGENT", False)
    req = _create_user(db, f"req-{uniq}", "EMPLOYEE", True)
    number = f"INC-7{uniq}Z"
    tid = _create_breached_ticket(db, number, "inactive assignee case", req, inactive,
                                   "NOW() - INTERVAL '2 hours'")

    r = client.post(ESCALATE_URL, headers=TOKEN_HEADERS)
    assert r.status_code == 200 and r.json()["escalated"] >= 1

    assert _is_stamped(db, tid), "breached ticket must be stamped via staff fallback"
    assert _notifications_for(db, inactive, tid) == 0, "inactive assignee must NOT be notified"
    assert _notifications_for(db, staff, tid) == 1, "active staff must get the fallback notice"
    audits = db.scalar(
        "SELECT COUNT(*) FROM audit_logs WHERE action = 'SLA_ESCALATE' AND target_id = $1", tid)
    assert audits == 1


def test_escalate_notifies_custom_tier_roles(client, db):
    """P-3: the staff fallback resolves tiers via role_tiers, so custom
    staff- and admin-tier roles are notified; a custom requester-tier
    role is not. Built-in AGENT/ADMIN behaviour is unchanged (the
    inactive-assignee test above covers AGENT delivery; here a custom
    requester must stay silent on the same sweep)."""
    from itms import role_tiers

    uniq = uuid.uuid4().hex[:8]
    codes = {"staff": f"CSTP3{uniq.upper()}", "admin": f"CADP3{uniq.upper()}",
             "requester": f"CRQP3{uniq.upper()}"}
    created_users, tid = [], None
    try:
        for tier, code in codes.items():
            db.execute("INSERT INTO roles (code, name, tier, active) VALUES ($1, $2, $3, TRUE)",
                       code, f"P3 {tier} probe", tier)
        role_tiers.refresh(db)
        custom_staff = _create_user(db, f"cstaff-{uniq}", codes["staff"], True)
        custom_admin = _create_user(db, f"cadmin-{uniq}", codes["admin"], True)
        custom_req = _create_user(db, f"creq-{uniq}", codes["requester"], True)
        created_users = [custom_staff, custom_admin, custom_req]
        inactive = _create_user(db, f"inactp3-{uniq}", "AGENT", False)
        created_users.append(inactive)
        req = _create_user(db, f"reqp3-{uniq}", "EMPLOYEE", True)
        created_users.append(req)
        number = f"INC-P3{uniq}Z"
        tid = _create_breached_ticket(db, number, "custom tier escalation case", req, inactive,
                                      "NOW() - INTERVAL '2 hours'")

        r = client.post(ESCALATE_URL, headers=TOKEN_HEADERS)
        assert r.status_code == 200 and r.json()["escalated"] >= 1

        assert _is_stamped(db, tid), "breached ticket must be stamped via staff fallback"
        assert _notifications_for(db, custom_staff, tid) == 1, "custom staff-tier role must be notified"
        assert _notifications_for(db, custom_admin, tid) == 1, "custom admin-tier role must be notified"
        assert _notifications_for(db, custom_req, tid) == 0, "custom requester-tier role must NOT be notified"
        assert _notifications_for(db, inactive, tid) == 0, "inactive assignee must NOT be notified"
    finally:
        # Leaked staff users would skew pick_agent in test_requests (load 0),
        # so remove every row this test made, then restore the tier cache.
        if tid is not None:
            db.execute("DELETE FROM notifications WHERE ref_id = $1", tid)
            db.execute("DELETE FROM audit_logs WHERE target_id = $1 AND action = 'SLA_ESCALATE'", tid)
            db.execute("DELETE FROM tickets WHERE id = $1", tid)
        for uid in created_users:
            db.execute("DELETE FROM notifications WHERE user_id = $1", uid)
            db.execute("DELETE FROM users WHERE id = $1", uid)
        for code in codes.values():
            db.execute("DELETE FROM roles WHERE code = $1", code)
        role_tiers.refresh(db)


def test_active_assignee_notified_directly_without_staff_spam(client, db):
    uniq = uuid.uuid4().hex
    assignee = _create_user(db, f"asg-{uniq}", "AGENT", True)
    other_staff = _create_user(db, f"other-{uniq}", "ADMIN", True)
    req = _create_user(db, f"req-{uniq}", "EMPLOYEE", True)
    number = f"INC-6{uniq}Z"
    tid = _create_breached_ticket(db, number, "active assignee case", req, assignee,
                                   "NOW() - INTERVAL '2 hours'")

    r = client.post(ESCALATE_URL, headers=TOKEN_HEADERS)
    assert r.status_code == 200

    assert _is_stamped(db, tid), "breached ticket must be stamped"
    assert _notifications_for(db, assignee, tid) == 1, "active assignee notified directly"
    assert _notifications_for(db, other_staff, tid) == 0, "staff must not be spammed"
    title = db.scalar("SELECT title FROM notifications WHERE user_id = $1 AND ref_id = $2", assignee, tid)
    assert title == f"SLA breached: {number}"


def test_sweep_stamps_at_most_200_oldest_first(client, db):
    db.execute("DELETE FROM tickets WHERE ticket_number LIKE 'BATCH-%'")
    uniq = uuid.uuid4().hex[:8]
    req = _create_user(db, f"req-{uniq}", "EMPLOYEE", True)
    assignee = _create_user(db, f"asg-{uniq}", "AGENT", True)
    # 201 breached, 30d+ old so they sort before any other test rows;
    # single active assignee → 1 notice per ticket, keeps this fast.
    for g in range(1, 202):
        _create_breached_ticket(db, f"BATCH-{uniq}-{g:03}", "batch ticket", req, assignee,
                                 f"NOW() - INTERVAL '{30 * 24 * 60 + g} minutes'")

    r = client.post(ESCALATE_URL, headers=TOKEN_HEADERS)
    assert (r.status_code, r.json()) == (200, {"escalated": 200}), "one sweep must batch at most 200"

    like = f"BATCH-{uniq}-%"
    stamped = db.scalar(
        "SELECT COUNT(*) FROM tickets WHERE ticket_number LIKE $1 AND sla_escalated_at IS NOT NULL", like)
    unstamped = db.scalar(
        "SELECT COUNT(*) FROM tickets WHERE ticket_number LIKE $1 AND sla_escalated_at IS NULL", like)
    assert stamped + unstamped == 201
    assert unstamped >= 1, "batching must leave ≥1 of the 201 for the next sweep"
    # oldest-first: every unstamped due is newer than every stamped due
    max_stamped = db.scalar_optional(
        "SELECT MAX(sla_due_at) FROM tickets WHERE ticket_number LIKE $1 AND sla_escalated_at IS NOT NULL", like)
    min_unstamped = db.scalar_optional(
        "SELECT MIN(sla_due_at) FROM tickets WHERE ticket_number LIKE $1 AND sla_escalated_at IS NULL", like)
    assert min_unstamped > max_stamped, "sweep must take the oldest first"
    # durable-consistent: every stamped ticket has its notice
    missing = db.scalar(
        "SELECT COUNT(*) FROM tickets t WHERE t.ticket_number LIKE $1 AND t.sla_escalated_at IS NOT NULL "
        "AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.ref_id = t.id AND n.kind = 'SLA_BREACH')", like)
    assert missing == 0, "every stamped ticket must have its notice"

    db.execute("DELETE FROM tickets WHERE ticket_number LIKE $1", like)


def test_r4_reopen_anchor_survives_status_advance_and_priority_change(db):
    # R4-LG-01 (#322) DB form: reopen anchor survives advance + priority change.
    with pytest.raises(_Rollback), db.begin() as tx:
        row = tx.fetch_one(
            "INSERT INTO tickets (ticket_number, title, description, requester_id, priority, "
            "status, created_at, sla_started_at) VALUES ($1, 'r4 sla', 'd', $2, 'MEDIUM', 'OPEN', "
            "NOW() - INTERVAL '10 days', NOW() - INTERVAL '10 days') RETURNING id, created_at",
            f"INC-R4{uuid.uuid4().hex}", _create_user(tx, f"r4-{uuid.uuid4().hex}", "EMPLOYEE", True),
        )
        tid, created = row["id"], row["created_at"]

        set_sla_due(tx, tid, "MEDIUM", "OPEN", created, False)
        assert tx.scalar_optional("SELECT sla_due_at FROM tickets WHERE id = $1", tid) == created + timedelta(hours=24)

        tx.execute("UPDATE tickets SET sla_escalated_at = NOW() - INTERVAL '1 hour' WHERE id = $1", tid)
        set_sla_due(tx, tid, "MEDIUM", "RESOLVED", created, False)
        assert tx.scalar_optional("SELECT sla_due_at FROM tickets WHERE id = $1", tid) is None

        before_reopen = datetime.now(UTC)
        set_sla_due(tx, tid, "MEDIUM", "OPEN", created, True)
        row = tx.fetch_one(
            "SELECT sla_started_at, sla_due_at, sla_escalated_at FROM tickets WHERE id = $1", tid)
        anchor = row["sla_started_at"]
        assert anchor is not None, "reopen persists anchor"
        assert before_reopen - timedelta(seconds=5) <= anchor <= datetime.now(UTC) + timedelta(seconds=5)
        assert row["sla_due_at"] == anchor + timedelta(hours=24)
        assert row["sla_due_at"] > datetime.now(UTC), "reopened due is in the future"
        assert row["sla_escalated_at"] is None, "future due clears stale escalation"
        due_reopen = row["sla_due_at"]

        set_sla_due(tx, tid, "MEDIUM", "IN_PROGRESS", created, False)
        assert tx.scalar_optional("SELECT sla_due_at FROM tickets WHERE id = $1", tid) == due_reopen

        set_sla_due(tx, tid, "HIGH", "IN_PROGRESS", created, False)
        due_prio = tx.scalar_optional("SELECT sla_due_at FROM tickets WHERE id = $1", tid)
        assert due_prio == anchor + timedelta(hours=8)
        assert due_prio != created + timedelta(hours=8)
        raise _Rollback
