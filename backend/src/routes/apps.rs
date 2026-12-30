// Opus B1 (#442): discovered-apps register. Software found in use that IT
// has not necessarily approved yet — staff maintain the register, admins
// delete rows, and any authenticated user may ask the "Can I use this app?"
// check (verdicts derived from licenses + this register).
//
// Gates follow roles.rs: route_layer require_staff for list/create/edit,
// require_admin for delete; /check stays behind the api_router-wide
// require_auth only (mounted in routes/mod.rs), so employees can use it.

use axum::{
    extract::{Extension, Query, State},
    http::StatusCode,
    routing::get,
    Json, Router,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{FromRow, PgPool, Postgres, QueryBuilder};
use uuid::Uuid;

use super::{AppError, UuidPath};
use crate::audit::write;
use crate::db::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        // Any authenticated user (the outer require_auth layer gates this).
        .route("/check", get(check_app))
        .merge(
            Router::new()
                .route("/", get(list_apps).post(create_app))
                .route("/{id}", get(get_app).patch(update_app))
                .route_layer(axum::middleware::from_fn(crate::routes::auth::require_staff)),
        )
        .merge(
            Router::new()
                .route("/{id}", axum::routing::delete(delete_app))
                .route_layer(axum::middleware::from_fn(crate::routes::auth::require_admin)),
        )
}

#[derive(Debug, Serialize, FromRow)]
pub struct DiscoveredApp {
    pub id: Uuid,
    pub name: String,
    pub purpose: String,
    pub uses_ai: bool,
    pub users_count: i32,
    /// NUMERIC(12,2) in the DB; cast to double precision in every SELECT
    /// (sqlx f64 cannot decode NUMERIC — see migrations 0005/0008).
    pub monthly_cost: f64,
    /// A8/A9 (migration 0038): ISO code for monthly_cost, default INR.
    pub currency: String,
    pub source: String,
    pub risk: String,
    pub risk_note: String,
    pub status: String,
    pub owner_id: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

const APP_SELECT: &str = "SELECT id, name, purpose, uses_ai, users_count, \
    monthly_cost::double precision AS monthly_cost, currency, source, risk, risk_note, \
    status, owner_id, created_at, updated_at FROM discovered_apps";

#[derive(Debug, Deserialize)]
pub struct AppListQuery {
    pub search: Option<String>,
    pub status: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

/// Shared WHERE builder for the data + count queries (licenses.rs pattern):
/// every caller-controlled value is BOUND, never interpolated into SQL text.
/// Pure so tests assert the SQL shape without a database.
fn push_app_filters<'a>(
    qb: &mut QueryBuilder<'a, Postgres>,
    q: &'a AppListQuery,
) -> Result<(), AppError> {
    qb.push(" WHERE 1 = 1");
    if let Some(s) = q.search.as_deref() {
        if !s.trim().is_empty() {
            let pat = format!("%{}%", super::tickets::escape_like(s));
            qb.push(" AND name ILIKE ")
                .push_bind(pat)
                .push(" ESCAPE '\\'");
        }
    }
    if let Some(status) = q.status.as_deref() {
        let status = validate_status(Some(status))?;
        qb.push(" AND status = ").push_bind(status);
    }
    Ok(())
}

/// GET /apps — staff tier (route_layer). Rows + x-total-count header.
pub async fn list_apps(
    State(state): State<AppState>,
    Query(q): Query<AppListQuery>,
) -> Result<impl axum::response::IntoResponse, AppError> {
    let pool = &state.pool;
    let mut qb: QueryBuilder<Postgres> = QueryBuilder::new(APP_SELECT);
    let mut cqb: QueryBuilder<Postgres> =
        QueryBuilder::new("SELECT COUNT(*) FROM discovered_apps");
    push_app_filters(&mut qb, &q)?;
    push_app_filters(&mut cqb, &q)?;

    let total: i64 = cqb.build_query_scalar().fetch_one(pool).await?;

    qb.push(" ORDER BY name ASC");
    let (limit, offset) = crate::pagination::page_params(q.limit, q.offset);
    crate::pagination::push_pagination(&mut qb, Some(limit.unwrap_or(100)), offset);

    let rows = qb.build().fetch_all(pool).await?;
    let apps = rows
        .iter()
        .map(|r| sqlx::FromRow::from_row(r).unwrap())
        .collect::<Vec<DiscoveredApp>>();
    Ok((crate::pagination::total_header(total), Json(apps)))
}

/// GET /apps/{id} — staff tier (route_layer). 404 for unknown id.
pub async fn get_app(
    State(state): State<AppState>,
    UuidPath(id): UuidPath<Uuid>,
) -> Result<Json<DiscoveredApp>, AppError> {
    let app: Option<DiscoveredApp> =
        sqlx::query_as(&format!("{APP_SELECT} WHERE id = $1"))
            .bind(id)
            .fetch_optional(&state.pool)
            .await?;
    app.map(Json)
        .ok_or_else(|| AppError::not_found("app not found"))
}

#[derive(Debug, Deserialize)]
pub struct CreateAppRequest {
    pub name: String,
    #[serde(default)]
    pub purpose: Option<String>,
    #[serde(default)]
    pub uses_ai: bool,
    #[serde(default)]
    pub users_count: Option<i32>,
    #[serde(default)]
    pub monthly_cost: Option<f64>,
    /// A8/A9: ISO code for monthly_cost; absent/empty → INR on create.
    #[serde(default)]
    pub currency: Option<String>,
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub risk: Option<String>,
    #[serde(default)]
    pub risk_note: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
    /// "" from a cleared select = None (models.rs helper, GL-CT-04 pattern).
    #[serde(default, deserialize_with = "crate::models::empty_string_as_none_uuid")]
    pub owner_id: Option<Uuid>,
}

/// Trimmed + uppercased enum validation (licenses.rs license_type pattern).
/// `None` yields `default`; a present-but-blank value is a 422, not a default.
fn validate_enum(
    raw: Option<&str>,
    field: &str,
    allowed: &[&str],
    default: &str,
) -> Result<String, AppError> {
    match raw {
        None => Ok(default.to_string()),
        Some(v) => {
            let v = v.trim().to_uppercase();
            if allowed.contains(&v.as_str()) {
                Ok(v)
            } else {
                Err(AppError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    format!("{field} must be one of {}", allowed.join(", ")),
                ))
            }
        }
    }
}

