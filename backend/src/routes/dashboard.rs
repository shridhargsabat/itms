use axum::extract::{Extension, Query, State};
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Json, Router};
use serde::Deserialize;
use sqlx::{PgPool, Postgres, QueryBuilder};
use uuid::Uuid;

use crate::db::AppState;
use crate::models::{
    DashboardMetrics, DashboardMetricsScalars, MetricBucket, VelocityPoint, VelocityResponse,
};

use super::AppError;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/metrics", get(metrics))
        .route("/velocity", get(velocity))
}

/// R4-CT-02 (#320): one scoped ticket count. `extra` is a hardcoded internal
/// WHERE fragment (never user input); the actor is bound via the shared
/// visibility predicate (requester/assignee/commenter/mentioned — #315).
async fn scoped_ticket_count(
    pool: &PgPool,
    scope: Option<Uuid>,
    extra: &str,
) -> Result<i64, AppError> {
    let mut qb = QueryBuilder::<Postgres>::new("SELECT COUNT(*) FROM tickets t WHERE ");
    qb.push(extra);
    if let Some(actor) = scope {
        qb.push(" AND ");
        super::tickets::push_ticket_visibility_scope(&mut qb, "t", actor);
    }
    Ok(qb.build_query_scalar().fetch_one(pool).await?)
}

/// GET /api/v1/dashboard/metrics
async fn metrics(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Extension(role): Extension<String>,
) -> Result<Json<DashboardMetrics>, AppError> {
    // R4-CT-02 (#320): ticket counters use the same visibility scope as the
    // drill-down list for non-staff; staff see global counts.
    let scope: Option<Uuid> = if super::auth::is_staff_role(&role) { None } else { Some(actor_id) };
    let mut scalars = sqlx::query_as::<_, DashboardMetricsScalars>(
        r#"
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
        "#,
    )
    .fetch_one(&state.pool)
    .await?;
    // R4-CT-02 (#320): for non-staff, recompute every ticket metric over
    // visible rows only (the scalars query above is global). Asset/license/
    // onboarding/request metrics are intentionally left global.
    if scope.is_some() {
        scalars.open_tickets = scoped_ticket_count(&state.pool, scope, "t.status = 'OPEN'").await?;
        scalars.high_priority_count =
            scoped_ticket_count(&state.pool, scope, "t.priority = 'HIGH'").await?;
        scalars.overdue_tickets = scoped_ticket_count(
            &state.pool,
            scope,
            "t.sla_due_at IS NOT NULL AND t.sla_due_at < NOW() AND t.status IN ('OPEN', 'IN_PROGRESS')",
        )
        .await?;
    }

    // Open tickets grouped by priority — sums to open_tickets (same status
    // filter), so the hero bar always matches its drill-down links.
    let tickets_by_priority: Vec<MetricBucket> = {
        let mut qb = QueryBuilder::<Postgres>::new(
            "SELECT t.priority AS key, COUNT(*)::int8 AS count FROM tickets t WHERE t.status = 'OPEN'",
        );
        if let Some(actor) = scope {
            qb.push(" AND ");
            super::tickets::push_ticket_visibility_scope(&mut qb, "t", actor);
        }
        qb.push(
            " GROUP BY t.priority \
             ORDER BY CASE t.priority WHEN 'URGENT' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'MEDIUM' THEN 2 ELSE 3 END",
        );
        qb.build_query_as::<(String, i64)>()
            .fetch_all(&state.pool)
            .await?
            .into_iter()
            .map(|(key, count)| MetricBucket { key, count })
            .collect()
    };

    // Assets grouped by status — IN_STOCK bucket equals in_stock_count.
    let assets_by_status: Vec<MetricBucket> = sqlx::query_as::<_, (String, i64)>(
        "SELECT status AS key, COUNT(*)::int8 AS count FROM assets
         GROUP BY status
         ORDER BY CASE status WHEN 'IN_STOCK' THEN 0 WHEN 'ASSIGNED' THEN 1 WHEN 'MAINTENANCE' THEN 2 ELSE 3 END",
    )
    .fetch_all(&state.pool)
    .await?
    .into_iter()
    .map(|(key, count)| MetricBucket { key, count })
    .collect();

    Ok(Json(DashboardMetrics {
        asset_count: scalars.asset_count,
        open_tickets: scalars.open_tickets,
        high_priority_count: scalars.high_priority_count,
        in_stock_count: scalars.in_stock_count,
        devices_in_service: scalars.devices_in_service,
        warranty_alerts_count: scalars.warranty_alerts_count,
        onboarding_overdue: scalars.onboarding_overdue,
        open_requests: scalars.open_requests,
        license_alerts: scalars.license_alerts,
        overdue_tickets: scalars.overdue_tickets,
        tickets_by_priority,
        assets_by_status,
    }))
}

