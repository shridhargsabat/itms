use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Extension, Path, Query, State};
use axum::http::{header, StatusCode};
use axum::routing::{delete, get, patch, post};
use axum::{Json, Router};
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sqlx::{PgPool, QueryBuilder};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

use crate::db::AppState;
use crate::models::{
    Asset, AssetMove, AssignAssetRequest, CreateAssetRequest, LifecycleEvent, UpdateAssetRequest,
    WarrantyAlert,
};

use super::AppError;

/// Shared joined SELECT so every handler returns the same enriched shape.
pub const ASSET_SELECT: &str = "SELECT a.id, a.asset_tag, a.name, a.category, a.serial_number, \
     a.status, a.assigned_to_user_id, a.specs, a.purchase_date, a.warranty_expiry, \
     a.unit_cost, a.currency, a.expected_eol, a.created_at, a.updated_at, u.name AS assigned_user_name, \
     a.location_id, CASE WHEN l.id IS NULL THEN NULL \
       ELSE concat_ws(' / ', NULLIF(l.site, ''), NULLIF(l.building, ''), NULLIF(l.floor, ''), NULLIF(l.room, '')) END AS location_name, \
     ROUND((a.unit_cost * LEAST(1.0, GREATEST(0.0, \
        (CURRENT_DATE - COALESCE(a.purchase_date, a.expected_eol))::float8 / 1095.0)))::numeric, 2)::float8 \
        AS current_value, a.vendor_id, v.name AS vendor_name \
     FROM assets a LEFT JOIN users u ON u.id = a.assigned_to_user_id \
     LEFT JOIN vendors v ON v.id = a.vendor_id \
     LEFT JOIN locations l ON l.id = a.location_id";

/// GL-INV-BE-04 (#345): shared search pattern — LIKE wildcards escaped via
/// the tickets helper; callers add `ESCAPE '\'` to every ILIKE predicate.
fn search_pattern(search: &str) -> String {
    format!("%{}%", super::tickets::escape_like(search))
}

/// GL-INV-BE-07 (#346): money must be finite and non-negative.
fn invalid_money(v: f64) -> bool {
    !v.is_finite() || v < 0.0
}

/// A8/A9 create-side currency (licenses.rs:240-243 pattern + format check):
/// absent/blank → INR, otherwise trimmed+uppercased iff `^[A-Z]{3}$`.
fn normalize_asset_currency(raw: Option<&str>) -> Result<String, AppError> {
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
fn patch_asset_currency(raw: Option<&str>) -> Result<Option<String>, AppError> {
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

/// R3-OPS-10 (#239): create-side status normalization — absent/blank
/// defaults to IN_STOCK, anything else must be a known lifecycle status
/// (trimmed + uppercased, so `' assigned '` stores ASSIGNED). Garbage
/// previously persisted verbatim.
fn normalize_create_status(status: Option<&str>) -> Result<String, AppError> {
    let status = status
        .map(|s| s.trim().to_uppercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "IN_STOCK".to_string());
    if !matches!(
        status.as_str(),
        "IN_STOCK" | "ASSIGNED" | "MAINTENANCE" | "RETIRED"
    ) {
        return Err(AppError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            format!("invalid status '{status}'"),
        ));
    }
    Ok(status)
}

/// RETURNING clause mirroring ASSET_SELECT's columns (assigned_user_name is
/// always NULL on a freshly inserted/updated row here).
const ASSET_RETURNING: &str = "RETURNING id, asset_tag, name, category, serial_number, status, \
     assigned_to_user_id, specs, purchase_date, warranty_expiry, unit_cost, currency, expected_eol, \
     created_at, updated_at, NULL::text AS assigned_user_name, \
     ROUND((unit_cost * LEAST(1.0, GREATEST(0.0, \
        (CURRENT_DATE - COALESCE(purchase_date, expected_eol))::float8 / 1095.0)))::numeric, 2)::float8 \
        AS current_value, vendor_id, NULL::text AS vendor_name, \
     location_id, (SELECT concat_ws(' / ', NULLIF(site, ''), NULLIF(building, ''), NULLIF(floor, ''), NULLIF(room, '')) \
        FROM locations WHERE id = location_id) AS location_name";

/// #40: record a location move (fire-and-forget; never blocks the update).
async fn log_location_move(
    pool: &PgPool,
    asset_id: Uuid,
    from_location_id: Option<Uuid>,
    to_location_id: Option<Uuid>,
    actor_id: Option<Uuid>,
    note: &str,
) -> Result<(), AppError> {
    sqlx::query(
        "INSERT INTO asset_moves (asset_id, from_location_id, to_location_id, actor_id, note)          VALUES ($1, $2, $3, $4, $5)",
    )
    .bind(asset_id)
    .bind(from_location_id)
    .bind(to_location_id)
    .bind(actor_id)
    .bind(note)
    .execute(pool)
    .await?;
    Ok(())
}

/// GET /assets/{id}/moves — move history (newest first, joined names).
async fn asset_moves(
    State(state): State<AppState>,
    Path(asset_id): Path<Uuid>,
) -> Result<Json<Vec<AssetMove>>, AppError> {
    let rows = sqlx::query_as::<_, AssetMove>(
        "SELECT m.id, m.asset_id, m.from_location_id, m.to_location_id, \
         fl.site || CASE WHEN NULLIF(fl.building,'') IS NULL THEN '' ELSE ' / ' || fl.building END || \
         CASE WHEN NULLIF(fl.floor,'') IS NULL THEN '' ELSE ' / ' || fl.floor END || \
         CASE WHEN NULLIF(fl.room,'') IS NULL THEN '' ELSE ' / ' || fl.room END AS from_location_name, \
         tl.site || CASE WHEN NULLIF(tl.building,'') IS NULL THEN '' ELSE ' / ' || tl.building END || \
         CASE WHEN NULLIF(tl.floor,'') IS NULL THEN '' ELSE ' / ' || tl.floor END || \
         CASE WHEN NULLIF(tl.room,'') IS NULL THEN '' ELSE ' / ' || tl.room END AS to_location_name, \
         m.actor_id, u.name AS actor_name, m.note, m.created_at \
         FROM asset_moves m \
         LEFT JOIN locations fl ON fl.id = m.from_location_id \
         LEFT JOIN locations tl ON tl.id = m.to_location_id \
         LEFT JOIN users u ON u.id = m.actor_id \
         WHERE m.asset_id = $1 ORDER BY m.created_at DESC",
    )
    .bind(asset_id)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}

pub fn router() -> Router<AppState> {
    // Reads: any authenticated user (assignee dropdowns, lists, exports).
    Router::new()
        .route("/", get(list_assets))
        .route("/{id}", get(get_asset))
        .route("/alerts", get(warranty_alerts))
        .route("/{id}/lifecycle", get(asset_lifecycle))
        .route("/{id}/scan-audit", post(scan_audit))
        .route("/{id}/moves", get(asset_moves))
        .route("/export", get(export_assets))
        // Mutations: ADMIN-only (security audit H1 — was open to every
        // authenticated role incl. EMPLOYEE; mass-delete/import/financial
        // fields must stay admin-gated). Same pattern as users/masters.
        .merge(
            Router::new()
                .route("/", post(create_asset))
                .route("/{id}", patch(update_asset))
                .route("/{id}/assign", patch(assign_asset))
                .route("/{id}/extend-warranty", post(extend_warranty))
                .route("/import", post(import_assets).layer(DefaultBodyLimit::max(10 * 1024 * 1024)))
                .route("/bulk/status", patch(bulk_update_status))
                .route("/bulk/assign", patch(bulk_assign))
                .route("/bulk", delete(bulk_delete))
                .route_layer(axum::middleware::from_fn(crate::routes::auth::require_admin)),
        )
}

#[derive(Debug, Deserialize)]
pub struct AssetListParams {
    pub search: Option<String>,
    pub category: Option<String>,
    pub status: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    pub sort: Option<String>,
    pub order: Option<String>,
    /// Comma-separated asset UUIDs — used by export to emit a selection.
    #[serde(default)]
    pub ids: Option<String>,
    /// #40: filter to one location.
    pub location_id: Option<uuid::Uuid>,
}

/// Whitelisted ORDER BY columns (never interpolate user input directly).
fn asset_sort(col: &str) -> &'static str {
    match col {
        "name" => "a.name",
        "tag" => "a.asset_tag",
        "category" => "a.category",
        "status" => "a.status",
        "serial_number" => "a.serial_number",
        "updated_at" => "a.updated_at",
        _ => "a.created_at",
    }
}

/// GET /api/v1/assets?search=&category=&status=
async fn list_assets(
    State(state): State<AppState>,
    Query(params): Query<AssetListParams>,
) -> Result<impl axum::response::IntoResponse, AppError> {
    // Data query + count query share the SAME filter pushes (same bind order).
    let mut qb = QueryBuilder::new(ASSET_SELECT);
    let mut cqb = QueryBuilder::new("SELECT COUNT(*) FROM assets a");
    qb.push(" WHERE ");
    cqb.push(" WHERE ");
    let mut any = false;

    if let Some(search) = params.search.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if any {
            qb.push(" AND ");
            cqb.push(" AND ");
        }
        let pattern = search_pattern(search);
        qb.push("(a.name ILIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '\\'")
            .push(" OR a.asset_tag ILIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '\\'")
            .push(" OR a.serial_number ILIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '\\'")
            .push(")");
        cqb.push("(a.name ILIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '\\'")
            .push(" OR a.asset_tag ILIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '\\'")
            .push(" OR a.serial_number ILIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '\\'")
            .push(")");
        any = true;
    }
    if let Some(category) = params.category.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if any {
            qb.push(" AND ");
            cqb.push(" AND ");
        }
        qb.push("a.category = ").push_bind(category);
        cqb.push("a.category = ").push_bind(category);
        any = true;
    }
    if let Some(location_id) = params.location_id {
        if any {
            qb.push(" AND ");
            cqb.push(" AND ");
        }
        qb.push("a.location_id = ").push_bind(location_id);
        cqb.push("a.location_id = ").push_bind(location_id);
        any = true;
    }
    if let Some(status) = params.status.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if any {
            qb.push(" AND ");
            cqb.push(" AND ");
        }
        qb.push("a.status = ").push_bind(status);
        cqb.push("a.status = ").push_bind(status);
        any = true;
    }
    if !any {
        qb.push("1 = 1");
        cqb.push("1 = 1");
    }

    qb.push(" ORDER BY ").push(asset_sort(params.sort.as_deref().unwrap_or("created_at")));
    if params.order.as_deref() == Some("asc") {
        qb.push(" ASC");
    } else {
        qb.push(" DESC");
    }
    let (limit, offset) = crate::pagination::page_params(params.limit, params.offset);
    // R3-OPS-24 (#292): default to 100 rows (licenses/onboarding parity)
    // instead of no LIMIT — an unbounded list dumps the whole table.
    // Every frontend caller passes an explicit limit, so this only bounds
    // bare/default calls.
    let limit = Some(limit.unwrap_or(100));
    crate::pagination::push_pagination(&mut qb, limit, offset);

    let assets = qb.build_query_as::<Asset>().fetch_all(&state.pool).await?;
    let total: i64 = if limit.is_some() {
        cqb.build_query_scalar().fetch_one(&state.pool).await?
    } else {
        assets.len() as i64
    };
    Ok((crate::pagination::total_header(total), Json(assets)))
}

/// GET /api/v1/assets/{id} — 404 for unknown id.
async fn get_asset(
    State(state): State<AppState>,
    Path(asset_id): Path<Uuid>,
) -> Result<Json<Asset>, AppError> {
    let asset: Option<Asset> = sqlx::query_as::<_, Asset>(&format!("{ASSET_SELECT} WHERE a.id = $1"))
        .bind(asset_id)
        .fetch_optional(&state.pool)
        .await?;
    asset
        .map(Json)
        .ok_or_else(|| AppError::not_found("asset not found"))
}

/// POST /api/v1/assets → 201 with auto-generated AST-XXXX tag + audit row.
async fn create_asset(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Json(mut body): Json<CreateAssetRequest>,
) -> Result<(StatusCode, Json<Asset>), AppError> {
    // GL-INV-BE-07 (#346): negative/non-finite unit_cost → 422, not persisted.
    if let Some(cost) = body.unit_cost {
        if invalid_money(cost) {
            return Err(AppError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "unit_cost must be >= 0",
            ));
        }
    }
    // A8/A9: currency validated before any DB work (absent/blank → INR).
    let _ = normalize_asset_currency(body.currency.as_deref())?;
    // R3-OPS-10 (#239): name/category/status validated on create (update/
    // import already did). Trimmed values are what gets validated AND
    // stored; status is normalized to its canonical uppercase form.
    body.name = body.name.trim().to_string();
    if body.name.is_empty() {
        return Err(AppError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "name must not be empty",
        ));
    }
    body.category = body.category.trim().to_string();
    if body.category.is_empty() {
        return Err(AppError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "category must not be empty",
        ));
    }
    body.status = Some(normalize_create_status(body.status.as_deref())?);
    // GL-CT-05 (#346): category reads from the masters lookup when the
    // family is seeded (parity with update/import); empty family = fallback.
    // Validate == store: normalise to the trimmed value before binding, so
    // a padded category cannot persist raw (review round 2).
    body.category = body.category.trim().to_string();
    let categories: Vec<String> = sqlx::query_scalar(
        "SELECT code FROM lookup_options WHERE family = 'asset_category' AND active = TRUE",
    )
    .fetch_all(&state.pool)
    .await?;
    if !categories.is_empty() && !categories.iter().any(|c| c == &body.category) {
        return Err(AppError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            format!("invalid category '{}'", body.category),
        ));
    }
    let asset = insert_asset_with_tag_retry(&state.pool, &body, Some(actor_id)).await?;

    sqlx::query(
        "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff) \
         VALUES ($1, 'ASSET_CREATE', 'asset', $2, $3)",
    )
    .bind(actor_id)
    .bind(asset.id)
    .bind(json!({
        "old": {},
        "new": {
            "asset_tag": &asset.asset_tag,
            "name": &asset.name,
            "category": &asset.category,
            "serial_number": &asset.serial_number,
            "status": &asset.status,
            "assigned_to_user_id": &asset.assigned_to_user_id,
            "specs": &asset.specs,
        }
    }))
    .execute(&state.pool)
    .await?;

    Ok((StatusCode::CREATED, Json(asset)))
}