fn validate_risk(raw: Option<&str>) -> Result<String, AppError> {
    validate_enum(raw, "risk", &["HIGH", "MEDIUM", "LOW"], "MEDIUM")
}

fn validate_status(raw: Option<&str>) -> Result<String, AppError> {
    validate_enum(
        raw,
        "status",
        &["NEW", "IN_REVIEW", "APPROVED", "BLOCKED"],
        "NEW",
    )
}

fn validate_name(raw: &str) -> Result<String, AppError> {
    let name = raw.trim();
    if name.is_empty() {
        return Err(AppError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "name is required",
        ));
    }
    Ok(name.to_string())
}

fn validate_users_count(v: Option<i32>) -> Result<i32, AppError> {
    match v {
        None => Ok(0),
        Some(v) if v < 0 => Err(AppError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "users_count must be >= 0",
        )),
        Some(v) => Ok(v),
    }
}

/// A8/A9 create-side currency (licenses.rs:240-243 pattern + format check):
/// absent/blank → INR, otherwise trimmed+uppercased iff `^[A-Z]{3}$`.
fn validate_currency(raw: Option<&str>) -> Result<String, AppError> {
    match raw {
        None => Ok("INR".to_string()),
        Some(v) if v.trim().is_empty() => Ok("INR".to_string()),
        Some(v) => crate::models::normalize_currency_code(v).ok_or_else(|| {
            AppError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "currency must be a 3-letter code",
            )
        }),
    }
}

/// A8/A9 patch-side currency: absent/blank → None (keep existing value),
/// otherwise the normalized code or a 422.
fn validate_currency_patch(raw: Option<&str>) -> Result<Option<String>, AppError> {
    match raw {
        None => Ok(None),
        Some(v) if v.trim().is_empty() => Ok(None),
        Some(v) => crate::models::normalize_currency_code(v)
            .map(Some)
            .ok_or_else(|| {
                AppError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "currency must be a 3-letter code",
                )
            }),
    }
}

fn validate_monthly_cost(v: Option<f64>) -> Result<f64, AppError> {
    match v {
        None => Ok(0.0),
        Some(v) if !v.is_finite() || v < 0.0 => Err(AppError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "monthly_cost must be >= 0",
        )),
        Some(v) => Ok(v),
    }
}

/// Owner must exist — a bogus owner_id is a 422, never a 500 FK violation
/// (vendors.rs claim asset/ticket pattern).
async fn ensure_owner_exists(pool: &PgPool, owner_id: Option<Uuid>) -> Result<(), AppError> {
    if let Some(owner_id) = owner_id {
        let exists: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM users WHERE id = $1)")
                .bind(owner_id)
                .fetch_one(pool)
                .await?;
        if !exists {
            return Err(AppError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "owner not found",
            ));
        }
    }
    Ok(())
}

fn clean_source(raw: Option<&str>) -> String {
    match raw {
        Some(s) if !s.trim().is_empty() => s.trim().to_string(),
        _ => "Manual".to_string(),
    }
}

/// POST /apps — staff tier (route_layer). 201 + created row, APP_CREATED audit.
pub async fn create_app(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Json(body): Json<CreateAppRequest>,
) -> Result<(StatusCode, Json<DiscoveredApp>), AppError> {
    let pool = &state.pool;
    let name = validate_name(&body.name)?;
    let risk = validate_risk(body.risk.as_deref())?;
    let status = validate_status(body.status.as_deref())?;
    let users_count = validate_users_count(body.users_count)?;
    let monthly_cost = validate_monthly_cost(body.monthly_cost)?;
    let currency = validate_currency(body.currency.as_deref())?;
    ensure_owner_exists(pool, body.owner_id).await?;

    let app = sqlx::query_as::<_, DiscoveredApp>(
        "INSERT INTO discovered_apps \
            (name, purpose, uses_ai, users_count, monthly_cost, currency, source, risk, risk_note, status, owner_id) \
         VALUES ($1, $2, $3, $4, CAST($5 AS NUMERIC(12,2)), $6, $7, $8, $9, $10, $11) \
         RETURNING id, name, purpose, uses_ai, users_count, monthly_cost::double precision AS monthly_cost, \
                   currency, source, risk, risk_note, status, owner_id, created_at, updated_at",
    )
    .bind(&name)
    .bind(body.purpose.as_deref().unwrap_or("").trim())
    .bind(body.uses_ai)
    .bind(users_count)
    .bind(monthly_cost)
    .bind(&currency)
    .bind(clean_source(body.source.as_deref()))
    .bind(&risk)
    .bind(body.risk_note.as_deref().unwrap_or("").trim())
    .bind(&status)
    .bind(body.owner_id)
    .fetch_one(pool)
    .await?;

    write(
        pool,
        Some(actor_id),
        "APP_CREATED",
        "discovered_app",
        app.id,
        json!({"name": app.name, "status": app.status, "risk": app.risk}),
    )
    .await?;
    Ok((StatusCode::CREATED, Json(app)))
}

#[derive(Debug, Deserialize)]
pub struct UpdateAppRequest {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub purpose: Option<String>,
    #[serde(default)]
    pub uses_ai: Option<bool>,
    #[serde(default)]
    pub users_count: Option<i32>,
    #[serde(default)]
    pub monthly_cost: Option<f64>,
    /// A8/A9: absent/empty = unchanged (never clearable to empty).
    pub currency: Option<String>,
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub risk: Option<String>,
    #[serde(default)]
    pub risk_note: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
    /// Double-option: absent = unchanged, explicit null/"" = clear owner.
    #[serde(default, deserialize_with = "crate::models::double_option_uuid")]
    pub owner_id: Option<Option<Uuid>>,
}