#[derive(Debug, Deserialize)]
struct VelocityParams {
    range: Option<String>,
}

/// GET /api/v1/dashboard/velocity?range=7d|30d
///
/// Ticket flow over time: incidents opened, service requests opened, and
/// tickets resolved. R4-LG-03 (#326): a RESOLVED→CLOSED lifecycle counts
/// ONCE (at resolution) — a CLOSED transition only counts when it closed
/// directly from a non-RESOLVED status (e.g. OPEN→CLOSED), never as a
/// second point for an already-resolved ticket.
/// `7d` (default) returns 7 daily rows (today-6..today); `30d` returns 4
/// weekly rows (7-day buckets ending today, oldest first). Auth is inherited
/// from the dashboard router's middleware, same as /metrics.
/// GL-TKT-BE-03 (#347): counts follow the same ticket visibility scope as
/// /metrics (requester/assignee/commenter/mentioned for non-staff; staff see
/// global) — incidents/requests via the tickets rows, resolved via an
/// audit_logs→tickets join so the scope predicate applies there too.
async fn velocity(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Extension(role): Extension<String>,
    Query(params): Query<VelocityParams>,
) -> Result<Json<VelocityResponse>, AppError> {
    let range = params.range.as_deref().unwrap_or("7d");
    let scope: Option<Uuid> = if super::auth::is_staff_role(&role) { None } else { Some(actor_id) };
    // Tuple decode + map, same style as the metrics breakdowns above.
    let rows: Vec<(String, i64, i64, i64)> = match range {
        "7d" => {
            let mut qb = QueryBuilder::<Postgres>::new(
                "SELECT to_char(CURRENT_DATE - 6 + g.n, 'Dy') AS day, \
                        COALESCE(i.cnt, 0)::int8 AS incidents, \
                        COALESCE(r.cnt, 0)::int8 AS requests, \
                        COALESCE(s.cnt, 0)::int8 AS resolved \
                 FROM generate_series(0, 6) AS g(n) \
                 LEFT JOIN ( \
                     SELECT t.created_at::date AS d, COUNT(*) AS cnt FROM tickets t \
                     WHERE t.ticket_type = 'INCIDENT' AND t.created_at::date >= CURRENT_DATE - 6",
            );
            if let Some(actor) = scope {
                qb.push(" AND ");
                super::tickets::push_ticket_visibility_scope(&mut qb, "t", actor);
            }
            qb.push(
                " GROUP BY 1 \
                ) i ON i.d = (CURRENT_DATE - 6 + g.n) \
                LEFT JOIN ( \
                    SELECT t.created_at::date AS d, COUNT(*) AS cnt FROM tickets t \
                    WHERE t.ticket_type IN ('SERVICE_REQUEST', 'REQUEST') AND t.created_at::date >= CURRENT_DATE - 6",
            );
            if let Some(actor) = scope {
                qb.push(" AND ");
                super::tickets::push_ticket_visibility_scope(&mut qb, "t", actor);
            }
            qb.push(
                " GROUP BY 1 \
                ) r ON r.d = (CURRENT_DATE - 6 + g.n) \
                LEFT JOIN ( \
                    SELECT a.created_at::date AS d, COUNT(*) AS cnt FROM audit_logs a \
                    JOIN tickets t ON t.id = a.target_id \
                    WHERE a.action = 'TICKET_STATUS' AND a.target_type = 'ticket' \
                      AND (a.diff->>'to' = 'RESOLVED' \
                           OR (a.diff->>'to' = 'CLOSED' AND a.diff->>'from' IS DISTINCT FROM 'RESOLVED')) \
                      AND a.created_at::date >= CURRENT_DATE - 6",
            );
            if let Some(actor) = scope {
                qb.push(" AND ");
                super::tickets::push_ticket_visibility_scope(&mut qb, "t", actor);
            }
            qb.push(" GROUP BY 1) s ON s.d = (CURRENT_DATE - 6 + g.n) ORDER BY g.n");
            qb.build_query_as::<(String, i64, i64, i64)>()
                .fetch_all(&state.pool)
                .await?
        }
        "30d" => {
            let mut qb = QueryBuilder::<Postgres>::new(
                "SELECT 'Wk ' || (g.w + 1) AS day, \
                        COALESCE(i.cnt, 0)::int8 AS incidents, \
                        COALESCE(r.cnt, 0)::int8 AS requests, \
                        COALESCE(s.cnt, 0)::int8 AS resolved \
                 FROM generate_series(0, 3) AS g(w) \
                 LEFT JOIN ( \
                     SELECT ((t.created_at::date - (CURRENT_DATE - 27)) / 7) AS w, COUNT(*) AS cnt \
                     FROM tickets t \
                     WHERE t.ticket_type = 'INCIDENT' AND t.created_at::date >= CURRENT_DATE - 27",
            );
            if let Some(actor) = scope {
                qb.push(" AND ");
                super::tickets::push_ticket_visibility_scope(&mut qb, "t", actor);
            }
            qb.push(
                " GROUP BY 1 \
                ) i ON i.w = g.w \
                LEFT JOIN ( \
                    SELECT ((t.created_at::date - (CURRENT_DATE - 27)) / 7) AS w, COUNT(*) AS cnt \
                    FROM tickets t \
                    WHERE t.ticket_type IN ('SERVICE_REQUEST', 'REQUEST') AND t.created_at::date >= CURRENT_DATE - 27",
            );
            if let Some(actor) = scope {
                qb.push(" AND ");
                super::tickets::push_ticket_visibility_scope(&mut qb, "t", actor);
            }
            qb.push(
                " GROUP BY 1 \
                ) r ON r.w = g.w \
                LEFT JOIN ( \
                    SELECT ((a.created_at::date - (CURRENT_DATE - 27)) / 7) AS w, COUNT(*) AS cnt \
                    FROM audit_logs a \
                    JOIN tickets t ON t.id = a.target_id \
                    WHERE a.action = 'TICKET_STATUS' AND a.target_type = 'ticket' \
                      AND (a.diff->>'to' = 'RESOLVED' \
                           OR (a.diff->>'to' = 'CLOSED' AND a.diff->>'from' IS DISTINCT FROM 'RESOLVED')) \
                      AND a.created_at::date >= CURRENT_DATE - 27",
            );
            if let Some(actor) = scope {
                qb.push(" AND ");
                super::tickets::push_ticket_visibility_scope(&mut qb, "t", actor);
            }
            qb.push(" GROUP BY 1) s ON s.w = g.w ORDER BY g.w");
            qb.build_query_as::<(String, i64, i64, i64)>()
                .fetch_all(&state.pool)
                .await?
        }
        _ => {
            return Err(AppError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "range must be one of: 7d, 30d",
            ));
        }
    };

    let points = rows
        .into_iter()
        .map(|(day, incidents, requests, resolved)| VelocityPoint {
            day,
            incidents,
            requests,
            resolved,
        })
        .collect();

    Ok(Json(VelocityResponse {
        range: range.to_string(),
        points,
    }))
}

