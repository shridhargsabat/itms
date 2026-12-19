// #49: repeat-incident detection (problem-lite). Groups tickets by normalized
// title + asset to surface recurring issues. NO problem records — report only.
use axum::{extract::{Extension, Query, State}, Json};
use chrono::{Duration, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, QueryBuilder};
use uuid::Uuid;

use super::AppError;
use crate::db::AppState;

#[derive(Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct RepeatIncident {
    title: String,
    ticket_type: String,
    count: i64,
    last_at: chrono::DateTime<Utc>,
    asset_tag: Option<String>,
    asset_id: Option<Uuid>,
    ticket_numbers: Vec<String>,
}

#[derive(Deserialize)]
pub struct RepeatParams {
    days: Option<i64>,
    min_count: Option<i64>,
    ticket_type: Option<String>,
}

/// GET /reports/repeat-incidents?days=90&min_count=2&ticket_type=
/// Groups OPEN+CLOSED tickets by lower(trim(title)) + asset; surfaces the
/// top recurring patterns (P2, problem-lite).
pub async fn repeat_incidents(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Extension(role): Extension<String>,
    Query(params): Query<RepeatParams>,
) -> Result<Json<Vec<RepeatIncident>>, AppError> {
    let days = params.days.unwrap_or(90).clamp(7, 730);
    let min_count = params.min_count.unwrap_or(2).clamp(2, 50);
    let mut qb = QueryBuilder::new(
        "SELECT lower(btrim(title)) AS title, mode() WITHIN GROUP (ORDER BY t.ticket_type) AS ticket_type, \
         COUNT(*) AS count, MAX(t.created_at) AS last_at, a.asset_tag, t.asset_id, \
         ARRAY_AGG(t.ticket_number ORDER BY t.created_at DESC) AS ticket_numbers \
         FROM tickets t LEFT JOIN assets a ON a.id = t.asset_id",
    );
    qb.push(" WHERE t.created_at >= NOW() - make_interval(days => ")
        .push_bind(days as i32)
        .push(")")
        .push(" AND btrim(title) <> ''");
    if let Some(tt) = params.ticket_type.as_deref().map(str::trim).filter(|s| !s.is_empty() && *s != "ALL") {
        // TBE-34: normalize like the ticket list (was case-sensitive exact).
        let normalized = super::tickets::normalize_ticket_type(Some(tt));
        if normalized == "SERVICE_REQUEST" {
            // Match historical 'REQUEST' rows too.
            qb.push(" AND t.ticket_type IN ('SERVICE_REQUEST', 'REQUEST')");
        } else {
            qb.push(" AND t.ticket_type = ").push_bind(normalized);
        }
    }
    // R4-BE-02 (#316): non-staff only aggregate over tickets visible to them
    // (same predicate as the ticket list, incl. mentioned — #315), so other
    // users' titles/numbers never leak through shared-title groups. Staff see
    // all rows. Aggregates are recomputed over the scoped rows by GROUP BY.
    if !super::auth::is_staff_role(&role) {
        qb.push(" AND ");
        super::tickets::push_ticket_visibility_scope(&mut qb, "t", actor_id);
    }
    qb.push(" GROUP BY lower(btrim(title)), t.asset_id, a.asset_tag \
             HAVING COUNT(*) >= ")
        .push_bind(min_count)
        .push(" ORDER BY count DESC, last_at DESC LIMIT 50");
    let rows = qb.build_query_as::<RepeatIncident>().fetch_all(&state.pool).await?;
    Ok(Json(rows))
}

/// R4-BE-02 (#316) DB-backed tests: non-staff repeat-incidents are scoped to
/// visible tickets; staff see all. TEST_DATABASE_URL-with-skip pattern.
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
                eprintln!("r4 reports tests: skipping — no test DB at {url} ({e})");
                None
            }
        }
    }

    fn test_state(pool: sqlx::PgPool) -> AppState {
        AppState { pool, login_attempts: Default::default(), opencode_api_key: None }
    }

    async fn create_user(pool: &sqlx::PgPool, role: &str) -> Uuid {
        let email = format!("r4-be02-{}@example.com", Uuid::new_v4().simple());
        sqlx::query_scalar(
            "INSERT INTO users (name, email, role, department, password_hash, active) \
             VALUES ('R4 BE02', $1, $2, 'IT', 'test-hash', TRUE) RETURNING id",
        )
        .bind(&email).bind(role).fetch_one(pool).await.unwrap()
    }

    async fn make_ticket(pool: &sqlx::PgPool, number: &str, title: &str, requester: Uuid) {
        sqlx::query(
            "INSERT INTO tickets (ticket_number, title, description, requester_id) VALUES ($1, $2, 'd', $3)",
        )
        .bind(number).bind(title).bind(requester).execute(pool).await.unwrap();
    }

    async fn call(pool: &sqlx::PgPool, actor: Uuid, role: &str) -> Vec<RepeatIncident> {
        let out = repeat_incidents(
            State(test_state(pool.clone())),
            AxExtension(actor),
            AxExtension(role.to_string()),
            Query(RepeatParams { days: Some(90), min_count: Some(2), ticket_type: None }),
        )
        .await
        .unwrap();
        out.0
    }

    #[tokio::test]
    async fn r4_repeat_incidents_scoped_for_employee() {
        let Some(pool) = test_pool().await else { return };
        let owner_a = create_user(&pool, "EMPLOYEE").await;
        let owner_b = create_user(&pool, "EMPLOYEE").await;
        let outsider = create_user(&pool, "EMPLOYEE").await;
        let staff = create_user(&pool, "AGENT").await;
        let uniq = Uuid::new_v4().simple().to_string();
        let title_a = format!("shared-a-{uniq}");
        let title_b = format!("shared-b-{uniq}");
        for i in 0..2 {
            make_ticket(&pool, &format!("INC-R4A{uniq}{i}"), &title_a, owner_a).await;
            make_ticket(&pool, &format!("INC-R4B{uniq}{i}"), &title_b, owner_b).await;
        }

        let for_a = call(&pool, owner_a, "EMPLOYEE").await;
        assert!(for_a.iter().any(|r| r.title == title_a && r.count == 2), "owner sees own group");
        assert!(!for_a.iter().any(|r| r.title == title_b), "owner must not see other user's group");

        let for_outsider = call(&pool, outsider, "EMPLOYEE").await;
        assert!(!for_outsider.iter().any(|r| r.title == title_a || r.title == title_b),
            "unrelated employee sees neither group");

        let for_staff = call(&pool, staff, "AGENT").await;
        assert!(for_staff.iter().any(|r| r.title == title_a && r.count == 2), "staff sees group a");
        assert!(for_staff.iter().any(|r| r.title == title_b && r.count == 2), "staff sees group b");
    }
}
