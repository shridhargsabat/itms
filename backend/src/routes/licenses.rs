// License/software seat tracking (P0-2, issue #38).
// Register (vendor, seats, expiry, cost), per-seat assign/revoke, seats-vs-used
// utilization, 90/60/30-day expiry alerts (same bucket pattern as warranty).

use axum::{
    extract::{Extension, Path, Query, State},
    http::StatusCode,
    response::Json,
    routing::{get, patch, post},
    Router,
};
use serde::Deserialize;
use serde_json::json;
use sqlx::{PgConnection, Postgres, QueryBuilder};
use uuid::Uuid;

use crate::{
    audit::write,
    db::AppState,
    models::{
        AssignSeatRequest, CreateLicenseRequest, License, LicenseAllocation, UpdateLicenseRequest,
    },
};
use super::AppError;

/// GL-INV-BE-07 (#346): money must be finite and non-negative.
fn invalid_money(v: f64) -> bool {
    !v.is_finite() || v < 0.0
}

fn validate_money(field: &str, v: Option<f64>) -> Result<(), AppError> {
    if let Some(v) = v {
        if invalid_money(v) {
            return Err(AppError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                format!("{field} must be >= 0"),
            ));
        }
    }
    Ok(())
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/", get(list_licenses).post(create_license))
        .route("/{id}", get(get_license).patch(update_license).delete(delete_license))
        .route("/{id}/assign", post(assign_seat))
        .route("/{id}/revoke", post(revoke_seat))
        .route("/alerts", get(license_alerts))
        .route_layer(axum::middleware::from_fn(crate::routes::auth::require_admin))
}

const LICENSE_SELECT: &str = "SELECT l.id, l.name, l.vendor, l.license_type, l.seats_total, \
    (SELECT COUNT(*) FROM license_allocations a WHERE a.license_id = l.id AND a.revoked_at IS NULL) AS seats_used, \
    l.cost_per_seat, l.cost_total, l.currency, l.expiry_date, l.renewal_cost, l.notes, l.active, \
    l.created_at, l.updated_at FROM licenses l";

#[derive(Deserialize)]
pub struct LicenseQuery {
    pub search: Option<String>,
    pub scope: Option<String>, // all | expired | expiring (90d)
    pub include_inactive: Option<bool>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

/// R3-OPS-03: shared WHERE builder for the data + count queries. Every
/// caller-controlled value is BOUND — `qb.sql()` never contains user text.
/// Pure over &LicenseQuery so tests assert the SQL shape without a database.
fn push_license_filters<'a>(
    qb: &mut QueryBuilder<'a, Postgres>,
    q: &'a LicenseQuery,
) -> Result<(), AppError> {
    qb.push(" WHERE 1 = 1");
    if q.include_inactive != Some(true) {
        qb.push(" AND l.active = TRUE");
    }
    if let Some(s) = q.search.as_deref() {
        // TBE-11 escape + bind (same helper as tickets.rs): LIKE wildcards
        // neutralized, quotes never reach SQL text.
        let pat = format!("%{}%", super::tickets::escape_like(s));
        qb.push(" AND (l.name ILIKE ")
            .push_bind(pat.clone())
            .push(" ESCAPE '\\'");
        qb.push(" OR COALESCE(l.vendor, '') ILIKE ")
            .push_bind(pat)
            .push(" ESCAPE '\\'");
        qb.push(")");
    }
    match q.scope.as_deref() {
        Some("expired") => {
            qb.push(" AND l.expiry_date IS NOT NULL AND l.expiry_date < CURRENT_DATE");
        }
        Some("expiring") => {
            qb.push(
                " AND l.expiry_date IS NOT NULL AND l.expiry_date >= CURRENT_DATE \
                   AND l.expiry_date <= CURRENT_DATE + 90",
            );
        }
        Some("all") | None => {}
        Some(_) => {
            return Err(AppError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "scope must be all, expired or expiring",
            ))
        }
    }
    Ok(())
}

async fn list_licenses(
    State(state): State<AppState>,
    Query(q): Query<LicenseQuery>,
) -> Result<impl axum::response::IntoResponse, AppError> {
    let pool = &state.pool;

    // WHERE fragment is shared by the data query and the count query so the
    // X-Total-Count header always matches the filtered result set.
    // R3-OPS-03: every filter is BOUND via QueryBuilder — no caller text is
    // interpolated into SQL (`?search=` was injectable).
    let mut qb: QueryBuilder<Postgres> = QueryBuilder::new(LICENSE_SELECT);
    let mut cqb: QueryBuilder<Postgres> = QueryBuilder::new("SELECT COUNT(*) FROM licenses l");
    push_license_filters(&mut qb, &q)?;
    push_license_filters(&mut cqb, &q)?;

    let total: i64 = cqb.build_query_scalar().fetch_one(pool).await?;

    qb.push(" ORDER BY l.expiry_date ASC NULLS LAST, l.name");
    let (limit, offset) = crate::pagination::page_params(q.limit, q.offset);
    crate::pagination::push_pagination(&mut qb, Some(limit.unwrap_or(100)), offset);

    let rows = qb.build().fetch_all(pool).await?;
    let licenses = rows
        .iter()
        .map(|r| sqlx::FromRow::from_row(r).unwrap())
        .collect::<Vec<License>>();
    Ok((crate::pagination::total_header(total), Json(licenses)))
}

