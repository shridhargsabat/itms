"""Port of backend/src/routes/dashboard.rs."""
import uuid

from fastapi import APIRouter
from pydantic import BaseModel

from itms import role_tiers
from itms.app import Mount
from itms.auth_ctx import ME, Principal
from itms.db import DB, Db, Sql
from itms.errors import AppError
from itms.models.rows import DashboardMetrics, MetricBucket, VelocityPoint, VelocityResponse
from itms.shared.ticket_rules import push_visibility_scope
from itms.wire import JsonOut, project, query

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


class VelocityParams(BaseModel):
    range: str | None = None


def _scoped(q: Sql, scope: uuid.UUID | None) -> None:
    if scope is not None:
        q.push(" AND ")
        push_visibility_scope(q, "t", scope)


@router.get("/velocity")
def velocity(me: Principal = ME, params: VelocityParams = query(VelocityParams), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    # GET /api/v1/dashboard/velocity?range=7d|30d
    #
    # Ticket flow over time: incidents opened, service requests opened, and
    # tickets resolved. R4-LG-03 (#326): a RESOLVED->CLOSED lifecycle counts
    # ONCE (at resolution) — a CLOSED transition only counts when it closed
    # directly from a non-RESOLVED status (e.g. OPEN->CLOSED), never as a
    # second point for an already-resolved ticket.
    # `7d` (default) returns 7 daily rows (today-6..today); `30d` returns 4
    # weekly rows (7-day buckets ending today, oldest first). Auth is inherited
    # from the dashboard router's middleware, same as /metrics.
    # GL-TKT-BE-03 (#347): counts follow the same ticket visibility scope as
    # /metrics (requester/assignee/commenter/mentioned for non-staff; staff see
    # global) — incidents/requests via the tickets rows, resolved via an
    # audit_logs->tickets join so the scope predicate applies there too.
    range_ = params.range if params.range is not None else "7d"
    if range_ not in ("7d", "30d"):
        raise AppError(422, "range must be one of: 7d, 30d")
    scope = _ticket_scope(me)
    # Tuple decode + map, same style as the metrics breakdowns above.
    if range_ == "7d":
        q = Sql(
            "SELECT to_char(CURRENT_DATE - 6 + g.n, 'Dy') AS day, "
            "COALESCE(i.cnt, 0)::int8 AS incidents, "
            "COALESCE(r.cnt, 0)::int8 AS requests, "
            "COALESCE(s.cnt, 0)::int8 AS resolved "
            "FROM generate_series(0, 6) AS g(n) "
            "LEFT JOIN ( "
            "SELECT t.created_at::date AS d, COUNT(*) AS cnt FROM tickets t "
            "WHERE t.ticket_type = 'INCIDENT' AND t.created_at::date >= CURRENT_DATE - 6")
        _scoped(q, scope)
        q.push(
            " GROUP BY 1 "
            ") i ON i.d = (CURRENT_DATE - 6 + g.n) "
            "LEFT JOIN ( "
            "SELECT t.created_at::date AS d, COUNT(*) AS cnt FROM tickets t "
            "WHERE t.ticket_type IN ('SERVICE_REQUEST', 'REQUEST') AND t.created_at::date >= CURRENT_DATE - 6")
        _scoped(q, scope)
        q.push(
            " GROUP BY 1 "
            ") r ON r.d = (CURRENT_DATE - 6 + g.n) "
            "LEFT JOIN ( "
            "SELECT a.created_at::date AS d, COUNT(*) AS cnt FROM audit_logs a "
            "JOIN tickets t ON t.id = a.target_id "
            "WHERE a.action = 'TICKET_STATUS' AND a.target_type = 'ticket' "
            "AND (a.diff->>'to' = 'RESOLVED' "
            "OR (a.diff->>'to' = 'CLOSED' AND a.diff->>'from' IS DISTINCT FROM 'RESOLVED')) "
            "AND a.created_at::date >= CURRENT_DATE - 6")
        _scoped(q, scope)
        q.push(" GROUP BY 1) s ON s.d = (CURRENT_DATE - 6 + g.n) ORDER BY g.n")
    else:  # "30d"
        q = Sql(
            "SELECT 'Wk ' || (g.w + 1) AS day, "
            "COALESCE(i.cnt, 0)::int8 AS incidents, "
            "COALESCE(r.cnt, 0)::int8 AS requests, "
            "COALESCE(s.cnt, 0)::int8 AS resolved "
            "FROM generate_series(0, 3) AS g(w) "
            "LEFT JOIN ( "
            "SELECT ((t.created_at::date - (CURRENT_DATE - 27)) / 7) AS w, COUNT(*) AS cnt "
            "FROM tickets t "
            "WHERE t.ticket_type = 'INCIDENT' AND t.created_at::date >= CURRENT_DATE - 27")
        _scoped(q, scope)
        q.push(
            " GROUP BY 1 "
            ") i ON i.w = g.w "
            "LEFT JOIN ( "
            "SELECT ((t.created_at::date - (CURRENT_DATE - 27)) / 7) AS w, COUNT(*) AS cnt "
            "FROM tickets t "
            "WHERE t.ticket_type IN ('SERVICE_REQUEST', 'REQUEST') AND t.created_at::date >= CURRENT_DATE - 27")
        _scoped(q, scope)
        q.push(
            " GROUP BY 1 "
            ") r ON r.w = g.w "
            "LEFT JOIN ( "
            "SELECT ((a.created_at::date - (CURRENT_DATE - 27)) / 7) AS w, COUNT(*) AS cnt "
            "FROM audit_logs a "
            "JOIN tickets t ON t.id = a.target_id "
            "WHERE a.action = 'TICKET_STATUS' AND a.target_type = 'ticket' "
            "AND (a.diff->>'to' = 'RESOLVED' "
            "OR (a.diff->>'to' = 'CLOSED' AND a.diff->>'from' IS DISTINCT FROM 'RESOLVED')) "
            "AND a.created_at::date >= CURRENT_DATE - 27")
        _scoped(q, scope)
        q.push(" GROUP BY 1) s ON s.w = g.w ORDER BY g.w")
    rows = db.fetch_all(q.text, *q.args)

    points = [project(VelocityPoint, r) for r in rows]
    return JsonOut(project(VelocityResponse, {"range": range_, "points": points}))
