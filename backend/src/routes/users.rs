//! Users master: list/search, create, update (incl. soft-disable + password).
//! GET is open to any authenticated user (assignee dropdowns need it);
//! POST/PATCH are ADMIN-only (enforced by route_layer(require_admin)).

use axum::extract::{Extension, Path, Query, State};
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::PgPool;
use uuid::Uuid;

use crate::auth::hash_password;
use crate::db::AppState;
use crate::routes::password::MIN_PASSWORD_LENGTH;
use crate::routes::AppError;

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct UserRow {
    pub id: Uuid,
    pub email: String,
    pub name: String,
    pub role: String,
    pub department: String,
    pub active: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Deserialize)]
pub struct ListParams {
    pub search: Option<String>,
    pub role: Option<String>,
    pub department: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    pub sort: Option<String>,
    pub order: Option<String>,
}

/// Whitelisted ORDER BY columns.
fn user_sort(col: &str) -> &'static str {
    match col {
        "email" => "email",
        "role" => "role",
        "department" => "department",
        "created_at" => "created_at",
        _ => "name",
    }
}

/// Role master check: the code must exist in `roles` and be active. Replaces
/// the old hardcoded ADMIN/AGENT/EMPLOYEE whitelist — roles are data now.
async fn role_is_active(pool: &PgPool, code: &str) -> Result<bool, sqlx::Error> {
    let found: Option<String> =
        sqlx::query_scalar("SELECT code FROM roles WHERE code = $1 AND active")
            .bind(code)
            .fetch_optional(pool)
            .await?;
    Ok(found.is_some())
}

fn bad_role() -> AppError {
    AppError::new(
        axum::http::StatusCode::BAD_REQUEST,
        "role must be an active role from the role master",
    )
}

/// GL-CT-03 (#345): shared user-search pattern — LIKE wildcards escaped via
/// the tickets helper; callers add `ESCAPE '\'` to every ILIKE predicate.
fn search_pattern(search: &str) -> String {
    format!("%{}%", super::tickets::escape_like(search.trim()))
}

/// Minimal email shape check shared by POST and PATCH: trim + lowercase, must
/// contain '@'. Returns the normalized address, or None when invalid.
fn normalize_email(raw: &str) -> Option<String> {
    let email = raw.trim().to_lowercase();
    if email.is_empty() || !email.contains('@') {
        return None;
    }
    Some(email)
}

#[derive(Deserialize)]
pub struct CreateUser {
    pub email: String,
    pub name: String,
    pub role: Option<String>,
    pub department: Option<String>,
    pub password: String,
}

#[derive(Deserialize)]
pub struct UpdateUser {
    pub email: Option<String>,
    pub name: Option<String>,
    pub role: Option<String>,
    pub department: Option<String>,
    pub active: Option<bool>,
    pub password: Option<String>,
}

pub fn router() -> Router<AppState> {
    // Reads (list) are open to any authenticated user — assignee dropdowns
    // and option lists depend on them. Mutations are ADMIN-only.
    Router::new()
        .route("/", get(list_users))
        .merge(
            Router::new()
                .route("/", post(create_user))
                .route("/{id}", patch(update_user))
                .route_layer(axum::middleware::from_fn(crate::routes::auth::require_admin)),
        )
}