#[derive(Deserialize)]
pub struct AlertsQuery {
    pub scope: Option<String>, // all | expired | expiring
}

/// 90/60/30-day expiry buckets (mirrors warranty alerts).
async fn license_alerts(
    State(state): State<AppState>,
    Query(q): Query<AlertsQuery>,
) -> Result<Json<serde_json::Value>, AppError> {
    let pool = &state.pool;
    let scope = q.scope.as_deref().unwrap_or("all");
    if !matches!(scope, "all" | "expired" | "expiring") {
        return Err(AppError::new(StatusCode::UNPROCESSABLE_ENTITY, "scope must be all, expired or expiring"));
    }
    let expired = sqlx::query_as::<_, License>(&format!(
        "{LICENSE_SELECT} WHERE l.active = TRUE AND l.expiry_date IS NOT NULL \
         AND l.expiry_date < CURRENT_DATE ORDER BY l.expiry_date"
    ))
    .fetch_all(pool)
    .await?;
    let expiring = sqlx::query_as::<_, License>(&format!(
        "{LICENSE_SELECT} WHERE l.active = TRUE AND l.expiry_date IS NOT NULL \
         AND l.expiry_date >= CURRENT_DATE AND l.expiry_date <= CURRENT_DATE + 90 \
         ORDER BY l.expiry_date"
    ))
    .fetch_all(pool)
    .await?;

    let bucket = |days: i32| -> Vec<License> {
        expiring
            .iter()
            .filter(|l| {
                l.expiry_date
                    .map(|d| d <= chrono::Utc::now().date_naive() + chrono::Days::new(days as u64))
                    .unwrap_or(false)
            })
            .cloned()
            .collect()
    };

    let payload = json!({
        "expired": if scope == "all" || scope == "expired" { expired } else { vec![] },
        "expiring_30": if scope == "all" || scope == "expiring" { bucket(30) } else { vec![] },
        "expiring_60": if scope == "all" || scope == "expiring" { bucket(60) } else { vec![] },
        "expiring_90": if scope == "all" || scope == "expiring" { bucket(90) } else { vec![] },
    });
    Ok(Json(payload))
}

async fn get_license(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<Json<serde_json::Value>, AppError> {
    let pool = &state.pool;
    let lic: Option<License> =
        sqlx::query_as(&format!("{LICENSE_SELECT} WHERE l.id = $1"))
            .bind(id)
            .fetch_optional(pool)
            .await?;
    let Some(lic) = lic else {
        return Err(AppError::not_found("license not found"));
    };
    let allocations: Vec<LicenseAllocation> = sqlx::query_as(
        "SELECT a.id, a.license_id, a.user_id, a.assigned_at, a.revoked_at, \
                u.name AS user_name, u.email AS user_email \
         FROM license_allocations a JOIN users u ON u.id = a.user_id \
         WHERE a.license_id = $1 AND a.revoked_at IS NULL \
         ORDER BY a.assigned_at",
    )
    .bind(id)
    .fetch_all(pool)
    .await?;
    Ok(Json(json!({ "license": lic, "allocations": allocations })))
}

async fn create_license(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Json(body): Json<CreateLicenseRequest>,
) -> Result<(StatusCode, Json<License>), AppError> {
    let pool = &state.pool;
    let name = body.name.trim();
    if name.is_empty() {
        return Err(AppError::new(StatusCode::UNPROCESSABLE_ENTITY, "name is required"));
    }
    let lt = body.license_type.trim().to_uppercase();
    if !matches!(lt.as_str(), "SUBSCRIPTION" | "PERPETUAL" | "OPEN_SOURCE") {
        return Err(AppError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "license_type must be SUBSCRIPTION, PERPETUAL or OPEN_SOURCE",
        ));
    }
    if body.seats_total < 0 {
        return Err(AppError::new(StatusCode::UNPROCESSABLE_ENTITY, "seats_total must be >= 0"));
    }
    // GL-INV-BE-07 (#346): negative money on create → 422.
    validate_money("cost_per_seat", body.cost_per_seat)?;
    validate_money("cost_total", body.cost_total)?;
    validate_money("renewal_cost", body.renewal_cost)?;
    let currency = if body.currency.trim().is_empty() {
        "INR".to_string()
    } else {
        body.currency.trim().to_uppercase()
    };

    let lic = sqlx::query_as::<_, License>(
        "INSERT INTO licenses \
            (name, vendor, license_type, seats_total, cost_per_seat, cost_total, currency, expiry_date, renewal_cost, notes) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) \
         RETURNING id, name, vendor, license_type, seats_total, 0::bigint AS seats_used, \
                   cost_per_seat, cost_total, currency, expiry_date, renewal_cost, notes, active, created_at, updated_at",
    )
    .bind(name)
    .bind(body.vendor.as_deref().map(str::trim))
    .bind(lt)
    .bind(body.seats_total)
    .bind(body.cost_per_seat)
    .bind(body.cost_total)
    .bind(currency)
    .bind(body.expiry_date)
    .bind(body.renewal_cost)
    .bind(body.notes)
    .fetch_one(pool)
    .await?;

    write(
        pool,
        Some(actor_id),
        "LICENSE_CREATE",
        "license",
        lic.id,
        json!({"name": name, "seats": lic.seats_total, "type": lic.license_type}),
    )
    .await?;
    Ok((StatusCode::CREATED, Json(lic)))
}

