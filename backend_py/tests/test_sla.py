"""Ported from backend/src/routes/sla.rs tests + handler coverage.

Helpers (sla_hours/format_overdue/sla_window_anchor/sla_due_for/set_sla_due)
live in itms/shared/sla_rules.py (F13) — imported, not re-ported here.
"""

from datetime import UTC, datetime, timedelta

from itms.shared.sla_rules import format_overdue, sla_due_for, sla_hours, sla_window_anchor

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