/// R4-CT-02 (#320) DB-backed test: EMPLOYEE ticket metrics count only visible
/// tickets; staff see global. TEST_DATABASE_URL-with-skip pattern.
#[cfg(test)]
mod tests {
    use super::*;
    use axum::extract::Extension as AxExtension;
    use sqlx::postgres::PgPoolOptions;

    const DEFAULT_TEST_DB_URL: &str = "postgres://itms_test:testpw_r4@127.0.0.1:55434/itms_test";

    async fn test_pool() -> Option<sqlx::PgPool> {
        let url = std::env::var("TEST_DATABASE_URL").unwrap_or_else(|_| DEFAULT_TEST_DB_URL.to_string());
        match PgPoolOptions::new().max_connections(5).connect(&url).await {
            Ok(pool) => {
                sqlx::migrate!("./migrations").run(&pool).await.expect("test DB migrations must apply");
                Some(pool)
            }
            Err(e) => {
                eprintln!("r4 dashboard tests: skipping — no test DB at {url} ({e})");
                None
            }
        }
    }

    fn test_state(pool: sqlx::PgPool) -> AppState {
        AppState { pool, login_attempts: Default::default(), opencode_api_key: None }
    }

    async fn create_user(pool: &sqlx::PgPool, role: &str) -> Uuid {
        let email = format!("r4-ct02-{}@example.com", Uuid::new_v4().simple());
        sqlx::query_scalar(
            "INSERT INTO users (name, email, role, department, password_hash, active) \
             VALUES ('R4 CT02', $1, $2, 'IT', 'test-hash', TRUE) RETURNING id",
        )
        .bind(&email).bind(role).fetch_one(pool).await.unwrap()
    }

