"""Port of backend/src/routes/sla.rs.

Two mounts mirroring Rust routes/mod.rs: policy (32-50) sits in the
protected router, escalate (64-207) in the public (token-gated) router.
SLA helpers live in itms/shared/sla_rules.py (F13).
"""

import logging
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime

from fastapi import APIRouter, Request

from itms import role_tiers
from itms.app import Mount
from itms.auth_ctx import client_ip
from itms.db import DB, Db
from itms.shared.intake_gate import check_intake_token
from itms.shared.notify import notify
from itms.shared.sla_rules import format_overdue
from itms.util import audit
from itms.wire import JsonOut

log = logging.getLogger("itms")

router = APIRouter()
escalate_router = APIRouter()
MOUNTS = [Mount("/sla", router), Mount("/sla", escalate_router, protected=False)]


@dataclass
class _PendingNotice:
    tid: uuid.UUID
    number: str
    title: str
    priority: str
    overdue_label: str
    recipients: list[uuid.UUID]
    unassigned: bool


@router.get("/policy")
def policy():
    return JsonOut({
        "URGENT": {"hours": 4, "label": "4 hours"},
        "HIGH": {"hours": 8, "label": "8 hours"},
        "MEDIUM": {"hours": 24, "label": "24 hours"},
        "LOW": {"hours": 72, "label": "72 hours"},
    })


@escalate_router.post("/escalate")
def escalate(request: Request, db: Db = DB):
    # GL-TKT-BE-06 (#347): per-IP throttle BEFORE the token gate — the sweep
    # runs every 5 min, so 60/min is far above cadence while bounding floods.
    ip = client_ip(request)
    request.app.state.attempts.token_gate(f"sla-escalate:{ip}")
    # wave-1a: same fail-closed + constant-time gate as /intake.
    check_intake_token(request.headers, request.app.state.settings.intake_token)

    # Phase 1 (in-tx): lock one batch, resolve recipients, stamp + audit.
    # #138: LIMIT 200 oldest-first so an unbounded backlog can't wedge a
    # single sweep (or the cron slot); SKIP LOCKED kept so overlapping
    # runs still never stamp the same ticket twice.
    pending: list[_PendingNotice] = []
    with db.begin() as tx:
        breached = tx.fetch_all(
            "SELECT id, ticket_number, title, assignee_id, priority, sla_due_at "
            "FROM tickets "
            "WHERE status IN ('OPEN', 'IN_PROGRESS') "
            "AND sla_due_at IS NOT NULL AND sla_due_at < NOW() "
            "AND sla_escalated_at IS NULL "
            "ORDER BY sla_due_at ASC "
            "LIMIT 200 "
            "FOR UPDATE SKIP LOCKED"
        )
        for row in breached:
            overdue_mins = int((datetime.now(UTC) - row["sla_due_at"]).total_seconds() / 60)
            overdue_label = format_overdue(overdue_mins)
            # overdue_hours kept (floor) for existing consumers; minutes added.
            overdue_h = max(overdue_mins, 0) // 60
            overdue_m = max(overdue_mins, 0)
            tid = row["id"]

            # #137: only an ACTIVE assignee is notified directly — an
            # inactive/missing assignee falls through to the staff-team branch.
            direct = None
            if row["assignee_id"] is not None:
                active = tx.scalar_optional("SELECT active FROM users WHERE id = $1", row["assignee_id"])
                if active is True:
                    direct = row["assignee_id"]
            if direct is not None:
                recipients, unassigned = [direct], False
            else:
                # unassigned, inactive, or missing assignee → the whole
                # active staff team (TBE-17: ADMINs included). Staff-tier
                # via the roles tier module (cache + legacy fallback),
                # never literal role names in SQL — custom staff/admin
                # roles escalate too.
                recipients = [r["id"] for r in tx.fetch_all(
                    "SELECT id, role FROM users WHERE active = TRUE")
                    if role_tiers.is_staff(r["role"])]
                unassigned = True

            # TBE-17: stamp + audit ONLY when somebody was actually notified —
            # zero active staff no longer burns the escalation silently.
            if not recipients:
                log.warning("sla sweep: %s breached but no staff to notify — leaving unstamped",
                            row["ticket_number"])
                continue
            tx.execute("UPDATE tickets SET sla_escalated_at = NOW() WHERE id = $1", tid)
            audit(tx, None, "SLA_ESCALATE", "ticket", tid,
                  {"number": row["ticket_number"], "overdue_hours": overdue_h,
                   "overdue_minutes": overdue_m})
            pending.append(_PendingNotice(
                tid=tid, number=row["ticket_number"], title=row["title"],
                priority=row["priority"], overdue_label=overdue_label,
                recipients=recipients, unassigned=unassigned,
            ))
    # tx commits here (db.begin context exit).

    # Phase 2 (post-commit): notices go out only for committed stamps —
    # #138 durable-consistency (same pattern as tickets.rs: commit first,
    # then notify).
    escalated = 0
    for p in pending:
        subject = f"SLA breached (unassigned): {p.number}" if p.unassigned else f"SLA breached: {p.number}"
        body = f"{p.title} ({p.priority} · overdue by {p.overdue_label})"
        for aid in p.recipients:
            notify(db, aid, "SLA_BREACH", subject, body, "ticket", p.tid)
        escalated += 1
    return JsonOut({"escalated": escalated})
