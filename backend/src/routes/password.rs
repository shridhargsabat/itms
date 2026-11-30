// P1-6 (issue #47): password reset flow.
// forgot-password is intentionally always-successful (no account enumeration).
// The reset link travels BOTH channels: pending_emails (fires once SMTP is
// configured) and an in-app notification (works today, no SMTP needed).

use axum::extract::{ConnectInfo, Extension, State};
use axum::http::{HeaderMap, StatusCode};
use axum::Json;
use serde::Deserialize;
use serde_json::json;
use std::net::SocketAddr;
use uuid::Uuid;

use crate::auth::{generate_token, hash_token, verify_password};
use crate::db::AppState;
use crate::routes::AppError;

#[derive(Deserialize)]
pub struct ForgotPasswordRequest {
    pub email: String,
}

#[derive(Deserialize)]
pub struct ResetPasswordRequest {
    pub token: String,
    pub new_password: String,
}

#[derive(Deserialize)]
pub struct ChangePasswordRequest {
    pub current_password: String,
    pub new_password: String,
}

const RESET_TTL_MINUTES: i64 = 30;

fn validate_password(pw: &str) -> Result<(), AppError> {
    if pw.len() < 8 {
        return Err(AppError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "password must be at least 8 characters",
        ));
    }
    Ok(())
}

/// POST /auth/forgot-password — always 200 (no enumeration).
pub async fn forgot_password(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(body): Json<ForgotPasswordRequest>,
) -> Result<Json<serde_json::Value>, AppError> {
    // #86: shared per-IP bucket with login (separate key so a forgot-password
    // storm can't lock the account out of login itself)
    let ip = crate::routes::auth::client_ip(Some(peer), &headers);
    crate::routes::auth::rate_limited_public(&state, &format!("fp:{ip}"))?;
    let email = body.email.trim().to_lowercase();
    let user: Option<(Uuid,)> =
        sqlx::query_as("SELECT id FROM users WHERE email = $1 AND active = TRUE")
            .bind(&email)
            .fetch_optional(&state.pool)
            .await?;

    if let Some((uid,)) = user {
        let raw = generate_token();
        let token_hash = hash_token(&raw);
        sqlx::query(
            "INSERT INTO password_resets (user_id, token_hash, expires_at) \
             VALUES ($1, $2, NOW() + $3 * INTERVAL '1 minute')",
        )
        .bind(uid)
        .bind(&token_hash)
        .bind(RESET_TTL_MINUTES)
        .execute(&state.pool)
        .await?;

        let link = format!(
            "https://itms.ai-automation-hub.tech/reset-password?token={raw}"
        );
        let body = format!(
            "A password reset was requested for your ITMS account.\n\
             Reset link (expires in {RESET_TTL_MINUTES} minutes):\n{link}\n\n\
             If you did not request this, ignore this message."
        );
        crate::routes::notifications::notify(
            &state.pool,
            uid,
            "PASSWORD_RESET",
            "Password reset requested",
            &body,
            "user",
            uid,
        )
        .await;
        sqlx::query(
            "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff) \
             VALUES ($1, 'PASSWORD_RESET_REQUESTED', 'user', $2, '{\"via\":\"forgot-password\"}')",
        )
        .bind(uid)
        .bind(uid)
        .execute(&state.pool)
        .await?;
    }

    Ok(Json(json!({"ok": true})))
}

/// POST /auth/reset-password — token is single-use, 30-minute TTL.
pub async fn reset_password(
    State(state): State<AppState>,
    Json(body): Json<ResetPasswordRequest>,
) -> Result<Json<serde_json::Value>, AppError> {
    validate_password(&body.new_password)?;
    let token_hash = hash_token(body.token.trim());

    // R3-SEC-05 (#233): claim the token atomically — a single UPDATE…RETURNING
    // statement, so concurrent redeems of one token yield exactly one winner
    // (mirrors OAuth exchange's DELETE…RETURNING). The old SELECT-before-UPDATE
    // let both racers pass the check. Claimed-before-hash: a hashing failure
    // burns the token and the user requests a new link (same tradeoff as the
    // OAuth exchange path).
    let row: Option<(Uuid,)> = sqlx::query_as(
        "UPDATE password_resets SET used_at = NOW() \
         WHERE token_hash = $1 AND used_at IS NULL AND expires_at > NOW() \
         RETURNING user_id",
    )
    .bind(&token_hash)
    .fetch_optional(&state.pool)
    .await?;

    let Some((uid,)) = row else {
        return Err(AppError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "reset token invalid or expired",
        ));
    };

    let new_hash = crate::auth::hash_password(&body.new_password)
        .map_err(|_| AppError::new(StatusCode::INTERNAL_SERVER_ERROR, "hash failed"))?;
    sqlx::query("UPDATE users SET password_hash = $2 WHERE id = $1")
        .bind(uid)
        .bind(&new_hash)
        .execute(&state.pool)
        .await?;
    // wave-1a: a completed reset proves the old credentials leaked — revoke
    // ALL of the user's sessions (columns per 0002_auth.sql).
    sqlx::query("DELETE FROM sessions WHERE user_id = $1")
        .bind(uid)
        .execute(&state.pool)
        .await?;
    sqlx::query(
        "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff) \
         VALUES ($1, 'PASSWORD_RESET_COMPLETED', 'user', $2, '{\"via\":\"reset-token\"}')",
    )
    .bind(uid)
    .bind(uid)
    .execute(&state.pool)
    .await?;

    Ok(Json(json!({"ok": true})))
}

