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

#[derive(Serialize, FromRow, Debug)]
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

#[derive(Serialize, FromRow, Debug)]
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

/// locations.rs parity: a unique violation on the vendors.name UNIQUE
/// (0017_vendors.sql) is a 409 conflict, not a 500.
fn unique_violation(e: &sqlx::Error) -> bool {
    matches!(e, sqlx::Error::Database(db) if db.is_unique_violation())
}

fn vendor_name_conflict(e: sqlx::Error) -> AppError {
    if unique_violation(&e) {
        AppError::new(StatusCode::CONFLICT, "vendor name already exists")
    } else {
        AppError::from(e)
    }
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
    .await
    // R3-OPS-18 (#247): duplicate vendor name → 409, not 500.
    .map_err(vendor_name_conflict)?;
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
    .await
    // Same-site (#247): renaming onto an existing vendor name is also 409.
    .map_err(vendor_name_conflict)?;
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

#[derive(Serialize, FromRow, Debug)]
pub struct CategoryBucket {
    category: String,
    label: String,
    count: i64,
}

#[derive(Serialize, FromRow, Debug)]
pub struct LocationBucket {
    location_id: Uuid,
    label: String,
    count: i64,
}

#[derive(Serialize, FromRow, Debug)]
pub struct DepartmentBucket {
    department: String,
    count: i64,
}

/// Derived (zero-schema) vendor coverage: everything below is computed from
/// current assets/claims — there is no stored vendor→category/location/
/// department scope. Department comes via the asset assignee
/// (`assets.assigned_to_user_id → users.department`); assets with no
/// assignee / no location land in the explicit `unassigned_*` counters.
#[derive(Serialize, Debug)]
pub struct VendorCoverage {
    vendor_id: Uuid,
    vendor_name: String,
    amc_expiry: Option<NaiveDate>,
    total_assets: i64,
    by_category: Vec<CategoryBucket>,
    by_location: Vec<LocationBucket>,
    unassigned_location: i64,
    by_department: Vec<DepartmentBucket>,
    unassigned_department: i64,
    claims_total: i64,
    claims_replacement: i64,
    active_tickets: i64,
}

/// GET /vendors/{id}/coverage — any authed user (same openness as
/// `list_vendors`; the router's `require_auth` layer gates the route).
/// 404 when the vendor does not exist.
pub async fn vendor_coverage(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<Json<VendorCoverage>, AppError> {
    let vendor: Option<(String, Option<NaiveDate>)> =
        sqlx::query_as("SELECT name, amc_expiry FROM vendors WHERE id = $1")
            .bind(id)
            .fetch_optional(&state.pool)
            .await?;
    let Some((vendor_name, amc_expiry)) = vendor else {
        return Err(AppError::new(StatusCode::NOT_FOUND, "vendor not found"));
    };

    let total_assets: i64 =
        sqlx::query_scalar("SELECT COUNT(*)::int8 FROM assets WHERE vendor_id = $1")
            .bind(id)
            .fetch_one(&state.pool)
            .await?;

    // Label from the asset_category lookup (active rows only, matching the
    // assets.rs validation); fallback label = the raw code.
    let by_category: Vec<CategoryBucket> = sqlx::query_as::<_, CategoryBucket>(
        "SELECT a.category, COALESCE(lo.label, a.category) AS label, \
         COUNT(*)::int8 AS count \
         FROM assets a \
         LEFT JOIN lookup_options lo ON lo.family = 'asset_category' \
             AND lo.code = a.category AND lo.active = TRUE \
         WHERE a.vendor_id = $1 \
         GROUP BY a.category, lo.label \
         ORDER BY count DESC, label ASC",
    )
    .bind(id)
    .fetch_all(&state.pool)
    .await?;

    // Same label convention as assets.rs ASSET_SELECT: concat_ws skips the
    // NULLIF'd empty parts.
    let by_location: Vec<LocationBucket> = sqlx::query_as::<_, LocationBucket>(
        "SELECT a.location_id, \
         concat_ws(' / ', NULLIF(l.site, ''), NULLIF(l.building, ''), \
             NULLIF(l.floor, ''), NULLIF(l.room, '')) AS label, \
         COUNT(*)::int8 AS count \
         FROM assets a \
         JOIN locations l ON l.id = a.location_id \
         WHERE a.vendor_id = $1 \
         GROUP BY a.location_id, l.site, l.building, l.floor, l.room \
         ORDER BY count DESC, label ASC",
    )
    .bind(id)
    .fetch_all(&state.pool)
    .await?;

    let unassigned_location: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::int8 FROM assets \
         WHERE vendor_id = $1 AND location_id IS NULL",
    )
    .bind(id)
    .fetch_one(&state.pool)
    .await?;

    // Department is a free string on the assignee's user row — no lookup
    // mapping; blank/whitespace-only departments group under '—'.
    let by_department: Vec<DepartmentBucket> = sqlx::query_as::<_, DepartmentBucket>(
        "SELECT COALESCE(NULLIF(TRIM(u.department), ''), '—') AS department, \
         COUNT(*)::int8 AS count \
         FROM assets a \
         JOIN users u ON u.id = a.assigned_to_user_id \
         WHERE a.vendor_id = $1 \
         GROUP BY COALESCE(NULLIF(TRIM(u.department), ''), '—') \
         ORDER BY count DESC, department ASC",
    )
    .bind(id)
    .fetch_all(&state.pool)
    .await?;

    let unassigned_department: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::int8 FROM assets \
         WHERE vendor_id = $1 AND assigned_to_user_id IS NULL",
    )
    .bind(id)
    .fetch_one(&state.pool)
    .await?;

    let (claims_total, claims_replacement): (i64, i64) = sqlx::query_as(
        "SELECT COUNT(*)::int8, COUNT(*) FILTER (WHERE replacement)::int8 \
         FROM vendor_claims WHERE vendor_id = $1",
    )
    .bind(id)
    .fetch_one(&state.pool)
    .await?;

    // Ticket statuses: OPEN / IN_PROGRESS / RESOLVED / CLOSED
    // (tickets.rs ALLOWED_STATUSES) — active = not RESOLVED/CLOSED.
    let active_tickets: i64 = sqlx::query_scalar(
        "SELECT COUNT(DISTINCT t.id)::int8 FROM vendor_claims c \
         JOIN tickets t ON t.id = c.ticket_id \
         WHERE c.vendor_id = $1 AND t.status NOT IN ('RESOLVED', 'CLOSED')",
    )
    .bind(id)
    .fetch_one(&state.pool)
    .await?;

    Ok(Json(VendorCoverage {
        vendor_id: id,
        vendor_name,
        amc_expiry,
        total_assets,
        by_category,
        by_location,
        unassigned_location,
        by_department,
        unassigned_department,
        claims_total,
        claims_replacement,
        active_tickets,
    }))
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
    // R3-OPS-13 (#242): asset_id/ticket_id were bound unchecked → 500 FK
    // violations. Same EXISTS shape as the vendor check above.
    if let Some(asset_id) = body.asset_id {
        let asset_exists: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM assets WHERE id = $1)")
                .bind(asset_id)
                .fetch_one(&state.pool)
                .await?;
        if !asset_exists {
            return Err(AppError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "asset not found",
            ));
        }
    }
    if let Some(ticket_id) = body.ticket_id {
        let ticket_exists: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM tickets WHERE id = $1)")
                .bind(ticket_id)
                .fetch_one(&state.pool)
                .await?;
        if !ticket_exists {
            return Err(AppError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "ticket not found",
            ));
        }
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
    use crate::db::AppState;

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

    /// R3-OPS-26 (#292): the staff gate is a strict allowlist — unknown /
    /// empty / requester-tier roles fail CLOSED. (The EMPLOYEE-denylist
    /// this replaced failed open for any unexpected role value; pinned
    /// here so it cannot regress.)
    #[test]
    fn require_staff_fails_closed_on_unknown_roles() {
        for role in ["EMPLOYEE", "UNKNOWN_ROLE", "", "admin", "agent"] {
            let err = require_staff(role).unwrap_err();
            assert_eq!(err.status, StatusCode::FORBIDDEN, "role={role:?}");
        }
        assert!(require_staff("AGENT").is_ok());
        assert!(require_staff("ADMIN").is_ok());
        // Admin gate likewise: staff tier does not pass.
        assert_eq!(
            require_admin("AGENT").unwrap_err().status,
            StatusCode::FORBIDDEN
        );
        assert!(require_admin("ADMIN").is_ok());
    }

    #[test]
    fn vendor_coverage_serializes_snake_case() {
        let cov = VendorCoverage {
            vendor_id: Uuid::from_u128(1),
            vendor_name: "Dell India".to_string(),
            amc_expiry: Some(NaiveDate::from_ymd_opt(2027, 3, 31).unwrap()),
            total_assets: 1,
            by_category: vec![CategoryBucket {
                category: "LAPTOP".to_string(),
                label: "Laptop".to_string(),
                count: 1,
            }],
            by_location: vec![],
            unassigned_location: 0,
            by_department: vec![DepartmentBucket {
                department: "DESIGN".to_string(),
                count: 1,
            }],
            unassigned_department: 0,
            claims_total: 0,
            claims_replacement: 0,
            active_tickets: 0,
        };
        let val = serde_json::to_value(&cov).unwrap();
        for key in [
            "vendor_id",
            "vendor_name",
            "amc_expiry",
            "total_assets",
            "by_category",
            "by_location",
            "unassigned_location",
            "by_department",
            "unassigned_department",
            "claims_total",
            "claims_replacement",
            "active_tickets",
        ] {
            assert!(val.get(key).is_some(), "missing snake_case key {key}");
        }
        for key in ["vendorId", "vendorName", "totalAssets", "byCategory"] {
            assert!(val.get(key).is_none(), "unexpected camelCase key {key}");
        }
        assert_eq!(val["by_category"][0]["label"], "Laptop");
    }

    const DEFAULT_TEST_DB_URL: &str =
        "postgres://itms_test:***@127.0.0.1:55434/itms_test";

    async fn test_pool() -> Option<sqlx::PgPool> {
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
                eprintln!("vendors coverage tests: skipping — no test DB at {url} ({e})");
                None
            }
        }
    }

    /// Derived coverage: category labels (lookup + code fallback), location
    /// path, department via assignee, unassigned buckets, claims + active
    /// tickets, empty-vendor zeros, and the 404 for an unknown vendor.
    #[tokio::test]
    async fn vendor_coverage_derives_breakdowns() {
        let Some(pool) = test_pool().await else {
            return;
        };
        let marker = Uuid::new_v4().simple().to_string();
        let state = AppState {
            pool: pool.clone(),
            login_attempts: Default::default(),
            opencode_api_key: None,
        };

        let vendor_id: Uuid = sqlx::query_scalar(
            "INSERT INTO vendors (name, amc_expiry) VALUES ($1, '2027-03-31') RETURNING id",
        )
        .bind(format!("CovVendor-{marker}"))
        .fetch_one(&pool)
        .await
        .expect("seed vendor");
        let empty_vendor_id: Uuid =
            sqlx::query_scalar("INSERT INTO vendors (name) VALUES ($1) RETURNING id")
                .bind(format!("CovEmpty-{marker}"))
                .fetch_one(&pool)
                .await
                .expect("seed empty vendor");

        let design_user: Uuid = sqlx::query_scalar(
            "INSERT INTO users (name, email, role, department, password_hash, active) \
             VALUES ('Cov User', $1, 'EMPLOYEE', 'DESIGN', 'test-hash', TRUE) RETURNING id",
        )
        .bind(format!("cov-design-{marker}@example.com"))
        .fetch_one(&pool)
        .await
        .expect("seed design user");
        let hr_user: Uuid = sqlx::query_scalar(
            "INSERT INTO users (name, email, role, department, password_hash, active) \
             VALUES ('Cov User', $1, 'EMPLOYEE', 'HR', 'test-hash', TRUE) RETURNING id",
        )
        .bind(format!("cov-hr-{marker}@example.com"))
        .fetch_one(&pool)
        .await
        .expect("seed hr user");

        let location_id: Uuid = sqlx::query_scalar(
            "INSERT INTO locations (site, building, floor, room) \
             VALUES ($1, 'HQ', '', 'Rack Room') RETURNING id",
        )
        .bind(format!("Mumbai-{marker}"))
        .fetch_one(&pool)
        .await
        .expect("seed location");

        // (category, assignee, location): LAPTOP x2 (DESIGN, L1),
        // CUSTOM_X x1 (HR, none), MONITOR x1 (none, none).
        let assets: Vec<(&str, Option<Uuid>, Option<Uuid>)> = vec![
            ("LAPTOP", Some(design_user), Some(location_id)),
            ("LAPTOP", Some(design_user), Some(location_id)),
            ("CUSTOM_X", Some(hr_user), None),
            ("MONITOR", None, None),
        ];
        for (i, (category, assignee, location)) in assets.iter().enumerate() {
            sqlx::query(
                "INSERT INTO assets (asset_tag, name, category, serial_number, \
                 vendor_id, assigned_to_user_id, location_id) \
                 VALUES ($1, $2, $3, $4, $5, $6, $7)",
            )
            .bind(format!("ASTCOV-{marker}-{i}"))
            .bind(format!("cov asset {i}"))
            .bind(category)
            .bind(format!("SNCOV-{marker}-{i}"))
            .bind(vendor_id)
            .bind(assignee)
            .bind(location)
            .execute(&pool)
            .await
            .expect("seed asset");
        }

        let open_ticket: Uuid = sqlx::query_scalar(
            "INSERT INTO tickets (ticket_number, title, description, requester_id, status) \
             VALUES ($1, 'cov ticket', 'cov', $2, 'OPEN') RETURNING id",
        )
        .bind(format!("INCCOV-{marker}-A"))
        .bind(hr_user)
        .fetch_one(&pool)
        .await
        .expect("seed open ticket");
        let resolved_ticket: Uuid = sqlx::query_scalar(
            "INSERT INTO tickets (ticket_number, title, description, requester_id, status) \
             VALUES ($1, 'cov ticket', 'cov', $2, 'RESOLVED') RETURNING id",
        )
        .bind(format!("INCCOV-{marker}-B"))
        .bind(hr_user)
        .fetch_one(&pool)
        .await
        .expect("seed resolved ticket");

        for (ticket, replacement) in [
            (Some(open_ticket), true),
            (Some(resolved_ticket), false),
            (None, false),
        ] {
            sqlx::query(
                "INSERT INTO vendor_claims (vendor_id, ticket_id, issue, replacement) \
                 VALUES ($1, $2, 'cov issue', $3)",
            )
            .bind(vendor_id)
            .bind(ticket)
            .bind(replacement)
            .execute(&pool)
            .await
            .expect("seed claim");
        }

        let Json(cov) = vendor_coverage(State(state.clone()), Path(vendor_id))
            .await
            .expect("coverage for seeded vendor");
        assert_eq!(cov.vendor_id, vendor_id);
        assert_eq!(cov.vendor_name, format!("CovVendor-{marker}"));
        assert_eq!(
            cov.amc_expiry,
            Some(NaiveDate::from_ymd_opt(2027, 3, 31).unwrap())
        );
        assert_eq!(cov.total_assets, 4);
        let cats: Vec<(&str, &str, i64)> = cov
            .by_category
            .iter()
            .map(|b| (b.category.as_str(), b.label.as_str(), b.count))
            .collect();
        assert_eq!(
            cats,
            vec![
                ("LAPTOP", "Laptop", 2),
                ("CUSTOM_X", "CUSTOM_X", 1),
                ("MONITOR", "Monitor", 1),
            ],
            "category buckets: count DESC, label ASC, lookup label with code fallback"
        );
        assert_eq!(cov.by_location.len(), 1);
        assert_eq!(cov.by_location[0].location_id, location_id);
        assert_eq!(
            cov.by_location[0].label,
            format!("Mumbai-{marker} / HQ / Rack Room")
        );
        assert_eq!(cov.by_location[0].count, 2);
        assert_eq!(cov.unassigned_location, 2);
        let depts: Vec<(&str, i64)> = cov
            .by_department
            .iter()
            .map(|b| (b.department.as_str(), b.count))
            .collect();
        assert_eq!(depts, vec![("DESIGN", 2), ("HR", 1)]);
        assert_eq!(cov.unassigned_department, 1);
        assert_eq!(cov.claims_total, 3);
        assert_eq!(cov.claims_replacement, 1);
        assert_eq!(cov.active_tickets, 1, "OPEN counts, RESOLVED does not");

        // Vendor with no assets/claims: zeros and empty arrays, never 500.
        let Json(empty) = vendor_coverage(State(state.clone()), Path(empty_vendor_id))
            .await
            .expect("coverage for empty vendor");
        assert_eq!(empty.total_assets, 0);
        assert!(empty.by_category.is_empty());
        assert!(empty.by_location.is_empty());
        assert!(empty.by_department.is_empty());
        assert_eq!(empty.unassigned_location, 0);
        assert_eq!(empty.unassigned_department, 0);
        assert_eq!(empty.claims_total, 0);
        assert_eq!(empty.active_tickets, 0);

        let err = vendor_coverage(State(state), Path(Uuid::new_v4()))
            .await
            .unwrap_err();
        assert_eq!(err.status, StatusCode::NOT_FOUND);
        assert_eq!(err.message, "vendor not found");
    }

    /// R3-OPS-18 (#247): second create with the same vendor name → 409,
    /// not 500 (vendors.name UNIQUE, 0017_vendors.sql). Rename onto an
    /// existing name is 409 too.
    #[tokio::test]
    async fn duplicate_vendor_name_is_409() {
        let Some(pool) = test_pool().await else { return };
        let marker = Uuid::new_v4().simple().to_string();
        let state = AppState {
            pool: pool.clone(),
            login_attempts: Default::default(),
            opencode_api_key: None,
        };
        let actor: Uuid = sqlx::query_scalar(
            "INSERT INTO users (name, email, role, department, password_hash, active) \
             VALUES ('Dup Tester', $1, 'AGENT', 'IT', 'test-hash', TRUE) RETURNING id",
        )
        .bind(format!("dup-vendor-{marker}@example.com"))
        .fetch_one(&pool)
        .await
        .unwrap();
        let input = |name: String| VendorInput {
            name,
            contact_name: None,
            contact_email: None,
            contact_phone: None,
            support_link: None,
            amc_expiry: None,
        };
        let name = format!("DupVendor-{marker}");
        let (code, Json(vendor)) = create_vendor(
            State(state.clone()),
            Extension(actor),
            Extension("AGENT".to_string()),
            Json(input(name.clone())),
        )
        .await
        .unwrap();
        assert_eq!(code, StatusCode::CREATED);

        let err = create_vendor(
            State(state.clone()),
            Extension(actor),
            Extension("AGENT".to_string()),
            Json(input(name.clone())),
        )
        .await
        .unwrap_err();
        assert_eq!(err.status, StatusCode::CONFLICT);
        assert_eq!(err.message, "vendor name already exists");

        // Rename a second vendor onto the taken name → 409 as well.
        let other: Uuid = sqlx::query_scalar("INSERT INTO vendors (name) VALUES ($1) RETURNING id")
            .bind(format!("DupOther-{marker}"))
            .fetch_one(&pool)
            .await
            .unwrap();
        let err = update_vendor(
            State(state.clone()),
            Path(other),
            Extension(actor),
            Extension("AGENT".to_string()),
            Json(input(name)),
        )
        .await
        .unwrap_err();
        assert_eq!(err.status, StatusCode::CONFLICT);
        assert_eq!(err.message, "vendor name already exists");
        let _ = vendor;
    }

    /// R3-OPS-13 (#242): random claim asset_id/ticket_id → 422, not a 500
    /// FK violation; a valid asset+ticket claim still creates.
    #[tokio::test]
    async fn create_claim_rejects_unknown_asset_and_ticket() {
        let Some(pool) = test_pool().await else { return };
        let marker = Uuid::new_v4().simple().to_string();
        let state = AppState {
            pool: pool.clone(),
            login_attempts: Default::default(),
            opencode_api_key: None,
        };
        let actor: Uuid = sqlx::query_scalar(
            "INSERT INTO users (name, email, role, department, password_hash, active) \
             VALUES ('Claim Tester', $1, 'AGENT', 'IT', 'test-hash', TRUE) RETURNING id",
        )
        .bind(format!("claim-actor-{marker}@example.com"))
        .fetch_one(&pool)
        .await
        .unwrap();
        let vendor_id: Uuid = sqlx::query_scalar(
            "INSERT INTO vendors (name) VALUES ($1) RETURNING id",
        )
        .bind(format!("ClaimVendor-{marker}"))
        .fetch_one(&pool)
        .await
        .unwrap();
        let asset_id: Uuid = sqlx::query_scalar(
            "INSERT INTO assets (asset_tag, name, category, serial_number) \
             VALUES ($1, 'claim asset', 'LAPTOP', $2) RETURNING id",
        )
        .bind(format!("ASTCLM-{marker}"))
        .bind(format!("SNCLM-{marker}"))
        .fetch_one(&pool)
        .await
        .unwrap();
        let ticket_id: Uuid = sqlx::query_scalar(
            "INSERT INTO tickets (ticket_number, title, description, requester_id, status) \
             VALUES ($1, 'claim ticket', 'cov', $2, 'OPEN') RETURNING id",
        )
        .bind(format!("INC-{marker}"))
        .bind(actor)
        .fetch_one(&pool)
        .await
        .unwrap();
        let claim = |asset: Option<Uuid>, ticket: Option<Uuid>| ClaimInput {
            vendor_id,
            asset_id: asset,
            ticket_id: ticket,
            issue: "r3p2 claim issue".to_string(),
            outcome: None,
            replacement: false,
        };
        let random = Uuid::new_v4();

        let err = create_claim(
            State(state.clone()),
            Extension(actor),
            Extension("AGENT".to_string()),
            Json(claim(Some(random), None)),
        )
        .await
        .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "asset not found");

        let err = create_claim(
            State(state.clone()),
            Extension(actor),
            Extension("AGENT".to_string()),
            Json(claim(None, Some(random))),
        )
        .await
        .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "ticket not found");

        let (code, Json(created)) = create_claim(
            State(state),
            Extension(actor),
            Extension("AGENT".to_string()),
            Json(claim(Some(asset_id), Some(ticket_id))),
        )
        .await
        .unwrap();
        assert_eq!(code, StatusCode::CREATED);
        assert_eq!(created.asset_id, Some(asset_id));
        assert_eq!(created.ticket_id, Some(ticket_id));
    }
}