    async fn make_ticket(
        pool: &sqlx::PgPool, number: &str, requester: Uuid, priority: &str,
        sla_expr: &str,
    ) {
        let sql = format!(
            "INSERT INTO tickets (ticket_number, title, description, requester_id, status, priority, sla_due_at) \
             VALUES ($1, 'r4 ct02', 'd', $2, 'OPEN', $3, {sla_expr})"
        );
        sqlx::query(&sql).bind(number).bind(requester).bind(priority).execute(pool).await.unwrap();
    }

    #[tokio::test]
    async fn r4_dashboard_metrics_scoped_for_employee() {
        let Some(pool) = test_pool().await else { return };
        let emp = create_user(&pool, "EMPLOYEE").await;
        let other = create_user(&pool, "EMPLOYEE").await;
        let staff = create_user(&pool, "AGENT").await;
        let uniq = Uuid::new_v4().simple().to_string();
        // emp: 2 OPEN (1 HIGH overdue, 1 LOW future due)
        make_ticket(&pool, &format!("INC-R4E{uniq}0"), emp, "HIGH", "NOW() - INTERVAL '1 hour'").await;
        make_ticket(&pool, &format!("INC-R4E{uniq}1"), emp, "LOW", "NOW() + INTERVAL '2 days'").await;
        // other: 3 OPEN HIGH overdue — must not leak into emp metrics
        for i in 0..3 {
            make_ticket(&pool, &format!("INC-R4O{uniq}{i}"), other, "HIGH", "NOW() - INTERVAL '1 hour'").await;
        }

        let emp_metrics = metrics(
            State(test_state(pool.clone())),
            AxExtension(emp),
            AxExtension("EMPLOYEE".to_string()),
        ).await.unwrap().0;
        assert_eq!(2, emp_metrics.open_tickets, "emp open = own visible only");
        assert_eq!(1, emp_metrics.high_priority_count);
        assert_eq!(1, emp_metrics.overdue_tickets);
        let bucket_sum: i64 = emp_metrics.tickets_by_priority.iter().map(|b| b.count).sum();
        assert_eq!(2, bucket_sum, "priority buckets scoped too");
        assert_eq!(emp_metrics.open_tickets, bucket_sum);

        let staff_metrics = metrics(
            State(test_state(pool.clone())),
            AxExtension(staff),
            AxExtension("AGENT".to_string()),
        ).await.unwrap().0;
        assert!(staff_metrics.open_tickets >= emp_metrics.open_tickets + 3,
            "staff sees global incl. other's 3 (staff={} emp={})", staff_metrics.open_tickets, emp_metrics.open_tickets);
        assert!(staff_metrics.overdue_tickets >= emp_metrics.overdue_tickets + 3);
    }

    /// Devices-in-service definition (Opus audit #2): ASSIGNED only —
    /// IN_STOCK / MAINTENANCE / RETIRED marker assets must not move the
    /// count (before the fix the Dashboard derived "all except RETIRED"
    /// client-side and counted shelf stock as in service).
    #[tokio::test]
    async fn devices_in_service_counts_assigned_only() {
        let Some(pool) = test_pool().await else { return };
        let emp = create_user(&pool, "EMPLOYEE").await;
        let staff = create_user(&pool, "AGENT").await;
        let uniq = Uuid::new_v4().simple().to_string();
        let uniq = &uniq[..8]; // asset_tag is VARCHAR(50)
        let state = test_state(pool.clone());

        let before = metrics(
            State(state.clone()),
            AxExtension(staff),
            AxExtension("AGENT".to_string()),
        )
        .await
        .unwrap()
        .0
        .devices_in_service;

        for (status, assignee) in [
            ("ASSIGNED", Some(emp)),
            ("IN_STOCK", None),
            ("MAINTENANCE", None),
            ("RETIRED", None),
        ] {
            sqlx::query(
                "INSERT INTO assets (asset_tag, name, category, serial_number, status, assigned_to_user_id) \
                 VALUES ($1, $2, 'LAPTOP', $3, $4, $5)",
            )
            .bind(format!("AST-DIS{uniq}-{status}"))
            .bind(format!("dis device {status}"))
            .bind(format!("DIS-{uniq}-{status}"))
            .bind(status)
            .bind(assignee)
            .execute(&pool)
            .await
            .unwrap();
        }

        let after = metrics(
            State(state.clone()),
            AxExtension(staff),
            AxExtension("AGENT".to_string()),
        )
        .await
        .unwrap()
        .0
        .devices_in_service;
        assert_eq!(after - before, 1, "only the ASSIGNED marker is in service");

        sqlx::query("DELETE FROM assets WHERE asset_tag LIKE $1")
            .bind(format!("AST-DIS{uniq}%"))
            .execute(&pool)
            .await
            .unwrap();
    }