/// PATCH /api/v1/assets/{id}/assign — body {assigned_to_user_id: uuid|null}.
async fn assign_asset(
    State(state): State<AppState>,
    Path(asset_id): Path<Uuid>,
    Extension(actor_id): Extension<Uuid>,
    Json(body): Json<AssignAssetRequest>,
) -> Result<Json<Asset>, AppError> {
    let current: Option<Asset> = sqlx::query_as::<_, Asset>(&format!("{ASSET_SELECT} WHERE a.id = $1"))
        .bind(asset_id)
        .fetch_optional(&state.pool)
        .await?;
    let Some(current) = current else {
        return Err(AppError::not_found("asset not found"));
    };

    // Guard against a dangling FK reference (would otherwise 500) and
    // against inactive users (parity with bulk_assign / license seats).
    if let Some(user_id) = body.assigned_to_user_id {
        let user_exists: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM users WHERE id = $1 AND active = TRUE)")
                .bind(user_id)
                .fetch_one(&state.pool)
                .await?;
        if !user_exists {
            return Err(AppError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "assigned_to_user_id does not reference an existing active user",
            ));
        }
    }

    // Auto-transition lifecycle status: assignment moves the asset to
    // ASSIGNED (from stock/repair), unassignment returns it to IN_STOCK.
    // Assigning a RETIRED asset is rejected outright (#334).
    let target_status = assign_target_status(&current.status, body.assigned_to_user_id.is_some())?;
    if !can_transition(&current.status, &target_status) {
        return Err(transition_error(&current.status, &target_status));
    }

    let updated: Asset = sqlx::query_as::<_, Asset>(&format!(
        "UPDATE assets SET assigned_to_user_id = $2, status = $3, updated_at = NOW() \
         WHERE id = $1 {ASSET_RETURNING}"
    ))
    .bind(asset_id)
    .bind(body.assigned_to_user_id)
    .bind(&target_status)
    .fetch_one(&state.pool)
    .await?;

    if target_status != current.status {
        log_lifecycle_event(
            &state.pool,
            asset_id,
            Some(&current.status),
            &target_status,
            Some(actor_id),
            Some("assignment changed"),
        )
        .await?;
    }

    sqlx::query(
        "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff) \
         VALUES ($1, 'ASSET_ASSIGN', 'asset', $2, $3)",
    )
    .bind(actor_id)
    .bind(asset_id)
    .bind(json!({
        "old_user_id": current.assigned_to_user_id,
        "new_user_id": body.assigned_to_user_id,
    }))
    .execute(&state.pool)
    .await?;

    Ok(Json(updated))
}

// ---------------------------------------------------------------------------
// Lifecycle state machine (issue #36)
// ---------------------------------------------------------------------------

/// Allowed lifecycle transitions (Snipe-IT-inspired; RETIRED is reversible to
/// IN_STOCK for correction/re-activation).
fn can_transition(from: &str, to: &str) -> bool {
    if from == to {
        return true;
    }
    matches!(
        (from, to),
        ("IN_STOCK", "ASSIGNED")
            | ("IN_STOCK", "MAINTENANCE")
            | ("IN_STOCK", "RETIRED")
            | ("ASSIGNED", "IN_STOCK")
            | ("ASSIGNED", "MAINTENANCE")
            | ("ASSIGNED", "RETIRED")
            | ("MAINTENANCE", "IN_STOCK")
            | ("MAINTENANCE", "ASSIGNED")
            | ("MAINTENANCE", "RETIRED")
            | ("RETIRED", "IN_STOCK")
    )
}

/// #334: status after an assign/unassign. Assigning a RETIRED asset is a
/// 422 (previously it silently kept RETIRED while still binding an
/// assignee); unassigning one keeps RETIRED.
fn assign_target_status(current_status: &str, assigning: bool) -> Result<String, AppError> {
    if assigning && current_status == "RETIRED" {
        return Err(AppError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "cannot assign a RETIRED asset",
        ));
    }
    Ok(match (current_status, assigning) {
        ("RETIRED", _) => "RETIRED".to_string(),
        (_, true) => "ASSIGNED".to_string(),
        (_, false) => "IN_STOCK".to_string(),
    })
}

fn transition_error(from: &str, to: &str) -> AppError {
    AppError::new(
        StatusCode::UNPROCESSABLE_ENTITY,
        format!("invalid lifecycle transition {from} → {to}"),
    )
}

/// Record a lifecycle event (fire-and-forget: never blocks the update).
async fn log_lifecycle_event(
    pool: &PgPool,
    asset_id: Uuid,
    from_status: Option<&str>,
    to_status: &str,
    actor_id: Option<Uuid>,
    note: Option<&str>,
) -> Result<(), AppError> {
    sqlx::query(
        "INSERT INTO asset_lifecycle_events (asset_id, from_status, to_status, actor_id, note) \
         VALUES ($1, $2, $3, $4, $5)",
    )
    .bind(asset_id)
    .bind(from_status)
    .bind(to_status)
    .bind(actor_id)
    .bind(note)
    .execute(pool)
    .await?;
    Ok(())
}

/// PATCH /api/v1/assets/{id} — partial update (name, category, serial,
/// status w/ transition validation, specs, dates, cost). Each field is
/// optional; `null` for dates/cost clears the value. Status changes are
/// recorded in the lifecycle history.
async fn update_asset(
    State(state): State<AppState>,
    Path(asset_id): Path<Uuid>,
    Extension(uid): Extension<Uuid>,
    Json(body): Json<UpdateAssetRequest>,
) -> Result<Json<Asset>, AppError> {
    let current: Option<Asset> = sqlx::query_as::<_, Asset>(&format!("{ASSET_SELECT} WHERE a.id = $1"))
        .bind(asset_id)
        .fetch_optional(&state.pool)
        .await?;
    let Some(current) = current else {
        return Err(AppError::not_found("asset not found"));
    };

    // GL-INV-BE-06 (#346): required text fields must not be blanked via PATCH.
    for (field, value) in [
        ("name", body.name.as_deref()),
        ("category", body.category.as_deref()),
        ("serial_number", body.serial_number.as_deref()),
    ] {
        if let Some(v) = value {
            if v.trim().is_empty() {
                return Err(AppError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    format!("{field} must not be empty"),
                ));
            }
        }
    }
    // GL-INV-BE-07 (#346): negative/non-finite unit_cost → 422 (null = clear, ok).
    if let Some(Some(cost)) = body.unit_cost {
        if invalid_money(cost) {
            return Err(AppError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "unit_cost must be >= 0",
            ));
        }
    }
    // A8/A9: currency absent/blank = unchanged; invalid → 422.
    let new_currency = patch_asset_currency(body.currency.as_deref())?;

    if let Some(cat) = body.category.as_deref() {
        let valid: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM lookup_options WHERE family = 'asset_category' AND code = $1 AND active)",
        )
        .bind(cat)
        .fetch_one(&state.pool)
        .await?;
        if !valid {
            return Err(AppError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                format!("invalid category '{cat}'"),
            ));
        }
    }

    if let Some(Some(vid)) = body.vendor_id {
        let ok: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM vendors WHERE id = $1)")
            .bind(vid).fetch_one(&state.pool).await?;
        if !ok {
            return Err(AppError::new(StatusCode::UNPROCESSABLE_ENTITY, "invalid vendor_id"));
        }
    }
    if let Some(Some(lid)) = body.location_id {
        let ok: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM locations WHERE id = $1)")
            .bind(lid).fetch_one(&state.pool).await?;
        if !ok {
            return Err(AppError::new(StatusCode::UNPROCESSABLE_ENTITY, "invalid location_id"));
        }
    }

    let new_status = body.status.as_deref().map(str::trim).map(str::to_uppercase);
    if let Some(status) = &new_status {
        if !can_transition(&current.status, status) {
            return Err(transition_error(&current.status, status));
        }
    }

    // Dynamic SET clause: absent (None) = leave unchanged, explicit null
    // (Some(None)) = clear the field. COALESCE cannot express "clear", so the
    // SET list is built from what the request actually contains. All binds are
    // Option<String> with explicit SQL casts (::date, ::float8, ::jsonb) so
    // one type flows through the whole macro; binds are collected in the SAME
    // order as the SET columns, then WHERE id = $n+1.
    let mut q = String::from("UPDATE assets SET ");
    let mut binds: Vec<Option<String>> = Vec::new();
    macro_rules! col {
        ($sql:expr, $v:expr, $cast:expr) => {{
            let v: Option<String> = $v;
            if v.is_some() {
                if !binds.is_empty() {
                    q.push_str(", ");
                }
                q.push_str(&format!("{} = ${}{}", $sql, binds.len() + 1, $cast));
                binds.push(v);
            }
        }};
    }
    macro_rules! colopt {
        ($sql:expr, $v:expr, $cast:expr) => {{
            let v = $v;
            if v.is_some() {
                if !binds.is_empty() {
                    q.push_str(", ");
                }
                q.push_str(&format!("{} = ${}{}", $sql, binds.len() + 1, $cast));
                binds.push(v.flatten().map(|x| x.to_string()));
            }
        }};
    }
    col!("name", body.name, "");
    col!("category", body.category, "");
    col!("serial_number", body.serial_number, "");
    col!("status", new_status.clone(), "");
    col!("specs", body.specs.map(|s| s.to_string()), "::jsonb");
    colopt!("purchase_date", body.purchase_date, "::date");
    colopt!("warranty_expiry", body.warranty_expiry, "::date");
    colopt!("unit_cost", body.unit_cost, "::float8");
    col!("currency", new_currency, "");
    colopt!("expected_eol", body.expected_eol, "::date");
    colopt!("vendor_id", body.vendor_id, "::uuid");
    colopt!("location_id", body.location_id, "::uuid");
    // Nothing to update → no-op: return the asset unchanged (no invalid
    // `SET , updated_at` query).
    if binds.is_empty() {
        return Ok(Json(current));
    }
    q.push_str(", updated_at = NOW()");
    q.push_str(&format!(" WHERE id = ${} {ASSET_RETURNING}", binds.len() + 1));

    let mut qb = sqlx::query_as::<_, Asset>(&q);
    for b in binds {
        qb = qb.bind(b);
    }
    qb = qb.bind(asset_id);
    let updated: Asset = qb
        .fetch_one(&state.pool)
        .await
        // R3-OPS-20 (#249): PATCH onto a taken serial_number → 409, not 500.
        .map_err(|e| {
            if matches!(&e, sqlx::Error::Database(db)
                if db.is_unique_violation()
                    && db.constraint() == Some("assets_serial_number_key"))
            {
                AppError::new(StatusCode::CONFLICT, "serial_number already exists")
            } else {
                AppError::from(e)
            }
        })?;

    // Lifecycle event for the status change (if any).
    if let Some(to) = &new_status {
        if to != &current.status {
            log_lifecycle_event(
                &state.pool,
                asset_id,
                Some(&current.status),
                to,
                Some(uid),
                None,
            )
            .await?;
        }
    }

    // #40: location move (fire-and-forget log for traceability).
    if updated.location_id != current.location_id {
        log_location_move(
            &state.pool,
            asset_id,
            current.location_id,
            updated.location_id,
            Some(uid),
            "location updated",
        )
        .await?;
    }

    sqlx::query(
        "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff) \
         VALUES ($1, 'ASSET_UPDATE', 'asset', $2, $3)",
    )
    .bind(uid)
    .bind(asset_id)
    .bind(json!({
        "old": {
            "name": current.name, "category": current.category,
            "serial_number": current.serial_number, "status": current.status,
            "purchase_date": current.purchase_date, "warranty_expiry": current.warranty_expiry,
            "unit_cost": current.unit_cost, "currency": current.currency, "expected_eol": current.expected_eol,
        },
        "new": {
            "name": updated.name, "category": updated.category,
            "serial_number": updated.serial_number, "status": updated.status,
            "purchase_date": updated.purchase_date, "warranty_expiry": updated.warranty_expiry,
            "unit_cost": updated.unit_cost, "currency": updated.currency, "expected_eol": updated.expected_eol,
        }
    }))
    .execute(&state.pool)
    .await?;

    Ok(Json(updated))
}

/// POST /api/v1/assets/{id}/extend-warranty — B4 (#445): +12 months of
/// cover from max(today, current expiry) so lapsed cover restarts today
/// and live cover stacks. ADMIN-only (same route_layer as create/update).
/// 404 for unknown id; audit row `WARRANTY_EXTENDED` with old/new expiry.
async fn extend_warranty(
    State(state): State<AppState>,
    Path(asset_id): Path<Uuid>,
    Extension(actor_id): Extension<Uuid>,
) -> Result<Json<Asset>, AppError> {
    let old_expiry: Option<Option<NaiveDate>> = sqlx::query_scalar(
        "SELECT warranty_expiry FROM assets WHERE id = $1",
    )
    .bind(asset_id)
    .fetch_optional(&state.pool)
    .await?;
    let Some(old_expiry) = old_expiry else {
        return Err(AppError::not_found("asset not found"));
    };

    let updated: Asset = sqlx::query_as::<_, Asset>(&format!(
        "UPDATE assets SET warranty_expiry = (GREATEST(CURRENT_DATE, COALESCE(warranty_expiry, CURRENT_DATE)) \
            + INTERVAL '12 months')::date, updated_at = NOW() \
         WHERE id = $1 {ASSET_RETURNING}"
    ))
    .bind(asset_id)
    .fetch_one(&state.pool)
    .await?;

    sqlx::query(
        "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff) \
         VALUES ($1, 'WARRANTY_EXTENDED', 'asset', $2, $3)",
    )
    .bind(actor_id)
    .bind(asset_id)
    .bind(json!({
        "old": {"warranty_expiry": old_expiry},
        "new": {"warranty_expiry": updated.warranty_expiry},
    }))
    .execute(&state.pool)
    .await?;

    Ok(Json(updated))
}

/// GET /api/v1/assets/{id}/lifecycle — status transition history (newest first).
async fn asset_lifecycle(
    State(state): State<AppState>,
    Path(asset_id): Path<Uuid>,
) -> Result<Json<Vec<LifecycleEvent>>, AppError> {
    let events = sqlx::query_as::<_, LifecycleEvent>(
        "SELECT e.id, e.asset_id, e.from_status, e.to_status, e.actor_id, e.note, e.created_at, \
                u.name AS actor_name \
         FROM asset_lifecycle_events e \
         LEFT JOIN users u ON u.id = e.actor_id \
         WHERE e.asset_id = $1 \
         ORDER BY e.created_at DESC",
    )
    .bind(asset_id)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(events))
}

/// GET /api/v1/assets/alerts?scope=all|expired|expiring — warranty expiring
/// within 90 days or already expired (excludes RETIRED). days_left < 0 =
/// expired. Scope lets the UI fetch buckets separately so thousands of
/// expired warranties cannot drown the expiring-soon list. Accepts
/// limit/offset and returns X-Total-Count (standard pagination contract).
async fn warranty_alerts(
    State(state): State<AppState>,
    Query(params): Query<AlertParams>,
) -> Result<impl axum::response::IntoResponse, AppError> {
    let scope = params.scope.as_deref().unwrap_or("all");
    // WHERE fragment (no FROM) — reused by the count and the data query.
    let mut where_sql = String::from(
        "WHERE status <> 'RETIRED' AND warranty_expiry IS NOT NULL \
           AND warranty_expiry <= CURRENT_DATE + 90",
    );
    match scope {
        "expired" => where_sql.push_str(" AND warranty_expiry < CURRENT_DATE"),
        "expiring" => where_sql.push_str(" AND warranty_expiry >= CURRENT_DATE"),
        "all" => {}
        _ => {
            return Err(AppError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "scope must be one of: all, expired, expiring",
            ));
        }
    }

    let total: i64 = sqlx::query_scalar(&format!("SELECT COUNT(*) FROM assets {where_sql}"))
        .fetch_one(&state.pool)
        .await?;

    let mut q = String::from(
        "SELECT id, asset_tag, name, status, warranty_expiry, \
                (warranty_expiry - CURRENT_DATE)::bigint AS days_left \
         FROM assets",
    );
    q.push_str(&format!(" {where_sql}"));
    q.push_str(" ORDER BY warranty_expiry ASC");
    let (limit, offset) = crate::pagination::page_params(params.limit, params.offset);
    let limit = limit.unwrap_or(20);
    q.push_str(&format!(" LIMIT {limit} OFFSET {offset}"));

    let alerts = sqlx::query_as::<_, WarrantyAlert>(&q)
        .fetch_all(&state.pool)
        .await?;
    Ok((crate::pagination::total_header(total), Json(alerts)))
}