async fn update_license(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Path(id): Path<Uuid>,
    Json(body): Json<UpdateLicenseRequest>,
) -> Result<Json<License>, AppError> {
    let pool = &state.pool;
    let exists =
        sqlx::query_as::<_, (String,)>("SELECT name FROM licenses WHERE id = $1")
            .bind(id)
            .fetch_optional(pool)
            .await?
            .ok_or_else(|| AppError::not_found("license not found"))?;

    // R3-OPS-09 (#238): apply the create-side validations on update —
    // a bogus license_type hit the DB CHECK as a 500, and an empty name
    // was stored verbatim. Both are 422 here, messages as on create.
    if let Some(name) = body.name.as_deref() {
        if name.trim().is_empty() {
            return Err(AppError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "name is required",
            ));
        }
    }
    if let Some(lt) = body.license_type.as_deref() {
        let lt = lt.trim().to_uppercase();
        if !matches!(lt.as_str(), "SUBSCRIPTION" | "PERPETUAL" | "OPEN_SOURCE") {
            return Err(AppError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "license_type must be SUBSCRIPTION, PERPETUAL or OPEN_SOURCE",
            ));
        }
    }

    // seats_total must never drop below currently-assigned count
    if let Some(seats) = body.seats_total {
        let used: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM license_allocations WHERE license_id = $1 AND revoked_at IS NULL",
        )
        .bind(id)
        .fetch_one(pool)
        .await?;
        if seats < used as i32 {
            return Err(AppError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                format!("cannot reduce seats below {used} assigned"),
            ));
        }
    }

    // GL-INV-BE-07 (#346): negative money on update → 422 (null = clear, ok).
    validate_money("cost_per_seat", body.cost_per_seat.flatten())?;
    validate_money("cost_total", body.cost_total.flatten())?;
    validate_money("renewal_cost", body.renewal_cost.flatten())?;

    let lic = sqlx::query_as::<_, License>(
        "UPDATE licenses SET \
            name = COALESCE($2, name), \
            vendor = CASE WHEN $3 THEN $4 ELSE COALESCE($4, vendor) END, \
            license_type = COALESCE($5, license_type), \
            seats_total = COALESCE($6, seats_total), \
            cost_per_seat = CASE WHEN $7 THEN $8 ELSE COALESCE($8, cost_per_seat) END, \
            cost_total = CASE WHEN $9 THEN $10 ELSE COALESCE($10, cost_total) END, \
            currency = COALESCE($11, currency), \
            expiry_date = CASE WHEN $12 THEN $13 ELSE COALESCE($13, expiry_date) END, \
            renewal_cost = CASE WHEN $14 THEN $15 ELSE COALESCE($15, renewal_cost) END, \
            notes = CASE WHEN $16 THEN $17 ELSE COALESCE($17, notes) END, \
            active = COALESCE($18, active), \
            updated_at = NOW() \
         WHERE id = $1 \
         RETURNING id, name, vendor, license_type, seats_total, \
                   (SELECT COUNT(*) FROM license_allocations a WHERE a.license_id = id AND a.revoked_at IS NULL) AS seats_used, \
                   cost_per_seat, cost_total, currency, expiry_date, renewal_cost, notes, active, created_at, updated_at",
    )
    .bind(id)
    .bind(body.name.as_deref().map(str::trim))
    .bind(body.vendor.is_some())
    .bind(body.vendor.flatten())
    .bind(body.license_type.as_deref().map(|t| t.trim().to_uppercase()))
    .bind(body.seats_total)
    .bind(body.cost_per_seat.is_some())
    .bind(body.cost_per_seat.flatten())
    .bind(body.cost_total.is_some())
    .bind(body.cost_total.flatten())
    .bind(body.currency.as_deref().map(|c| c.trim().to_uppercase()))
    .bind(body.expiry_date.is_some())
    .bind(body.expiry_date.flatten())
    .bind(body.renewal_cost.is_some())
    .bind(body.renewal_cost.flatten())
    .bind(body.notes.is_some())
    .bind(body.notes.flatten())
    .bind(body.active)
    .fetch_one(pool)
    .await?;

    write(
        pool,
        Some(actor_id),
        "LICENSE_UPDATE",
        "license",
        id,
        json!({"name": exists.0}),
    )
    .await?;
    Ok(Json(lic))
}