async fn list_users(
    State(state): State<AppState>,
    Query(q): Query<ListParams>,
) -> Result<impl axum::response::IntoResponse, AppError> {
    let mut qb = sqlx::QueryBuilder::new(
        "SELECT id, email, name, role, department, active, created_at FROM users WHERE 1=1",
    );
    // Count query mirrors the SAME filter pushes (same bind order).
    let mut cqb = sqlx::QueryBuilder::new("SELECT COUNT(*) FROM users WHERE 1=1");
    if let Some(search) = q.search.filter(|s| !s.trim().is_empty()) {
        // GL-CT-03 (#345): escape LIKE wildcards; ESCAPE '\' on each predicate.
        let like = search_pattern(&search);
        qb.push(" AND (name ILIKE ")
            .push_bind(like.clone())
            .push(" ESCAPE '\\'")
            .push(" OR email ILIKE ")
            .push_bind(like.clone())
            .push(" ESCAPE '\\'")
            .push(")");
        cqb.push(" AND (name ILIKE ")
            .push_bind(like.clone())
            .push(" ESCAPE '\\'")
            .push(" OR email ILIKE ")
            .push_bind(like.clone())
            .push(" ESCAPE '\\'")
            .push(")");
    }
    if let Some(role) = q.role.filter(|r| !r.is_empty()) {
        qb.push(" AND role = ").push_bind(role.clone());
        cqb.push(" AND role = ").push_bind(role.clone());
    }
    if let Some(dept) = q.department.filter(|d| !d.is_empty()) {
        qb.push(" AND department = ").push_bind(dept.clone());
        cqb.push(" AND department = ").push_bind(dept.clone());
    }
    qb.push(" ORDER BY ").push(user_sort(q.sort.as_deref().unwrap_or("name")));
    if q.order.as_deref() == Some("desc") {
        qb.push(" DESC");
    } else {
        qb.push(" ASC");
    }
    qb.push(", name ASC");
    // Optional pagination (client lists default to unlimited for now).
    let (limit, offset) = crate::pagination::page_params(q.limit, q.offset);
    crate::pagination::push_pagination(&mut qb, limit, offset);
    let users = qb.build_query_as::<UserRow>().fetch_all(&state.pool).await?;
    let total: i64 = if limit.is_some() {
        cqb.build_query_scalar().fetch_one(&state.pool).await?
    } else {
        users.len() as i64
    };
    Ok((crate::pagination::total_header(total), Json(users)))
}

async fn create_user(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Json(body): Json<CreateUser>,
) -> Result<(axum::http::StatusCode, Json<UserRow>), AppError> {
    let email = match normalize_email(&body.email) {
        Some(e) => e,
        None => {
            return Err(AppError::new(
                axum::http::StatusCode::BAD_REQUEST,
                "valid email and name required",
            ))
        }
    };
    if body.name.trim().is_empty() {
        return Err(AppError::new(
            axum::http::StatusCode::BAD_REQUEST,
            "valid email and name required",
        ));
    }
    let role = body.role.unwrap_or_else(|| "EMPLOYEE".to_string());
    if !role_is_active(&state.pool, &role).await? {
        return Err(bad_role());
    }
    if body.password.len() < MIN_PASSWORD_LENGTH {
        return Err(AppError::new(
            axum::http::StatusCode::BAD_REQUEST,
            format!("password must be at least {MIN_PASSWORD_LENGTH} characters"),
        ));
    }
    let department = body.department.unwrap_or_else(|| "IT".to_string());
    let password_hash = hash_password(&body.password).map_err(|_| {
        AppError::new(
            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
            "password hashing failed",
        )
    })?;

    let row = sqlx::query_as::<_, UserRow>(
        "INSERT INTO users (email, name, role, department, password_hash)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, email, name, role, department, active, created_at",
    )
    .bind(&email)
    .bind(body.name.trim())
    .bind(&role)
    .bind(&department)
    .bind(&password_hash)
    .fetch_one(&state.pool)
    .await
    .map_err(|e| match e {
        sqlx::Error::Database(db) if db.constraint().is_some() => AppError::new(
            axum::http::StatusCode::CONFLICT,
            "email already exists",
        ),
        other => AppError::from(other),
    })?;

    crate::audit::write(
        &state.pool,
        Some(actor_id),
        "USER_CREATE",
        "user",
        row.id,
        json!({ "old": {}, "new": { "email": row.email, "name": row.name, "role": row.role, "department": row.department } }),
    )
    .await?;

    Ok((axum::http::StatusCode::CREATED, Json(row)))
}