#[derive(Debug, Deserialize)]
pub struct AlertParams {
    pub scope: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

/// Next auto-generated asset tag from the MAX existing `AST-` numeric
/// suffix (#246): `COUNT(*) + 1` collides on every retry after any non-max
/// asset is deleted, because the count drops but the max tag stays. The
/// `COUNT(*)` fallback when no `AST-` tag exists mirrors ticket-number
/// allocation (`tickets.rs` `allocate_next_ticket_number`).
fn next_asset_tag(max_suffix: Option<i64>, count: i64) -> String {
    format!("AST-{:04}", max_suffix.unwrap_or(count) + 1)
}

/// Allocate the next free asset tag. Recomputed on every call so the retry
/// loops in create/import never reuse a stale value after a collision.
async fn allocate_next_asset_tag(pool: &PgPool) -> Result<String, sqlx::Error> {
    let (max_suffix, count): (Option<i64>, i64) = sqlx::query_as(
        "SELECT MAX((substring(asset_tag FROM '^AST-([0-9]+)$'))::bigint), COUNT(*) FROM assets",
    )
    .fetch_one(pool)
    .await?;
    Ok(next_asset_tag(max_suffix, count))
}

/// Asset tag generation: MAX(`AST-` numeric suffix) + 1 → `AST-{:04}`,
/// retrying on unique-violation races (concurrent creates).
async fn insert_asset_with_tag_retry(
    pool: &PgPool,
    body: &CreateAssetRequest,
    actor_id: Option<Uuid>,
) -> Result<Asset, AppError> {
    let specs = body.specs.clone().unwrap_or_else(|| json!({}));
    // A8/A9: single insert path — normalize here too (direct callers).
    let currency = normalize_asset_currency(body.currency.as_deref())?;
    // R3-OPS-10 (#239): re-normalize here too — this helper is the single
    // insert path, so direct callers get the same status allowlist.
    let requested_status = normalize_create_status(body.status.as_deref())?;
    // Initial-assignee parity with CSV import (#335): ASSIGNED needs an
    // assignee; IN_STOCK/omitted + assignee derives ASSIGNED;
    // MAINTENANCE/RETIRED cannot hold an assignee. Same resolver + messages.
    let status = resolve_import_status(Some(&requested_status), body.assigned_to_user_id.is_some())
        .map_err(|msg| AppError::new(StatusCode::UNPROCESSABLE_ENTITY, msg))?;
    // Same active-user guard (and message) as PATCH /assets/{id}/assign —
    // a dangling FK would otherwise 500.
    if let Some(user_id) = body.assigned_to_user_id {
        let user_exists: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM users WHERE id = $1 AND active = TRUE)",
        )
        .bind(user_id)
        .fetch_one(pool)
        .await?;
        if !user_exists {
            return Err(AppError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "assigned_to_user_id does not reference an existing active user",
            ));
        }
    }

    for attempt in 0..3 {
        let asset_tag = allocate_next_asset_tag(pool).await?;

        if let Some(location_id) = body.location_id {
            let ok: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM locations WHERE id = $1)")
                .bind(location_id).fetch_one(pool).await?;
            if !ok {
                return Err(AppError::new(StatusCode::UNPROCESSABLE_ENTITY, "invalid location_id"));
            }
        }
        // R3-OPS-11 (#240): vendor_id existence — bound raw before, so a
        // random vendor UUID was a 500 FK violation (update checks both).
        if let Some(vendor_id) = body.vendor_id {
            let ok: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM vendors WHERE id = $1)")
                .bind(vendor_id).fetch_one(pool).await?;
            if !ok {
                return Err(AppError::new(StatusCode::UNPROCESSABLE_ENTITY, "invalid vendor_id"));
            }
        }
        let result = sqlx::query_as::<_, Asset>(&format!(
            "INSERT INTO assets (asset_tag, name, category, serial_number, status, specs, purchase_date, warranty_expiry, unit_cost, currency, expected_eol, vendor_id, location_id, assigned_to_user_id) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) {ASSET_RETURNING}"
        ))
        .bind(&asset_tag)
        .bind(&body.name)
        .bind(&body.category)
        .bind(&body.serial_number)
        .bind(&status)
        .bind(&specs)
        .bind(body.purchase_date)
        .bind(body.warranty_expiry)
        .bind(body.unit_cost)
        .bind(&currency)
        .bind(body.expected_eol)
        .bind(body.vendor_id)
        .bind(body.location_id)
        .bind(body.assigned_to_user_id)
        .fetch_one(pool)
        .await;

        match result {
            Ok(asset) => {
                // #40: record the initial placement as the first move entry.
                if let Some(loc) = body.location_id {
                    sqlx::query(
                        "INSERT INTO asset_moves (asset_id, from_location_id, to_location_id, actor_id, note) \
                         VALUES ($1, NULL, $2, $3, 'initial placement')",
                    )
                    .bind(asset.id)
                    .bind(loc)
                    .bind(actor_id)
                    .execute(pool)
                    .await?;
                }
                return Ok(asset);
            }
            Err(sqlx::Error::Database(db_err))
                if db_err.is_unique_violation()
                    && db_err.constraint() == Some("assets_asset_tag_key")
                    && attempt < 2 =>
            {
                tracing::warn!("asset tag {asset_tag} collided, retrying");
                continue;
            }
            // R3-OPS-20 (#249): duplicate serial_number (the
            // assets.serial_number UNIQUE in 0001_init.sql) is a 409
            // conflict, not a 500 — asset_tag above stays the retry case.
            Err(sqlx::Error::Database(db_err))
                if db_err.is_unique_violation()
                    && db_err.constraint() == Some("assets_serial_number_key") =>
            {
                return Err(AppError::new(
                    StatusCode::CONFLICT,
                    "serial_number already exists",
                ));
            }
            Err(err) => return Err(err.into()),
        }
    }

    Err(AppError::new(
        StatusCode::INTERNAL_SERVER_ERROR,
        "could not allocate a unique asset tag",
    ))
}

// ---------------------------------------------------------------------------
// CSV import / export
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize)]
pub struct ImportFailure {
    pub row: usize,
    pub error: String,
    pub data: Map<String, Value>,
}

#[derive(Debug, Serialize)]
pub struct ImportResult {
    pub imported: usize,
    pub failed: Vec<ImportFailure>,
}

enum InsertError {
    Row(String),
    Fatal(AppError),
}

fn csv_err(e: csv::Error) -> AppError {
    AppError::new(StatusCode::BAD_REQUEST, format!("csv error: {e}"))
}

/// R3-OPS-27 (#292): hard cap on import rows (the 10MB body cap alone
/// admits ~100k tiny rows). Oversized files reject wholesale with 422
/// before anything is inserted — same shape as `too many ids` above.
const MAX_IMPORT_ROWS: usize = 10_000;

/// #335: effective import status. An assignee can only pair with ASSIGNED
/// (an absent/IN_STOCK cell derives ASSIGNED, mirroring single-assign);
/// ASSIGNED without an assignee and MAINTENANCE/RETIRED with one are
/// inconsistent rows and are rejected.
fn resolve_import_status(
    explicit_status: Option<&str>,
    has_assignee: bool,
) -> Result<String, String> {
    let status = explicit_status.unwrap_or("IN_STOCK");
    match (status, has_assignee) {
        ("IN_STOCK", true) | ("ASSIGNED", true) => Ok("ASSIGNED".to_string()),
        ("ASSIGNED", false) => Err("status ASSIGNED requires an assignee".to_string()),
        ("MAINTENANCE" | "RETIRED", true) => {
            Err(format!("status {status} is inconsistent with an assignee"))
        }
        ("IN_STOCK" | "MAINTENANCE" | "RETIRED", false) => Ok(status.to_string()),
        _ => Err(format!("invalid status '{status}'")),
    }
}

/// POST /api/v1/assets/import — CSV body with headers:
/// name, category, serial_number, status?, purchase_date?, warranty_expiry?,
/// asset_tag?, assigned_to? (user email), specs? (JSON object),
/// currency? (ISO code; absent/empty → INR, A8/A9).
/// Valid rows are inserted (auto tag when asset_tag is empty); invalid rows
/// are reported per-row — partial success is the contract.
async fn import_assets(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    body: Bytes,
) -> Result<Json<ImportResult>, AppError> {
    let text = String::from_utf8_lossy(&body);
    let mut rdr = csv::ReaderBuilder::new()
        .flexible(true)
        .trim(csv::Trim::All)
        .from_reader(text.as_bytes());
    let headers: Vec<String> = rdr
        .headers()
        .map_err(csv_err)?
        .iter()
        .map(|h| h.trim().to_lowercase())
        .collect();
    let col = |name: &str| headers.iter().position(|h| h == name);

    for req in ["name", "category", "serial_number"] {
        if col(req).is_none() {
            return Err(AppError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                format!("missing required column: {req}"),
            ));
        }
    }

    // Valid categories come from the masters lookup (active only).
    let cats: HashSet<String> = sqlx::query_scalar(
        "SELECT code FROM lookup_options WHERE family = 'asset_category' AND active",
    )
    .fetch_all(&state.pool)
    .await?
    .into_iter()
    .collect();

    const KNOWN_STATUSES: [&str; 4] = ["IN_STOCK", "ASSIGNED", "MAINTENANCE", "RETIRED"];

    // R3-OPS-27 (#292): materialize rows up front so the row cap rejects
    // before any insert, and preload every distinct assignee email in ONE
    // query instead of a per-row SELECT (10k rows → 1 lookup, not 10k).
    let records: Vec<Result<csv::StringRecord, csv::Error>> = rdr.records().collect();
    if records.len() > MAX_IMPORT_ROWS {
        return Err(AppError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            format!("too many rows (max {MAX_IMPORT_ROWS})"),
        ));
    }
    let assignees: HashMap<String, Uuid> = match col("assigned_to") {
        None => HashMap::new(),
        Some(idx) => {
            let mut emails: Vec<String> = records
                .iter()
                .flatten()
                .filter_map(|r| r.get(idx))
                .map(|e| e.trim().to_lowercase())
                .filter(|e| !e.is_empty())
                .collect();
            emails.sort();
            emails.dedup();
            if emails.is_empty() {
                HashMap::new()
            } else {
                sqlx::query_as::<_, (String, Uuid)>(
                    "SELECT lower(email), id FROM users \
                     WHERE lower(email) = ANY($1) AND active",
                )
                .bind(&emails)
                .fetch_all(&state.pool)
                .await?
                .into_iter()
                .collect()
            }
        }
    };

    let mut imported: usize = 0;
    let mut failed: Vec<ImportFailure> = Vec::new();

    for (i, record) in records.into_iter().enumerate() {
        let row_no = i + 2; // 1-based; header row is 1
        let record = match record {
            Ok(r) => r,
            Err(e) => {
                failed.push(ImportFailure {
                    row: row_no,
                    error: format!("parse error: {e}"),
                    data: Map::new(),
                });
                continue;
            }
        };
        let get = |name: &str| -> Option<&str> {
            col(name)
                .and_then(|i| record.get(i))
                .map(str::trim)
                .filter(|s| !s.is_empty())
        };

        // Echo the row's non-empty cells back in `data` so the UI can show
        // which record failed.
        let mut data = Map::new();
        for (h, v) in headers.iter().zip(record.iter()) {
            if !v.trim().is_empty() {
                data.insert(h.clone(), Value::String(v.trim().to_string()));
            }
        }

        let mut errs: Vec<String> = Vec::new();
        let name = get("name").unwrap_or("").to_string();
        let category = get("category").unwrap_or("").to_uppercase();
        let serial = get("serial_number").unwrap_or("").to_string();
        if name.is_empty() {
            errs.push("name is required".into());
        }
        if category.is_empty() {
            errs.push("category is required".into());
        } else if !cats.contains(&category) {
            errs.push(format!("unknown category '{category}'"));
        }
        if serial.is_empty() {
            errs.push("serial_number is required".into());
        }

        let explicit_status = get("status").map(|s| s.to_uppercase());
        if let Some(status) = &explicit_status {
            if !KNOWN_STATUSES.contains(&status.as_str()) {
                errs.push(format!("invalid status '{status}'"));
            }
        }

        let parse_date = |v: Option<&str>, field: &str| -> (Option<NaiveDate>, Option<String>) {
            match v {
                None => (None, None),
                Some(d) => match NaiveDate::parse_from_str(d, "%Y-%m-%d") {
                    Ok(date) => (Some(date), None),
                    Err(_) => (None, Some(format!("invalid {field} '{d}' (expected YYYY-MM-DD)"))),
                },
            }
        };
        let (purchase_date, e1) = parse_date(get("purchase_date"), "purchase_date");
        let (warranty_expiry, e2) = parse_date(get("warranty_expiry"), "warranty_expiry");
        let (expected_eol, e3) = parse_date(get("expected_eol"), "expected_eol");
        errs.extend(e1.into_iter().chain(e2).chain(e3));

        let unit_cost: Option<f64> = match get("unit_cost") {
            None => None,
            Some(c) => match c.parse::<f64>() {
                Ok(v) if !invalid_money(v) => Some(v),
                _ => {
                    errs.push(format!("invalid unit_cost '{c}'"));
                    None
                }
            },
        };

        // A8/A9: optional currency column; absent/empty → INR (backward
        // compat with pre-0038 exports), invalid → per-row failure.
        let currency: String = match get("currency") {
            None => "INR".to_string(),
            Some(c) => match crate::models::normalize_currency_code(c) {
                Some(code) => code,
                None => {
                    errs.push(format!("invalid currency '{c}'"));
                    "INR".to_string()
                }
            },
        };

        let specs: Value = match get("specs") {
            None => json!({}),
            Some(s) => match serde_json::from_str::<Value>(s) {
                Ok(v @ Value::Object(_)) => v,
                Ok(_) => {
                    errs.push("specs must be a JSON object".into());
                    json!({})
                }
                Err(_) => {
                    errs.push("specs is not valid JSON".into());
                    json!({})
                }
            },
        };

        let assigned_to_user_id = match get("assigned_to") {
            None => None,
            Some(email) => match assignees.get(&email.to_lowercase()) {
                Some(id) => Some(*id),
                None => {
                    errs.push(format!("unknown user email '{email}'"));
                    None
                }
            },
        };

        // #335: derive/reject status-vs-assignee consistency now that the
        // assignee is resolved (absent/IN_STOCK + assignee → ASSIGNED).
        let status = match resolve_import_status(
            explicit_status.as_deref(),
            assigned_to_user_id.is_some(),
        ) {
            Ok(s) => s,
            Err(msg) => {
                if !errs.contains(&msg) {
                    errs.push(msg);
                }
                "IN_STOCK".to_string()
            }
        };

        if !errs.is_empty() {
            failed.push(ImportFailure {
                row: row_no,
                error: errs.join("; "),
                data,
            });
            continue;
        }

        let custom_tag = get("asset_tag").map(str::to_string);
        match insert_imported_asset(
            &state.pool,
            &name,
            &category,
            &serial,
            &status,
            assigned_to_user_id,
            &specs,
            purchase_date,
            warranty_expiry,
            unit_cost,
            &currency,
            expected_eol,
            custom_tag,
        )
        .await
        {
            Ok(_) => imported += 1,
            Err(InsertError::Row(msg)) => failed.push(ImportFailure {
                row: row_no,
                error: msg,
                data,
            }),
            Err(InsertError::Fatal(e)) => return Err(e),
        }
    }

    if imported > 0 || !failed.is_empty() {
        sqlx::query(
            "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff) \
             VALUES ($1, 'ASSET_IMPORT', 'asset', $2, $3)",
        )
        .bind(actor_id)
        .bind(Uuid::new_v4())
        .bind(json!({ "imported": imported, "failed": failed.len() }))
        .execute(&state.pool)
        .await?;
    }

    Ok(Json(ImportResult { imported, failed }))
}

