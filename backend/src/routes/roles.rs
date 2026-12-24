//! Role master: role codes + tiers as data. GET is open to any authenticated
//! user (user forms read it); POST/PATCH/DELETE are ADMIN-only (route_layer
//! `require_admin`, which is tier-driven via `crate::roles`).

use axum::extract::{Extension, Path, State};
use axum::http::StatusCode;
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use uuid::Uuid;

use crate::db::AppState;
use crate::roles::{TIER_ADMIN, TIER_REQUESTER, TIER_STAFF};
use crate::routes::AppError;

const ROLE_SELECT: &str = "SELECT r.code, r.name, r.description, r.tier, r.is_system, r.active, \
    (SELECT count(*)::bigint FROM users u WHERE u.role = r.code) AS user_count \
    FROM roles r";

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct RoleRow {
    pub code: String,
    pub name: String,
    pub description: String,
    pub tier: String,
    pub is_system: bool,
    pub active: bool,
    pub user_count: i64,
}

#[derive(Deserialize)]
pub struct CreateRole {
    pub code: String,
    pub name: String,
    pub description: Option<String>,
    pub tier: String,
}

#[derive(Deserialize)]
pub struct UpdateRole {
    pub name: Option<String>,
    pub description: Option<String>,
    pub tier: Option<String>,
    pub active: Option<bool>,
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/", get(list_roles))
        .merge(
            Router::new()
                .route("/", post(create_role))
                .route("/{code}", patch(update_role).delete(delete_role))
                .route_layer(axum::middleware::from_fn(crate::routes::auth::require_admin)),
        )
}

/// Normalize + validate a role code: trimmed, must already be uppercase
/// UPPER_SNAKE, 2-30 chars, start with a letter (`^[A-Z][A-Z0-9_]{1,29}$`).
/// Lowercase input is rejected here rather than silently uppercased so a
/// typo never creates a second, differently-cased identity.
pub fn normalize_role_code(raw: &str) -> Option<String> {
    let code = raw.trim();
    if code.len() < 2 || code.len() > 30 {
        return None;
    }
    if code != code.to_uppercase() {
        return None;
    }
    let mut chars = code.chars();
    if !matches!(chars.next(), Some(c) if c.is_ascii_uppercase()) {
        return None;
    }
    if !chars.all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_') {
        return None;
    }
    Some(code.to_string())
}

fn valid_tier(tier: &str) -> bool {
    matches!(tier, TIER_ADMIN | TIER_STAFF | TIER_REQUESTER)
}

/// Deterministic audit target id for a role code: `audit_logs.target_id` is a
/// UUID column, so the code is hashed (sha256, first 16 bytes) into a stable
/// UUID; the code itself is always recorded in the diff payload.
fn role_audit_id(code: &str) -> Uuid {
    let digest = Sha256::digest(code.as_bytes());
    let mut bytes = [0u8; 16];
    bytes.copy_from_slice(&digest[..16]);
    Uuid::from_bytes(bytes)
}

async fn fetch_role(pool: &PgPool, code: &str) -> Result<Option<RoleRow>, sqlx::Error> {
    sqlx::query_as::<_, RoleRow>(&format!("{ROLE_SELECT} WHERE r.code = $1"))
        .bind(code)
        .fetch_optional(pool)
        .await
}

fn assigned_error(user_count: i64) -> AppError {
    AppError::new(
        StatusCode::CONFLICT,
        format!("role is assigned to {user_count} users — reassign them first"),
    )
}

async fn list_roles(State(state): State<AppState>) -> Result<Json<Vec<RoleRow>>, AppError> {
    let rows = sqlx::query_as::<_, RoleRow>(&format!(
        "{ROLE_SELECT} ORDER BY CASE r.tier WHEN 'admin' THEN 0 WHEN 'staff' THEN 1 ELSE 2 END, r.code"
    ))
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}