    async fn velocity_resolved(pool: sqlx::PgPool, actor: Uuid, range: &str) -> Vec<i64> {
        velocity_sums(pool, actor, "EMPLOYEE", range).await.2
    }

    /// (incidents, requests, resolved) point-vecs for one actor/role.
    async fn velocity_sums(
        pool: sqlx::PgPool, actor: Uuid, role: &str, range: &str,
    ) -> (Vec<i64>, Vec<i64>, Vec<i64>) {
        let out = velocity(
            State(test_state(pool)),
            AxExtension(actor),
            AxExtension(role.to_string()),
            Query(VelocityParams { range: Some(range.to_string()) }),
        ).await.unwrap().0;
        (
            out.points.iter().map(|p| p.incidents).collect(),
            out.points.iter().map(|p| p.requests).collect(),
            out.points.iter().map(|p| p.resolved).collect(),
        )
    }

    /// R4-LG-03 (#326): IN_PROGRESS→RESOLVED on day-6 plus RESOLVED→CLOSED on
    /// day-5 is ONE resolution, while a direct OPEN→CLOSED on day-5 still
    /// counts. Deltas are taken per-bucket because the scratch DB is shared
    /// and persists across runs.
    #[tokio::test]
    async fn r4_velocity_resolved_then_closed_counts_once() {
        let Some(pool) = test_pool().await else { return };
        let req = create_user(&pool, "EMPLOYEE").await;
        let uniq = Uuid::new_v4().simple().to_string();

        let before7 = velocity_resolved(pool.clone(), req, "7d").await;
        let before30 = velocity_resolved(pool.clone(), req, "30d").await;

        // Ticket A: resolved day-6, closed day-5 (one lifecycle).
        let a: Uuid = sqlx::query_scalar(
            "INSERT INTO tickets (ticket_number, title, description, requester_id, status) \
             VALUES ($1, 'r4 lg03 a', 'd', $2, 'CLOSED') RETURNING id",
        )
        .bind(format!("INC-LG3A{uniq}")).bind(req).fetch_one(&pool).await.unwrap();
        // Ticket B: direct OPEN→CLOSED on day-5.
        let b: Uuid = sqlx::query_scalar(
            "INSERT INTO tickets (ticket_number, title, description, requester_id, status) \
             VALUES ($1, 'r4 lg03 b', 'd', $2, 'CLOSED') RETURNING id",
        )
        .bind(format!("INC-LG3B{uniq}")).bind(req).fetch_one(&pool).await.unwrap();

        for (tid, from, to, days_ago) in [
            (a, "IN_PROGRESS", "RESOLVED", 6),
            (a, "RESOLVED", "CLOSED", 5),
            (b, "OPEN", "CLOSED", 5),
        ] {
            sqlx::query(
                "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff, created_at) \
                 VALUES ($1, 'TICKET_STATUS', 'ticket', $2, $3, CURRENT_DATE - $4)",
            )
            .bind(req).bind(tid)
            .bind(serde_json::json!({"from": from, "to": to}))
            .bind(days_ago)
            .execute(&pool).await.unwrap();
        }

        let after7 = velocity_resolved(pool.clone(), req, "7d").await;
        assert_eq!(7, after7.len());
        let d0 = after7[0] - before7[0];
        let d1 = after7[1] - before7[1];
        assert_eq!(1, d0, "day-6: the RESOLVED transition counts once");
        assert_eq!(1, d1, "day-5: RESOLVED→CLOSED adds nothing, direct OPEN→CLOSED counts once");
        let total_after: i64 = after7.iter().sum();
        let total_before: i64 = before7.iter().sum();
        assert_eq!(2, total_after - total_before, "two lifecycles = two resolved points in 7d");

        let after30 = velocity_resolved(pool.clone(), req, "30d").await;
        assert_eq!(4, after30.len());
        let w_after: i64 = after30.iter().sum();
        let w_before: i64 = before30.iter().sum();
        assert_eq!(2, w_after - w_before, "two lifecycles = two resolved points in 30d");
    }