/// Insert one imported asset. `custom_tag` is honored verbatim (a collision is
/// a Row error); when None the next MAX-suffix tag is allocated with retries.
async fn insert_imported_asset(
    pool: &PgPool,
    name: &str,
    category: &str,
    serial: &str,
    status: &str,
    assigned_to_user_id: Option<Uuid>,
    specs: &Value,
    purchase_date: Option<NaiveDate>,
    warranty_expiry: Option<NaiveDate>,
    unit_cost: Option<f64>,
    currency: &str,
    expected_eol: Option<NaiveDate>,
    custom_tag: Option<String>,
) -> Result<Asset, InsertError> {
    for attempt in 0..3 {
        let asset_tag = match &custom_tag {
            Some(t) => t.clone(),
            None => allocate_next_asset_tag(pool)
                .await
                .map_err(|e| InsertError::Fatal(e.into()))?,
        };
        let result = sqlx::query_as::<_, Asset>(&format!(
            "INSERT INTO assets (asset_tag, name, category, serial_number, status, \
             assigned_to_user_id, specs, purchase_date, warranty_expiry, unit_cost, currency, expected_eol) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) {ASSET_RETURNING}"
        ))
        .bind(&asset_tag)
        .bind(name)
        .bind(category)
        .bind(serial)
        .bind(status)
        .bind(assigned_to_user_id)
        .bind(specs)
        .bind(purchase_date)
        .bind(warranty_expiry)
        .bind(unit_cost)
        .bind(currency)
        .bind(expected_eol)
        .fetch_one(pool)
        .await;

        match result {
            Ok(asset) => return Ok(asset),
            Err(sqlx::Error::Database(db_err)) if db_err.is_unique_violation() => {
                let cons = db_err.constraint().unwrap_or("");
                if cons == "assets_serial_number_key" {
                    return Err(InsertError::Row("serial_number already exists".into()));
                }
                if cons == "assets_asset_tag_key" && custom_tag.is_some() {
                    return Err(InsertError::Row(format!(
                        "asset_tag '{asset_tag}' already exists"
                    )));
                }
                if cons == "assets_asset_tag_key" && attempt < 2 {
                    continue; // auto-tag race, retry
                }
                return Err(InsertError::Row(format!(
                    "unique constraint violation: {cons}"
                )));
            }
            Err(err) => return Err(InsertError::Fatal(err.into())),
        }
    }
    Err(InsertError::Row(
        "could not allocate a unique asset tag".into(),
    ))
}

/// GET /api/v1/assets/export?search=&category=&status= — CSV download of the
/// filtered registry (mirrors list_assets filters; capped at 10k rows).
async fn export_assets(
    State(state): State<AppState>,
    Query(params): Query<AssetListParams>,
) -> Result<impl axum::response::IntoResponse, AppError> {
    let mut qb = QueryBuilder::new(ASSET_SELECT);
    qb.push(" WHERE ");
    let mut any = false;
    if let Some(search) = params.search.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        any = true;
        let pattern = search_pattern(search);
        qb.push("(a.name ILIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '\\'")
            .push(" OR a.asset_tag ILIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '\\'")
            .push(" OR a.serial_number ILIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '\\'")
            .push(")");
    }
    if let Some(category) = params.category.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if any {
            qb.push(" AND ");
        }
        qb.push("a.category = ").push_bind(category);
        any = true;
    }
    if let Some(location_id) = params.location_id {
        if any {
            qb.push(" AND ");
        }
        qb.push("a.location_id = ").push_bind(location_id);
        any = true;
    }
    if let Some(status) = params.status.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if any {
            qb.push(" AND ");
        }
        qb.push("a.status = ").push_bind(status);
        any = true;
    }
    if !any {
        qb.push("1 = 1");
    }
    // Export a specific selection: ids=a,b,c (bulk export from the UI).
    if let Some(ids_csv) = params.ids.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let ids: Vec<Uuid> = ids_csv
            .split(',')
            .filter_map(|p| p.trim().parse::<Uuid>().ok())
            .collect();
        if ids.is_empty() {
            return Err(AppError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "ids must be a comma-separated list of valid UUIDs",
            ));
        }
        if ids.len() > BULK_MAX_IDS {
            return Err(AppError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                format!("too many ids (max {BULK_MAX_IDS})"),
            ));
        }
        // NOTE: QueryBuilder::push_bind INLINES values into the SQL text —
        // a Vec<Uuid> becomes an unquoted `{...}` array literal, a bare Uuid
        // is inlined WITHOUT quotes, and a String binds as TEXT (no `uuid =
        // text` operator). Since `ids` are already validated by
        // `parse::<Uuid>()`, inline them as quoted literals: Postgres coerces
        // 'uuid' literals to uuid (index-friendly) and there is no injection
        // surface.
        // The `AND` here is UNCONDITIONAL: WHERE is always followed by either
        // a filter chain or the `1 = 1` fallback — never nothing. Guarding it
        // with `if any` produced `WHERE 1 = 1a.id IN (...)` on pure ids
        // exports (the `"1a"` error).
        qb.push(" AND ");
        qb.push("a.id IN (");
        for (i, id) in ids.iter().enumerate() {
            if i > 0 {
                qb.push(", ");
            }
            qb.push("'").push(id.to_string()).push("'");
        }
        qb.push(")");
    }
    qb.push(" ORDER BY ")
        .push(asset_sort(params.sort.as_deref().unwrap_or("created_at")));
    if params.order.as_deref() == Some("asc") {
        qb.push(" ASC");
    } else {
        qb.push(" DESC");
    }
    qb.push(" LIMIT 10000");

    let assets = qb.build_query_as::<Asset>().fetch_all(&state.pool).await?;

    let mut wtr = csv::Writer::from_writer(Vec::new());
    wtr.write_record([
        "asset_tag",
        "name",
        "category",
        "serial_number",
        "status",
        "assigned_to",
        "purchase_date",
        "warranty_expiry",
        "unit_cost",
        "currency",
        "expected_eol",
        "current_value",
        "specs",
        "created_at",
    ])
    .map_err(csv_err)?;
    for a in &assets {
        wtr.write_record(vec![
            crate::routes::csv_safe(&a.asset_tag),
            crate::routes::csv_safe(&a.name),
            crate::routes::csv_safe(&a.category),
            crate::routes::csv_safe(&a.serial_number),
            crate::routes::csv_safe(&a.status),
            crate::routes::csv_safe(&a.assigned_user_name.clone().unwrap_or_default()),
            crate::routes::csv_safe(&a.purchase_date.map(|d| d.to_string()).unwrap_or_default()),
            crate::routes::csv_safe(&a.warranty_expiry.map(|d| d.to_string()).unwrap_or_default()),
            crate::routes::csv_safe(&a.unit_cost.map(|c| format!("{c:.2}")).unwrap_or_default()),
            crate::routes::csv_safe(&a.currency),
            crate::routes::csv_safe(&a.expected_eol.map(|d| d.to_string()).unwrap_or_default()),
            crate::routes::csv_safe(&a.current_value.map(|c| format!("{c:.2}")).unwrap_or_default()),
            crate::routes::csv_safe(&a.specs.to_string()),
            a.created_at.to_rfc3339(),
        ])
        .map_err(csv_err)?;
    }
    let body = wtr
        .into_inner()
        .map_err(|e| AppError::new(StatusCode::INTERNAL_SERVER_ERROR, format!("csv write error: {}", e.into_error())))?;

    Ok((
        [
            (header::CONTENT_TYPE, "text/csv; charset=utf-8"),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=\"assets.csv\"",
            ),
        ],
        body,
    ))
}

// ---------------------------------------------------------------------------
// Bulk operations (multi-select: status, assign, delete, export-by-ids)
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct BulkIds {
    pub ids: Vec<Uuid>,
}

/// POST /assets/{id}/scan-audit — physical audit scan. ANY authed user may
/// record one (factory-floor audits); each scan logs a lifecycle event +
/// audit-log row. Returns the found-asset snapshot for scanner confirmation.
#[derive(Debug, Serialize)]
pub struct QrScanResult {
    pub asset_tag: String,
    pub name: String,
    pub status: String,
    pub serial_number: String,
}

pub async fn scan_audit(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Extension(uid): Extension<Uuid>,
) -> Result<Json<QrScanResult>, AppError> {
    let row = sqlx::query_as::<_, (Uuid, String, String, String, String)>(
        "SELECT id, asset_tag, name, status, serial_number FROM assets WHERE id = $1",
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::not_found("asset not found"))?;

    log_lifecycle_event(
        &state.pool,
        row.0,
        Some(&row.3),
        &row.3,
        Some(uid),
        Some("QR scan audit"),
    )
    .await?;
    sqlx::query(
        "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff) \
         VALUES ($1, 'ASSET_SCAN_AUDIT', 'asset', $2, $3)",
    )
    .bind(uid)
    .bind(id)
    .bind(json!({"tag": row.1, "name": row.2}))
    .execute(&state.pool)
    .await?;

    Ok(Json(QrScanResult {
        asset_tag: row.1,
        name: row.2,
        status: row.3,
        serial_number: row.4,
    }))
}

#[derive(Debug, Deserialize)]
pub struct BulkStatusRequest {
    pub ids: Vec<Uuid>,
    pub status: String,
}

#[derive(Debug, Deserialize)]
pub struct BulkAssignRequest {
    pub ids: Vec<Uuid>,
    pub assigned_to_user_id: Option<Uuid>,
}

#[derive(Debug, Serialize)]
pub struct BulkResult {
    pub updated: i64,
}

const BULK_MAX_IDS: usize = 500;

fn validate_bulk_ids(ids: &[Uuid]) -> Result<(), AppError> {
    if ids.is_empty() {
        return Err(AppError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "ids must not be empty",
        ));
    }
    if ids.len() > BULK_MAX_IDS {
        return Err(AppError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            format!("too many ids (max {BULK_MAX_IDS})"),
        ));
    }
    Ok(())
}

/// PATCH /api/v1/assets/bulk/status — {ids, status} → update all matching rows.
async fn bulk_update_status(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Json(body): Json<BulkStatusRequest>,
) -> Result<Json<BulkResult>, AppError> {
    validate_bulk_ids(&body.ids)?;
    let status = body.status.trim().to_uppercase();
    const KNOWN_STATUSES: [&str; 4] = ["IN_STOCK", "ASSIGNED", "MAINTENANCE", "RETIRED"];
    if !KNOWN_STATUSES.contains(&status.as_str()) {
        return Err(AppError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            format!("invalid status '{status}'"),
        ));
    }

    // R3-OPS-21 (#250): the whole batch (validation read, lifecycle
    // history, UPDATE, audit) runs in ONE transaction — history can never
    // survive a failed/rolled-back update (no phantom history), and a
    // mid-batch failure leaves every asset untouched (all-or-nothing).
    let mut tx = state.pool.begin().await?;
    let current_statuses: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT status FROM assets WHERE id = ANY($1)",
    )
    .bind(&body.ids)
    .fetch_all(&mut *tx)
    .await?;
    for from in &current_statuses {
        if !can_transition(from, &status) {
            return Err(transition_error(from, &status));
        }
    }

    // Lifecycle history for every changed asset — MUST run BEFORE the UPDATE
    // (from_status reads the pre-change value).
    sqlx::query(
        "INSERT INTO asset_lifecycle_events (asset_id, from_status, to_status, actor_id, note) \
         SELECT id, status, $2, $3, 'bulk status change' FROM assets WHERE id = ANY($1) \
           AND status <> $2",
    )
    .bind(&body.ids)
    .bind(&status)
    .bind(actor_id)
    .execute(&mut *tx)
    .await?;

    let result = sqlx::query(
        "UPDATE assets SET status = $2, updated_at = NOW() WHERE id = ANY($1)",
    )
    .bind(&body.ids)
    .bind(&status)
    .execute(&mut *tx)
    .await?;
    let updated = result.rows_affected() as i64;

    sqlx::query(
        "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff) \
         VALUES ($1, 'ASSET_BULK_STATUS', 'asset', $2, $3)",
    )
    .bind(actor_id)
    .bind(Uuid::new_v4())
    .bind(json!({ "count": updated, "status": status }))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    Ok(Json(BulkResult { updated }))
}

/// PATCH /api/v1/assets/bulk/assign — {ids, assigned_to_user_id|null} → (un)assign all.
async fn bulk_assign(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Json(body): Json<BulkAssignRequest>,
) -> Result<Json<BulkResult>, AppError> {
    validate_bulk_ids(&body.ids)?;

    // Guard against a dangling FK reference (would otherwise 500) and
    // against inactive users (#334 parity with single-assign).
    if let Some(user_id) = body.assigned_to_user_id {
        let user_exists: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM users WHERE id = $1 AND active = TRUE)")
                .bind(user_id)
                .fetch_one(&state.pool)
                .await?;
        if !user_exists {
            return Err(AppError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "assigned_to_user_id does not reference an existing active user",
            ));
        }
    }

    // Auto-transition lifecycle status with the assignment (assign →
    // ASSIGNED, unassign → IN_STOCK), rejecting any asset that can't make
    // the move (e.g. RETIRED). Per-asset events BEFORE the UPDATE.
    let target = if body.assigned_to_user_id.is_some() {
        "ASSIGNED"
    } else {
        "IN_STOCK"
    };
    // R3-OPS-21 (#250): one transaction for the whole batch (validation
    // read, lifecycle history, UPDATE, audit) — see bulk_update_status.
    let mut tx = state.pool.begin().await?;
    let current_statuses: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT status FROM assets WHERE id = ANY($1)",
    )
    .bind(&body.ids)
    .fetch_all(&mut *tx)
    .await?;
    for from in &current_statuses {
        if !can_transition(from, target) {
            return Err(transition_error(from, target));
        }
    }
    sqlx::query(
        "INSERT INTO asset_lifecycle_events (asset_id, from_status, to_status, actor_id, note) \
         SELECT id, status, $2, $3, 'bulk assignment' FROM assets WHERE id = ANY($1) \
           AND status <> $2",
    )
    .bind(&body.ids)
    .bind(target)
    .bind(actor_id)
    .execute(&mut *tx)
    .await?;

    let result = sqlx::query(
        "UPDATE assets SET assigned_to_user_id = $2, status = $3, updated_at = NOW() \
         WHERE id = ANY($1)",
    )
    .bind(&body.ids)
    .bind(body.assigned_to_user_id)
    .bind(target)
    .execute(&mut *tx)
    .await?;
    let updated = result.rows_affected() as i64;

    sqlx::query(
        "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff) \
         VALUES ($1, 'ASSET_BULK_ASSIGN', 'asset', $2, $3)",
    )
    .bind(actor_id)
    .bind(Uuid::new_v4())
    .bind(json!({ "count": updated, "assigned_to_user_id": body.assigned_to_user_id }))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    Ok(Json(BulkResult { updated }))
}