async fn delete_license(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, AppError> {
    let pool = &state.pool;
    let name =
        sqlx::query_as::<_, (String,)>("SELECT name FROM licenses WHERE id = $1")
            .bind(id)
            .fetch_optional(pool)
            .await?
            .ok_or_else(|| AppError::not_found("license not found"))?;
    sqlx::query("DELETE FROM licenses WHERE id = $1")
        .bind(id)
        .execute(pool)
        .await?;
    write(
        pool,
        Some(actor_id),
        "LICENSE_DELETE",
        "license",
        id,
        json!({"name": name.0}),
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Outcome of `allocate_seat_in_tx` (B5 #446): a fresh allocation, or the
/// existing active allocation id when the user already holds a seat
/// (callers decide: `assign_seat` maps it to 409, grant-seat idempotently).
pub(crate) enum AllocateSeatOutcome {
    Allocated(LicenseAllocation),
    AlreadyHeld(Uuid),
}

/// Shared seat-allocation core (B5 #446): the exact `assign_seat` rules —
/// license row locked FOR UPDATE (R3-OPS-23), active license, active user,
/// duplicate check, capacity check, insert + `LICENSE_ASSIGN` audit — run
/// inside the caller's transaction/connection. The duplicate check runs
/// before capacity so an already-held seat reports `AlreadyHeld` even on a
/// full license (both surface as 409 from `assign_seat`, as before).
pub(crate) async fn allocate_seat_in_tx(
    conn: &mut PgConnection,
    license_id: Uuid,
    user_id: Uuid,
    actor_id: Uuid,
) -> Result<AllocateSeatOutcome, AppError> {
    let lic = sqlx::query_as::<_, (String, i32, bool)>(
        "SELECT name, seats_total, active FROM licenses WHERE id = $1 FOR UPDATE",
    )
    .bind(license_id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| AppError::not_found("license not found"))?;

    // GL-INV-BE-05 (#346): seats cannot be assigned to an inactive license.
    if !lic.2 {
        return Err(AppError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "license is inactive",
        ));
    }

    let user_ok =
        sqlx::query_as::<_, (String,)>("SELECT name FROM users WHERE id = $1 AND active = TRUE")
            .bind(user_id)
            .fetch_optional(&mut *conn)
            .await?
            .ok_or_else(|| AppError::not_found("user not found or inactive"))?;

    let dup = sqlx::query_as::<_, (Uuid,)>(
        "SELECT id FROM license_allocations WHERE license_id = $1 AND user_id = $2 AND revoked_at IS NULL",
    )
    .bind(license_id)
    .bind(user_id)
    .fetch_optional(&mut *conn)
    .await?;
    if let Some((existing_id,)) = dup {
        return Ok(AllocateSeatOutcome::AlreadyHeld(existing_id));
    }

    let used: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM license_allocations WHERE license_id = $1 AND revoked_at IS NULL",
    )
    .bind(license_id)
    .fetch_one(&mut *conn)
    .await?;
    if used >= lic.1 as i64 {
        return Err(AppError::new(
            StatusCode::CONFLICT,
            format!("no seats left on {0} ({1}/{1} used)", lic.0, lic.1),
        ));
    }

    let alloc = sqlx::query_as::<_, LicenseAllocation>(
        "INSERT INTO license_allocations (license_id, user_id) VALUES ($1, $2) \
         RETURNING id, license_id, user_id, assigned_at, revoked_at, \
                   (SELECT name FROM users WHERE id = $2) AS user_name, \
                   (SELECT email FROM users WHERE id = $2) AS user_email",
    )
    .bind(license_id)
    .bind(user_id)
    .fetch_one(&mut *conn)
    .await?;

    write(
        &mut *conn,
        Some(actor_id),
        "LICENSE_ASSIGN",
        "license",
        license_id,
        json!({"name": lic.0, "user": user_ok.0}),
    )
    .await?;
    Ok(AllocateSeatOutcome::Allocated(alloc))
}

async fn assign_seat(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Path(id): Path<Uuid>,
    Json(body): Json<AssignSeatRequest>,
) -> Result<(StatusCode, Json<LicenseAllocation>), AppError> {
    let pool = &state.pool;
    // R3-OPS-23 (#252): seat count + insert must be serialized — take the
    // license row lock (SELECT … FOR UPDATE) inside one transaction so two
    // concurrent assigns on the last seat cannot both pass the count check.
    let mut tx = pool.begin().await?;
    let alloc = match allocate_seat_in_tx(&mut tx, id, body.user_id, actor_id).await? {
        AllocateSeatOutcome::Allocated(alloc) => alloc,
        AllocateSeatOutcome::AlreadyHeld(_) => {
            return Err(AppError::new(
                StatusCode::CONFLICT,
                "user already has a seat on this license",
            ));
        }
    };
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(alloc)))
}