async fn create_role(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Json(body): Json<CreateRole>,
) -> Result<(StatusCode, Json<RoleRow>), AppError> {
    let code = normalize_role_code(&body.code).ok_or_else(|| {
        AppError::new(
            StatusCode::BAD_REQUEST,
            "code must be UPPER_SNAKE (2-30 chars, start with a letter)",
        )
    })?;
    let name = body.name.trim();
    if name.is_empty() || name.chars().count() > 100 {
        return Err(AppError::new(
            StatusCode::BAD_REQUEST,
            "name must be non-empty and at most 100 characters",
        ));
    }
    let description = body.description.as_deref().unwrap_or("").trim();
    if description.chars().count() > 500 {
        return Err(AppError::new(
            StatusCode::BAD_REQUEST,
            "description must be at most 500 characters",
        ));
    }
    if !valid_tier(&body.tier) {
        return Err(AppError::new(
            StatusCode::BAD_REQUEST,
            "tier must be admin, staff or requester",
        ));
    }

    sqlx::query(
        "INSERT INTO roles (code, name, description, tier) VALUES ($1, $2, $3, $4)",
    )
    .bind(&code)
    .bind(name)
    .bind(description)
    .bind(&body.tier)
    .execute(&state.pool)
    .await
    .map_err(|e| match e {
        sqlx::Error::Database(db) if db.constraint().is_some() => AppError::new(
            StatusCode::CONFLICT,
            "role already exists",
        ),
        other => AppError::from(other),
    })?;

    let row = fetch_role(&state.pool, &code)
        .await?
        .ok_or_else(|| AppError::new(StatusCode::INTERNAL_SERVER_ERROR, "role vanished after insert"))?;

    crate::audit::write(
        &state.pool,
        Some(actor_id),
        "ROLE_CREATE",
        "role",
        role_audit_id(&code),
        json!({ "old": {}, "new": { "code": row.code, "name": row.name, "description": row.description, "tier": row.tier } }),
    )
    .await?;

    crate::roles::refresh(&state.pool).await?;

    Ok((StatusCode::CREATED, Json(row)))
}

async fn update_role(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Path(code): Path<String>,
    Json(body): Json<UpdateRole>,
) -> Result<Json<RoleRow>, AppError> {
    let existing = fetch_role(&state.pool, &code)
        .await?
        .ok_or_else(|| AppError::not_found("role not found"))?;

    if let Some(name) = body.name.as_deref() {
        if name.trim().is_empty() || name.trim().chars().count() > 100 {
            return Err(AppError::new(
                StatusCode::BAD_REQUEST,
                "name must be non-empty and at most 100 characters",
            ));
        }
    }
    if let Some(description) = body.description.as_deref() {
        if description.trim().chars().count() > 500 {
            return Err(AppError::new(
                StatusCode::BAD_REQUEST,
                "description must be at most 500 characters",
            ));
        }
    }
    if let Some(tier) = body.tier.as_deref() {
        if !valid_tier(tier) {
            return Err(AppError::new(
                StatusCode::BAD_REQUEST,
                "tier must be admin, staff or requester",
            ));
        }
    }

    if existing.is_system {
        if let Some(tier) = body.tier.as_deref() {
            if tier != existing.tier {
                return Err(AppError::new(
                    StatusCode::BAD_REQUEST,
                    "tier of a built-in role cannot be changed",
                ));
            }
        }
        if body.active == Some(false) {
            return Err(AppError::new(
                StatusCode::BAD_REQUEST,
                "built-in roles cannot be deactivated",
            ));
        }
    } else if body.active == Some(false) && existing.user_count > 0 {
        return Err(assigned_error(existing.user_count));
    }

    let row = sqlx::query_as::<_, RoleRow>(
        "UPDATE roles SET \
            name = COALESCE($1, name), \
            description = COALESCE($2, description), \
            tier = COALESCE($3, tier), \
            active = COALESCE($4, active), \
            updated_at = NOW() \
         WHERE code = $5 \
         RETURNING code, name, description, tier, is_system, active, \
            (SELECT count(*)::bigint FROM users u WHERE u.role = roles.code) AS user_count",
    )
    .bind(body.name.as_deref().map(str::trim))
    .bind(body.description.as_deref().map(str::trim))
    .bind(body.tier.as_deref())
    .bind(body.active)
    .bind(&code)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::not_found("role not found"))?;

    crate::audit::write(
        &state.pool,
        Some(actor_id),
        "ROLE_UPDATE",
        "role",
        role_audit_id(&code),
        json!({
            "old": { "code": existing.code, "name": existing.name, "description": existing.description, "tier": existing.tier, "active": existing.active },
            "new": { "code": row.code, "name": row.name, "description": row.description, "tier": row.tier, "active": row.active }
        }),
    )
    .await?;

    crate::roles::refresh(&state.pool).await?;

    Ok(Json(row))
}