async fn update_user(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Path(id): Path<Uuid>,
    Json(body): Json<UpdateUser>,
) -> Result<Json<UserRow>, AppError> {
    let existing = sqlx::query_as::<_, UserRow>(
        "SELECT id, email, name, role, department, active, created_at FROM users WHERE id = $1",
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::not_found("user not found"))?;

    if existing.email == "admin@itms.local" && body.active == Some(false) {
        return Err(AppError::new(
            axum::http::StatusCode::BAD_REQUEST,
            "cannot disable the seed admin",
        ));
    }

    // PATCH mirrors POST validation: role must be active in the role master.
    if let Some(ref r) = body.role {
        if !role_is_active(&state.pool, r).await? {
            return Err(bad_role());
        }
    }
    let new_email: Option<String> = match body.email {
        Some(ref e) => match normalize_email(e) {
            Some(n) => Some(n),
            None => {
                return Err(AppError::new(
                    axum::http::StatusCode::BAD_REQUEST,
                    "valid email required",
                ))
            }
        },
        None => None,
    };
    // Self-lockout guard: an admin must not demote or disable their own
    // account (a second admin can still do it).
    if id == actor_id {
        if let Some(ref r) = body.role {
            if r != &existing.role {
                return Err(AppError::new(
                    axum::http::StatusCode::BAD_REQUEST,
                    "cannot change your own role",
                ));
            }
        }
        if body.active == Some(false) {
            return Err(AppError::new(
                axum::http::StatusCode::BAD_REQUEST,
                "cannot deactivate your own account",
            ));
        }
    }

    let password_hash = match body.password {
        Some(ref pw) if pw.len() >= MIN_PASSWORD_LENGTH => Some(
            hash_password(pw).map_err(|_| {
                AppError::new(
                    axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                    "password hashing failed",
                )
            })?,
        ),
        Some(_) => {
            return Err(AppError::new(
                axum::http::StatusCode::BAD_REQUEST,
                format!("password must be at least {MIN_PASSWORD_LENGTH} characters"),
            ))
        }
        None => None,
    };

    let row = sqlx::query_as::<_, UserRow>(
        "UPDATE users SET
            email = COALESCE($1, email),
            name = COALESCE($2, name),
            role = COALESCE($3, role),
            department = COALESCE($4, department),
            active = COALESCE($5, active),
            password_hash = COALESCE($6, password_hash)
         WHERE id = $7
         RETURNING id, email, name, role, department, active, created_at",
    )
    .bind(new_email.as_deref())
    .bind(body.name.as_deref().map(str::trim))
    .bind(body.role.as_deref())
    .bind(body.department.as_deref())
    .bind(body.active)
    .bind(password_hash)
    .bind(id)
    .fetch_optional(&state.pool)
    .await
    .map_err(|e| match e {
        sqlx::Error::Database(db) if db.constraint().is_some() => AppError::new(
            axum::http::StatusCode::CONFLICT,
            "email already exists",
        ),
        other => AppError::from(other),
    })?
    .ok_or_else(|| AppError::not_found("user not found"))?;

    // R3-SEC-01 (#229): security-relevant changes revoke the target's
    // sessions immediately — a new password, a deactivation, or a role
    // change (privilege change takes effect now, not at next login; a
    // deactivate→reactivate round-trip must not resurrect old tokens).
    // Name/department/email-only edits and reactivation do NOT revoke.
    let revoke_sessions = body.password.is_some()
        || body.active == Some(false)
        || body.role.as_deref().is_some_and(|r| r != existing.role);
    if revoke_sessions {
        sqlx::query("DELETE FROM sessions WHERE user_id = $1")
            .bind(id)
            .execute(&state.pool)
            .await?;
    }

    let mut new = serde_json::Map::new();
    new.insert("email".into(), json!(row.email));
    new.insert("name".into(), json!(row.name));
    new.insert("role".into(), json!(row.role));
    new.insert("department".into(), json!(row.department));
    new.insert("active".into(), json!(row.active));
    if body.password.is_some() {
        new.insert("password_changed".into(), json!(true));
    }
    crate::audit::write(
        &state.pool,
        Some(actor_id),
        "USER_UPDATE",
        "user",
        row.id,
        json!({
            "old": { "email": existing.email, "name": existing.name, "role": existing.role, "department": existing.department, "active": existing.active },
            "new": new
        }),
    )
    .await?;

    Ok(Json(row))
}

