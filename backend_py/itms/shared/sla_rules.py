"""Shared SLA rules ported from backend/src/routes/sla.rs:21-62, 209-291.

Fixed policy by priority (explicitly NOT a multi-policy engine):
  URGENT 4h · HIGH 8h · MEDIUM 24h · LOW 72h
SQL is pasted verbatim from the Rust with $n placeholders (RawCursor);
DB functions take a ``Tx`` (mirroring Rust's ``&mut PgConnection``) or a
``Db`` (same query surface) as in ``ticket_rules``.
"""

import uuid
from datetime import UTC, datetime, timedelta

from itms.db import Db, Tx

__all__ = [
    "format_overdue",
    "set_sla_due",
    "sla_due_for",
    "sla_hours",
    "sla_window_anchor",
]


def sla_hours(priority: str) -> int | None:
    """Fixed policy table — hours from creation."""
    return {"URGENT": 4, "HIGH": 8, "MEDIUM": 24, "LOW": 72}.get(priority)


def format_overdue(minutes: int) -> str:
    """TBE-30: human overdue duration — minutes under an hour ("59m", never
    the old truncating "overdue by 0h"), hours under a day, days beyond.
    """
    minutes = max(minutes, 0)
    if minutes < 60:
        return f"{minutes}m"
    if minutes < 60 * 24:
        return f"{minutes // 60}h"
    return f"{minutes // (60 * 24)}d"


def sla_window_anchor(
    reopened: bool,
    now: datetime,
    stored: datetime | None,
    created_at: datetime,
) -> datetime:
    """R4-LG-01 (#322): pure SLA window anchor. A reopen starts a fresh window
    at ``now``; otherwise the persisted anchor wins, falling back to
    ``created_at`` for rows written before migration 0028 (or direct inserts
    that never carried an anchor).
    """
    return now if reopened else (stored if stored is not None else created_at)


def sla_due_for(anchor: datetime, priority: str) -> datetime:
    """R4-LG-01 (#322): pure due computation — anchor + policy hours for the
    priority (24h defense-in-depth fallback, TBE-31, unreachable for
    validated priorities).
    """
    return anchor + timedelta(hours=sla_hours(priority) or 24)


def set_sla_due(
    tx: Db | Tx,
    ticket_id: uuid.UUID,
    priority: str,
    status: str,
    created_at: datetime,
    reopened: bool,
) -> None:
    """Recompute sla_due_at for a ticket (create / priority change / reopen).

    The due time is stored on the row; None (NULL) when the ticket is closed
    (SLA stops).

    ``reopened`` (TBE-03): CLOSED/RESOLVED → OPEN/IN_PROGRESS restarts the
    clock from NOW — created_at would mark every reopened old ticket
    instantly overdue. Whenever the recomputed due lands in the future, a
    stale sla_escalated_at is cleared so a re-breach can notify again (the
    sweep only picks up rows with sla_escalated_at IS NULL).

    R4-LG-01 (#322): the window anchor is persisted in ``sla_started_at``
    (migration 0028) — set at create, reset on reopen, and PRESERVED across
    later OPEN→IN_PROGRESS advances and priority changes, so due is always
    anchor + current policy hours and never snaps back to created_at after
    a reopen. Callers hold the ticket row FOR UPDATE (status/priority
    PATCHes), so the read-then-write of the anchor is race-free; creates
    operate on a just-inserted row.
    """
    if status in ("OPEN", "IN_PROGRESS"):
        row = tx.fetch_optional("SELECT sla_started_at FROM tickets WHERE id = $1", ticket_id)
        stored = None if row is None else row["sla_started_at"]
        anchor = sla_window_anchor(reopened, datetime.now(UTC), stored, created_at)
        due = sla_due_for(anchor, priority)
        tx.execute(
            "UPDATE tickets SET sla_started_at = $3, sla_due_at = $2, "
            "sla_escalated_at = CASE WHEN $2 > NOW() THEN NULL ELSE sla_escalated_at END "
            "WHERE id = $1",
            ticket_id,
            due,
            anchor,
        )
    else:
        # SLA stops; the anchor is left in place (a reopen overwrites it,
        # and a priority change while RESOLVED must not resurrect a due).
        tx.execute("UPDATE tickets SET sla_due_at = NULL WHERE id = $1", ticket_id)