/// DELETE /api/v1/assets/bulk — {ids} → delete all matching assets.
/// FK safety: ci_relationships CASCADEs, tickets.asset_id SET NULLs.
async fn bulk_delete(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Json(body): Json<BulkIds>,
) -> Result<Json<BulkResult>, AppError> {
    validate_bulk_ids(&body.ids)?;

    // R3-OPS-28 (#292): capture document storage paths BEFORE the delete —
    // asset_documents rows CASCADE away with the assets, but the PDF files
    // on disk would orphan. Removed best-effort after a successful delete.
    let doc_paths: Vec<String> = sqlx::query_scalar(
        "SELECT storage_path FROM asset_documents WHERE asset_id = ANY($1)",
    )
    .bind(&body.ids)
    .fetch_all(&state.pool)
    .await?;

    let result = sqlx::query("DELETE FROM assets WHERE id = ANY($1)")
        .bind(&body.ids)
        .execute(&state.pool)
        .await?;
    let deleted = result.rows_affected() as i64;

    for p in &doc_paths {
        let _ = std::fs::remove_file(p);
    }

    sqlx::query(
        "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff) \
         VALUES ($1, 'ASSET_BULK_DELETE', 'asset', $2, $3)",
    )
    .bind(actor_id)
    .bind(Uuid::new_v4())
    .bind(json!({ "count": deleted }))
    .execute(&state.pool)
    .await?;

    Ok(Json(BulkResult { updated: deleted }))
}

#[cfg(test)]
mod asset_tag_tests {
    use super::*;

    /// Serializes DB tests that allocate auto `AST-` tags against the
    /// #246 test's exact-tag assertions on the shared scratch DB.
    static ASSET_TAG_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    /// GL-INV-BE-04 (#345): search pattern escapes LIKE wildcards.
    #[test]
    fn search_pattern_escapes_wildcards() {
        assert_eq!(search_pattern("printer"), "%printer%");
        assert_eq!(search_pattern("100%_x\\y"), "%100\\%\\_x\\\\y%");
        assert_eq!(search_pattern("%"), "%\\%%");
    }

    /// GL-INV-BE-07 (#346): negative/non-finite money is invalid; zero is not.
    #[test]
    fn invalid_money_rejects_negative_and_non_finite() {
        assert!(invalid_money(-0.01));
        assert!(invalid_money(f64::NAN));
        assert!(invalid_money(f64::INFINITY));
        assert!(!invalid_money(0.0));
        assert!(!invalid_money(42.5));
    }