/// Small helper so tests can fetch a user's role without a session roundtrip.
#[allow(dead_code)]
pub async fn role_of(pool: &PgPool, id: Uuid) -> Option<String> {
    sqlx::query_scalar::<_, String>("SELECT role FROM users WHERE id = $1")
        .bind(id)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// GL-CT-03 (#345): user search pattern escapes wildcards and trims.
    #[test]
    fn search_pattern_escapes_wildcards() {
        assert_eq!(search_pattern("  printer  "), "%printer%");
        assert_eq!(search_pattern("100%_x\\y"), "%100\\%\\_x\\\\y%");
    }

    /// Role master: `role_is_active` is true only for codes present in
    /// `roles` with active=true — built-ins pass, unknown/inactive fail.
    /// DB-backed (skips when no test DB is reachable, like masters tests).
    #[tokio::test]
    async fn role_is_active_reads_role_master() {
        const DEFAULT_TEST_DB_URL: &str = "postgres://itms_test:***@127.0.0.1:55434/itms_test";
        let url =
            std::env::var("TEST_DATABASE_URL").unwrap_or_else(|_| DEFAULT_TEST_DB_URL.to_string());
        let pool = match sqlx::postgres::PgPoolOptions::new().max_connections(5).connect(&url).await {
            Ok(pool) => {
                sqlx::migrate!("./migrations")
                    .run(&pool)
                    .await
                    .expect("test DB migrations must apply");
                pool
            }
            Err(e) => {
                eprintln!("users role-master tests: skipping — no test DB at {url} ({e})");
                return;
            }
        };

        // 0030 seeds the built-ins.
        assert!(role_is_active(&pool, "ADMIN").await.unwrap());
        assert!(role_is_active(&pool, "AGENT").await.unwrap());
        assert!(role_is_active(&pool, "EMPLOYEE").await.unwrap());
        assert!(!role_is_active(&pool, "SUPERADMIN").await.unwrap());
        assert!(!role_is_active(&pool, "admin").await.unwrap());
        assert!(!role_is_active(&pool, "").await.unwrap());

        // A custom inactive role fails; flipping active passes.
        let marker = Uuid::new_v4().simple().to_string();
        let code = format!("USR{}", marker[..6].to_uppercase());
        sqlx::query(
            "INSERT INTO roles (code, name, tier, active) VALUES ($1, 'Custom', 'staff', FALSE)",
        )
        .bind(&code)
        .execute(&pool)
        .await
        .unwrap();
        assert!(!role_is_active(&pool, &code).await.unwrap(), "inactive role must fail");
        sqlx::query("UPDATE roles SET active = TRUE WHERE code = $1")
            .bind(&code)
            .execute(&pool)
            .await
            .unwrap();
        assert!(role_is_active(&pool, &code).await.unwrap(), "active role must pass");

        sqlx::query("DELETE FROM roles WHERE code = $1")
            .bind(&code)
            .execute(&pool)
            .await
            .expect("cleanup role");
    }

    #[test]
    fn email_normalization_trims_lowercases_and_rejects() {
        assert_eq!(normalize_email("  Admin@Example.COM "), Some("admin@example.com".to_string()));
        assert_eq!(normalize_email("a@b"), Some("a@b".to_string()));
        assert_eq!(normalize_email("no-at-sign"), None);
        assert_eq!(normalize_email("   "), None);
        assert_eq!(normalize_email(""), None);
    }
}

// ── R3-SEC-01 (#229): admin update revokes sessions on security changes ───
#[cfg(test)]
mod r3_sec01_session_revoke_tests {
    use super::*;

