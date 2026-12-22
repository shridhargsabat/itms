//! Masters: lookup options (departments, asset categories, ticket types,
//! priorities, statuses). GET is open to authenticated users (filters and
//! dropdowns read from here); mutations are ADMIN-only.

use axum::extract::{Extension, Path, State};
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Map};
use uuid::Uuid;

use crate::db::AppState;
use crate::models::LookupOption;
use crate::routes::AppError;

pub const FAMILIES: [&str; 5] = [
    "department",
    "asset_category",
    "ticket_type",
    "ticket_priority",
    "ticket_status",
];

#[derive(Deserialize)]
pub struct CreateOption {
    pub family: String,
    pub code: String,
    pub label: String,
    pub sort_order: Option<i32>,
}

#[derive(Deserialize)]
pub struct UpdateOption {
    pub label: Option<String>,
    pub sort_order: Option<i32>,
    pub active: Option<bool>,
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/", get(list_masters))
        .merge(
            Router::new()
                .route("/", post(create_option))
                .route("/{id}", patch(update_option).delete(delete_option))
                .route_layer(axum::middleware::from_fn(crate::routes::auth::require_admin)),
        )
}

/// GET /api/v1/masters -> grouped map of all families:
/// Intentionally unpaginated: small master data (lookup options), fetched
/// whole for dropdowns and filters.
/// `{ "department": [...], "asset_category": [...], ... }`
async fn list_masters(State(state): State<AppState>) -> Result<Json<Map<String, serde_json::Value>>, AppError> {
    let rows = sqlx::query_as::<_, LookupOption>(
        "SELECT id, family, code, label, sort_order, active, created_at
         FROM lookup_options ORDER BY family, sort_order, label",
    )
    .fetch_all(&state.pool)
    .await?;

    let mut out = Map::new();
    for family in FAMILIES {
        let list: Vec<&LookupOption> = rows.iter().filter(|r| r.family == family).collect();
        out.insert(family.to_string(), json!(list));
    }
    Ok(Json(out))
}

/// GL-CT-05 (#346): canonical code set per ticket_* family (mirrors the
/// 0026 DB CHECKs via the tickets allowlists); None = family is freely
/// masters-editable (asset_category, department).
pub fn canonical_codes(family: &str) -> Option<&'static [&'static str]> {
    match family {
        "ticket_priority" => Some(crate::routes::tickets::ALLOWED_PRIORITIES),
        "ticket_type" => Some(crate::routes::tickets::ALLOWED_TICKET_TYPES),
        "ticket_status" => Some(crate::routes::tickets::ALLOWED_STATUSES),
        _ => None,
    }
}

async fn create_option(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Json(body): Json<CreateOption>,
) -> Result<(axum::http::StatusCode, Json<LookupOption>), AppError> {
    if !FAMILIES.contains(&body.family.as_str()) {
        return Err(AppError::new(
            axum::http::StatusCode::BAD_REQUEST,
            "unknown family",
        ));
    }
    if body.code.trim().is_empty() || body.label.trim().is_empty() {
        return Err(AppError::new(
            axum::http::StatusCode::BAD_REQUEST,
            "code and label required",
        ));
    }
    let code = body.code.trim().to_uppercase();
    // GL-CT-05 (#346): ticket_* families mirror DB CHECK allowlists — a
    // masters code outside the canonical set would be offered by the UI
    // but rejected (422/500) by ticket validation + the 0026 CHECKs, so
    // stop the drift here. asset_category/department stay masters-editable.
    let canonical = canonical_codes(&body.family);
    if let Some(allowed) = canonical {
        if !allowed.contains(&code.as_str()) {
            return Err(AppError::new(
                axum::http::StatusCode::BAD_REQUEST,
                format!(
                    "code must be one of: {} for this family",
                    allowed.join(", ")
                ),
            ));
        }
    }
    let sort_order = body.sort_order.unwrap_or(0);

    let row = sqlx::query_as::<_, LookupOption>(
        "INSERT INTO lookup_options (family, code, label, sort_order)
         VALUES ($1, $2, $3, $4)
         RETURNING id, family, code, label, sort_order, active, created_at",
    )
    .bind(&body.family)
    .bind(&code)
    .bind(body.label.trim())
    .bind(sort_order)
    .fetch_one(&state.pool)
    .await
    .map_err(|e| match e {
        sqlx::Error::Database(db) if db.constraint().is_some() => AppError::new(
            axum::http::StatusCode::CONFLICT,
            "code already exists in this family",
        ),
        other => AppError::from(other),
    })?;

    crate::audit::write(
        &state.pool,
        Some(actor_id),
        "MASTER_CREATE",
        "lookup_option",
        row.id,
        json!({ "old": {}, "new": { "family": row.family, "code": row.code, "label": row.label } }),
    )
    .await?;

    Ok((axum::http::StatusCode::CREATED, Json(row)))
}