async fn delete_role(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Path(code): Path<String>,
) -> Result<StatusCode, AppError> {
    let existing = fetch_role(&state.pool, &code)
        .await?
        .ok_or_else(|| AppError::not_found("role not found"))?;
    if existing.is_system {
        return Err(AppError::new(
            StatusCode::CONFLICT,
            "built-in role cannot be deleted",
        ));
    }
    if existing.user_count > 0 {
        return Err(assigned_error(existing.user_count));
    }

    sqlx::query("DELETE FROM roles WHERE code = $1")
        .bind(&code)
        .execute(&state.pool)
        .await?;

    crate::audit::write(
        &state.pool,
        Some(actor_id),
        "ROLE_DELETE",
        "role",
        role_audit_id(&code),
        json!({ "old": { "code": existing.code, "name": existing.name, "tier": existing.tier }, "new": {} }),
    )
    .await?;

    crate::roles::refresh(&state.pool).await?;

    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_role_code_accepts_upper_snake() {
        assert_eq!(normalize_role_code("OPS"), Some("OPS".to_string()));
        assert_eq!(normalize_role_code("  OPS_LEAD  "), Some("OPS_LEAD".to_string()));
        assert_eq!(normalize_role_code("AB"), Some("AB".to_string()));
        assert_eq!(
            normalize_role_code(&"A".repeat(30)),
            Some("A".repeat(30))
        );
        assert_eq!(normalize_role_code("OPS2"), Some("OPS2".to_string()));
    }

    #[test]
    fn normalize_role_code_rejects_bad_shapes() {
        // Lowercase input is rejected, not silently uppercased.
        assert_eq!(normalize_role_code("ops"), None);
        assert_eq!(normalize_role_code("Ops"), None);
        assert_eq!(normalize_role_code(""), None);
        assert_eq!(normalize_role_code("A"), None); // min 2 chars
        assert_eq!(normalize_role_code(&"A".repeat(31)), None); // max 30 chars
        assert_eq!(normalize_role_code("1OPS"), None); // must start with a letter
        assert_eq!(normalize_role_code("_OPS"), None);
        assert_eq!(normalize_role_code("OPS-LEAD"), None);
        assert_eq!(normalize_role_code("OPS LEAD"), None);
    }

    #[test]
    fn valid_tier_matches_migration_check() {
        assert!(valid_tier("admin"));
        assert!(valid_tier("staff"));
        assert!(valid_tier("requester"));
        assert!(!valid_tier("ADMIN"));
        assert!(!valid_tier("superadmin"));
        assert!(!valid_tier(""));
    }

    #[test]
    fn audit_id_is_stable_and_code_specific() {
        assert_eq!(role_audit_id("OPS"), role_audit_id("OPS"));
        assert_ne!(role_audit_id("OPS"), role_audit_id("OPS_LEAD"));
        assert_ne!(role_audit_id("ADMIN"), Uuid::nil());
    }

    // ── DB-backed handler tests (skip when no test DB is reachable) ──────

    const DEFAULT_TEST_DB_URL: &str = "postgres://itms_test:***@127.0.0.1:55434/itms_test";

    async fn test_pool() -> Option<PgPool> {
        let url =
            std::env::var("TEST_DATABASE_URL").unwrap_or_else(|_| DEFAULT_TEST_DB_URL.to_string());
        match sqlx::postgres::PgPoolOptions::new().max_connections(5).connect(&url).await {
            Ok(pool) => {
                sqlx::migrate!("./migrations")
                    .run(&pool)
                    .await
                    .expect("test DB migrations must apply");
                Some(pool)
            }
            Err(e) => {
                eprintln!("roles tests: skipping — no test DB at {url} ({e})");
                None
            }
        }
    }

    fn test_state(pool: PgPool) -> AppState {
        AppState {
            pool,
            login_attempts: Default::default(),
            opencode_api_key: None,
        }
    }

    #[tokio::test]
    async fn create_role_validation_and_duplicate() {
        let Some(pool) = test_pool().await else { return };
        let marker = Uuid::new_v4().simple().to_string();
        let code = format!("OPS{}", marker[..6].to_uppercase());
        let state = test_state(pool.clone());
        let actor: Uuid = sqlx::query_scalar(
            "INSERT INTO users (name, email, role, department, password_hash) \
             VALUES ($1, $2, 'ADMIN', 'IT', 'test-hash') RETURNING id",
        )
        .bind(format!("roles-actor-{marker}"))
        .bind(format!("roles-actor-{marker}@example.com"))
        .fetch_one(&pool)
        .await
        .unwrap();

        // Lowercase code -> 400 with the canonical message.
        let err = create_role(
            State(state.clone()),
            Extension(actor),
            Json(CreateRole {
                code: "ops".to_string(),
                name: "Ops".to_string(),
                description: None,
                tier: "staff".to_string(),
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(err.status, StatusCode::BAD_REQUEST);
        assert!(err.message.contains("code must be UPPER_SNAKE"), "{}", err.message);

        // Bad tier -> 400.
        let err = create_role(
            State(state.clone()),
            Extension(actor),
            Json(CreateRole {
                code: code.clone(),
                name: "Ops".to_string(),
                description: None,
                tier: "superadmin".to_string(),
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(err.status, StatusCode::BAD_REQUEST);
        assert!(err.message.contains("tier must be admin, staff or requester"), "{}", err.message);

        // Happy path -> 201, and the tier cache now knows the role.
        let (status, Json(row)) = create_role(
            State(state.clone()),
            Extension(actor),
            Json(CreateRole {
                code: code.clone(),
                name: "Ops".to_string(),
                description: Some("Ops crew".to_string()),
                tier: "staff".to_string(),
            }),
        )
        .await
        .expect("valid role must create");
        assert_eq!(status, StatusCode::CREATED);
        assert_eq!(row.code, code);
        assert_eq!(row.user_count, 0);
        assert_eq!(crate::roles::tier_of(&code).as_deref(), Some("staff"));

        // Duplicate -> 409.
        let err = create_role(
            State(state.clone()),
            Extension(actor),
            Json(CreateRole {
                code: code.clone(),
                name: "Ops again".to_string(),
                description: None,
                tier: "staff".to_string(),
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(err.status, StatusCode::CONFLICT);
        assert_eq!(err.message, "role already exists");

        // Built-in tier is immutable -> 400; rename is allowed.
        let err = update_role(
            State(state.clone()),
            Extension(actor),
            Path("AGENT".to_string()),
            Json(UpdateRole {
                name: None,
                description: None,
                tier: Some("admin".to_string()),
                active: None,
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(err.status, StatusCode::BAD_REQUEST);
        assert!(err.message.contains("built-in role cannot be changed"), "{}", err.message);

        // Built-in cannot be deleted -> 409.
        let err = delete_role(
            State(state.clone()),
            Extension(actor),
            Path("EMPLOYEE".to_string()),
        )
        .await
        .unwrap_err();
        assert_eq!(err.status, StatusCode::CONFLICT);
        assert!(err.message.contains("built-in role cannot be deleted"), "{}", err.message);

        // Cleanup: audit rows for this role, the role itself, the actor.
        sqlx::query("DELETE FROM audit_logs WHERE action LIKE 'ROLE_%' AND target_id = $1")
            .bind(role_audit_id(&code))
            .execute(&pool)
            .await
            .expect("cleanup audit");
        sqlx::query("DELETE FROM roles WHERE code = $1")
            .bind(&code)
            .execute(&pool)
            .await
            .expect("cleanup role");
        sqlx::query("DELETE FROM users WHERE email = $1")
            .bind(format!("roles-actor-{marker}@example.com"))
            .execute(&pool)
            .await
            .expect("cleanup actor");
        // Restore cache to DB state (drops the test role from the cache).
        let _ = crate::roles::refresh(&pool).await;
    }
}

/// 0032 renames the staff-tier built-in role's display name from
/// "Support Agent" to "IT Support Engineer". The internal code stays
/// AGENT (users.role / RBAC unchanged); 0030 is already applied on prod
/// and must not gain the new name (sqlx checksum).
#[cfg(test)]
mod rename_staff_role_migration_tests {
    #[test]
    fn rename_staff_role_migration_0032_updates_display_name_only() {
        let sql = include_str!("../../migrations/0032_rename_staff_role.sql");
        assert!(sql.contains("UPDATE roles"), "0032 must update the roles table");
        assert!(
            sql.contains("'IT Support Engineer'"),
            "0032 must set the new display name"
        );
        assert!(
            sql.contains("WHERE code = 'AGENT'"),
            "0032 must target the AGENT code (code unchanged)"
        );
        assert!(sql.contains("is_system"), "0032 must scope to the built-in row");

        let roles_0030 = include_str!("../../migrations/0030_roles.sql");
        assert!(
            !roles_0030.contains("IT Support Engineer"),
            "rename must come from 0032, not an edited 0030"
        );

        // User-facing copy that named the old display name follows suit.
        for (file, old) in [
            ("kb.rs", "agents and admins only"),
            ("templates.rs", "agents and admins only"),
            ("vendors.rs", "agents and admins only"),
            ("tickets.rs", "agents and admins only"),
            ("tickets.rs", "assignee must be an agent or admin"),
            ("requests.rs", "only agents can reassign"),
            ("requests.rs", "only agents can approve"),
            ("requests.rs", "only agents can reject"),
            ("requests.rs", "only the requester or agents can edit"),
        ] {
            let src = match file {
                "kb.rs" => include_str!("kb.rs"),
                "templates.rs" => include_str!("templates.rs"),
                "vendors.rs" => include_str!("vendors.rs"),
                "requests.rs" => include_str!("requests.rs"),
                _ => include_str!("tickets.rs"),
            };
            assert!(!src.contains(old), "{file} still carries old copy: {old}");
        }
        assert!(include_str!("kb.rs").contains("IT support engineers and admins only"));
        assert!(include_str!("templates.rs").contains("IT support engineers and admins only"));
        assert!(include_str!("vendors.rs").contains("IT support engineers and admins only"));
        assert!(include_str!("tickets.rs").contains("IT support engineers and admins only"));
        assert!(
            include_str!("tickets.rs").contains("assignee must be an IT support engineer or admin")
        );
        assert!(include_str!("requests.rs").contains("only IT support engineers can reassign"));
        assert!(include_str!("requests.rs").contains("only IT support engineers can approve"));
        assert!(include_str!("requests.rs").contains("only IT support engineers can reject"));
        assert!(
            include_str!("requests.rs")
                .contains("only the requester or IT support engineers can edit this request")
        );
        assert!(include_str!("requests.rs").contains("an IT support engineer"));
    }
}
