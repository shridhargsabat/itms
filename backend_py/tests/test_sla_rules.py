"""Ported from the Rust tests in backend/src/routes/sla.rs for the F13
shared helpers (sla_hours, format_overdue, sla_window_anchor, sla_due_for,
set_sla_due). The escalate-handler tests in sla.rs belong to the A17
handler slice (lines 64-207), not this helper card.
"""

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

EMP = uuid.UUID("00000000-0000-0000-0000-0000000000a3")


class _Rollback(Exception):
    pass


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


def test_sla_due_for_unknown_priority_falls_back_to_24h():
    # TBE-31 defense-in-depth: unreachable for validated priorities.
    anchor = datetime(2026, 1, 1, tzinfo=UTC)
    assert sla_due_for(anchor, "CRITICAL") == anchor + timedelta(hours=24)
    assert sla_due_for(anchor, "") == anchor + timedelta(hours=24)


def test_r4_reopen_anchor_survives_status_advance_and_priority_change(db):
    # Port of r4_reopen_anchor_survives_status_advance_and_priority_change
    # (sla.rs DB tests): the reopen anchor is persisted in sla_started_at
    # and survives OPEN -> IN_PROGRESS and priority changes.
    with pytest.raises(_Rollback), db.begin() as tx:
        row = tx.fetch_one(
            "INSERT INTO tickets (ticket_number, title, description, requester_id, priority, "
            "status, created_at, sla_started_at) VALUES ($1, 'r4 sla', 'd', $2, 'MEDIUM', 'OPEN', "
            "NOW() - INTERVAL '10 days', NOW() - INTERVAL '10 days') RETURNING id, created_at",
            f"INC-F13{uuid.uuid4().hex[:8]}",
            EMP,
        )
        tid, created = row["id"], row["created_at"]

        # create-path recompute: due = created + 24h
        set_sla_due(tx, tid, "MEDIUM", "OPEN", created, False)
        due0 = tx.scalar_optional("SELECT sla_due_at FROM tickets WHERE id = $1", tid)
        assert due0 == created + timedelta(hours=24)

        # Simulate an escalation stamp, then resolve (due cleared), then reopen.
        tx.execute("UPDATE tickets SET sla_escalated_at = NOW() - INTERVAL '1 hour' WHERE id = $1", tid)
        set_sla_due(tx, tid, "MEDIUM", "RESOLVED", created, False)
        due_resolved = tx.scalar_optional("SELECT sla_due_at FROM tickets WHERE id = $1", tid)
        assert due_resolved is None, "resolve still clears SLA due"

        before_reopen = datetime.now(UTC)
        set_sla_due(tx, tid, "MEDIUM", "OPEN", created, True)
        row = tx.fetch_one(
            "SELECT sla_started_at, sla_due_at, sla_escalated_at FROM tickets WHERE id = $1", tid
        )
        anchor = row["sla_started_at"]
        assert anchor is not None, "reopen persists anchor"
        assert before_reopen - timedelta(seconds=5) <= anchor <= datetime.now(UTC) + timedelta(seconds=5)
        assert row["sla_due_at"] == anchor + timedelta(hours=24)
        assert row["sla_due_at"] > datetime.now(UTC), "reopened due is in the future"
        assert row["sla_escalated_at"] is None, "future due clears stale escalation"
        due_reopen = row["sla_due_at"]

        # OPEN -> IN_PROGRESS same priority: due unchanged (no created_at reset).
        set_sla_due(tx, tid, "MEDIUM", "IN_PROGRESS", created, False)
        due_adv = tx.scalar_optional("SELECT sla_due_at FROM tickets WHERE id = $1", tid)
        assert due_adv == due_reopen, "status advance must not reset due to created_at + hours"

        # Priority change while IN_PROGRESS: same anchor + new hours.
        set_sla_due(tx, tid, "HIGH", "IN_PROGRESS", created, False)
        due_prio = tx.scalar_optional("SELECT sla_due_at FROM tickets WHERE id = $1", tid)
        assert due_prio == anchor + timedelta(hours=8)
        assert due_prio != created + timedelta(hours=8)
        raise _Rollback