/// PATCH /apps/{id} — staff tier (route_layer). Optional fields; absent
/// fields keep their stored values (fetch-merge-update).
pub async fn update_app(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    UuidPath(id): UuidPath<Uuid>,
    Json(body): Json<UpdateAppRequest>,
) -> Result<Json<DiscoveredApp>, AppError> {
    let pool = &state.pool;
    let existing: Option<DiscoveredApp> =
        sqlx::query_as(&format!("{APP_SELECT} WHERE id = $1"))
            .bind(id)
            .fetch_optional(pool)
            .await?;
    let existing = existing.ok_or_else(|| AppError::not_found("app not found"))?;

    // Validate everything before any write (422s mirror create).
    let name = match body.name.as_deref() {
        Some(n) => validate_name(n)?,
        None => existing.name.clone(),
    };
    let risk = match body.risk.as_deref() {
        Some(r) => validate_risk(Some(r))?,
        None => existing.risk.clone(),
    };
    let status = match body.status.as_deref() {
        Some(s) => validate_status(Some(s))?,
        None => existing.status.clone(),
    };
    let users_count = match body.users_count {
        Some(v) => validate_users_count(Some(v))?,
        None => existing.users_count,
    };
    let monthly_cost = match body.monthly_cost {
        Some(v) => validate_monthly_cost(Some(v))?,
        None => existing.monthly_cost,
    };
    let currency = validate_currency_patch(body.currency.as_deref())?
        .unwrap_or_else(|| existing.currency.clone());
    let owner_id = match body.owner_id {
        Some(owner) => {
            ensure_owner_exists(pool, owner).await?;
            owner
        }
        None => existing.owner_id,
    };

    let app = sqlx::query_as::<_, DiscoveredApp>(
        "UPDATE discovered_apps SET name = $2, purpose = $3, uses_ai = $4, \
         users_count = $5, monthly_cost = CAST($6 AS NUMERIC(12,2)), currency = $7, source = $8, \
         risk = $9, risk_note = $10, status = $11, owner_id = $12, updated_at = NOW() \
         WHERE id = $1 \
         RETURNING id, name, purpose, uses_ai, users_count, \
                   monthly_cost::double precision AS monthly_cost, currency, \
                   source, risk, risk_note, status, owner_id, created_at, updated_at",
    )
    .bind(id)
    .bind(&name)
    .bind(body.purpose.as_deref().map(str::trim).unwrap_or(&existing.purpose))
    .bind(body.uses_ai.unwrap_or(existing.uses_ai))
    .bind(users_count)
    .bind(monthly_cost)
    .bind(&currency)
    .bind(body.source.as_deref().map(str::trim).filter(|s| !s.is_empty()).unwrap_or(&existing.source))
    .bind(&risk)
    .bind(body.risk_note.as_deref().map(str::trim).unwrap_or(&existing.risk_note))
    .bind(&status)
    .bind(owner_id)
    .fetch_one(pool)
    .await?;

    write(
        pool,
        Some(actor_id),
        "APP_UPDATED",
        "discovered_app",
        id,
        json!({"name": app.name, "status": app.status, "risk": app.risk}),
    )
    .await?;
    Ok(Json(app))
}