    /// R3-OPS-10 (#239): create status normalization — absent/blank →
    /// IN_STOCK, known statuses trimmed+uppercased, garbage → 422.
    #[test]
    fn normalize_create_status_defaults_and_rejects_garbage() {
        assert_eq!(normalize_create_status(None).unwrap(), "IN_STOCK");
        assert_eq!(normalize_create_status(Some("")).unwrap(), "IN_STOCK");
        assert_eq!(normalize_create_status(Some("  ")).unwrap(), "IN_STOCK");
        assert_eq!(
            normalize_create_status(Some(" assigned ")).unwrap(),
            "ASSIGNED"
        );
        assert_eq!(
            normalize_create_status(Some("MAINTENANCE")).unwrap(),
            "MAINTENANCE"
        );
        let err = normalize_create_status(Some("GARBAGE")).unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "invalid status 'GARBAGE'");
    }

    // ── Pure derivation (#246) ────────────────────────────────────────────

    #[test]
    fn next_tag_uses_max_suffix_not_count() {
        // After deleting non-max AST-0002 from {0001, 0002, 0003}: count
        // drops to 2 (old COUNT+1 → AST-0003, a permanent collision) but
        // max stays 3, so the next tag must be AST-0004.
        let cases = [
            (Some(3), 2, "AST-0004"),
            (Some(1), 1, "AST-0002"),
            (Some(9999), 5, "AST-10000"),
            (None, 0, "AST-0001"),
            (None, 3, "AST-0004"),
        ];
        for (max_suffix, count, expected) in cases {
            assert_eq!(
                next_asset_tag(max_suffix, count),
                expected,
                "input: max_suffix={max_suffix:?} count={count}"
            );
        }
    }

    // ── DB-backed (TEST_DATABASE_URL, skipped when absent) ───────────────

    async fn test_pool() -> Option<sqlx::PgPool> {
        match std::env::var("TEST_DATABASE_URL") {
            Ok(url) => match sqlx::postgres::PgPoolOptions::new()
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
                    eprintln!("skipping DB-backed asset-tag test ({e})");
                    None
                }
            },
            Err(_) => {
                eprintln!("skipping DB-backed asset-tag test (TEST_DATABASE_URL unset)");
                None
            }
        }
    }

    fn create_body(name: String, serial: String) -> CreateAssetRequest {
        CreateAssetRequest {
            name,
            category: "LAPTOP".into(),
            serial_number: serial,
            status: None,
            specs: None,
            purchase_date: None,
            warranty_expiry: None,
            unit_cost: None,
            currency: None,
            expected_eol: None,
            vendor_id: None,
            location_id: None,
            assigned_to_user_id: None,
        }
    }

    /// #246: after a non-max asset is deleted, both single-create and
    /// CSV-import auto-tagging must allocate max+1, not count+1 (which
    /// collides with the surviving max tag on every retry).
    #[tokio::test]
    async fn create_and_import_survive_non_max_delete() {
        let Some(pool) = test_pool().await else {
            return;
        };
        let _tag_guard = ASSET_TAG_LOCK.lock().await;
        let marker = Uuid::new_v4().simple().to_string();
        let serial = |i: u32| format!("SER-246-{marker}-{i}");

        // Seed a controlled suffix ladder directly, then delete the
        // non-max middle row — the exact post-delete state that wedged
        // COUNT+1 allocation.
        for (i, tag) in [(1, "AST-900001"), (2, "AST-900002"), (3, "AST-900003")] {
            sqlx::query(
                "INSERT INTO assets (asset_tag, name, category, serial_number) \
                 VALUES ($1, $2, 'LAPTOP', $3)",
            )
            .bind(tag)
            .bind(format!("asset-246-{marker}-{i}"))
            .bind(serial(i))
            .execute(&pool)
            .await
            .expect("seed asset");
        }
        sqlx::query("DELETE FROM assets WHERE asset_tag = 'AST-900002' AND serial_number = $1")
            .bind(serial(2))
            .execute(&pool)
            .await
            .expect("delete non-max asset");

        // Single create via the retry helper.
        let created = insert_asset_with_tag_retry(
            &pool,
            &create_body(format!("created-246-{marker}"), serial(4)),
            None,
        )
        .await
        .expect("create after non-max delete must succeed");
        assert_eq!(created.asset_tag, "AST-900004");

        // CSV-import auto-tag path (custom_tag = None).
        let imported = match insert_imported_asset(
            &pool,
            &format!("imported-246-{marker}"),
            "LAPTOP",
            &serial(5),
            "IN_STOCK",
            None,
            &json!({}),
            None,
            None,
            None,
            "USD",
            None,
            None,
        )
        .await
        {
            Ok(asset) => asset,
            Err(InsertError::Row(msg)) => panic!("import row error: {msg}"),
            Err(InsertError::Fatal(e)) => panic!("import fatal error: {e:?}"),
        };
        assert_eq!(imported.asset_tag, "AST-900005");
        assert_eq!(imported.currency, "USD", "import insert path stores the currency code");

        // Cleanup: scratch DB persists across runs.
        sqlx::query("DELETE FROM assets WHERE serial_number LIKE $1")
            .bind(format!("SER-246-{marker}-%"))
            .execute(&pool)
            .await
            .expect("cleanup asset-tag test rows");
    }

    // ── #334/#335 pure derivations ────────────────────────────────────────

    #[test]
    fn assign_target_status_rejects_retired_assign() {
        let err = assign_target_status("RETIRED", true).unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(assign_target_status("RETIRED", false).unwrap(), "RETIRED");
        assert_eq!(assign_target_status("IN_STOCK", true).unwrap(), "ASSIGNED");
        assert_eq!(assign_target_status("ASSIGNED", false).unwrap(), "IN_STOCK");
        assert_eq!(assign_target_status("MAINTENANCE", true).unwrap(), "ASSIGNED");
    }

    #[test]
    fn asset_currency_validation_defaults_uppercase_and_422s() {
        // Create: absent/blank → INR (licenses.rs pattern), lowercase → upper.
        assert_eq!(normalize_asset_currency(None).unwrap(), "INR");
        assert_eq!(normalize_asset_currency(Some("")).unwrap(), "INR");
        assert_eq!(normalize_asset_currency(Some("usd")).unwrap(), "USD");
        assert_eq!(normalize_asset_currency(Some(" eur ")).unwrap(), "EUR");
        for bad in ["US", "USDD", "U1D"] {
            let err = normalize_asset_currency(Some(bad)).unwrap_err();
            assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY, "input: {bad}");
            assert_eq!(err.message, "currency must be a 3-letter code");
        }
        // Patch: absent/blank → None (keep existing), valid → normalized.
        assert_eq!(patch_asset_currency(None).unwrap(), None);
        assert_eq!(patch_asset_currency(Some("")).unwrap(), None);
        assert_eq!(patch_asset_currency(Some("gbp")).unwrap(), Some("GBP".to_string()));
        assert_eq!(
            patch_asset_currency(Some("US")).unwrap_err().status,
            StatusCode::UNPROCESSABLE_ENTITY
        );
    }

    #[test]
    fn import_status_derives_assigned_and_rejects_inconsistent() {
        let ok_cases: [(Option<&str>, bool, &str); 6] = [
            (None, true, "ASSIGNED"),
            (Some("IN_STOCK"), true, "ASSIGNED"),
            (Some("ASSIGNED"), true, "ASSIGNED"),
            (None, false, "IN_STOCK"),
            (Some("MAINTENANCE"), false, "MAINTENANCE"),
            (Some("RETIRED"), false, "RETIRED"),
        ];
        for (explicit, has_assignee, expected) in ok_cases {
            assert_eq!(
                resolve_import_status(explicit, has_assignee).unwrap(),
                expected,
                "input: explicit={explicit:?} has_assignee={has_assignee}"
            );
        }
        for (explicit, has_assignee) in [
            (Some("ASSIGNED"), false),
            (Some("MAINTENANCE"), true),
            (Some("RETIRED"), true),
            (Some("BOGUS"), false),
        ] {
            assert!(
                resolve_import_status(explicit, has_assignee).is_err(),
                "input: explicit={explicit:?} has_assignee={has_assignee} must be rejected"
            );
        }
    }

    // ── #333/#334/#335 DB-backed (TEST_DATABASE_URL, skipped when absent) ─

    fn test_state(pool: &PgPool) -> AppState {
        AppState {
            pool: pool.clone(),
            login_attempts: Default::default(),
            opencode_api_key: None,
        }
    }

    async fn seed_gl_user(pool: &PgPool, marker: &str, label: &str, active: bool) -> Uuid {
        sqlx::query_scalar(
            "INSERT INTO users (name, email, role, department, password_hash, active) \
             VALUES ($1, $2, 'ADMIN', 'IT', 'test-hash', $3) RETURNING id",
        )
        .bind(format!("gl334-{label}-{marker}"))
        .bind(format!("gl334-{label}-{marker}@example.com"))
        .bind(active)
        .fetch_one(pool)
        .await
        .expect("seed user")
    }

    async fn seed_gl_asset(pool: &PgPool, marker: &str, i: u32, status: &str) -> Uuid {
        sqlx::query_scalar(
            "INSERT INTO assets (asset_tag, name, category, serial_number, status) \
             VALUES ($1, $2, 'LAPTOP', $3, $4) RETURNING id",
        )
        .bind(format!("GL334-{marker}-{i}"))
        .bind(format!("asset-334-{marker}-{i}"))
        .bind(format!("SER-334-{marker}-{i}"))
        .bind(status)
        .fetch_one(pool)
        .await
        .expect("seed asset")
    }

    /// #334: single-assign rejects RETIRED assets and inactive users;
    /// #333: create/assign audit + lifecycle rows carry the actor.
    #[tokio::test]
    async fn assign_guards_and_actor_attribution() {
        let Some(pool) = test_pool().await else {
            return;
        };
        // create_asset below allocates an auto AST- tag: serialize with #246.
        let _tag_guard = ASSET_TAG_LOCK.lock().await;
        let marker = Uuid::new_v4().simple().to_string();
        let state = test_state(&pool);
        let actor = seed_gl_user(&pool, &marker, "actor", true).await;
        let target = seed_gl_user(&pool, &marker, "target", true).await;
        let inactive = seed_gl_user(&pool, &marker, "inactive", false).await;
        let retired = seed_gl_asset(&pool, &marker, 1, "RETIRED").await;
        let stock = seed_gl_asset(&pool, &marker, 2, "IN_STOCK").await;

        // RETIRED asset + active user -> 422, no assignee bound.
        let err = assign_asset(
            State(state.clone()),
            Path(retired),
            Extension(actor),
            Json(AssignAssetRequest {
                assigned_to_user_id: Some(target),
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        let (status, assignee): (String, Option<Uuid>) =
            sqlx::query_as("SELECT status, assigned_to_user_id FROM assets WHERE id = $1")
                .bind(retired)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(status, "RETIRED");
        assert!(assignee.is_none());

        // IN_STOCK asset + inactive user -> 422, no assignee bound.
        let err = assign_asset(
            State(state.clone()),
            Path(stock),
            Extension(actor),
            Json(AssignAssetRequest {
                assigned_to_user_id: Some(inactive),
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        let assignee: Option<Uuid> =
            sqlx::query_scalar("SELECT assigned_to_user_id FROM assets WHERE id = $1")
                .bind(stock)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert!(assignee.is_none());

        // Happy path: attributed audit + lifecycle rows.
        let Json(updated) = assign_asset(
            State(state.clone()),
            Path(stock),
            Extension(actor),
            Json(AssignAssetRequest {
                assigned_to_user_id: Some(target),
            }),
        )
        .await
        .expect("assign to active user on stock asset");
        assert_eq!(updated.status, "ASSIGNED");
        let audit_actor: Option<Uuid> = sqlx::query_scalar(
            "SELECT actor_id FROM audit_logs WHERE target_id = $1 AND action = 'ASSET_ASSIGN' \
             ORDER BY created_at DESC LIMIT 1",
        )
        .bind(stock)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(audit_actor, Some(actor));
        let lifecycle_actor: Option<Uuid> = sqlx::query_scalar(
            "SELECT actor_id FROM asset_lifecycle_events WHERE asset_id = $1 \
             ORDER BY created_at DESC LIMIT 1",
        )
        .bind(stock)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(lifecycle_actor, Some(actor));

        // Create attribution (#333).
        let (code, Json(created)) = create_asset(
            State(state.clone()),
            Extension(actor),
            Json(create_body(
                format!("created-333-{marker}"),
                format!("SER-334-{marker}-9"),
            )),
        )
        .await
        .expect("create asset");
        assert_eq!(code, StatusCode::CREATED);
        let audit_actor: Option<Uuid> = sqlx::query_scalar(
            "SELECT actor_id FROM audit_logs WHERE target_id = $1 AND action = 'ASSET_CREATE' \
             ORDER BY created_at DESC LIMIT 1",
        )
        .bind(created.id)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(audit_actor, Some(actor));

        // Cleanup (scratch DB persists across runs).
        sqlx::query("DELETE FROM audit_logs WHERE target_id = ANY($1)")
            .bind([retired, stock, created.id])
            .execute(&pool)
            .await
            .expect("cleanup audit");
        sqlx::query("DELETE FROM assets WHERE serial_number LIKE $1")
            .bind(format!("SER-334-{marker}-%"))
            .execute(&pool)
            .await
            .expect("cleanup assets");
        sqlx::query("DELETE FROM users WHERE email LIKE $1")
            .bind(format!("gl334-%-{marker}@example.com"))
            .execute(&pool)
            .await
            .expect("cleanup users");
    }

    /// #335 + #333: a CSV row with an assignee and no status imports as
    /// ASSIGNED (not IN_STOCK), an ASSIGNED row without assignee fails,
    /// and the import audit row carries the actor.
    #[tokio::test]
    async fn import_derives_assigned_status_and_attributes_audit() {
        let Some(pool) = test_pool().await else {
            return;
        };
        let marker = Uuid::new_v4().simple().to_string();
        let state = test_state(&pool);
        let actor = seed_gl_user(&pool, &marker, "actor", true).await;
        let target = seed_gl_user(&pool, &marker, "target", true).await;
        let target_email: String = sqlx::query_scalar("SELECT email FROM users WHERE id = $1")
            .bind(target)
            .fetch_one(&pool)
            .await
            .unwrap();

        let serial_ok = format!("SER-335-{marker}-1");
        let serial_bad = format!("SER-335-{marker}-2");
        let csv = format!(
            "name,category,serial_number,assigned_to,status,asset_tag\n\
             imported-335-{marker},LAPTOP,{serial_ok},{target_email},,GL335-{marker}-1\n\
             bad-335-{marker},LAPTOP,{serial_bad},,ASSIGNED,GL335-{marker}-2\n"
        );
        let Json(result) = import_assets(State(state), Extension(actor), Bytes::from(csv))
            .await
            .expect("import");
        assert_eq!(result.imported, 1);
        assert_eq!(result.failed.len(), 1);

        let (status, assignee): (String, Option<Uuid>) =
            sqlx::query_as("SELECT status, assigned_to_user_id FROM assets WHERE serial_number = $1")
                .bind(&serial_ok)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(status, "ASSIGNED");
        assert_eq!(assignee, Some(target));

        let audit_actor_exists: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM audit_logs \
             WHERE actor_id = $1 AND action = 'ASSET_IMPORT')",
        )
        .bind(actor)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert!(audit_actor_exists);

        sqlx::query("DELETE FROM audit_logs WHERE actor_id = $1 AND action = 'ASSET_IMPORT'")
            .bind(actor)
            .execute(&pool)
            .await
            .expect("cleanup import audit");
        sqlx::query("DELETE FROM assets WHERE serial_number LIKE $1")
            .bind(format!("SER-335-{marker}-%"))
            .execute(&pool)
            .await
            .expect("cleanup imported assets");
        sqlx::query("DELETE FROM users WHERE email LIKE $1")
            .bind(format!("gl334-%-{marker}@example.com"))
            .execute(&pool)
            .await
            .expect("cleanup users");
    }

    // ── Round-2 (#360 review): BE-06 / CT-05 / import-inf DB tests ──────

    fn patch_text(
        name: Option<String>,
        category: Option<String>,
        serial_number: Option<String>,
    ) -> UpdateAssetRequest {
        UpdateAssetRequest {
            name,
            category,
            serial_number,
            status: None,
            specs: None,
            purchase_date: None,
            warranty_expiry: None,
            unit_cost: None,
            currency: None,
            expected_eol: None,
            vendor_id: None,
            location_id: None,
        }
    }

    /// GL-INV-BE-06 (#346): PATCH must not blank required text fields
    /// (name/category/serial_number) — 422 and the stored row is unchanged.
    #[tokio::test]
    async fn patch_blank_required_text_rejected() {
        let Some(pool) = test_pool().await else { return };
        let marker = Uuid::new_v4().simple().to_string();
        let state = test_state(&pool);
        let actor = seed_gl_user(&pool, &marker, "actor", true).await;
        let asset = seed_gl_asset(&pool, &marker, 7, "IN_STOCK").await;
        let (orig_name, orig_cat, orig_serial): (String, String, String) =
            sqlx::query_as("SELECT name, category, serial_number FROM assets WHERE id = $1")
                .bind(asset)
                .fetch_one(&pool)
                .await
                .unwrap();

        for (field, body) in [
            ("name", patch_text(Some("   ".into()), None, None)),
            ("category", patch_text(None, Some("".into()), None)),
            ("serial_number", patch_text(None, None, Some("  ".into()))),
        ] {
            let err = update_asset(State(state.clone()), Path(asset), Extension(actor), Json(body))
                .await
                .unwrap_err();
            assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY, "for {field}");
            assert!(
                err.message.contains(&format!("{field} must not be empty")),
                "for {field}, message: {}",
                err.message
            );
            let (name, cat, serial): (String, String, String) =
                sqlx::query_as("SELECT name, category, serial_number FROM assets WHERE id = $1")
                    .bind(asset)
                    .fetch_one(&pool)
                    .await
                    .unwrap();
            assert_eq!((&orig_name, &orig_cat, &orig_serial), (&name, &cat, &serial), "for {field}");
        }

        // Guard against over-rejection: a real rename still applies.
        let Json(updated) = update_asset(
            State(state.clone()),
            Path(asset),
            Extension(actor),
            Json(patch_text(Some(format!("renamed-346-{marker}")), None, None)),
        )
        .await
        .expect("valid rename must apply");
        assert_eq!(updated.name, format!("renamed-346-{marker}"));

        sqlx::query("DELETE FROM audit_logs WHERE target_id = $1")
            .bind(asset)
            .execute(&pool)
            .await
            .expect("cleanup audit");
        sqlx::query("DELETE FROM assets WHERE id = $1")
            .bind(asset)
            .execute(&pool)
            .await
            .expect("cleanup asset");
        sqlx::query("DELETE FROM users WHERE email LIKE $1")
            .bind(format!("gl334-%-{marker}@example.com"))
            .execute(&pool)
            .await
            .expect("cleanup users");
    }

    /// R3-OPS-10/11/20 (#239/#240/#249): create_asset validation (empty
    /// name/category, garbage status → 422, nothing persisted), unknown
    /// vendor_id → 422 (was 500 FK), duplicate serial → 409 on both the
    /// create insert and a PATCH onto a taken serial.
    #[tokio::test]
    async fn create_asset_validation_vendor_fk_and_duplicate_serial() {
        let Some(pool) = test_pool().await else { return };
        let _tag_guard = ASSET_TAG_LOCK.lock().await;
        let marker = Uuid::new_v4().simple().to_string();
        let state = test_state(&pool);
        let actor = seed_gl_user(&pool, &marker, "actor", true).await;

        // Empty name → 422.
        let bad = create_body("   ".into(), format!("SER-P2-{marker}-noname"));
        let err = create_asset(State(state.clone()), Extension(actor), Json(bad))
            .await
            .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "name must not be empty");

        // Empty category → 422.
        let mut bad = create_body(
            format!("r3p2-{marker}"),
            format!("SER-P2-{marker}-nocat"),
        );
        bad.category = "  ".into();
        let err = create_asset(State(state.clone()), Extension(actor), Json(bad))
            .await
            .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "category must not be empty");

        // Garbage status → 422, nothing persisted.
        let serial_bad_status = format!("SER-P2-{marker}-badstatus");
        let mut bad = create_body(format!("r3p2-{marker}"), serial_bad_status.clone());
        bad.status = Some("GARBAGE".into());
        let err = create_asset(State(state.clone()), Extension(actor), Json(bad))
            .await
            .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "invalid status 'GARBAGE'");
        let persisted: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM assets WHERE serial_number = $1)")
                .bind(&serial_bad_status)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert!(!persisted, "rejected status must not persist a row");

        // Unknown vendor_id → 422 (was 500 FK violation).
        let serial_vendor = format!("SER-P2-{marker}-vendor");
        let mut bad = create_body(format!("r3p2-{marker}"), serial_vendor.clone());
        bad.vendor_id = Some(Uuid::new_v4());
        let err = create_asset(State(state.clone()), Extension(actor), Json(bad))
            .await
            .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "invalid vendor_id");
        let persisted: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM assets WHERE serial_number = $1)")
                .bind(&serial_vendor)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert!(!persisted, "unknown-vendor create must not persist a row");

        // Garbage currency → 422, nothing persisted (A8/A9).
        let serial_bad_cur = format!("SER-P2-{marker}-badcur");
        let mut bad = create_body(format!("r3p2-{marker}"), serial_bad_cur.clone());
        bad.currency = Some("US1".into());
        let err = create_asset(State(state.clone()), Extension(actor), Json(bad))
            .await
            .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "currency must be a 3-letter code");
        let persisted: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM assets WHERE serial_number = $1)")
                .bind(&serial_bad_cur)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert!(!persisted, "rejected currency must not persist a row");

        // Valid create, then duplicate serial → 409 on create and on PATCH.
        let serial_dup = format!("SER-P2-{marker}-dup");
        let first = create_body(format!("r3p2-first-{marker}"), serial_dup.clone());
        let (code, Json(created)) =
            create_asset(State(state.clone()), Extension(actor), Json(first))
                .await
                .expect("first create");
        assert_eq!(code, StatusCode::CREATED);
        assert_eq!(created.currency, "INR", "absent currency defaults to INR on create");

        let dup = create_body(format!("r3p2-second-{marker}"), serial_dup.clone());
        let err = create_asset(State(state.clone()), Extension(actor), Json(dup))
            .await
            .unwrap_err();
        assert_eq!(err.status, StatusCode::CONFLICT);
        assert_eq!(err.message, "serial_number already exists");

        let other_serial = format!("SER-P2-{marker}-other");
        let other = create_body(format!("r3p2-other-{marker}"), other_serial.clone());
        let (_, Json(other_asset)) =
            create_asset(State(state.clone()), Extension(actor), Json(other))
                .await
                .expect("other create");
        let patch = UpdateAssetRequest {
            name: None,
            category: None,
            serial_number: Some(serial_dup.clone()),
            status: None,
            specs: None,
            purchase_date: None,
            warranty_expiry: None,
            unit_cost: None,
            currency: None,
            expected_eol: None,
            vendor_id: None,
            location_id: None,
        };
        let err = update_asset(
            State(state.clone()),
            Path(other_asset.id),
            Extension(actor),
            Json(patch),
        )
        .await
        .unwrap_err();
        assert_eq!(err.status, StatusCode::CONFLICT);
        assert_eq!(err.message, "serial_number already exists");

        // A8/A9 patch legs: lowercase → uppercase stored; invalid → 422;
        // empty keeps the stored value; GET /{id} echoes it.
        let mut patch = patch_text(None, None, None);
        patch.currency = Some("eur".into());
        let Json(patched) = update_asset(
            State(state.clone()),
            Path(other_asset.id),
            Extension(actor),
            Json(patch),
        )
        .await
        .expect("currency patch");
        assert_eq!(patched.currency, "EUR", "patch currency normalized to uppercase");

        let Json(fetched) = get_asset(State(state.clone()), Path(other_asset.id))
            .await
            .expect("get asset by id");
        assert_eq!(fetched.currency, "EUR");
        assert_eq!(
            get_asset(State(state.clone()), Path(Uuid::new_v4()))
                .await
                .unwrap_err()
                .status,
            StatusCode::NOT_FOUND
        );

        let mut patch = patch_text(None, None, None);
        patch.currency = Some("US".into());
        let err = update_asset(
            State(state.clone()),
            Path(other_asset.id),
            Extension(actor),
            Json(patch),
        )
        .await
        .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "currency must be a 3-letter code");

        let mut patch = patch_text(None, None, None);
        patch.currency = Some("".into());
        let Json(kept) = update_asset(
            State(state.clone()),
            Path(other_asset.id),
            Extension(actor),
            Json(patch),
        )
        .await
        .expect("empty currency patch is a no-op");
        assert_eq!(kept.currency, "EUR", "empty patch currency keeps existing value");

        sqlx::query("DELETE FROM audit_logs WHERE target_id = ANY($1)")
            .bind([created.id, other_asset.id])
            .execute(&pool)
            .await
            .expect("cleanup audit");
        sqlx::query("DELETE FROM assets WHERE serial_number = ANY($1)")
            .bind([serial_dup, other_serial])
            .execute(&pool)
            .await
            .expect("cleanup assets");
        sqlx::query("DELETE FROM users WHERE email LIKE $1")
            .bind(format!("gl334-%-{marker}@example.com"))
            .execute(&pool)
            .await
            .expect("cleanup users");
    }

    /// Initial assignee on create (import parity #335): ASSIGNED needs an
    /// assignee, IN_STOCK/omitted + assignee derives ASSIGNED,
    /// MAINTENANCE/RETIRED + assignee and unknown/inactive assignees are
    /// 422 and persist nothing; no assignee + IN_STOCK is unchanged.
    #[tokio::test]
    async fn create_asset_with_initial_assignee_status_matrix() {
        let Some(pool) = test_pool().await else {
            return;
        };
        let _tag_guard = ASSET_TAG_LOCK.lock().await;
        let marker = Uuid::new_v4().simple().to_string();
        let state = test_state(&pool);
        let actor = seed_gl_user(&pool, &marker, "actor", true).await;
        let target = seed_gl_user(&pool, &marker, "target", true).await;
        let inactive = seed_gl_user(&pool, &marker, "inactive", false).await;
        let mut created_ids: Vec<Uuid> = Vec::new();

        // ASSIGNED + valid assignee → 201 ASSIGNED with the assignee stored.
        let serial = format!("SER-CA-{marker}-1");
        let mut body = create_body(format!("ca-assigned-{marker}"), serial.clone());
        body.status = Some("ASSIGNED".into());
        body.assigned_to_user_id = Some(target);
        let (code, Json(created)) =
            create_asset(State(state.clone()), Extension(actor), Json(body))
                .await
                .expect("ASSIGNED + assignee create");
        assert_eq!(code, StatusCode::CREATED);
        assert_eq!(created.status, "ASSIGNED");
        assert_eq!(created.assigned_to_user_id, Some(target));
        created_ids.push(created.id);
        let (row_status, row_assignee): (String, Option<Uuid>) =
            sqlx::query_as("SELECT status, assigned_to_user_id FROM assets WHERE id = $1")
                .bind(created.id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(row_status, "ASSIGNED");
        assert_eq!(row_assignee, Some(target));
        let audit_assignee: Option<String> = sqlx::query_scalar(
            "SELECT diff::text FROM audit_logs WHERE target_id = $1 AND action = 'ASSET_CREATE' \
             ORDER BY created_at DESC LIMIT 1",
        )
        .bind(created.id)
        .fetch_optional(&pool)
        .await
        .unwrap()
        .and_then(|diff: String| {
            let v: serde_json::Value = serde_json::from_str(&diff).unwrap();
            v["new"]["assigned_to_user_id"].as_str().map(str::to_string)
        });
        assert_eq!(audit_assignee, Some(target.to_string()));

        // ASSIGNED + no assignee → 422, nothing persisted.
        let serial_no_assignee = format!("SER-CA-{marker}-2");
        let mut body = create_body(
            format!("ca-noassignee-{marker}"),
            serial_no_assignee.clone(),
        );
        body.status = Some("ASSIGNED".into());
        let err = create_asset(State(state.clone()), Extension(actor), Json(body))
            .await
            .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "status ASSIGNED requires an assignee");

        // IN_STOCK + assignee → stored ASSIGNED (import parity).
        let mut body = create_body(format!("ca-stock-{marker}"), format!("SER-CA-{marker}-3"));
        body.status = Some("IN_STOCK".into());
        body.assigned_to_user_id = Some(target);
        let (code, Json(created)) =
            create_asset(State(state.clone()), Extension(actor), Json(body))
                .await
                .expect("IN_STOCK + assignee create");
        assert_eq!(code, StatusCode::CREATED);
        assert_eq!(created.status, "ASSIGNED");
        assert_eq!(created.assigned_to_user_id, Some(target));
        created_ids.push(created.id);

        // Status omitted + assignee → stored ASSIGNED.
        let mut body = create_body(format!("ca-omitted-{marker}"), format!("SER-CA-{marker}-4"));
        body.assigned_to_user_id = Some(target);
        let (_, Json(created)) = create_asset(State(state.clone()), Extension(actor), Json(body))
            .await
            .expect("omitted status + assignee create");
        assert_eq!(created.status, "ASSIGNED");
        assert_eq!(created.assigned_to_user_id, Some(target));
        created_ids.push(created.id);

        // Unknown user id → 422 with the assign-endpoint message.
        let mut body = create_body(format!("ca-unknown-{marker}"), format!("SER-CA-{marker}-5"));
        body.assigned_to_user_id = Some(Uuid::new_v4());
        let err = create_asset(State(state.clone()), Extension(actor), Json(body))
            .await
            .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(
            err.message,
            "assigned_to_user_id does not reference an existing active user"
        );

        // Inactive user → 422, same message.
        let mut body = create_body(
            format!("ca-inactive-{marker}"),
            format!("SER-CA-{marker}-6"),
        );
        body.status = Some("ASSIGNED".into());
        body.assigned_to_user_id = Some(inactive);
        let err = create_asset(State(state.clone()), Extension(actor), Json(body))
            .await
            .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(
            err.message,
            "assigned_to_user_id does not reference an existing active user"
        );

        // MAINTENANCE / RETIRED + assignee → 422, nothing persisted.
        for (status, n) in [("MAINTENANCE", 7_u32), ("RETIRED", 8_u32)] {
            let serial = format!("SER-CA-{marker}-{n}");
            let mut body = create_body(format!("ca-{status}-{marker}"), serial.clone());
            body.status = Some(status.into());
            body.assigned_to_user_id = Some(target);
            let err = create_asset(State(state.clone()), Extension(actor), Json(body))
                .await
                .unwrap_err();
            assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY, "for {status}");
            assert_eq!(
                err.message,
                format!("status {status} is inconsistent with an assignee"),
                "for {status}"
            );
            let persisted: bool =
                sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM assets WHERE serial_number = $1)")
                    .bind(&serial)
                    .fetch_one(&pool)
                    .await
                    .unwrap();
            assert!(!persisted, "{status} + assignee must not persist a row");
        }
        let persisted: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM assets WHERE serial_number = $1)")
                .bind(&serial_no_assignee)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert!(
            !persisted,
            "ASSIGNED without assignee must not persist a row"
        );

        // No assignee + IN_STOCK → unchanged regression.
        let mut body = create_body(format!("ca-plain-{marker}"), format!("SER-CA-{marker}-9"));
        body.status = Some("IN_STOCK".into());
        let (code, Json(created)) =
            create_asset(State(state.clone()), Extension(actor), Json(body))
                .await
                .expect("plain IN_STOCK create");
        assert_eq!(code, StatusCode::CREATED);
        assert_eq!(created.status, "IN_STOCK");
        assert_eq!(created.assigned_to_user_id, None);
        created_ids.push(created.id);

        sqlx::query("DELETE FROM audit_logs WHERE target_id = ANY($1)")
            .bind(&created_ids)
            .execute(&pool)
            .await
            .expect("cleanup audit");
        sqlx::query("DELETE FROM assets WHERE serial_number LIKE $1")
            .bind(format!("SER-CA-{marker}-%"))
            .execute(&pool)
            .await
            .expect("cleanup assets");
        sqlx::query("DELETE FROM users WHERE email LIKE $1")
            .bind(format!("gl334-%-{marker}@example.com"))
            .execute(&pool)
            .await
            .expect("cleanup users");
    }

    /// GL-CT-05 (#346): asset-create category is validated against the
    /// masters lookup (unknown -> 422, nothing persisted) and the stored
    /// value is the trimmed one that was validated (round-2 fix).
    #[tokio::test]
    async fn create_asset_category_from_masters_and_stored_trimmed() {
        let Some(pool) = test_pool().await else { return };
        let _tag_guard = ASSET_TAG_LOCK.lock().await;
        let marker = Uuid::new_v4().simple().to_string();
        let state = test_state(&pool);
        let actor = seed_gl_user(&pool, &marker, "actor", true).await;

        let bogus = format!("NOPE346{}", marker[..8].to_uppercase());
        let serial_bad = format!("SER-CT05-{marker}-bad");
        let mut bad = create_body(format!("badcat-346-{marker}"), serial_bad.clone());
        bad.category = bogus.clone();
        let err = create_asset(State(state.clone()), Extension(actor), Json(bad))
            .await
            .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert!(
            err.message.contains(&format!("invalid category '{bogus}'")),
            "message: {}",
            err.message
        );
        let bad_exists: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM assets WHERE serial_number = $1)")
                .bind(&serial_bad)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert!(!bad_exists, "rejected category must not persist a row");

        // Padded-but-valid category: validated trimmed AND stored trimmed.
        let serial_ok = format!("SER-CT05-{marker}-ok");
        let mut ok = create_body(format!("goodcat-346-{marker}"), serial_ok.clone());
        ok.category = "  LAPTOP  ".into();
        let (code, Json(created)) =
            create_asset(State(state.clone()), Extension(actor), Json(ok)).await.expect("valid create");
        assert_eq!(code, StatusCode::CREATED);
        assert_eq!(created.category, "LAPTOP");
        let stored: String = sqlx::query_scalar("SELECT category FROM assets WHERE id = $1")
            .bind(created.id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(stored, "LAPTOP");

        sqlx::query("DELETE FROM audit_logs WHERE target_id = $1")
            .bind(created.id)
            .execute(&pool)
            .await
            .expect("cleanup audit");
        sqlx::query("DELETE FROM assets WHERE serial_number = $1")
            .bind(&serial_ok)
            .execute(&pool)
            .await
            .expect("cleanup asset");
        sqlx::query("DELETE FROM users WHERE email LIKE $1")
            .bind(format!("gl334-%-{marker}@example.com"))
            .execute(&pool)
            .await
            .expect("cleanup users");
    }

    /// A8/A9: CSV export carries a `currency` column right after
    /// `unit_cost`, with the stored code on every row.
    #[tokio::test]
    async fn export_csv_contains_currency_column_and_values() {
        use axum::response::IntoResponse;
        let Some(pool) = test_pool().await else { return };
        let _tag_guard = ASSET_TAG_LOCK.lock().await;
        let marker = Uuid::new_v4().simple().to_string();
        let state = test_state(&pool);
        let actor = seed_gl_user(&pool, &marker, "actor", true).await;

        let serial = format!("SER-EXP-{marker}-1");
        let mut body = create_body(format!("exp-cur-{marker}"), serial.clone());
        body.unit_cost = Some(42.0);
        body.currency = Some("usd".into());
        let (_, Json(created)) = create_asset(State(state.clone()), Extension(actor), Json(body))
            .await
            .expect("create for export");
        assert_eq!(created.currency, "USD");

        let params = AssetListParams {
            search: Some(marker.clone()),
            category: None,
            status: None,
            limit: None,
            offset: None,
            sort: None,
            order: None,
            ids: None,
            location_id: None,
        };
        let response = export_assets(State(state.clone()), Query(params))
            .await
            .expect("export")
            .into_response();
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .expect("export body");
        let text = String::from_utf8(bytes.to_vec()).expect("export is utf-8 csv");
        let mut lines = text.lines();
        let header = lines.next().expect("csv header row");
        assert!(header.contains(",unit_cost,currency,expected_eol,"), "header: {header}");
        let row = lines
            .find(|l| l.contains(&serial))
            .unwrap_or_else(|| panic!("export row for {serial} missing in: {text}"));
        assert!(row.contains(",42.00,USD,"), "row currency cell: {row}");

        sqlx::query("DELETE FROM audit_logs WHERE target_id = $1")
            .bind(created.id)
            .execute(&pool)
            .await
            .expect("cleanup audit");
        sqlx::query("DELETE FROM assets WHERE serial_number = $1")
            .bind(&serial)
            .execute(&pool)
            .await
            .expect("cleanup asset");
        sqlx::query("DELETE FROM users WHERE email LIKE $1")
            .bind(format!("gl334-%-{marker}@example.com"))
            .execute(&pool)
            .await
            .expect("cleanup users");
    }

    /// Round-2 (#360 review): a CSV `unit_cost` of `inf` parses as f64
    /// infinity — the old `v >= 0.0` guard admitted it; `invalid_money`
    /// must reject the row while a finite cost still imports.
    #[tokio::test]
    async fn import_rejects_infinite_unit_cost() {
        let Some(pool) = test_pool().await else { return };
        let _tag_guard = ASSET_TAG_LOCK.lock().await;
        let marker = Uuid::new_v4().simple().to_string();
        let state = test_state(&pool);
        let actor = seed_gl_user(&pool, &marker, "actor", true).await;
        let serial_inf = format!("SER-INF-{marker}-1");
        let serial_ok = format!("SER-INF-{marker}-2");
        let serial_badcur = format!("SER-INF-{marker}-3");
        let csv = format!(
            "name,category,serial_number,unit_cost,currency\n\
             inf-360-{marker},LAPTOP,{serial_inf},inf,INR\n\
             ok-360-{marker},LAPTOP,{serial_ok},12.5,usd\n\
             badcur-360-{marker},LAPTOP,{serial_badcur},1,US\n"
        );
        let Json(result) = import_assets(State(state), Extension(actor), Bytes::from(csv))
            .await
            .expect("import");
        assert_eq!(result.imported, 1);
        assert_eq!(result.failed.len(), 2, "failed: {:?}", result.failed.iter().map(|f| &f.error).collect::<Vec<_>>());
        assert!(
            result.failed[0].error.contains("invalid unit_cost 'inf'"),
            "error: {}",
            result.failed[0].error
        );
        assert!(
            result.failed[1].error.contains("invalid currency 'US'"),
            "error: {}",
            result.failed[1].error
        );
        let inf_exists: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM assets WHERE serial_number = $1)")
                .bind(&serial_inf)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert!(!inf_exists);
        let ok_cost: Option<f64> =
            sqlx::query_scalar("SELECT unit_cost FROM assets WHERE serial_number = $1")
                .bind(&serial_ok)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(ok_cost, Some(12.5));
        let ok_currency: String =
            sqlx::query_scalar("SELECT currency FROM assets WHERE serial_number = $1")
                .bind(&serial_ok)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(ok_currency, "USD", "import stores normalized currency code");
        let badcur_exists: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM assets WHERE serial_number = $1)")
                .bind(&serial_badcur)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert!(!badcur_exists, "invalid-currency row must not persist");

        sqlx::query("DELETE FROM audit_logs WHERE actor_id = $1 AND action = 'ASSET_IMPORT'")
            .bind(actor)
            .execute(&pool)
            .await
            .expect("cleanup import audit");
        sqlx::query("DELETE FROM assets WHERE serial_number LIKE $1")
            .bind(format!("SER-INF-{marker}-%"))
            .execute(&pool)
            .await
            .expect("cleanup imported assets");
        sqlx::query("DELETE FROM users WHERE email LIKE $1")
            .bind(format!("gl334-%-{marker}@example.com"))
            .execute(&pool)
            .await
            .expect("cleanup users");
    }

    /// R3-OPS-24 (#292): no `limit` param → default page of 100, never the
    /// whole table; x-total-count still reports the true total.
    #[tokio::test]
    async fn list_assets_defaults_to_100_rows() {
        let Some(pool) = test_pool().await else {
            return;
        };
        let marker = Uuid::new_v4().simple().to_string();
        sqlx::query(
            "INSERT INTO assets (asset_tag, name, category, serial_number) \
             SELECT 'AST24-' || $1 || '-' || g, 'ops24 ' || g, 'LAPTOP', \
                    'SER24-' || $1 || '-' || g \
             FROM generate_series(1, 105) g",
        )
        .bind(&marker)
        .execute(&pool)
        .await
        .expect("seed 105 assets");
        let params = AssetListParams {
            search: Some("ops24".to_string()),
            category: None,
            status: None,
            limit: None,
            offset: None,
            sort: None,
            order: None,
            ids: None,
            location_id: None,
        };
        let resp = list_assets(
            State(test_state(&pool)),
            Query(params),
        )
        .await
        .expect("list assets");
        use axum::response::IntoResponse as _;
        let response = resp.into_response();
        let total: i64 = response
            .headers()
            .get("x-total-count")
            .unwrap()
            .to_str()
            .unwrap()
            .parse()
            .unwrap();
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .expect("read list body");
        let rows: Vec<serde_json::Value> =
            serde_json::from_slice(&bytes).expect("list body is a JSON array");
        assert_eq!(rows.len(), 100, "default limit caps the page at 100");
        assert_eq!(total, 105, "total header reports the unfiltered-by-limit count");

        sqlx::query("DELETE FROM assets WHERE serial_number LIKE $1")
            .bind(format!("SER24-{marker}-%"))
            .execute(&pool)
            .await
            .expect("cleanup ops24 assets");
    }

    /// R3-OPS-27 (#292): assignee emails resolve from the preload map
    /// (known email assigned, unknown email is a per-row failure) and a
    /// file over MAX_IMPORT_ROWS rejects wholesale with 422.
    #[tokio::test]
    async fn import_preloads_assignees_and_caps_rows() {
        let Some(pool) = test_pool().await else {
            return;
        };
        let _tag_guard = ASSET_TAG_LOCK.lock().await;
        let marker = Uuid::new_v4().simple().to_string();
        let actor: Uuid = sqlx::query_scalar(
            "INSERT INTO users (name, email, role, department, password_hash, active) \
             VALUES ('ops27 actor', $1, 'ADMIN', 'IT', 'x', TRUE) RETURNING id",
        )
        .bind(format!("ops27-actor-{marker}@example.com"))
        .fetch_one(&pool)
        .await
        .expect("seed actor");
        let assignee_email = format!("ops27-assignee-{marker}@example.com");
        let assignee: Uuid = sqlx::query_scalar(
            "INSERT INTO users (name, email, role, department, password_hash, active) \
             VALUES ('ops27 assignee', $1, 'EMPLOYEE', 'IT', 'x', TRUE) RETURNING id",
        )
        .bind(&assignee_email)
        .fetch_one(&pool)
        .await
        .expect("seed assignee");

        let csv = format!(
            "name,category,serial_number,assigned_to\n\
             ops27 one,LAPTOP,SER27-{marker}-1,{assignee_email}\n\
             ops27 two,LAPTOP,SER27-{marker}-2,{}\n\
             ops27 three,LAPTOP,SER27-{marker}-3,ghost-{marker}@example.com\n",
            assignee_email.to_uppercase()
        );
        let Json(result) = import_assets(
            State(test_state(&pool)),
            Extension(actor),
            Bytes::from(csv.into_bytes()),
        )
        .await
        .expect("import succeeds with partial failure");
        assert_eq!(result.imported, 2);
        assert_eq!(result.failed.len(), 1);
        assert_eq!(result.failed[0].row, 4);
        assert!(
            result.failed[0].error.contains("unknown user email"),
            "got: {}",
            result.failed[0].error
        );
        let assigned: Vec<Uuid> = sqlx::query_scalar(
            "SELECT assigned_to_user_id FROM assets WHERE serial_number LIKE $1 \
             ORDER BY serial_number",
        )
        .bind(format!("SER27-{marker}-%"))
        .fetch_all(&pool)
        .await
        .expect("read imported assignees");
        assert_eq!(assigned, vec![assignee, assignee]);

        // Row cap: MAX_IMPORT_ROWS+1 rows reject before any insert.
        let mut big = String::from("name,category,serial_number\n");
        for i in 0..=(MAX_IMPORT_ROWS as u32) {
            big.push_str(&format!("cap,LAPTOP,SERCAP-{marker}-{i}\n"));
        }
        let err = import_assets(
            State(test_state(&pool)),
            Extension(actor),
            Bytes::from(big.into_bytes()),
        )
        .await
        .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, format!("too many rows (max {MAX_IMPORT_ROWS})"));

        sqlx::query("DELETE FROM assets WHERE serial_number LIKE $1 OR serial_number LIKE $2")
            .bind(format!("SER27-{marker}-%"))
            .bind(format!("SERCAP-{marker}-%"))
            .execute(&pool)
            .await
            .expect("cleanup imported assets");
        sqlx::query("DELETE FROM users WHERE id IN ($1, $2)")
            .bind(actor)
            .bind(assignee)
            .execute(&pool)
            .await
            .expect("cleanup users");
    }

    /// R3-OPS-28 (#292): bulk-deleting an asset removes its document files
    /// (rows cascade, files must not orphan).
    #[tokio::test]
    async fn bulk_delete_removes_document_files() {
        let Some(pool) = test_pool().await else {
            return;
        };
        let marker = Uuid::new_v4().simple().to_string();
        let actor: Uuid = sqlx::query_scalar(
            "INSERT INTO users (name, email, role, department, password_hash, active) \
             VALUES ('ops28 actor', $1, 'ADMIN', 'IT', 'x', TRUE) RETURNING id",
        )
        .bind(format!("ops28-actor-{marker}@example.com"))
        .fetch_one(&pool)
        .await
        .expect("seed actor");
        let asset_id: Uuid = sqlx::query_scalar(
            "INSERT INTO assets (asset_tag, name, category, serial_number) \
             VALUES ($1, 'ops28 asset', 'LAPTOP', $2) RETURNING id",
        )
        .bind(format!("AST28-{marker}"))
        .bind(format!("SER28-{marker}"))
        .fetch_one(&pool)
        .await
        .expect("seed asset");
        let doc_path = std::env::temp_dir().join(format!("itms_ops28_{marker}.pdf"));
        std::fs::write(&doc_path, b"%PDF-fake").expect("write fake doc");
        sqlx::query(
            "INSERT INTO asset_documents (asset_id, filename, content_type, size_bytes, storage_path, uploaded_by) \
             VALUES ($1, 'inv.pdf', 'application/pdf', 9, $2, $3)",
        )
        .bind(asset_id)
        .bind(doc_path.to_string_lossy().to_string())
        .bind(actor)
        .execute(&pool)
        .await
        .expect("seed document row");
        assert!(doc_path.exists());

        let Json(res) = bulk_delete(
            State(test_state(&pool)),
            Extension(actor),
            Json(BulkIds { ids: vec![asset_id] }),
        )
        .await
        .expect("bulk delete succeeds");
        assert_eq!(res.updated, 1);
        assert!(!doc_path.exists(), "document file removed with the asset");
        let remaining: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM assets WHERE id = $1")
                .bind(asset_id)
                .fetch_one(&pool)
                .await
                .expect("count assets");
        assert_eq!(remaining, 0);

        sqlx::query("DELETE FROM users WHERE id = $1")
            .bind(actor)
            .execute(&pool)
            .await
            .expect("cleanup user");
    }
}