    async fn test_pool() -> Option<sqlx::PgPool> {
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
                eprintln!("r3_sec01: skipping — no test DB ({e})");
                None
            }
        }
    }

    fn upd(partial: impl Fn(&mut UpdateUser)) -> UpdateUser {
        let mut u = UpdateUser {
            email: None,
            name: None,
            role: None,
            department: None,
            active: None,
            password: None,
        };
        partial(&mut u);
        u
    }

    #[tokio::test]
    async fn password_deactivate_and_role_change_revoke_sessions() {
        let Some(pool) = test_pool().await else {
            return;
        };
        let marker = Uuid::new_v4().simple().to_string();
        let state = AppState {
            pool: pool.clone(),
            login_attempts: Default::default(),
            opencode_api_key: None,
        };
        let mk_user = |label: &str, role: &str, pool: sqlx::PgPool, marker: String| {
            let label = label.to_string();
            let role = role.to_string();
            async move {
                sqlx::query_scalar::<_, Uuid>(
                    "INSERT INTO users (name, email, role, department, password_hash, active) \
                     VALUES ($1, $2, $3, 'IT', 'test-hash', TRUE) RETURNING id",
                )
                .bind(format!("sec01-{label}-{marker}"))
                .bind(format!("sec01-{label}-{marker}@example.com"))
                .bind(role)
                .fetch_one(&pool)
                .await
                .unwrap()
            }
        };
        let actor = mk_user("actor", "ADMIN", pool.clone(), marker.clone()).await;
        let victim = mk_user("victim", "EMPLOYEE", pool.clone(), marker.clone()).await;

        let seed_session = |pool: sqlx::PgPool| async move {
            let token = format!("sec01-{}", Uuid::new_v4().simple());
            sqlx::query(
                "INSERT INTO sessions (user_id, token_hash, expires_at) \
                 VALUES ($1, $2, NOW() + INTERVAL '1 hour')",
            )
            .bind(victim)
            .bind(crate::auth::hash_token(&token))
            .execute(&pool)
            .await
            .unwrap();
            token
        };
        let session_count = |pool: sqlx::PgPool| async move {
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM sessions WHERE user_id = $1")
                .bind(victim)
                .fetch_one(&pool)
                .await
                .unwrap()
        };

        // Name-only edit: session survives.
        let _ = seed_session(pool.clone()).await;
        let _unused = update_user(
            State(state.clone()),
            Extension(actor),
            Path(victim),
            Json(upd(|u| u.name = Some(format!("sec01 renamed {marker}")))),
        )
        .await
        .expect("name-only update");
        assert_eq!(
            session_count(pool.clone()).await,
            1,
            "name edit must not revoke"
        );

        // Password change: old bearer dies.
        let _unused = update_user(
            State(state.clone()),
            Extension(actor),
            Path(victim),
            Json(upd(|u| {
                u.password = Some("sec01-new-password-1".to_string())
            })),
        )
        .await
        .expect("password update");
        assert_eq!(
            session_count(pool.clone()).await,
            0,
            "password change must revoke sessions"
        );

        // Deactivation: sessions die (and cannot resurrect on reactivation).
        let _ = seed_session(pool.clone()).await;
        let _unused = update_user(
            State(state.clone()),
            Extension(actor),
            Path(victim),
            Json(upd(|u| u.active = Some(false))),
        )
        .await
        .expect("deactivate");
        assert_eq!(
            session_count(pool.clone()).await,
            0,
            "deactivation must revoke sessions"
        );
        let _unused = update_user(
            State(state.clone()),
            Extension(actor),
            Path(victim),
            Json(upd(|u| u.active = Some(true))),
        )
        .await
        .expect("reactivate");
        assert_eq!(
            session_count(pool.clone()).await,
            0,
            "reactivation must not resurrect sessions"
        );

        // Role change: sessions die.
        let _ = seed_session(pool.clone()).await;
        let _unused = update_user(
            State(state.clone()),
            Extension(actor),
            Path(victim),
            Json(upd(|u| u.role = Some("AGENT".to_string()))),
        )
        .await
        .expect("role change");
        assert_eq!(
            session_count(pool.clone()).await,
            0,
            "role change must revoke sessions"
        );

        sqlx::query("DELETE FROM sessions WHERE user_id = ANY($1)")
            .bind([actor, victim])
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("DELETE FROM audit_logs WHERE target_id = $1 AND action = 'USER_UPDATE'")
            .bind(victim)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("DELETE FROM users WHERE id = ANY($1)")
            .bind([actor, victim])
            .execute(&pool)
            .await
            .unwrap();
    }
}