async fn revoke_seat(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Path(id): Path<Uuid>,
    Json(body): Json<AssignSeatRequest>,
) -> Result<Json<LicenseAllocation>, AppError> {
    let pool = &state.pool;
    let lic =
        sqlx::query_as::<_, (String,)>("SELECT name FROM licenses WHERE id = $1")
            .bind(id)
            .fetch_optional(pool)
            .await?
            .ok_or_else(|| AppError::not_found("license not found"))?;

    let alloc = sqlx::query_as::<_, LicenseAllocation>(
        "UPDATE license_allocations SET revoked_at = NOW() \
         WHERE license_id = $1 AND user_id = $2 AND revoked_at IS NULL \
         RETURNING id, license_id, user_id, assigned_at, revoked_at, \
                   (SELECT name FROM users WHERE id = $2) AS user_name, \
                   (SELECT email FROM users WHERE id = $2) AS user_email",
    )
    .bind(id)
    .bind(body.user_id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::new(StatusCode::NOT_FOUND, "no active seat for this user"))?;

    write(
        pool,
        Some(actor_id),
        "LICENSE_REVOKE",
        "license",
        id,
        json!({"name": lic.0, "user": alloc.user_name}),
    )
    .await?;
    Ok(Json(alloc))
}

// ── dashboard metric ────────────────────────────────────────────────────────

pub async fn license_alert_count(pool: &sqlx::PgPool) -> Result<i64, sqlx::Error> {
    let n: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM licenses WHERE active = TRUE AND expiry_date IS NOT NULL \
         AND expiry_date <= CURRENT_DATE + 90",
    )
    .fetch_one(pool)
    .await?;
    Ok(n)
}

#[cfg(test)]
mod r3_p1_regression_tests {
    use super::*;
    use axum::response::IntoResponse;

    /// GL-INV-BE-07 (#346): negative/non-finite money rejected; None/zero ok.
    #[test]
    fn validate_money_rejects_negative_and_non_finite() {
        assert!(validate_money("cost_total", Some(-1.0)).is_err());
        assert!(validate_money("cost_per_seat", Some(f64::NAN)).is_err());
        assert!(validate_money("renewal_cost", Some(f64::INFINITY)).is_err());
        assert!(validate_money("cost_total", Some(0.0)).is_ok());
        assert!(validate_money("cost_total", None).is_ok());
        let err = validate_money("cost_total", Some(-5.0)).unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert!(err.message.contains("cost_total must be >= 0"));
    }

    fn lazy_state() -> AppState {
        let pool = sqlx::postgres::PgPoolOptions::new()
            .max_connections(1)
            .connect_lazy("postgres://localhost/itms_unit_test")
            .expect("lazy pool URL must parse");
        AppState { pool, login_attempts: Default::default(), opencode_api_key: None }
    }

    fn base_create() -> CreateLicenseRequest {
        CreateLicenseRequest {
            name: "ok license".to_string(),
            vendor: None,
            license_type: "SUBSCRIPTION".to_string(),
            seats_total: 5,
            cost_per_seat: None,
            cost_total: None,
            currency: "INR".to_string(),
            expiry_date: None,
            renewal_cost: None,
            notes: None,
        }
    }

    /// QA check-5 deviation (GOLIVE_RECHECK.md): license body validation
    /// must be 422 (matches assets), message text unchanged. Create
    /// validation runs before any DB work, so a lazy pool suffices.
    #[tokio::test]
    async fn create_license_body_validation_is_422() {
        let mut body = base_create();
        body.name = "  ".to_string();
        let err = create_license(State(lazy_state()), Extension(Uuid::new_v4()), Json(body))
            .await
            .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "name is required");