/// POST /auth/change-password — authenticated user changes their own password.
pub async fn change_password(
    State(state): State<AppState>,
    Extension(uid): Extension<Uuid>,
    headers: HeaderMap,
    Json(body): Json<ChangePasswordRequest>,
) -> Result<Json<serde_json::Value>, AppError> {
    validate_password(&body.new_password)?;
    let hash: Option<String> =
        sqlx::query_scalar("SELECT password_hash FROM users WHERE id = $1")
            .bind(uid)
            .fetch_optional(&state.pool)
            .await?;
    let Some(hash) = hash else {
        return Err(AppError::new(StatusCode::NOT_FOUND, "user not found"));
    };
    if !verify_password(&body.current_password, &hash) {
        return Err(AppError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "current password is incorrect",
        ));
    }
    let new_hash = crate::auth::hash_password(&body.new_password)
        .map_err(|_| AppError::new(StatusCode::INTERNAL_SERVER_ERROR, "hash failed"))?;
    sqlx::query("UPDATE users SET password_hash = $2 WHERE id = $1")
        .bind(uid)
        .bind(&new_hash)
        .execute(&state.pool)
        .await?;
    // wave-1a: revoke every OTHER session (stolen-session containment), keep
    // only the current one alive. Fail secure: no bearer → revoke all.
    match crate::routes::auth::bearer_token(&headers).map(|t| hash_token(&t)) {
        Ok(current) => {
            sqlx::query("DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2")
                .bind(uid)
                .bind(&current)
                .execute(&state.pool)
                .await?;
        }
        Err(_) => {
            sqlx::query("DELETE FROM sessions WHERE user_id = $1")
                .bind(uid)
                .execute(&state.pool)
                .await?;
        }
    }
    sqlx::query(
        "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff) \
         VALUES ($1, 'PASSWORD_CHANGED', 'user', $2, '{\"via\":\"self-service\"}')",
    )
    .bind(uid)
    .bind(uid)
    .execute(&state.pool)
    .await?;
    Ok(Json(json!({"ok": true})))
}

#[cfg(test)]
mod r3_sec05_regression_tests {
    use super::*;