async fn update_option(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Path(id): Path<Uuid>,
    Json(body): Json<UpdateOption>,
) -> Result<Json<LookupOption>, AppError> {
    let existing = sqlx::query_as::<_, LookupOption>(
        "SELECT id, family, code, label, sort_order, active, created_at FROM lookup_options WHERE id = $1",
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::not_found("option not found"))?;

    // GL-INV-BE-06 (#346): label is required text — blanking it via PATCH
    // would leave an unlabelled option everywhere the masters are read.
    if let Some(label) = body.label.as_deref() {
        if label.trim().is_empty() {
            return Err(AppError::new(
                axum::http::StatusCode::BAD_REQUEST,
                "label must not be empty",
            ));
        }
    }

    let row = sqlx::query_as::<_, LookupOption>(
        "UPDATE lookup_options SET
            label = COALESCE($1, label),
            sort_order = COALESCE($2, sort_order),
            active = COALESCE($3, active)
         WHERE id = $4
         RETURNING id, family, code, label, sort_order, active, created_at",
    )
    .bind(body.label.as_deref().map(str::trim))
    .bind(body.sort_order)
    .bind(body.active)
    .bind(id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::not_found("option not found"))?;

    crate::audit::write(
        &state.pool,
        Some(actor_id),
        "MASTER_UPDATE",
        "lookup_option",
        row.id,
        json!({
            "old": { "label": existing.label, "sort_order": existing.sort_order, "active": existing.active },
            "new": { "label": row.label, "sort_order": row.sort_order, "active": row.active }
        }),
    )
    .await?;

    Ok(Json(row))
}

async fn delete_option(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Path(id): Path<Uuid>,
) -> Result<axum::http::StatusCode, AppError> {
    let deleted = sqlx::query("DELETE FROM lookup_options WHERE id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;
    if deleted.rows_affected() == 0 {
        return Err(AppError::not_found("option not found"));
    }
    crate::audit::write(
        &state.pool,
        Some(actor_id),
        "MASTER_DELETE",
        "lookup_option",
        id,
        json!({ "old": {}, "new": {} }),
    )
    .await?;
    Ok(axum::http::StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::routes::tickets::{ALLOWED_PRIORITIES, ALLOWED_STATUSES, ALLOWED_TICKET_TYPES};

    /// GL-CT-05 (#346): ticket_* families are constrained to the canonical
    /// allowlists; asset_category/department stay freely editable.
    #[test]
    fn canonical_codes_constrain_only_ticket_families() {
        assert_eq!(canonical_codes("ticket_priority"), Some(ALLOWED_PRIORITIES));
        assert_eq!(canonical_codes("ticket_type"), Some(ALLOWED_TICKET_TYPES));
        assert_eq!(canonical_codes("ticket_status"), Some(ALLOWED_STATUSES));
        assert_eq!(canonical_codes("asset_category"), None);
        assert_eq!(canonical_codes("department"), None);
        assert!(canonical_codes("ticket_priority").unwrap().contains(&"HIGH"));
        assert!(!canonical_codes("ticket_priority").unwrap().contains(&"CRITICAL"));
    }
}