        let mut body = base_create();
        body.license_type = "BOGUS".to_string();
        let err = create_license(State(lazy_state()), Extension(Uuid::new_v4()), Json(body))
            .await
            .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "license_type must be SUBSCRIPTION, PERPETUAL or OPEN_SOURCE");

        let mut body = base_create();
        body.seats_total = -1;
        let err = create_license(State(lazy_state()), Extension(Uuid::new_v4()), Json(body))
            .await
            .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "seats_total must be >= 0");

        let mut body = base_create();
        body.cost_per_seat = Some(-5.0);
        let err = create_license(State(lazy_state()), Extension(Uuid::new_v4()), Json(body))
            .await
            .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "cost_per_seat must be >= 0");
    }

    const DEFAULT_TEST_DB_URL: &str = "postgres://itms:itms@localhost:5432/itms_test";

    fn query_with(search: Option<&str>) -> LicenseQuery {
        LicenseQuery {
            search: search.map(str::to_string),
            scope: None,
            include_inactive: None,
            limit: None,
            offset: None,
        }
    }

    // ── R3-OPS-03: no caller text in SQL ─────────────────────────────────

    #[test]
    fn search_injection_never_reaches_sql_text() {
        for payload in ["' OR '1'='1", "'; DROP TABLE users; --", "%_\\"] {
            let q = query_with(Some(payload));
            let mut qb: QueryBuilder<Postgres> = QueryBuilder::new(LICENSE_SELECT);
            push_license_filters(&mut qb, &q).unwrap();
            let sql = qb.sql().to_string();
            assert!(!sql.contains(payload), "payload leaked into SQL: {sql}");
        }
    }

    // ── DB-backed (TEST_DATABASE_URL, skipped when absent) ───────────────

    async fn test_pool() -> Option<sqlx::PgPool> {
        let url =
            std::env::var("TEST_DATABASE_URL").unwrap_or_else(|_| DEFAULT_TEST_DB_URL.to_string());
        match sqlx::postgres::PgPoolOptions::new()
            .max_connections(5)
            .connect(&url)
            .await
        {
            Ok(pool) => {
                sqlx::migrate!("./migrations")
                    .run(&pool)
                    .await
                    .expect("test DB migrations must apply");
                Some(pool)
            }
            Err(e) => {
                eprintln!("r3_p1 (licenses): skipping — no test DB at {url} ({e})");
                None
            }
        }
    }

    #[tokio::test]
    async fn injection_search_returns_no_rows_but_legit_search_works() {
        let Some(pool) = test_pool().await else {
            return;
        };
        let state = AppState {
            pool: pool.clone(),
            login_attempts: Default::default(),
            opencode_api_key: None,
        };
        for name in ["r3p1 acme editor", "r3p1 acme viewer"] {
            sqlx::query("INSERT INTO licenses (name) VALUES ($1)")
                .bind(format!("{name} {}", Uuid::new_v4().simple()))
                .execute(&pool)
                .await
                .unwrap();
        }
        let uniq = Uuid::new_v4().simple().to_string();
        let wanted = format!("r3p1 acme wanted {uniq}");
        sqlx::query("INSERT INTO licenses (name) VALUES ($1)")
            .bind(&wanted)
            .execute(&pool)
            .await
            .unwrap();

        let q = query_with(Some("' OR '1'='1"));
        let res = list_licenses(State(state.clone()), Query(q))
            .await
            .unwrap()
            .into_response();
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(res.headers()["x-total-count"].to_str().unwrap(), "0");

        let q = query_with(Some(&uniq));
        let res = list_licenses(State(state), Query(q))
            .await
            .unwrap()
            .into_response();
        assert_eq!(res.headers()["x-total-count"].to_str().unwrap(), "1");
    }

    /// GL-INV-BE-05 (#346): assigning a seat on an inactive license is
    /// 422 and persists no allocation; the same assignment on an active
    /// license still creates the seat.
    #[tokio::test]
    async fn inactive_license_seat_assignment_rejected() {
        let Some(pool) = test_pool().await else { return };
        let marker = Uuid::new_v4().simple().to_string();
        let state = AppState {
            pool: pool.clone(),
            login_attempts: Default::default(),
            opencode_api_key: None,
        };
        let seed_user = |label: String, pool: sqlx::PgPool, marker: String| async move {
            sqlx::query_scalar::<_, Uuid>(
                "INSERT INTO users (name, email, role, department, password_hash) \
                 VALUES ($1, $2, 'ADMIN', 'IT', 'test-hash') RETURNING id",
            )
            .bind(format!("be05-{label}-{marker}"))
            .bind(format!("be05-{label}-{marker}@example.com"))
            .fetch_one(&pool)
            .await
            .unwrap()
        };
        let actor = seed_user("actor".to_string(), pool.clone(), marker.clone()).await;
        let target = seed_user("target".to_string(), pool.clone(), marker.clone()).await;
        let seed_license = |name: String, active: bool, pool: sqlx::PgPool| async move {
            sqlx::query_scalar::<_, Uuid>(
                "INSERT INTO licenses (name, seats_total, active) VALUES ($1, 5, $2) RETURNING id",
            )
            .bind(name)
            .bind(active)
            .fetch_one(&pool)
            .await
            .unwrap()
        };
        let inactive = seed_license(format!("be05 inactive {marker}"), false, pool.clone()).await;
        let active = seed_license(format!("be05 active {marker}"), true, pool.clone()).await;

        let err = assign_seat(
            State(state.clone()),
            Extension(actor),
            Path(inactive),
            Json(AssignSeatRequest { user_id: target }),
        )
        .await
        .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert!(err.message.contains("license is inactive"), "message: {}", err.message);
        let allocs: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM license_allocations WHERE license_id = $1")
                .bind(inactive)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(allocs, 0, "rejected assignment must not persist an allocation");

        let (code, Json(alloc)) = assign_seat(
            State(state.clone()),
            Extension(actor),
            Path(active),
            Json(AssignSeatRequest { user_id: target }),
        )
        .await
        .expect("active license assignment must succeed");
        assert_eq!(code, StatusCode::CREATED);
        assert_eq!(alloc.user_id, target);

        sqlx::query("DELETE FROM audit_logs WHERE target_id = ANY($1)")
            .bind([inactive, active])
            .execute(&pool)
            .await
            .expect("cleanup audit");
        sqlx::query("DELETE FROM licenses WHERE id = ANY($1)")
            .bind([inactive, active])
            .execute(&pool)
            .await
            .expect("cleanup licenses");
        sqlx::query("DELETE FROM users WHERE email LIKE $1")
            .bind(format!("be05-%-{marker}@example.com"))
            .execute(&pool)
            .await
            .expect("cleanup users");
    }

    fn base_update() -> UpdateLicenseRequest {
        UpdateLicenseRequest {
            name: None,
            vendor: None,
            license_type: None,
            seats_total: None,
            cost_per_seat: None,
            cost_total: None,
            currency: None,
            expiry_date: None,
            renewal_cost: None,
            notes: None,
            active: None,
        }
    }

    /// QA check-5 deviation: update body validation (negative money,
    /// seats below assigned) must be 422, message text unchanged.
    /// DB-backed (skipped when no test DB): update checks existence first.
    #[tokio::test]
    async fn update_license_body_validation_is_422() {
        let Some(pool) = test_pool().await else { return };
        let marker = Uuid::new_v4().simple().to_string();
        let state = AppState {
            pool: pool.clone(),
            login_attempts: Default::default(),
            opencode_api_key: None,
        };
        let actor: Uuid = sqlx::query_scalar(
            "INSERT INTO users (name, email, role, department, password_hash) \
             VALUES ($1, $2, 'ADMIN', 'IT', 'test-hash') RETURNING id",
        )
        .bind(format!("lic422-actor-{marker}"))
        .bind(format!("lic422-actor-{marker}@example.com"))
        .fetch_one(&pool)
        .await
        .unwrap();
        let target: Uuid = sqlx::query_scalar(
            "INSERT INTO users (name, email, role, department, password_hash) \
             VALUES ($1, $2, 'EMPLOYEE', 'IT', 'test-hash') RETURNING id",
        )
        .bind(format!("lic422-target-{marker}"))
        .bind(format!("lic422-target-{marker}@example.com"))
        .fetch_one(&pool)
        .await
        .unwrap();
        let lic: Uuid = sqlx::query_scalar(
            "INSERT INTO licenses (name, seats_total, active) VALUES ($1, 1, TRUE) RETURNING id",
        )
        .bind(format!("lic422 license {marker}"))
        .fetch_one(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO license_allocations (license_id, user_id) VALUES ($1, $2)")
            .bind(lic)
            .bind(target)
            .execute(&pool)
            .await
            .unwrap();

        let mut body = base_update();
        body.cost_per_seat = Some(Some(-5.0));
        let err = update_license(State(state.clone()), Extension(actor), Path(lic), Json(body))
            .await
            .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "cost_per_seat must be >= 0");

        // R3-OPS-09 (#238): bogus license_type → 422 (was DB CHECK 500);
        // empty name → 422 (was stored verbatim).
        let mut body = base_update();
        body.license_type = Some("bogus".to_string());
        let err = update_license(State(state.clone()), Extension(actor), Path(lic), Json(body))
            .await
            .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(
            err.message,
            "license_type must be SUBSCRIPTION, PERPETUAL or OPEN_SOURCE"
        );

        let mut body = base_update();
        body.name = Some("   ".to_string());
        let err = update_license(State(state.clone()), Extension(actor), Path(lic), Json(body))
            .await
            .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "name is required");
        let stored: String = sqlx::query_scalar("SELECT name FROM licenses WHERE id = $1")
            .bind(lic)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(stored, format!("lic422 license {marker}"));

        let mut body = base_update();
        body.seats_total = Some(0);
        let err = update_license(State(state), Extension(actor), Path(lic), Json(body))
            .await
            .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "cannot reduce seats below 1 assigned");

        sqlx::query("DELETE FROM license_allocations WHERE license_id = $1")
            .bind(lic)
            .execute(&pool)
            .await
            .expect("cleanup allocations");
        sqlx::query("DELETE FROM licenses WHERE id = $1")
            .bind(lic)
            .execute(&pool)
            .await
            .expect("cleanup license");
        sqlx::query("DELETE FROM users WHERE email LIKE $1")
            .bind(format!("lic422-%-{marker}@example.com"))
            .execute(&pool)
            .await
            .expect("cleanup users");
    }
}