/// DELETE /apps/{id} — admin only (route_layer require_admin).
pub async fn delete_app(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    UuidPath(id): UuidPath<Uuid>,
) -> Result<StatusCode, AppError> {
    let pool = &state.pool;
    let name: Option<String> =
        sqlx::query_scalar("SELECT name FROM discovered_apps WHERE id = $1")
            .bind(id)
            .fetch_optional(pool)
            .await?;
    let Some(name) = name else {
        return Err(AppError::not_found("app not found"));
    };
    sqlx::query("DELETE FROM discovered_apps WHERE id = $1")
        .bind(id)
        .execute(pool)
        .await?;
    write(
        pool,
        Some(actor_id),
        "APP_DELETED",
        "discovered_app",
        id,
        json!({"name": name}),
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

// ── "Can I use this app?" check ─────────────────────────────────────────────

#[derive(Debug, Serialize)]
pub struct AppCheckResult {
    pub name: String,
    pub what: String,
    pub verdict: String,
    pub reason: String,
}

/// Status → (verdict, reason) for discovered apps. Pure so the mapping is
/// pinned by a DB-free test. Unknown statuses cannot occur (DB CHECK) but
/// fall through to the NEW/“not checked” branch rather than claiming YES.
fn app_verdict(status: &str) -> (&'static str, &'static str) {
    match status {
        "APPROVED" => ("YES", "Approved for work."),
        "BLOCKED" => ("NO", "Please stop using it."),
        "IN_REVIEW" => ("NOT_YET", "IT is checking it now."),
        _ => ("NOT_YET", "Nobody has checked it yet."),
    }
}

/// Human label for a licence `license_type` code — mirrors the frontend
/// `licenseTypeLabel` (opus/ui.tsx) exactly, so the client fallback is a
/// no-op on these values and can be retired later. Only the display-only
/// `what` field of an app-check row is normalised this way; the canonical
/// `license_type` code fields (licenses/portal APIs) stay raw codes.
/// The DB CHECK limits codes to SUBSCRIPTION/PERPETUAL/OPEN_SOURCE; an
/// unknown ALL-CAPS code with an underscore is prettified ("PER_USER" →
/// "Per user"); anything else passes through trimmed.
fn license_type_label(t: &str) -> String {
    let raw = t.trim();
    match raw.to_uppercase().as_str() {
        "SUBSCRIPTION" => return "Subscription".to_string(),
        "PERPETUAL" => return "Perpetual".to_string(),
        "OPEN_SOURCE" | "OPEN SOURCE" | "OPENSOURCE" => return "Open source".to_string(),
        _ => {}
    }
    let is_code = raw.chars().next().is_some_and(|c| c.is_ascii_uppercase())
        && raw
            .chars()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
        && raw.contains('_');
    if is_code {
        let words: Vec<String> = raw
            .to_lowercase()
            .split('_')
            .filter(|w| !w.is_empty())
            .enumerate()
            .map(|(i, w)| {
                if i == 0 {
                    let mut chars = w.chars();
                    match chars.next() {
                        Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
                        None => String::new(),
                    }
                } else {
                    w.to_string()
                }
            })
            .collect();
        if !words.is_empty() {
            return words.join(" ");
        }
    }
    raw.to_string()
}

#[derive(Debug, Deserialize)]
pub struct CheckQuery {
    pub q: Option<String>,
}

/// GET /apps/check?q= — ANY authenticated user. Case-insensitive substring
/// match on license names (verdict YES, what = licence-type label) and
/// discovered-app names (verdict by status, what = purpose), sorted by name,
/// max 50 rows. Empty/missing/whitespace `q` returns `[]` by definition:
/// an empty substring would match the whole catalogue and answer a question
/// nobody asked.
pub async fn check_app(
    State(state): State<AppState>,
    Query(q): Query<CheckQuery>,
) -> Result<Json<Vec<AppCheckResult>>, AppError> {
    let needle = q.q.as_deref().unwrap_or("").trim();
    if needle.is_empty() {
        return Ok(Json(Vec::new()));
    }
    Ok(Json(fetch_app_checks(&state.pool, needle, 50).await?))
}

/// Shared "Can I use this app?" catalogue read (B1 #442): case-insensitive
/// substring match on license names (verdict YES — licensed for work by
/// definition; `what` is the licence-type label, e.g. "Subscription")
/// UNION discovered-app names (verdict by status, what =
/// purpose), sorted by name, capped at `limit`. `app_verdict` is the single
/// verdict/reason source. An empty needle matches the whole catalogue
/// (`%%`) — callers decide whether that is the right answer: `/apps/check`
/// short-circuits it to `[]`, the employee portal catalogue
/// (`GET /portal/apps`, F12 prep #474) browses it. Expired licences
/// (`expiry_date < CURRENT_DATE`, the licenses.rs expired rule) never
/// verdict YES — they are excluded from the licence branch entirely, so
/// the portal cannot offer an out-of-term licence for use or request.
pub(crate) async fn fetch_app_checks(
    pool: &PgPool,
    needle: &str,
    limit: i64,
) -> Result<Vec<AppCheckResult>, AppError> {
    let pat = format!("%{}%", super::tickets::escape_like(needle));
    #[derive(FromRow)]
    struct RawRow {
        name: String,
        what: String,
        status: String,
        is_license: bool,
    }
    let rows = sqlx::query_as::<_, RawRow>(
        "SELECT name, what, status, is_license FROM ( \
             SELECT name, license_type AS what, 'APPROVED' AS status, TRUE AS is_license \
             FROM licenses \
             WHERE active = TRUE AND name ILIKE $1 ESCAPE '\\' \
               AND (expiry_date IS NULL OR expiry_date >= CURRENT_DATE) \
             UNION ALL \
             SELECT name, purpose AS what, status, FALSE AS is_license \
             FROM discovered_apps \
             WHERE name ILIKE $1 ESCAPE '\\' \
         ) matched \
         ORDER BY name ASC, status ASC \
         LIMIT $2",
    )
    .bind(pat)
    .bind(limit)
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|r| {
            let (verdict, reason) = app_verdict(&r.status);
            AppCheckResult {
                name: r.name,
                what: if r.is_license {
                    license_type_label(&r.what)
                } else {
                    r.what
                },
                verdict: verdict.to_string(),
                reason: reason.to_string(),
            }
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::response::IntoResponse;

    const DEFAULT_TEST_DB_URL: &str = "postgres://itms_test:itms_test@127.0.0.1:55434/itms_test";

    fn ts() -> DateTime<Utc> {
        "2026-01-01T00:00:00Z".parse().unwrap()
    }

    fn lazy_state() -> AppState {
        let pool = sqlx::postgres::PgPoolOptions::new()
            .max_connections(1)
            .connect_lazy("postgres://localhost/itms_unit_test")
            .expect("lazy pool URL must parse");
        AppState {
            pool,
            login_attempts: Default::default(),
            opencode_api_key: None,
        }
    }

    async fn test_pool() -> Option<PgPool> {
        let url = std::env::var("TEST_DATABASE_URL")
            .unwrap_or_else(|_| DEFAULT_TEST_DB_URL.to_string());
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
                eprintln!("apps tests: skipping — no test DB ({e})");
                None
            }
        }
    }

    // ── pure validation / mapping ──────────────────────────────────────

    #[test]
    fn verdict_mapping_covers_every_status() {
        assert_eq!(app_verdict("APPROVED"), ("YES", "Approved for work."));
        assert_eq!(app_verdict("BLOCKED"), ("NO", "Please stop using it."));
        assert_eq!(app_verdict("IN_REVIEW"), ("NOT_YET", "IT is checking it now."));
        assert_eq!(app_verdict("NEW"), ("NOT_YET", "Nobody has checked it yet."));
        // Unknown status never claims YES.
        assert_eq!(app_verdict("BOGUS").0, "NOT_YET");
    }

    #[test]
    fn license_type_label_matches_frontend_mapping() {
        // N9: mirrors frontend `licenseTypeLabel` (opus/ui.tsx) exactly.
        assert_eq!(license_type_label("SUBSCRIPTION"), "Subscription");
        assert_eq!(license_type_label("PERPETUAL"), "Perpetual");
        assert_eq!(license_type_label("OPEN_SOURCE"), "Open source");
        assert_eq!(license_type_label("PER_USER"), "Per user");
        assert_eq!(license_type_label("  SUBSCRIPTION  "), "Subscription");
        assert_eq!(license_type_label("file sharing"), "file sharing");
    }

    #[test]
    fn enum_validation_defaults_and_422s() {
        assert_eq!(validate_risk(None).unwrap(), "MEDIUM");
        assert_eq!(validate_risk(Some(" high ")).unwrap(), "HIGH");
        assert_eq!(validate_risk(Some("low")).unwrap(), "LOW");
        let err = validate_risk(Some("CRITICAL")).unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "risk must be one of HIGH, MEDIUM, LOW");
        // Present-but-blank is a 422, not the default.
        assert_eq!(validate_risk(Some("  ")).unwrap_err().status, StatusCode::UNPROCESSABLE_ENTITY);

        assert_eq!(validate_status(None).unwrap(), "NEW");
        assert_eq!(validate_status(Some("in_review")).unwrap(), "IN_REVIEW");
        let err = validate_status(Some("PENDING")).unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(
            err.message,
            "status must be one of NEW, IN_REVIEW, APPROVED, BLOCKED"
        );
    }

    #[test]
    fn currency_validation_defaults_uppercase_and_422s() {
        // Create: absent/blank → INR (licenses.rs pattern), lowercase → upper.
        assert_eq!(validate_currency(None).unwrap(), "INR");
        assert_eq!(validate_currency(Some("")).unwrap(), "INR");
        assert_eq!(validate_currency(Some("  ")).unwrap(), "INR");
        assert_eq!(validate_currency(Some("usd")).unwrap(), "USD");
        assert_eq!(validate_currency(Some(" eur ")).unwrap(), "EUR");
        for bad in ["US", "USDD", "U1D", "12€"] {
            let err = validate_currency(Some(bad)).unwrap_err();
            assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY, "input: {bad}");
            assert_eq!(err.message, "currency must be a 3-letter code");
        }
        // Patch: absent/blank → None (keep existing), valid → normalized.
        assert_eq!(validate_currency_patch(None).unwrap(), None);
        assert_eq!(validate_currency_patch(Some("")).unwrap(), None);
        assert_eq!(validate_currency_patch(Some("gbp")).unwrap(), Some("GBP".to_string()));
        assert_eq!(
            validate_currency_patch(Some("US")).unwrap_err().status,
            StatusCode::UNPROCESSABLE_ENTITY
        );
    }

    #[test]
    fn name_money_and_count_validation() {
        assert_eq!(validate_name("  Acme  ").unwrap(), "Acme");
        assert_eq!(validate_name("   ").unwrap_err().status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(validate_name("").unwrap_err().message, "name is required");

        assert_eq!(validate_users_count(None).unwrap(), 0);
        assert_eq!(validate_users_count(Some(3)).unwrap(), 3);
        assert_eq!(validate_users_count(Some(-1)).unwrap_err().status, StatusCode::UNPROCESSABLE_ENTITY);

        assert_eq!(validate_monthly_cost(None).unwrap(), 0.0);
        assert_eq!(validate_monthly_cost(Some(9.5)).unwrap(), 9.5);
        assert_eq!(validate_monthly_cost(Some(-0.01)).unwrap_err().status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(validate_monthly_cost(Some(f64::NAN)).unwrap_err().status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(validate_monthly_cost(Some(f64::INFINITY)).unwrap_err().status, StatusCode::UNPROCESSABLE_ENTITY);
    }

    #[test]
    fn search_injection_never_reaches_sql_text() {
        for payload in ["' OR '1'='1", "'; DROP TABLE users; --", "%_\\"] {
            let q = AppListQuery {
                search: Some(payload.to_string()),
                status: None,
                limit: None,
                offset: None,
            };
            let mut qb: QueryBuilder<Postgres> = QueryBuilder::new(APP_SELECT);
            push_app_filters(&mut qb, &q).unwrap();
            assert!(!qb.sql().contains(payload), "payload leaked into SQL: {}", qb.sql());
        }
        // Invalid status filter is a 422 from the pure builder.
        let q = AppListQuery {
            search: None,
            status: Some("bogus".to_string()),
            limit: None,
            offset: None,
        };
        let mut qb: QueryBuilder<Postgres> = QueryBuilder::new(APP_SELECT);
        assert_eq!(push_app_filters(&mut qb, &q).unwrap_err().status, StatusCode::UNPROCESSABLE_ENTITY);
    }

    #[test]
    fn app_serializes_snake_case() {
        let app = DiscoveredApp {
            id: Uuid::from_u128(1),
            name: "Acme".to_string(),
            purpose: "chat".to_string(),
            uses_ai: true,
            users_count: 7,
            monthly_cost: 12.5,
            currency: "USD".to_string(),
            source: "Manual".to_string(),
            risk: "HIGH".to_string(),
            risk_note: "note".to_string(),
            status: "NEW".to_string(),
            owner_id: Some(Uuid::from_u128(2)),
            created_at: ts(),
            updated_at: ts(),
        };
        let val = serde_json::to_value(&app).unwrap();
        for key in [
            "id", "name", "purpose", "uses_ai", "users_count", "monthly_cost", "currency",
            "source", "risk", "risk_note", "status", "owner_id", "created_at", "updated_at",
        ] {
            assert!(val.get(key).is_some(), "missing snake_case key {key}");
        }
        for key in ["usesAi", "usersCount", "monthlyCost", "riskNote", "ownerId"] {
            assert!(val.get(key).is_none(), "unexpected camelCase key {key}");
        }
        assert_eq!(val["monthly_cost"], 12.5);
        assert_eq!(val["currency"], "USD");
    }

    #[test]
    fn empty_string_owner_parses_as_none_and_patch_clear_semantics() {
        // Create: "" owner (cleared select) → None, not a 422 UUID error.
        let create: CreateAppRequest = serde_json::from_value(json!({
            "name": "Acme", "owner_id": ""
        }))
        .expect("empty-string owner must parse as None");
        assert_eq!(create.owner_id, None);

        let owner = Uuid::from_u128(9);
        let create: CreateAppRequest = serde_json::from_value(json!({
            "name": "Acme", "owner_id": owner.to_string()
        }))
        .unwrap();
        assert_eq!(create.owner_id, Some(owner));

        // Patch: absent = None (unchanged), null/"" = Some(None) (clear).
        let patch: UpdateAppRequest =
            serde_json::from_value(json!({ "status": "APPROVED" })).unwrap();
        assert_eq!(patch.owner_id, None);
        let patch: UpdateAppRequest =
            serde_json::from_value(json!({ "owner_id": "" })).unwrap();
        assert_eq!(patch.owner_id, Some(None));
        let patch: UpdateAppRequest =
            serde_json::from_value(json!({ "owner_id": null })).unwrap();
        assert_eq!(patch.owner_id, Some(None));
        let patch: UpdateAppRequest =
            serde_json::from_value(json!({ "owner_id": owner.to_string() })).unwrap();
        assert_eq!(patch.owner_id, Some(Some(owner)));
    }

    // ── DB-free handler legs (validation precedes any DB work) ─────────

    fn base_create() -> CreateAppRequest {
        CreateAppRequest {
            name: "ok app".to_string(),
            purpose: None,
            uses_ai: false,
            users_count: None,
            monthly_cost: None,
            currency: None,
            source: None,
            risk: None,
            risk_note: None,
            status: None,
            owner_id: None,
        }
    }

    #[tokio::test]
    async fn create_validation_is_422_before_db() {
        let cases: Vec<(CreateAppRequest, &str)> = {
            let mut a = base_create();
            a.name = "  ".to_string();
            let mut b = base_create();
            b.risk = Some("CRITICAL".to_string());
            let mut c = base_create();
            c.status = Some("PENDING".to_string());
            let mut d = base_create();
            d.monthly_cost = Some(-1.0);
            let mut e = base_create();
            e.users_count = Some(-2);
            vec![
                (a, "name is required"),
                (b, "risk must be one of HIGH, MEDIUM, LOW"),
                (c, "status must be one of NEW, IN_REVIEW, APPROVED, BLOCKED"),
                (d, "monthly_cost must be >= 0"),
                (e, "users_count must be >= 0"),
            ]
        };
        for (body, message) in cases {
            let err = create_app(State(lazy_state()), Extension(Uuid::new_v4()), Json(body))
                .await
                .unwrap_err();
            assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY, "case: {message}");
            assert_eq!(err.message, message);
        }
    }

    #[tokio::test]
    async fn check_empty_q_returns_empty_without_db() {
        for q in [None, Some("".to_string()), Some("   ".to_string())] {
            let Json(rows) = check_app(State(lazy_state()), Query(CheckQuery { q }))
                .await
                .unwrap();
            assert!(rows.is_empty(), "empty q must return [] by definition");
        }
    }

    // ── DB-backed cycle (TEST_DATABASE_URL, skipped when absent) ───────

    #[tokio::test]
    async fn apps_crud_list_and_check_cycle() {
        let Some(pool) = test_pool().await else { return };
        let marker = Uuid::new_v4().simple().to_string();
        let state = AppState {
            pool: pool.clone(),
            login_attempts: Default::default(),
            opencode_api_key: None,
        };
        let mk_user = |label: &str, role: &str| {
            let label = label.to_string();
            let role = role.to_string();
            let pool = pool.clone();
            let marker = marker.clone();
            async move {
                sqlx::query_scalar::<_, Uuid>(
                    "INSERT INTO users (name, email, role, department, password_hash, active) \
                     VALUES ($1, $2, $3, 'IT', 'test-hash', TRUE) RETURNING id",
                )
                .bind(format!("apps-{label}-{marker}"))
                .bind(format!("apps-{label}-{marker}@example.com"))
                .bind(role)
                .fetch_one(&pool)
                .await
                .unwrap()
            }
        };
        let actor = mk_user("actor", "AGENT").await;
        let owner = mk_user("owner", "EMPLOYEE").await;

        // Unknown owner → 422, never a 500 FK violation.
        let mut body = base_create();
        body.name = format!("B1bogus-{marker}");
        body.owner_id = Some(Uuid::new_v4());
        let err = create_app(State(state.clone()), Extension(actor), Json(body))
            .await
            .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "owner not found");

        // Create with defaults + explicit fields.
        let mut body = base_create();
        body.name = format!("B1App-{marker}");
        body.purpose = Some("team chat".to_string());
        body.uses_ai = true;
        body.users_count = Some(7);
        body.monthly_cost = Some(12.5);
        body.risk = Some("high".to_string());
        body.risk_note = Some("stores prompts".to_string());
        body.owner_id = Some(owner);
        let (code, Json(app)) = create_app(State(state.clone()), Extension(actor), Json(body))
            .await
            .unwrap();
        assert_eq!(code, StatusCode::CREATED);
        assert_eq!(app.risk, "HIGH", "risk normalized to uppercase");
        assert_eq!(app.status, "NEW", "status defaults to NEW");
        assert_eq!(app.source, "Manual");
        assert_eq!(app.monthly_cost, 12.5);
        assert_eq!(app.currency, "INR", "absent currency defaults to INR on create");
        assert_eq!(app.users_count, 7);
        assert_eq!(app.owner_id, Some(owner));

        // Audit row carries the real actor.
        let audit: (Uuid, String) = sqlx::query_as(
            "SELECT actor_id, action FROM audit_logs WHERE target_id = $1 AND action = 'APP_CREATED'",
        )
        .bind(app.id)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(audit, (actor, "APP_CREATED".to_string()));

        // List: search finds it, status filter narrows, total header counts.
        let res = list_apps(
            State(state.clone()),
            Query(AppListQuery {
                search: Some(marker.clone()),
                status: None,
                limit: None,
                offset: None,
            }),
        )
        .await
        .unwrap()
        .into_response();
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(res.headers()["x-total-count"].to_str().unwrap(), "1");

        let res = list_apps(
            State(state.clone()),
            Query(AppListQuery {
                search: Some(marker.clone()),
                status: Some("BLOCKED".to_string()),
                limit: None,
                offset: None,
            }),
        )
        .await
        .unwrap()
        .into_response();
        assert_eq!(res.headers()["x-total-count"].to_str().unwrap(), "0");

        // Invalid status filter → 422 (pure builder, before SQL).
        let err = list_apps(
            State(state.clone()),
            Query(AppListQuery {
                search: None,
                status: Some("bogus".to_string()),
                limit: None,
                offset: None,
            }),
        )
        .await
        .err()
        .expect("invalid status filter must be a 422 error");
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        let patch = UpdateAppRequest {
            name: None,
            purpose: None,
            uses_ai: None,
            users_count: None,
            monthly_cost: None,
            source: None,
            risk: None,
            risk_note: None,
            status: Some("blocked".to_string()),
            currency: Some("usd".to_string()),
            owner_id: Some(None),
        };
        let Json(updated) = update_app(State(state.clone()), Extension(actor), UuidPath(app.id), Json(patch))
            .await
            .unwrap();
        assert_eq!(updated.status, "BLOCKED");
        assert_eq!(updated.currency, "USD", "patch currency normalized to uppercase");
        assert_eq!(updated.owner_id, None);
        assert_eq!(updated.name, app.name, "absent fields keep stored values");

        // GET /apps/{id} returns the same row incl. currency; unknown → 404.
        let Json(fetched) = get_app(State(state.clone()), UuidPath(app.id)).await.unwrap();
        assert_eq!(fetched.currency, "USD");
        assert_eq!(
            get_app(State(state.clone()), UuidPath(Uuid::new_v4()))
                .await
                .unwrap_err()
                .status,
            StatusCode::NOT_FOUND
        );

        // Patch with empty currency keeps the stored value; invalid → 422.
        let patch = UpdateAppRequest {
            currency: Some("".to_string()),
            ..UpdateAppRequest {
                name: None, purpose: None, uses_ai: None, users_count: None,
                monthly_cost: None, currency: None, source: None, risk: None, risk_note: None,
                status: None, owner_id: None,
            }
        };
        let Json(kept) = update_app(State(state.clone()), Extension(actor), UuidPath(app.id), Json(patch))
            .await
            .unwrap();
        assert_eq!(kept.currency, "USD", "empty patch currency keeps existing value");
        let patch = UpdateAppRequest {
            currency: Some("US".to_string()),
            ..UpdateAppRequest {
                name: None, purpose: None, uses_ai: None, users_count: None,
                monthly_cost: None, currency: None, source: None, risk: None, risk_note: None,
                status: None, owner_id: None,
            }
        };
        let err = update_app(State(state.clone()), Extension(actor), UuidPath(app.id), Json(patch))
            .await
            .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "currency must be a 3-letter code");

        // Patch unknown owner → 422; patch missing id → 404.
        let patch = UpdateAppRequest {
            owner_id: Some(Some(Uuid::new_v4())),
            ..UpdateAppRequest {
                name: None, purpose: None, uses_ai: None, users_count: None,
                monthly_cost: None, currency: None, source: None, risk: None, risk_note: None,
                status: None, owner_id: None,
            }
        };
        let err = update_app(State(state.clone()), Extension(actor), UuidPath(app.id), Json(patch))
            .await
            .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "owner not found");

        let err = update_app(
            State(state.clone()),
            Extension(actor),
            UuidPath(Uuid::new_v4()),
            Json(UpdateAppRequest {
                name: None, purpose: None, uses_ai: None, users_count: None,
                monthly_cost: None, currency: None, source: None, risk: None, risk_note: None,
                status: None, owner_id: None,
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(err.status, StatusCode::NOT_FOUND);

        // /check: one row per app status + one license row, sorted by name.
        let seed_app = |name: String, purpose: &str, status: &str| {
            let pool = pool.clone();
            let name = name.clone();
            let purpose = purpose.to_string();
            let status = status.to_string();
            async move {
                sqlx::query_scalar::<_, Uuid>(
                    "INSERT INTO discovered_apps (name, purpose, status) VALUES ($1, $2, $3) RETURNING id",
                )
                .bind(name)
                .bind(purpose)
                .bind(status)
                .fetch_one(&pool)
                .await
                .unwrap()
            }
        };
        let _in_review = seed_app(format!("B1ChkInReview-{marker}"), "notes", "IN_REVIEW").await;
        let _new = seed_app(format!("B1ChkNew-{marker}"), "chat", "NEW").await;
        let _approved = seed_app(format!("B1ChkApproved-{marker}"), "docs", "APPROVED").await;
        let lic: Uuid = sqlx::query_scalar(
            "INSERT INTO licenses (name, license_type, active) VALUES ($1, 'SUBSCRIPTION', TRUE) RETURNING id",
        )
        .bind(format!("B1ChkLicense-{marker}"))
        .fetch_one(&pool)
        .await
        .unwrap();

        let Json(rows) = check_app(
            State(state.clone()),
            Query(CheckQuery { q: Some(marker.clone()) }),
        )
        .await
        .unwrap();
        let by_name: std::collections::HashMap<&str, &AppCheckResult> =
            rows.iter().map(|r| (r.name.as_str(), r)).collect();
        let expect = |needle: &str, verdict: &str, reason: &str, what: &str| {
            let row = by_name
                .values()
                .find(|r| r.name.to_lowercase().contains(needle))
                .unwrap_or_else(|| panic!("missing check row for {needle}: {rows:?}"));
            assert_eq!(row.verdict, verdict, "verdict for {needle}");
            assert_eq!(row.reason, reason, "reason for {needle}");
            assert_eq!(row.what, what, "what for {needle}");
        };
        expect("approved", "YES", "Approved for work.", "docs");
        expect("inreview", "NOT_YET", "IT is checking it now.", "notes");
        expect("new", "NOT_YET", "Nobody has checked it yet.", "chat");
        expect("b1app", "NO", "Please stop using it.", "team chat");
        expect("license", "YES", "Approved for work.", "Subscription");
        // Sorted by name ASC (case-insensitive needle still matched).
        let names: Vec<&str> = rows.iter().map(|r| r.name.as_str()).collect();
        let mut sorted = names.clone();
        sorted.sort();
        assert_eq!(names, sorted, "check rows sorted by name ascending");

        // Delete: 204 + row gone; second delete → 404.
        assert_eq!(
            delete_app(State(state.clone()), Extension(actor), UuidPath(app.id))
                .await
                .unwrap(),
            StatusCode::NO_CONTENT
        );
        let gone: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM discovered_apps WHERE id = $1)")
                .bind(app.id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert!(!gone);
        assert_eq!(
            delete_app(State(state.clone()), Extension(actor), UuidPath(app.id))
                .await
                .unwrap_err()
                .status,
            StatusCode::NOT_FOUND
        );

        // Cleanup (apps are deleted by the flow above except check seeds).
        sqlx::query("DELETE FROM audit_logs WHERE target_id = ANY($1)")
            .bind(vec![app.id])
            .execute(&pool)
            .await
            .expect("cleanup audit for app");
        sqlx::query("DELETE FROM discovered_apps WHERE name LIKE $1")
            .bind(format!("%{marker}%"))
            .execute(&pool)
            .await
            .expect("cleanup apps");
        sqlx::query("DELETE FROM licenses WHERE id = $1")
            .bind(lic)
            .execute(&pool)
            .await
            .expect("cleanup license");
        sqlx::query("DELETE FROM users WHERE email LIKE $1")
            .bind(format!("%{marker}@example.com"))
            .execute(&pool)
            .await
            .expect("cleanup users");
    }

    /// Router-level gates through the real api_router (auth + CSRF layers):
    /// unauthenticated 401 everywhere under /apps; employee 403 on the staff
    /// list/create/patch and the admin delete, but 200 on /apps/check; staff
    /// (AGENT) 403 on delete; admin delete lands.
    #[tokio::test]
    async fn router_gates_401_403_and_check_open_to_employee() {
        let Some(pool) = test_pool().await else { return };
        let marker = Uuid::new_v4().simple().to_string();
        let state = AppState {
            pool: pool.clone(),
            login_attempts: Default::default(),
            opencode_api_key: None,
        };
        let mk_session_user = |label: &str, role: &str| {
            let label = label.to_string();
            let role = role.to_string();
            let pool = pool.clone();
            let marker = marker.clone();
            async move {
                let uid: Uuid = sqlx::query_scalar(
                    "INSERT INTO users (name, email, role, department, password_hash, active) \
                     VALUES ($1, $2, $3, 'IT', 'test-hash', TRUE) RETURNING id",
                )
                .bind(format!("gate-{label}-{marker}"))
                .bind(format!("gate-{label}-{marker}@example.com"))
                .bind(role)
                .fetch_one(&pool)
                .await
                .unwrap();
                let token = format!("gate-{label}-{marker}-{}", Uuid::new_v4().simple());
                sqlx::query(
                    "INSERT INTO sessions (user_id, token_hash, expires_at) \
                     VALUES ($1, $2, NOW() + INTERVAL '1 hour')",
                )
                .bind(uid)
                .bind(crate::auth::hash_token(&token))
                .execute(&pool)
                .await
                .unwrap();
                (uid, token)
            }
        };
        let (_emp_id, emp_token) = mk_session_user("emp", "EMPLOYEE").await;
        let (_agent_id, agent_token) = mk_session_user("agent", "AGENT").await;
        let (_admin_id, admin_token) = mk_session_user("admin", "ADMIN").await;

        let probe: Uuid = sqlx::query_scalar(
            "INSERT INTO discovered_apps (name, status) VALUES ($1, 'NEW') RETURNING id",
        )
        .bind(format!("GateProbe-{marker}"))
        .fetch_one(&pool)
        .await
        .unwrap();

        let app = crate::routes::api_router(state.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            axum::serve(listener, app.with_state(state).into_make_service())
                .await
                .unwrap();
        });
        let client = reqwest::Client::new();

        // Unauthenticated: 401 on staff routes AND on /check.
        for url in [
            format!("{base}/apps"),
            format!("{base}/apps/check?q=x"),
        ] {
            let res = client.get(&url).send().await.unwrap();
            assert_eq!(res.status(), reqwest::StatusCode::UNAUTHORIZED, "unauth GET {url}");
        }
        let res = client
            .post(format!("{base}/apps"))
            .json(&json!({"name": "x"}))
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::UNAUTHORIZED, "unauth POST /apps");

        // Employee: 403 on list/create/patch/delete, 200 on /check.
        let res = client
            .get(format!("{base}/apps"))
            .bearer_auth(&emp_token)
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::FORBIDDEN, "employee GET /apps");
        let res = client
            .post(format!("{base}/apps"))
            .bearer_auth(&emp_token)
            .json(&json!({"name": format!("GateEmp-{marker}")}))
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::FORBIDDEN, "employee POST /apps");
        let res = client
            .patch(format!("{base}/apps/{probe}"))
            .bearer_auth(&emp_token)
            .json(&json!({"status": "APPROVED"}))
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::FORBIDDEN, "employee PATCH /apps/{{id}}");
        let res = client
            .delete(format!("{base}/apps/{probe}"))
            .bearer_auth(&emp_token)
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::FORBIDDEN, "employee DELETE /apps/{{id}}");
        let res = client
            .get(format!("{base}/apps/check?q=GateProbe-{marker}"))
            .bearer_auth(&emp_token)
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::OK, "employee GET /apps/check");
        let rows: serde_json::Value = res.json().await.unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 1);
        assert_eq!(rows[0]["verdict"], "NOT_YET");

        // Staff (AGENT): list ok, delete still 403 (admin-only layer).
        let res = client
            .get(format!("{base}/apps?search={marker}"))
            .bearer_auth(&agent_token)
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::OK, "agent GET /apps");
        let res = client
            .delete(format!("{base}/apps/{probe}"))
            .bearer_auth(&agent_token)
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::FORBIDDEN, "agent DELETE /apps/{{id}}");

        // Admin: delete lands (204).
        let res = client
            .delete(format!("{base}/apps/{probe}"))
            .bearer_auth(&admin_token)
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::NO_CONTENT, "admin DELETE /apps/{{id}}");

        server.abort();
        sqlx::query("DELETE FROM audit_logs WHERE target_id = $1")
            .bind(probe)
            .execute(&pool)
            .await
            .expect("cleanup audit");
        sqlx::query("DELETE FROM discovered_apps WHERE id = $1")
            .bind(probe)
            .execute(&pool)
            .await
            .expect("cleanup probe app");
        sqlx::query("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)")
            .bind(format!("%{marker}@example.com"))
            .execute(&pool)
            .await
            .expect("cleanup sessions");
        sqlx::query("DELETE FROM users WHERE email LIKE $1")
            .bind(format!("%{marker}@example.com"))
            .execute(&pool)
            .await
            .expect("cleanup users");
    }
}