    /// GL-TKT-BE-03 (#347): EMPLOYEE velocity counts only visible tickets
    /// (incidents, requests, AND resolved via the joined scope); staff see the
    /// global delta. Deltas per-bucket because the scratch DB is shared.
    #[tokio::test]
    async fn gl_tkt_be03_velocity_scoped_for_employee() {
        let Some(pool) = test_pool().await else { return };
        let emp = create_user(&pool, "EMPLOYEE").await;
        let other = create_user(&pool, "EMPLOYEE").await;
        let staff = create_user(&pool, "AGENT").await;
        let uniq = Uuid::new_v4().simple().to_string();

        let sum = |v: &[i64]| v.iter().sum::<i64>();
        let (b_inc, b_req, b_res) = velocity_sums(pool.clone(), emp, "EMPLOYEE", "7d").await;
        let (bs_inc, bs_req, bs_res) = velocity_sums(pool.clone(), staff, "AGENT", "7d").await;

        // emp-visible today: 1 INCIDENT + 1 SERVICE_REQUEST + 1 resolved audit;
        // other-only today: 1 INCIDENT + 1 resolved audit (must not count for emp).
        let emp_tid: Uuid = sqlx::query_scalar(
            "INSERT INTO tickets (ticket_number, title, description, requester_id, ticket_type, status) \
             VALUES ($1, 'gl be03 emp inc', 'd', $2, 'INCIDENT', 'RESOLVED') RETURNING id",
        )
        .bind(format!("INC-BE03E{uniq}")).bind(emp).fetch_one(&pool).await.unwrap();
        let other_tid: Uuid = sqlx::query_scalar(
            "INSERT INTO tickets (ticket_number, title, description, requester_id, ticket_type, status) \
             VALUES ($1, 'gl be03 other inc', 'd', $2, 'INCIDENT', 'RESOLVED') RETURNING id",
        )
        .bind(format!("INC-BE03O{uniq}")).bind(other).fetch_one(&pool).await.unwrap();
        sqlx::query(
            "INSERT INTO tickets (ticket_number, title, description, requester_id, ticket_type, status) \
             VALUES ($1, 'gl be03 emp req', 'd', $2, 'SERVICE_REQUEST', 'OPEN')",
        )
        .bind(format!("REQ-BE03E{uniq}")).bind(emp).execute(&pool).await.unwrap();
        for (tid, actor) in [(emp_tid, emp), (other_tid, other)] {
            sqlx::query(
                "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff) \
                 VALUES ($1, 'TICKET_STATUS', 'ticket', $2, $3)",
            )
            .bind(actor).bind(tid)
            .bind(serde_json::json!({"from": "IN_PROGRESS", "to": "RESOLVED"}))
            .execute(&pool).await.unwrap();
        }

        let (a_inc, a_req, a_res) = velocity_sums(pool.clone(), emp, "EMPLOYEE", "7d").await;
        assert_eq!(1, sum(&a_inc) - sum(&b_inc), "emp incidents: only own ticket");
        assert_eq!(1, sum(&a_req) - sum(&b_req), "emp requests: only own ticket");
        assert_eq!(1, sum(&a_res) - sum(&b_res), "emp resolved: only own ticket's audit row");

        let (as_inc, as_req, as_res) = velocity_sums(pool.clone(), staff, "AGENT", "7d").await;
        assert_eq!(2, sum(&as_inc) - sum(&bs_inc), "staff incidents: global incl. other's");
        assert_eq!(1, sum(&as_req) - sum(&bs_req), "staff requests: global");
        assert_eq!(2, sum(&as_res) - sum(&bs_res), "staff resolved: global incl. other's");
    }
}

/// R3-OPS-25 (#292): invalid `?range=` is 422 (tickets parity), not 400.
/// DB-free: the invalid arm returns before any query runs.
#[cfg(test)]
mod r3_ops25_tests {
    use super::*;
    use axum::extract::Query;
    use axum::Extension;

    #[tokio::test]
    async fn invalid_range_is_422() {
        let pool = sqlx::postgres::PgPoolOptions::new()
            .max_connections(1)
            .connect_lazy("postgres://localhost/itms_unit_test")
            .expect("lazy pool");
        let state = AppState {
            pool,
            login_attempts: Default::default(),
            opencode_api_key: None,
        };
        let err = velocity(
            State(state),
            Extension(Uuid::new_v4()),
            Extension("ADMIN".to_string()),
            Query(VelocityParams {
                range: Some("bogus".to_string()),
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(err.status, axum::http::StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "range must be one of: 7d, 30d");
    }
}
