// #39: vendor master + claim/repair log. Staff create/edit, admin deletes;
// claims readable by any authed user (asset detail shows them), staff create.
use axum::{
    extract::{Extension, Path, Query, State},
    http::StatusCode,
    Json,
};
use chrono::{NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{FromRow, PgPool, QueryBuilder};
use uuid::Uuid;

use super::AppError;
use crate::db::AppState;

/// Same gates as templates.rs/kb.rs: EMPLOYEE is read-only. Strict allowlist
/// via is_staff_role — the old EMPLOYEE-denylist check failed OPEN for any
/// unexpected role value.
fn require_staff(role: &str) -> Result<(), AppError> {
    if !super::auth::is_staff_role(role) {
        return Err(AppError::new(StatusCode::FORBIDDEN, "IT support engineers and admins only"));
    }
    Ok(())
}

fn require_admin(role: &str) -> Result<(), AppError> {
    if !super::auth::is_admin_role(role) {
        return Err(AppError::new(StatusCode::FORBIDDEN, "admins only"));
    }
    Ok(())
}

#[derive(Serialize, FromRow)]
pub struct Vendor {
    id: Uuid,
    name: String,
    contact_name: Option<String>,
    contact_email: Option<String>,
    contact_phone: Option<String>,
    support_link: Option<String>,
    amc_expiry: Option<NaiveDate>,
    created_at: chrono::DateTime<Utc>,
    updated_at: chrono::DateTime<Utc>,
}

#[derive(Serialize, FromRow)]
pub struct Claim {
    id: Uuid,
    vendor_id: Uuid,
    asset_id: Option<Uuid>,
    ticket_id: Option<Uuid>,
    issue: String,
    outcome: Option<String>,
    replacement: bool,
    created_at: chrono::DateTime<Utc>,
    asset_tag: Option<String>,
    asset_name: Option<String>,
    ticket_number: Option<String>,
    vendor_name: Option<String>,
}

const VENDOR_SELECT: &str = "SELECT id, name, contact_name, contact_email, contact_phone, \
     support_link, amc_expiry, created_at, updated_at FROM vendors";
const CLAIM_SELECT: &str = "SELECT c.id, c.vendor_id, c.asset_id, c.ticket_id, c.issue, c.outcome, \
     c.replacement, c.created_at, a.asset_tag, a.name AS asset_name, t.ticket_number, v.name AS vendor_name \
     FROM vendor_claims c LEFT JOIN assets a ON a.id = c.asset_id \
     LEFT JOIN tickets t ON t.id = c.ticket_id LEFT JOIN vendors v ON v.id = c.vendor_id";

#[derive(Deserialize)]
pub struct VendorInput {
    name: String,
    contact_name: Option<String>,
    contact_email: Option<String>,
    contact_phone: Option<String>,
    support_link: Option<String>,
    amc_expiry: Option<NaiveDate>,
}

fn validate(v: &VendorInput) -> Result<(), AppError> {
    if v.name.trim().is_empty() {
        return Err(AppError::new(StatusCode::BAD_REQUEST, "vendor name is required"));
    }
    if v.name.len() > 120 {
        return Err(AppError::new(StatusCode::BAD_REQUEST, "vendor name too long (max 120)"));
    }
    Ok(())
}

/// GET /vendors — all vendors (any authed user; asset detail needs the name).
/// Intentionally unpaginated: small master data (<100 rows), fetched whole
/// for dropdowns and asset-detail lookups.
pub async fn list_vendors(
    State(state): State<AppState>,
    _: (),
) -> Result<Json<Vec<Vendor>>, AppError> {
    let rows = sqlx::query_as::<_, Vendor>(&format!("{VENDOR_SELECT} ORDER BY name"))
        .fetch_all(&state.pool)
        .await?;
    Ok(Json(rows))
}

/// POST /vendors — staff+
pub async fn create_vendor(
    State(state): State<AppState>,
    Extension(_actor): Extension<Uuid>,
    Extension(role): Extension<String>,
    Json(body): Json<VendorInput>,
) -> Result<(StatusCode, Json<Vendor>), AppError> {
    require_staff(&role)?;
    validate(&body)?;
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO vendors (name, contact_name, contact_email, contact_phone, \
         support_link, amc_expiry, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id",
    )
    .bind(body.name.trim())
    .bind(body.contact_name)
    .bind(body.contact_email)
    .bind(body.contact_phone)
    .bind(body.support_link)
    .bind(body.amc_expiry)
    .bind(_actor)
    .fetch_one(&state.pool)
    .await?;
    let row = sqlx::query_as::<_, Vendor>(&format!("{VENDOR_SELECT} WHERE id = $1"))
        .bind(id)
        .fetch_one(&state.pool)
        .await?;
    sqlx::query("INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff) VALUES ($1, 'VENDOR_CREATED', 'vendor', $2, $3)")
        .bind(_actor).bind(row.id).bind(json!({"name": row.name})).execute(&state.pool).await?;
    Ok((StatusCode::CREATED, Json(row)))
}

/// PUT /vendors/:id — staff+
pub async fn update_vendor(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Extension(_actor): Extension<Uuid>,
    Extension(role): Extension<String>,
    Json(body): Json<VendorInput>,
) -> Result<Json<Vendor>, AppError> {
    require_staff(&role)?;
    validate(&body)?;
    let updated: Option<Uuid> = sqlx::query_scalar(
        "UPDATE vendors SET name = $1, contact_name = $2, contact_email = $3, \
         contact_phone = $4, support_link = $5, amc_expiry = $6, updated_at = NOW() \
         WHERE id = $7 RETURNING id",
    )
    .bind(body.name.trim())
    .bind(body.contact_name)
    .bind(body.contact_email)
    .bind(body.contact_phone)
    .bind(body.support_link)
    .bind(body.amc_expiry)
    .bind(id)
    .fetch_optional(&state.pool)
    .await?;
    let Some(updated) = updated else {
        return Err(AppError::new(StatusCode::NOT_FOUND, "vendor not found"));
    };
    let row = sqlx::query_as::<_, Vendor>(&format!("{VENDOR_SELECT} WHERE id = $1"))
        .bind(updated)
        .fetch_one(&state.pool)
        .await?;
    sqlx::query("INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff) VALUES ($1, 'VENDOR_UPDATED', 'vendor', $2, $3)")
        .bind(_actor).bind(id).bind(json!({"name": row.name})).execute(&state.pool).await?;
    Ok(Json(row))
}

/// DELETE /vendors/:id — admin only
pub async fn delete_vendor(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Extension(_actor): Extension<Uuid>,
    Extension(role): Extension<String>,
) -> Result<StatusCode, AppError> {
    require_admin(&role)?;
    let name: Option<String> = sqlx::query_scalar("SELECT name FROM vendors WHERE id = $1")
        .bind(id)
        .fetch_optional(&state.pool)
        .await?;
    let Some(name) = name else {
        return Err(AppError::new(StatusCode::NOT_FOUND, "vendor not found"));
    };
    // claims cascade (ON DELETE CASCADE); assets keep vendor_id NULL via SET NULL
    sqlx::query("DELETE FROM vendors WHERE id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;
    sqlx::query("INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff) VALUES ($1, 'VENDOR_DELETED', 'vendor', $2, $3)")
        .bind(_actor).bind(id).bind(json!({"name": name})).execute(&state.pool).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct ClaimListParams {
    vendor_id: Option<Uuid>,
    asset_id: Option<Uuid>,
    limit: Option<i64>,
    offset: Option<i64>,
}

/// GET /claims?vendor_id=&asset_id= — any authed user
pub async fn list_claims(
    State(state): State<AppState>,
    Query(params): Query<ClaimListParams>,
) -> Result<impl axum::response::IntoResponse, AppError> {
    let mut cqb = QueryBuilder::new(
        "SELECT COUNT(*) FROM vendor_claims c \
         LEFT JOIN assets a ON a.id = c.asset_id \
         LEFT JOIN tickets t ON t.id = c.ticket_id LEFT JOIN vendors v ON v.id = c.vendor_id",
    );
    let mut qb = QueryBuilder::new(CLAIM_SELECT);
    let mut any = false;
    if let Some(v) = params.vendor_id {
        any = true;
        qb.push(" WHERE c.vendor_id = ").push_bind(v);
        cqb.push(" WHERE c.vendor_id = ").push_bind(v);
    }
    if let Some(a) = params.asset_id {
        if any {
            qb.push(" AND ");
            cqb.push(" AND ");
        } else {
            qb.push(" WHERE ");
            cqb.push(" WHERE ");
        }
        qb.push("c.asset_id = ").push_bind(a);
        cqb.push("c.asset_id = ").push_bind(a);
    }
    let total: i64 = cqb.build_query_scalar().fetch_one(&state.pool).await?;

    let (limit, offset) = crate::pagination::page_params(params.limit, params.offset);
    let limit = limit.unwrap_or(50);
    qb.push(" ORDER BY c.created_at DESC LIMIT ").push_bind(limit);
    if offset > 0 {
        qb.push(" OFFSET ").push_bind(offset);
    }
    let rows = qb.build_query_as::<Claim>().fetch_all(&state.pool).await?;
    Ok((crate::pagination::total_header(total), Json(rows)))
}

#[derive(Deserialize)]
pub struct ClaimInput {
    vendor_id: Uuid,
    /// GL-CT-04 (#346): "" from a cleared select = None, like ticket payloads.
    #[serde(default, deserialize_with = "crate::models::empty_string_as_none_uuid")]
    asset_id: Option<Uuid>,
    #[serde(default, deserialize_with = "crate::models::empty_string_as_none_uuid")]
    ticket_id: Option<Uuid>,
    issue: String,
    outcome: Option<String>,
    #[serde(default)]
    replacement: bool,
}

/// POST /claims — staff+
pub async fn create_claim(
    State(state): State<AppState>,
    Extension(_actor): Extension<Uuid>,
    Extension(role): Extension<String>,
    Json(body): Json<ClaimInput>,
) -> Result<(StatusCode, Json<Claim>), AppError> {
    require_staff(&role)?;
    if body.issue.trim().is_empty() {
        return Err(AppError::new(StatusCode::BAD_REQUEST, "issue description is required"));
    }
    let vendor_exists: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM vendors WHERE id = $1)")
        .bind(body.vendor_id)
        .fetch_one(&state.pool)
        .await?;
    if !vendor_exists {
        return Err(AppError::new(StatusCode::BAD_REQUEST, "vendor not found"));
    }
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO vendor_claims (vendor_id, asset_id, ticket_id, issue, outcome, replacement, created_by) \
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id",
    )
    .bind(body.vendor_id)
    .bind(body.asset_id)
    .bind(body.ticket_id)
    .bind(body.issue.trim())
    .bind(body.outcome)
    .bind(body.replacement)
    .bind(_actor)
    .fetch_one(&state.pool)
    .await?;
    let row = sqlx::query_as::<_, Claim>(&format!("{CLAIM_SELECT} WHERE c.id = $1"))
        .bind(id)
        .fetch_one(&state.pool)
        .await?;
    sqlx::query("INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff) VALUES ($1, 'CLAIM_CREATED', 'vendor_claim', $2, $3)")
        .bind(_actor).bind(row.id).bind(json!({"vendor": row.vendor_name, "issue": row.issue})).execute(&state.pool).await?;
    Ok((StatusCode::CREATED, Json(row)))
}

/// DELETE /claims/:id — admin only
pub async fn delete_claim(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Extension(_actor): Extension<Uuid>,
    Extension(role): Extension<String>,
) -> Result<StatusCode, AppError> {
    require_admin(&role)?;
    let gone = sqlx::query("DELETE FROM vendor_claims WHERE id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?
        .rows_affected();
    if gone == 0 {
        return Err(AppError::new(StatusCode::NOT_FOUND, "claim not found"));
    }
    sqlx::query("INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff) VALUES ($1, 'CLAIM_DELETED', 'vendor_claim', $2, '{}')")
        .bind(_actor).bind(id).execute(&state.pool).await?;
    Ok(StatusCode::NO_CONTENT)
}

// GL-CT-01 (#331): Vendor/Claim must serialize snake_case — the frontend
// types (api/types.ts Vendor/VendorClaim) and all readers use snake_case.
#[cfg(test)]
mod tests {
    use super::*;

    fn ts() -> chrono::DateTime<Utc> {
        "2026-01-01T00:00:00Z".parse().unwrap()
    }

    /// GL-CT-04 (#346): claim asset/ticket selects emit "" when cleared —
    /// that must parse as None, not a 422 UUID error.
    #[test]
    fn claim_input_tolerates_empty_string_uuids() {
        let input: ClaimInput = serde_json::from_value(serde_json::json!({
            "vendor_id": Uuid::from_u128(1).to_string(),
            "asset_id": "",
            "ticket_id": "  ",
            "issue": "screen flickers"
        }))
        .expect("empty-string claim UUIDs must parse as None");
        assert_eq!(input.asset_id, None);
        assert_eq!(input.ticket_id, None);

        let id = Uuid::from_u128(9);
        let with_asset: ClaimInput = serde_json::from_value(serde_json::json!({
            "vendor_id": Uuid::from_u128(1).to_string(),
            "asset_id": id.to_string(),
            "issue": "screen flickers"
        }))
        .unwrap();
        assert_eq!(with_asset.asset_id, Some(id));
    }

    #[test]
    fn vendor_serializes_snake_case() {
        let v = Vendor {
            id: Uuid::from_u128(1),
            name: "Acme".to_string(),
            contact_name: Some("Jo".to_string()),
            contact_email: Some("jo@example.com".to_string()),
            contact_phone: Some("123".to_string()),
            support_link: Some("https://example.com".to_string()),
            amc_expiry: Some(NaiveDate::from_ymd_opt(2026, 12, 31).unwrap()),
            created_at: ts(),
            updated_at: ts(),
        };
        let val = serde_json::to_value(&v).unwrap();
        for key in [
            "id",
            "name",
            "contact_name",
            "contact_email",
            "contact_phone",
            "support_link",
            "amc_expiry",
            "created_at",
            "updated_at",
        ] {
            assert!(val.get(key).is_some(), "missing snake_case key {key}");
        }
        for key in [
            "contactName",
            "contactEmail",
            "contactPhone",
            "supportLink",
            "amcExpiry",
            "createdAt",
            "updatedAt",
        ] {
            assert!(val.get(key).is_none(), "unexpected camelCase key {key}");
        }
    }

    #[test]
    fn claim_serializes_snake_case() {
        let c = Claim {
            id: Uuid::from_u128(2),
            vendor_id: Uuid::from_u128(1),
            asset_id: Some(Uuid::from_u128(3)),
            ticket_id: Some(Uuid::from_u128(4)),
            issue: "broken".to_string(),
            outcome: None,
            replacement: false,
            created_at: ts(),
            asset_tag: Some("AST-1".to_string()),
            asset_name: Some("Laptop".to_string()),
            ticket_number: Some("INC-1".to_string()),
            vendor_name: Some("Acme".to_string()),
        };
        let val = serde_json::to_value(&c).unwrap();
        for key in [
            "id",
            "vendor_id",
            "asset_id",
            "ticket_id",
            "issue",
            "outcome",
            "replacement",
            "created_at",
            "asset_tag",
            "asset_name",
            "ticket_number",
            "vendor_name",
        ] {
            assert!(val.get(key).is_some(), "missing snake_case key {key}");
        }
        for key in [
            "vendorId",
            "assetId",
            "ticketId",
            "createdAt",
            "assetTag",
            "assetName",
            "ticketNumber",
            "vendorName",
        ] {
            assert!(val.get(key).is_none(), "unexpected camelCase key {key}");
        }
    }
}