// ── R3-OPS-21 (#250): bulk status/assign are transactional ────────────────
#[cfg(test)]
mod r3_ops21_bulk_tx_tests {
    use super::*;

    async fn ops21_pool() -> Option<sqlx::PgPool> {
        let url = std::env::var("TEST_DATABASE_URL")
            .unwrap_or_else(|_| "postgres://itms:***@localhost:5432/itms_test".to_string());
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
                eprintln!("r3_ops21: skipping — no test DB ({e})");
                None
            }
        }
    }

    fn ops21_state(pool: &PgPool) -> AppState {
        AppState {
            pool: pool.clone(),
            login_attempts: Default::default(),
            opencode_api_key: None,
        }
    }

    async fn ops21_user(pool: &PgPool, marker: &str, label: &str) -> Uuid {
        sqlx::query_scalar(
            "INSERT INTO users (name, email, role, department, password_hash, active) \
             VALUES ($1, $2, 'ADMIN', 'IT', 'test-hash', TRUE) RETURNING id",
        )
        .bind(format!("ops21-{label}-{marker}"))
        .bind(format!("ops21-{label}-{marker}@example.com"))
        .fetch_one(pool)
        .await
        .expect("seed user")
    }

    async fn ops21_asset(pool: &PgPool, marker: &str, i: u32) -> Uuid {
        sqlx::query_scalar(
            "INSERT INTO assets (asset_tag, name, category, serial_number, status) \
             VALUES ($1, $2, 'LAPTOP', $3, 'IN_STOCK') RETURNING id",
        )
        .bind(format!("OPS21-{marker}-{i}"))
        .bind(format!("asset-ops21-{marker}-{i}"))
        .bind(format!("SER-OPS21-{marker}-{i}"))
        .fetch_one(pool)
        .await
        .expect("seed asset")
    }

    #[tokio::test]
    async fn failed_bulk_status_leaves_no_phantom_history_or_partial_update() {
        let Some(pool) = ops21_pool().await else {
            return;
        };
        let marker = Uuid::new_v4().simple().to_string();
        let state = ops21_state(&pool);
        let actor = ops21_user(&pool, &marker, "actor").await;
        let a1 = ops21_asset(&pool, &marker, 21).await;
        let a2 = ops21_asset(&pool, &marker, 22).await;

        // Force the audit INSERT (last step of the batch tx) to fail.
        sqlx::query("DROP TRIGGER IF EXISTS ops21_fail_trg ON audit_logs")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "CREATE OR REPLACE FUNCTION ops21_fail() RETURNS trigger AS $$ \
             BEGIN RAISE EXCEPTION 'ops21 forced failure'; END; $$ LANGUAGE plpgsql",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "CREATE TRIGGER ops21_fail_trg BEFORE INSERT ON audit_logs \
             FOR EACH ROW WHEN (NEW.action = 'ASSET_BULK_STATUS') EXECUTE FUNCTION ops21_fail()",
        )
        .execute(&pool)
        .await
        .unwrap();

        let res = bulk_update_status(
            State(state.clone()),
            Extension(actor),
            Json(BulkStatusRequest {
                ids: vec![a1, a2],
                status: "MAINTENANCE".to_string(),
            }),
        )
        .await;
        assert!(res.is_err(), "forced audit failure must error the batch");

        for id in [a1, a2] {
            let status: String = sqlx::query_scalar("SELECT status FROM assets WHERE id = $1")
                .bind(id)
                .fetch_one(&pool)
                .await
                .unwrap();
            assert_eq!(status, "IN_STOCK", "batch must roll back entirely");
            let hist: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM asset_lifecycle_events WHERE asset_id = $1 AND note = 'bulk status change'",
            )
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(hist, 0, "no phantom history for a rolled-back batch");
        }

        sqlx::query("DROP TRIGGER IF EXISTS ops21_fail_trg ON audit_logs")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("DROP FUNCTION IF EXISTS ops21_fail()")
            .execute(&pool)
            .await
            .unwrap();

        // Happy path still commits status + history together (status + assign).
        let Json(res) = bulk_update_status(
            State(state.clone()),
            Extension(actor),
            Json(BulkStatusRequest {
                ids: vec![a1, a2],
                status: "MAINTENANCE".to_string(),
            }),
        )
        .await
        .expect("bulk status after trigger removal");
        assert_eq!(res.updated, 2);
        let hist: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM asset_lifecycle_events WHERE asset_id = ANY($1) AND note = 'bulk status change'",
        )
        .bind([a1, a2])
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(hist, 2);

        let target = ops21_user(&pool, &marker, "target").await;
        let Json(res) = bulk_assign(
            State(state.clone()),
            Extension(actor),
            Json(BulkAssignRequest {
                ids: vec![a1, a2],
                assigned_to_user_id: Some(target),
            }),
        )
        .await
        .expect("bulk assign");
        assert_eq!(res.updated, 2);
        let (status, assignee): (String, Option<Uuid>) =
            sqlx::query_as("SELECT status, assigned_to_user_id FROM assets WHERE id = $1")
                .bind(a1)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(status, "ASSIGNED");
        assert_eq!(assignee, Some(target));

        sqlx::query("DELETE FROM asset_lifecycle_events WHERE asset_id = ANY($1)")
            .bind([a1, a2])
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("DELETE FROM audit_logs WHERE actor_id = $1 AND action LIKE 'ASSET_BULK%'")
            .bind(actor)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("DELETE FROM assets WHERE id = ANY($1)")
            .bind([a1, a2])
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("DELETE FROM users WHERE email LIKE $1")
            .bind(format!("ops21-%-{marker}@example.com"))
            .execute(&pool)
            .await
            .unwrap();
    }
}