    const DEFAULT_TEST_DB_URL: &str = "postgres://itms:***@localhost:5432/itms_test";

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
                eprintln!("r3_sec05 (password): skipping — no test DB at {url} ({e})");
                None
            }
        }
    }

    async fn seed_user(pool: &sqlx::PgPool) -> Uuid {
        let uniq = Uuid::new_v4().simple().to_string();
        let (id,): (Uuid,) = sqlx::query_as(
            "INSERT INTO users (email, name, department) VALUES ($1, $2, 'r3-sec05') RETURNING id",
        )
        .bind(format!("r3-sec05-{uniq}@itms.local"))
        .bind(format!("r3 sec05 {uniq}"))
        .fetch_one(pool)
        .await
        .unwrap();
        id
    }

    /// Fresh single-use token for `uid`; `expired` backdates `expires_at`.
    async fn seed_token(pool: &sqlx::PgPool, uid: Uuid, expired: bool) -> String {
        let raw = generate_token();
        let expiry = if expired {
            "NOW() - INTERVAL '1 minute'"
        } else {
            "NOW() + INTERVAL '30 minutes'"
        };
        sqlx::query(&format!(
            "INSERT INTO password_resets (user_id, token_hash, expires_at) \
             VALUES ($1, $2, {expiry})"
        ))
        .bind(uid)
        .bind(hash_token(&raw))
        .execute(pool)
        .await
        .unwrap();
        raw
    }

    fn req(token: &str, pw: &str) -> Json<ResetPasswordRequest> {
        Json(ResetPasswordRequest {
            token: token.to_string(),
            new_password: pw.to_string(),
        })
    }

    #[tokio::test]
    async fn second_sequential_redeem_is_rejected() {
        let Some(pool) = test_pool().await else {
            return;
        };
        let state = AppState {
            pool: pool.clone(),
            login_attempts: Default::default(),
            opencode_api_key: None,
        };
        let uid = seed_user(&pool).await;
        let raw = seed_token(&pool, uid, false).await;

        let _ = reset_password(State(state.clone()), req(&raw, &format!("r3-sec05-pw-{uid}-1")))
            .await
            .expect("first redeem succeeds");
        let err = reset_password(State(state), req(&raw, &format!("r3-sec05-pw-{uid}-2")))
            .await
            .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "reset token invalid or expired");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn concurrent_redeem_has_exactly_one_winner() {
        let Some(pool) = test_pool().await else {
            return;
        };
        let state = AppState {
            pool: pool.clone(),
            login_attempts: Default::default(),
            opencode_api_key: None,
        };
        // Pre-warm two idle connections so NEITHER racer pays connect latency.
        {
            let c1 = pool.acquire().await.unwrap();
            let c2 = pool.acquire().await.unwrap();
            drop((c1, c2));
        }

        // True OS-thread race (two workers), staggered so the overlap is
        // forced rather than hoped-for: B starts while A is blocked in its
        // ~1s argon hash (SELECT done, UPDATE not yet run), so on the old
        // SELECT-before-UPDATE code B's SELECT also sees used_at IS NULL and
        // both win. The atomic UPDATE…RETURNING claim commits before the hash,
        // so exactly one wins no matter the interleaving (loser's UPDATE
        // re-checks used_at IS NULL after the row lock releases and matches
        // zero rows). Repeated so an old-code escape needs repeated luck.
        for round in 1..=5 {
            let uid = seed_user(&pool).await;
            let raw = seed_token(&pool, uid, false).await;
            let s1 = state.clone();
            let s2 = state.clone();
            let t1 = raw.clone();
            let t2 = raw.clone();
            let a = tokio::spawn(async move {
                reset_password(State(s1), req(&t1, &format!("r3-sec05-pw-{uid}-a"))).await
            });
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
            let b = tokio::spawn(async move {
                reset_password(State(s2), req(&t2, &format!("r3-sec05-pw-{uid}-b"))).await
            });
            let (a, b) = (a.await.unwrap(), b.await.unwrap());
            let wins = [a.is_ok(), b.is_ok()].iter().filter(|w| **w).count();
            assert_eq!(wins, 1, "round {round}: exactly one redeem must win");
            for loser in [a.err(), b.err()].into_iter().flatten() {
                assert_eq!(loser.status, StatusCode::UNPROCESSABLE_ENTITY);
                assert_eq!(loser.message, "reset token invalid or expired");
            }
        }
    }

    #[tokio::test]
    async fn expired_token_is_rejected_and_stays_unused() {
        let Some(pool) = test_pool().await else {
            return;
        };
        let state = AppState {
            pool: pool.clone(),
            login_attempts: Default::default(),
            opencode_api_key: None,
        };
        let uid = seed_user(&pool).await;
        let raw = seed_token(&pool, uid, true).await;

        let err = reset_password(State(state), req(&raw, &format!("r3-sec05-pw-{uid}-1")))
            .await
            .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "reset token invalid or expired");
        // The atomic claim must not mark expired rows used.
        let used: bool = sqlx::query_scalar(
            "SELECT used_at IS NOT NULL FROM password_resets WHERE token_hash = $1",
        )
        .bind(hash_token(&raw))
        .fetch_one(&pool)
        .await
        .unwrap();
        assert!(!used, "expired token must stay unclaimed");
    }

    #[tokio::test]
    async fn short_password_does_not_burn_token() {
        let Some(pool) = test_pool().await else {
            return;
        };
        let state = AppState {
            pool: pool.clone(),
            login_attempts: Default::default(),
            opencode_api_key: None,
        };
        let uid = seed_user(&pool).await;
        let raw = seed_token(&pool, uid, false).await;

        // Validation runs before the claim, so a bad password leaves the
        // token redeemable.
        let err = reset_password(State(state.clone()), req(&raw, &uid.simple().to_string()[..5]))
            .await
            .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        let _ = reset_password(State(state), req(&raw, &format!("r3-sec05-pw-{uid}-1")))
            .await
            .expect("token still redeemable after validation failure");
    }
}
