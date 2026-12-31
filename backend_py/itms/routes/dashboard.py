"""Port of backend/src/routes/dashboard.rs."""
import uuid

from fastapi import APIRouter

from itms import role_tiers
from itms.app import Mount
from itms.auth_ctx import ME, Principal
from itms.db import DB, Db, Sql
from itms.models.rows import DashboardMetrics, MetricBucket
from itms.shared.ticket_rules import push_visibility_scope
from itms.wire import JsonOut, project

router = APIRouter()
MOUNTS = [Mount("/dashboard", router)]


def _ticket_scope(me: Principal) -> uuid.UUID | None:
    return None if role_tiers.is_staff(me.role) else me.id


def scoped_ticket_count(db: Db, scope: uuid.UUID | None, extra: str) -> int:
    # R4-CT-02 (#320): one scoped ticket count. `extra` is a hardcoded
    # internal WHERE fragment (never user input); the actor is bound via
    # the shared visibility predicate.
    q = Sql("SELECT COUNT(*) FROM tickets t WHERE ").push(extra)
    if scope is not None:
        q.push(" AND ")
        push_visibility_scope(q, "t", scope)
    return db.scalar(q.text, *q.args)


@router.get("/metrics")
def metrics(me: Principal = ME, db: Db = DB):
    # R4-CT-02 (#320): ticket counters use the same visibility scope as the
    # drill-down list for non-staff; staff see global counts.
    scope = _ticket_scope(me)
    scalars = db.fetch_one(
        """
        SELECT
            (SELECT COUNT(*) FROM assets)                                                        AS asset_count,
            -- Semantics MUST match the drill-down filters (tickets?status=OPEN,
            -- tickets?priority=HIGH, assets?status=IN_STOCK) so a card's number
            -- always equals the rows its link shows.
            (SELECT COUNT(*) FROM tickets WHERE status = 'OPEN')                                 AS open_tickets,
            (SELECT COUNT(*) FROM tickets WHERE priority = 'HIGH')                                AS high_priority_count,
            (SELECT COUNT(*) FROM assets WHERE status = 'IN_STOCK')                              AS in_stock_count,
            -- Devices in service = ASSIGNED only (see DashboardMetrics).
            (SELECT COUNT(*) FROM assets WHERE status = 'ASSIGNED')                              AS devices_in_service,
            (SELECT COUNT(*) FROM assets
                WHERE status <> 'RETIRED' AND warranty_expiry IS NOT NULL
                  AND warranty_expiry <= CURRENT_DATE + 90)                                       AS warranty_alerts_count,
            (SELECT COUNT(*) FROM onboarding_tasks t
                JOIN onboarding_events e ON e.id = t.event_id
                WHERE e.status = 'OPEN' AND t.status = 'PENDING'
                  AND t.due_date IS NOT NULL AND t.due_date < CURRENT_DATE)                     AS onboarding_overdue,
            (SELECT COUNT(*) FROM service_requests
                WHERE status IN ('SUBMITTED', 'APPROVED', 'IN_PROGRESS'))                       AS open_requests,
            (SELECT COUNT(*) FROM licenses
                WHERE active = TRUE AND expiry_date IS NOT NULL
                  AND expiry_date <= CURRENT_DATE + 90)                                         AS license_alerts,
                (SELECT COUNT(*) FROM tickets
                  WHERE sla_due_at IS NOT NULL AND sla_due_at < NOW()
                    AND status IN ('OPEN', 'IN_PROGRESS'))                                     AS overdue_tickets
        """)
    # R4-CT-02 (#320): for non-staff, recompute every ticket metric over
    # visible rows only (the scalars query above is global). Asset/license/
    # onboarding/request metrics are intentionally left global.
    if scope is not None:
        scalars["open_tickets"] = scoped_ticket_count(db, scope, "t.status = 'OPEN'")
        scalars["high_priority_count"] = scoped_ticket_count(db, scope, "t.priority = 'HIGH'")
        scalars["overdue_tickets"] = scoped_ticket_count(
            db, scope,
            "t.sla_due_at IS NOT NULL AND t.sla_due_at < NOW() AND t.status IN ('OPEN', 'IN_PROGRESS')")

    # Open tickets grouped by priority — sums to open_tickets (same status
    # filter), so the hero bar always matches its drill-down links.
    q = Sql("SELECT t.priority AS key, COUNT(*)::int8 AS count FROM tickets t WHERE t.status = 'OPEN'")
    if scope is not None:
        q.push(" AND ")
        push_visibility_scope(q, "t", scope)
    q.push(
        " GROUP BY t.priority "
        "ORDER BY CASE t.priority WHEN 'URGENT' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'MEDIUM' THEN 2 ELSE 3 END")
    tickets_by_priority = [project(MetricBucket, r) for r in db.fetch_all(q.text, *q.args)]

    # Assets grouped by status — IN_STOCK bucket equals in_stock_count.
    assets_by_status = [project(MetricBucket, r) for r in db.fetch_all(
        "SELECT status AS key, COUNT(*)::int8 AS count FROM assets "
        "GROUP BY status "
        "ORDER BY CASE status WHEN 'IN_STOCK' THEN 0 WHEN 'ASSIGNED' THEN 1 WHEN 'MAINTENANCE' THEN 2 ELSE 3 END")]

    return JsonOut(project(DashboardMetrics, {
        "asset_count": scalars["asset_count"],
        "open_tickets": scalars["open_tickets"],
        "high_priority_count": scalars["high_priority_count"],
        "in_stock_count": scalars["in_stock_count"],
        "devices_in_service": scalars["devices_in_service"],
        "warranty_alerts_count": scalars["warranty_alerts_count"],
        "onboarding_overdue": scalars["onboarding_overdue"],
        "open_requests": scalars["open_requests"],
        "license_alerts": scalars["license_alerts"],
        "overdue_tickets": scalars["overdue_tickets"],
        "tickets_by_priority": tickets_by_priority,
        "assets_by_status": assets_by_status,
    }))