// ── B4 (#445): extend-warranty tests ─────────────────────────────────────────
#[cfg(test)]
mod b4_extend_warranty_tests {
    use super::*;

    async fn test_pool() -> Option<sqlx::PgPool> {
        match std::env::var("TEST_DATABASE_URL") {
            Ok(url) => match sqlx::postgres::PgPoolOptions::new()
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
                    eprintln!("b4 assets: skipping DB test ({e})");
                    None
                }
            },
            Err(_) => {
                eprintln!("b4 assets: skipping DB test (TEST_DATABASE_URL unset)");
                None
            }
        }
    }

    fn test_state(pool: &PgPool) -> AppState {
        AppState {
            pool: pool.clone(),
            login_attempts: Default::default(),
            opencode_api_key: None,
        }
    }

    async fn mk_user(pool: &PgPool, marker: &str, label: &str, role: &str) -> Uuid {
        sqlx::query_scalar(
            "INSERT INTO users (name, email, role, department, password_hash, active) \
             VALUES ($1, $2, $3, 'IT', 'test-hash', TRUE) RETURNING id",
        )
        .bind(format!("b4w-{label}-{marker}"))
        .bind(format!("b4w-{label}-{marker}@example.com"))
        .bind(role)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    async fn bearer(pool: &PgPool, user: Uuid) -> String {
        let token = format!("b4w-{}-{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
        sqlx::query(
            "INSERT INTO sessions (user_id, token_hash, expires_at) \
             VALUES ($1, $2, NOW() + INTERVAL '1 hour')",
        )
        .bind(user)
        .bind(crate::auth::hash_token(&token))
        .execute(pool)
        .await
        .unwrap();
        token
    }

    async fn mk_asset(pool: &PgPool, marker: &str, label: &str, expiry: Option<NaiveDate>) -> Uuid {
        sqlx::query_scalar(
            "INSERT INTO assets (asset_tag, name, category, serial_number, status, warranty_expiry) \
             VALUES ($1, $2, 'LAPTOP', $3, 'IN_STOCK', $4) RETURNING id",
        )
        .bind(format!("B4W-{marker}-{label}"))
        .bind(format!("b4w asset {label} {marker}"))
        .bind(format!("SER-B4W-{marker}-{label}"))
        .bind(expiry)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    /// +12 months from max(today, existing): lapsed restarts today, live stacks.
    #[tokio::test]
    async fn extend_warranty_adds_twelve_months_from_max() {
        let Some(pool) = test_pool().await else { return };
        let state = test_state(&pool);
        let actor = mk_user(&pool, &Uuid::new_v4().simple().to_string(), "actor", "ADMIN").await;
        let marker = Uuid::new_v4().simple().to_string();
        let today = chrono::Utc::now().date_naive();
        let lapsed = today - chrono::Days::new(10);
        let live = today + chrono::Days::new(400);

        for (label, before, expected_base) in [
            ("lapsed", Some(lapsed), today),
            ("live", Some(live), live),
            ("none", None, today),
        ] {
            let asset = mk_asset(&pool, &marker, label, before).await;
            let Json(updated) = extend_warranty(State(state.clone()), Path(asset), Extension(actor))
                .await
                .expect("extend must succeed");
            // Postgres date + '12 months': same day-of-month a year on (with
            // Feb-29 clamping handled identically by PG; today is not Feb 29
            // in these runs — compare via PG itself for the exact value).
            let expected: NaiveDate = sqlx::query_scalar(
                "SELECT ($1::date + INTERVAL '12 months')::date",
            )
            .bind(expected_base)
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(updated.warranty_expiry, Some(expected), "case {label}");
            let audits: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM audit_logs WHERE target_id = $1 AND action = 'WARRANTY_EXTENDED' AND actor_id = $2",
            )
            .bind(asset)
            .bind(actor)
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(audits, 1, "case {label}");
            let _ = sqlx::query("DELETE FROM audit_logs WHERE target_id = $1")
                .bind(asset)
                .execute(&pool)
                .await;
            let _ = sqlx::query("DELETE FROM assets WHERE id = $1")
                .bind(asset)
                .execute(&pool)
                .await;
        }

        // Unknown id -> 404.
        let err = extend_warranty(State(state.clone()), Path(Uuid::new_v4()), Extension(actor))
            .await
            .unwrap_err();
        assert_eq!(err.status, StatusCode::NOT_FOUND);

        let _ = sqlx::query("DELETE FROM users WHERE email LIKE $1")
            .bind(format!("%{marker}%"))
            .execute(&pool)
            .await;
        let _ = sqlx::query("DELETE FROM users WHERE id = $1")
            .bind(actor)
            .execute(&pool)
            .await;
    }

    /// Router-level gate: unauth 401, EMPLOYEE 403, ADMIN 200.
    #[tokio::test]
    async fn extend_warranty_gate_unauth_employee_admin() {
        let Some(pool) = test_pool().await else { return };
        let marker = Uuid::new_v4().simple().to_string();
        let admin = mk_user(&pool, &marker, "admin", "ADMIN").await;
        let emp = mk_user(&pool, &marker, "emp", "EMPLOYEE").await;
        let admin_tok = bearer(&pool, admin).await;
        let emp_tok = bearer(&pool, emp).await;
        let asset = mk_asset(&pool, &marker, "gate", None).await;

        let state = test_state(&pool);
        let app = crate::routes::api_router(state.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let handle = tokio::spawn(async move {
            axum::serve(listener, app.with_state(state).into_make_service())
                .await
                .unwrap();
        });
        let client = reqwest::Client::new();
        let url = format!("{base}/assets/{asset}/extend-warranty");

        let res = client.post(&url).send().await.unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::UNAUTHORIZED);

        let res = client.post(&url).bearer_auth(&emp_tok).send().await.unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::FORBIDDEN);

        let res = client.post(&url).bearer_auth(&admin_tok).send().await.unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::OK);

        handle.abort();
        let _ = sqlx::query("DELETE FROM audit_logs WHERE target_id = $1")
            .bind(asset)
            .execute(&pool)
            .await;
        let _ = sqlx::query("DELETE FROM assets WHERE id = $1")
            .bind(asset)
            .execute(&pool)
            .await;
        let _ = sqlx::query("DELETE FROM users WHERE email LIKE $1")
            .bind(format!("%{marker}%"))
            .execute(&pool)
            .await;
    }
}