/// R3-OPS-25 (#292): invalid `?scope=` is 422 (assets-alerts parity), not
/// 400. DB-free: the filter builder is pure.
#[cfg(test)]
mod r3_ops25_tests {
    use super::*;
    use sqlx::QueryBuilder;

    #[test]
    fn invalid_scope_filter_is_422() {
        let q = LicenseQuery {
            search: None,
            scope: Some("bogus".to_string()),
            include_inactive: None,
            limit: None,
            offset: None,
        };
        let mut qb: QueryBuilder<Postgres> = QueryBuilder::new("SELECT 1 FROM licenses l");
        let err = push_license_filters(&mut qb, &q).unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "scope must be all, expired or expiring");
    }
}

// ── R3-OPS-23 (#252): concurrent assign_seat cannot over-allocate ─────────
#[cfg(test)]
mod r3_ops23_concurrent_assign_tests {
    use super::*;

    async fn test_pool() -> Option<sqlx::PgPool> {
        let url = std::env::var("TEST_DATABASE_URL")
            .unwrap_or_else(|_| "postgres://itms:***@localhost:5432/itms_test".to_string());
        match sqlx::postgres::PgPoolOptions::new()
            .max_connections(10)
            .connect(&url)
            .await
        {
            Ok(pool) => {
                sqlx::migrate!("./migrations")
                    .run(&pool)
                    .await
                    .expect("test DB migrations must apply");
                Some(pool)
            }
            Err(e) => {
                eprintln!("r3_ops23: skipping — no test DB ({e})");
                None
            }
        }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn concurrent_assign_on_last_seat_yields_one_success_one_conflict() {
        let Some(pool) = test_pool().await else {
            return;
        };
        let marker = Uuid::new_v4().simple().to_string();
        let state = AppState {
            pool: pool.clone(),
            login_attempts: Default::default(),
            opencode_api_key: None,
        };
        let mk_user = |label: &str, pool: sqlx::PgPool, marker: String| {
            let label = label.to_string();
            async move {
                sqlx::query_scalar::<_, Uuid>(
                    "INSERT INTO users (name, email, role, department, password_hash) \
                     VALUES ($1, $2, 'EMPLOYEE', 'IT', 'test-hash') RETURNING id",
                )
                .bind(format!("ops23-{label}-{marker}"))
                .bind(format!("ops23-{label}-{marker}@example.com"))
                .fetch_one(&pool)
                .await
                .unwrap()
            }
        };
        let actor = mk_user("actor", pool.clone(), marker.clone()).await;
        for round in 0..5 {
            let lic: Uuid = sqlx::query_scalar(
                "INSERT INTO licenses (name, seats_total, active) VALUES ($1, 1, TRUE) RETURNING id",
            )
            .bind(format!("ops23 lic {marker}-{round}"))
            .fetch_one(&pool)
            .await
            .unwrap();
            let u1 = mk_user(&format!("a{round}"), pool.clone(), marker.clone()).await;
            let u2 = mk_user(&format!("b{round}"), pool.clone(), marker.clone()).await;
            let (s1, s2) = (state.clone(), state.clone());
            let h1 = tokio::spawn(async move {
                assign_seat(
                    State(s1),
                    Extension(actor),
                    Path(lic),
                    Json(AssignSeatRequest { user_id: u1 }),
                )
                .await
            });
            let h2 = tokio::spawn(async move {
                assign_seat(
                    State(s2),
                    Extension(actor),
                    Path(lic),
                    Json(AssignSeatRequest { user_id: u2 }),
                )
                .await
            });
            let r1 = h1.await.unwrap();
            let r2 = h2.await.unwrap();
            let oks = [r1.is_ok(), r2.is_ok()].iter().filter(|v| **v).count();
            assert_eq!(oks, 1, "round {round}: exactly one assign must win");
            let loser = if r1.is_err() { r1.err() } else { r2.err() }.unwrap();
            assert_eq!(loser.status, StatusCode::CONFLICT, "round {round}");
            let used: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM license_allocations WHERE license_id = $1 AND revoked_at IS NULL",
            )
            .bind(lic)
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(
                used, 1,
                "round {round}: seats_total=1 must never be exceeded"
            );
            sqlx::query("DELETE FROM audit_logs WHERE target_id = $1")
                .bind(lic)
                .execute(&pool)
                .await
                .unwrap();
            sqlx::query("DELETE FROM licenses WHERE id = $1")
                .bind(lic)
                .execute(&pool)
                .await
                .unwrap();
        }
        sqlx::query("DELETE FROM users WHERE email LIKE $1")
            .bind(format!("ops23-%-{marker}@example.com"))
            .execute(&pool)
            .await
            .unwrap();
    }
}
