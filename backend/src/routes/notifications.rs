// In-app notification center + outbound email queue (P1-2, issue #43).
// notify() is the single hook used by tickets/requests handlers; it writes a
// notification row and (for real addresses, never @itms.local) a pending_emails
// row drained by the external itms-mailer cron (SMTP-gated).

use axum::{
    extract::{Extension, Path, Query, State},
    http::StatusCode,
    response::Json,
    routing::{get, post},
    Router,
};
use serde::Deserialize;
use serde_json::json;
use sqlx::PgPool;
use uuid::Uuid;

use crate::{db::AppState, models::Notification};
use super::AppError;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/", get(list_notifications))
        .route("/unread-count", get(unread_count))
        // GL-TKT-BE-07 (#347): mutating endpoints must be POST, not GET —
        // a GET here let pre-fetchers/link-scanners mark mail read.
        .route("/{id}/read", post(mark_read))
        .route("/read-all", post(mark_all_read))
}

/// VARCHAR caps from migration 0010 — notify() truncates to these so a
/// long-titled ticket or user never drops notices (#136 R2-BE-03).
/// tickets.title allows 255 chars but notifications.title only 200, and
/// users.name allows 255 while pending_emails.to_name only 120.
const NOTIFICATION_TITLE_MAX: usize = 200;
const EMAIL_SUBJECT_MAX: usize = 255;
const EMAIL_TO_NAME_MAX: usize = 120;

/// Hard-cut truncation by character count (no marker). Cuts on char
/// boundaries, so multibyte UTF-8 is never split mid-code-point.
fn truncate_chars(s: &str, max_chars: usize) -> String {
    match s.char_indices().nth(max_chars) {
        Some((idx, _)) => s[..idx].to_owned(),
        None => s.to_owned(),
    }
}

/// Shared hook: in-app notification (+ outbound email queue for real addrs).
/// Best-effort — failures are logged, never fail the caller.
pub async fn notify(
    pool: &PgPool,
    user_id: Uuid,
    kind: &str,
    title: &str,
    body: &str,
    ref_type: &str,
    ref_id: Uuid,
) {
    // R3-SEC-06 (#234): never fan out to inactive (or missing) users — a
    // deactivated assignee must get neither the in-app row nor a queued
    // email. Checked here centrally so every caller is covered.
    match sqlx::query_scalar::<_, bool>("SELECT active FROM users WHERE id = $1")
        .bind(user_id)
        .fetch_optional(pool)
        .await
    {
        Ok(Some(true)) => {}
        Ok(_) => return,
        Err(e) => {
            tracing::error!("notify: recipient lookup failed: {e}");
            return;
        }
    }

    // #136 R2-BE-03: truncate to the VARCHAR caps — a 255-char ticket
    // title would otherwise overflow notifications.title (200) and the
    // whole notice (in-app AND email) would be dropped.
    let title_trunc = truncate_chars(title, NOTIFICATION_TITLE_MAX);
    let res = sqlx::query(
        "INSERT INTO notifications (user_id, kind, title, body, ref_type, ref_id) \
         VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(user_id)
    .bind(kind)
    .bind(&title_trunc)
    .bind(body)
    .bind(ref_type)
    .bind(ref_id)
    .execute(pool)
    .await;
    if let Err(e) = res {
        tracing::error!("notify: insert failed: {e}");
    }

    // outbound email — only for real addresses (skip @itms.local seed users)
    let email: Option<(String, Option<String>)> = sqlx::query_as::<_, (String, Option<String>)>(
        "SELECT email, name FROM users WHERE id = $1 AND active = TRUE AND email NOT LIKE '%@itms.local'",
    )
    .bind(user_id)
    .fetch_optional(pool)
    .await
    .ok()
    .flatten();
    if let Some((to, name)) = email {
        // #136: "[ITMS] " + a long title overflows subject (255), and
        // users.name (255) overflows to_name (120) — truncate both.
        let subject = truncate_chars(&format!("[ITMS] {title}"), EMAIL_SUBJECT_MAX);
        let to_name = name.as_deref().map(|n| truncate_chars(n, EMAIL_TO_NAME_MAX));
        let body = format!(
            "{body}\n\n—\nITMS {ref_type} {ref_id}\nhttps://itms.ai-automation-hub.tech"
        );
        let res = sqlx::query(
            "INSERT INTO pending_emails (to_email, to_name, subject, body, kind, ref_type, ref_id) \
             VALUES ($1, $2, $3, $4, $5, $6, $7)",
        )
        .bind(&to)
        .bind(to_name)
        .bind(&subject)
        .bind(&body)
        .bind(kind)
        .bind(ref_type)
        .bind(ref_id)
        .execute(pool)
        .await;
        if let Err(e) = res {
            tracing::error!("notify: email queue insert failed: {e}");
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct NotificationQuery {
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    pub unread: Option<bool>,
}

async fn list_notifications(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Query(q): Query<NotificationQuery>,
) -> Result<impl axum::response::IntoResponse, AppError> {
    let mut where_sql = String::from(" WHERE n.user_id = $1");
    if q.unread == Some(true) {
        where_sql.push_str(" AND n.read_at IS NULL");
    }
    let total: i64 = sqlx::query_scalar(&format!("SELECT COUNT(*) FROM notifications n{where_sql}"))
        .bind(actor_id)
        .fetch_one(&state.pool)
        .await?;

    let mut sql = String::from(
        "SELECT n.id, n.user_id, n.kind, n.title, n.body, n.ref_type, n.ref_id, n.read_at, n.created_at \
         FROM notifications n",
    );
    sql.push_str(&where_sql);
    sql.push_str(" ORDER BY n.created_at DESC LIMIT $2 OFFSET $3");
    let (limit, offset) = crate::pagination::page_params(q.limit, q.offset);
    let limit = limit.unwrap_or(50);
    let rows = sqlx::query_as::<_, Notification>(&sql)
        .bind(actor_id)
        .bind(limit)
        .bind(offset)
        .fetch_all(&state.pool)
        .await?;
    Ok((crate::pagination::total_header(total), Json(rows)))
}

async fn unread_count(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
) -> Result<Json<serde_json::Value>, AppError> {
    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM notifications WHERE user_id = $1 AND read_at IS NULL",
    )
    .bind(actor_id)
    .fetch_one(&state.pool)
    .await?;
    Ok(Json(json!({ "unread": count })))
}

async fn mark_read(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Path(nid): Path<Uuid>,
) -> Result<StatusCode, AppError> {
    let res = sqlx::query(
        "UPDATE notifications SET read_at = COALESCE(read_at, NOW()) \
         WHERE id = $1 AND user_id = $2",
    )
    .bind(nid)
    .bind(actor_id)
    .execute(&state.pool)
    .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::not_found("notification not found"));
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn mark_all_read(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
) -> Result<StatusCode, AppError> {
    sqlx::query("UPDATE notifications SET read_at = NOW() WHERE user_id = $1 AND read_at IS NULL")
        .bind(actor_id)
        .execute(&state.pool)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// R2 P2 regression tests (issue #136 R2-BE-03): notify() truncates to the
/// VARCHAR caps instead of dropping long-titled notices. DB-backed tests
/// use the same TEST_DATABASE_URL-with-skip pattern as intake's
/// r2_regression_tests so `cargo test` stays green without a database.
#[cfg(test)]
mod r2_p2_regression_tests {
    use super::*;
    use sqlx::postgres::PgPoolOptions;

    const DEFAULT_TEST_DB_URL: &str = "postgres://itms_test:itms_test@127.0.0.1:55434/itms_test";

    async fn test_pool() -> Option<PgPool> {
        let url = std::env::var("TEST_DATABASE_URL").unwrap_or_else(|_| DEFAULT_TEST_DB_URL.to_string());
        match PgPoolOptions::new().max_connections(5).connect(&url).await {
            Ok(pool) => {
                sqlx::migrate!("./migrations")
                    .run(&pool)
                    .await
                    .expect("test DB migrations must apply");
                Some(pool)
            }
            Err(e) => {
                eprintln!("r2_p2_regression_tests (notifications): skipping — no test DB at {url} ({e})");
                None
            }
        }
    }

    #[test]
    fn truncate_chars_cuts_on_char_boundaries() {
        assert_eq!(truncate_chars("", 5), "");
        assert_eq!(truncate_chars("abc", 5), "abc");
        assert_eq!(truncate_chars("abcde", 5), "abcde");
        assert_eq!(truncate_chars("abcdef", 5), "abcde");
        // multibyte: 5 e-acutes cut to 3 chars, still valid UTF-8
        assert_eq!(truncate_chars("ééééé", 3), "ééé");
        assert_eq!(truncate_chars("ééééé", 3).chars().count(), 3);
        // caps match migration 0010 — change the migration first if these move
        assert_eq!(NOTIFICATION_TITLE_MAX, 200);
        assert_eq!(EMAIL_SUBJECT_MAX, 255);
        assert_eq!(EMAIL_TO_NAME_MAX, 120);
    }

    #[tokio::test]
    async fn notify_truncates_255_char_ticket_title_and_long_name() {
        let Some(pool) = test_pool().await else { return };
        let uniq = Uuid::new_v4().simple().to_string();
        // real (non-@itms.local) address so the email branch runs; 150-char
        // name fits users.name (255) but overflows to_name (120)
        let email = format!("r2-p2-notify-{uniq}@example.com");
        let long_name = "N".repeat(150);
        let uid: Uuid = sqlx::query_scalar(
            "INSERT INTO users (name, email, role, department, password_hash, active) \
             VALUES ($1, $2, 'EMPLOYEE', 'IT', 'test-hash', TRUE) RETURNING id",
        )
        .bind(&long_name)
        .bind(&email)
        .fetch_one(&pool)
        .await
        .unwrap();

        // real ticket with a max-length (255) title — the old code dropped
        // both the notification and the queued email for it
        let title255 = "T".repeat(255);
        let number = format!("INC-8{uniq}");
        let tid: Uuid = sqlx::query_scalar(
            "INSERT INTO tickets (ticket_number, title, description, requester_id) \
             VALUES ($1, $2, 'truncate test', $3) RETURNING id",
        )
        .bind(&number)
        .bind(&title255)
        .bind(uid)
        .fetch_one(&pool)
        .await
        .unwrap();

        notify(&pool, uid, "TEST_TRUNCATE", &title255, "hello", "ticket", tid).await;

        let stored_title: String = sqlx::query_scalar(
            "SELECT title FROM notifications WHERE user_id = $1 AND ref_id = $2 \
             ORDER BY created_at DESC LIMIT 1",
        )
        .bind(uid)
        .bind(tid)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(stored_title, "T".repeat(200), "notification title must be cut to VARCHAR(200)");

        let row: (String, Option<String>) = sqlx::query_as(
            "SELECT subject, to_name FROM pending_emails WHERE ref_id = $1 \
             ORDER BY created_at DESC LIMIT 1",
        )
        .bind(tid)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(row.0.chars().count(), 255, "subject must be cut to VARCHAR(255)");
        assert!(row.0.starts_with("[ITMS] "), "subject keeps its prefix: {}", row.0);
        assert_eq!(row.1, Some("N".repeat(120)), "to_name must be cut to VARCHAR(120)");
    }

    // ── GL-TKT-BE-07 (#347): mark-read / mark-all-read are POST, not GET ──
    // Router-level: exercised end-to-end (serve + reqwest) through the real
    // middleware stack, so the 405 proves the route table itself changed.

    async fn serve(pool: PgPool) -> (String, tokio::task::JoinHandle<()>) {
        let state = AppState {
            pool,
            login_attempts: Default::default(),
            opencode_api_key: None,
        };
        let app = crate::routes::api_router(state.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let handle = tokio::spawn(async move {
            axum::serve(listener, app.with_state(state).into_make_service())
                .await
                .unwrap();
        });
        (base, handle)
    }

    async fn seeded_user_with_session(pool: &PgPool) -> (Uuid, String) {
        let uniq = Uuid::new_v4().simple().to_string();
        let email = format!("gl-be07-{uniq}@example.com");
        let uid: Uuid = sqlx::query_scalar(
            "INSERT INTO users (name, email, role, department, password_hash, active) \
             VALUES ('GL BE07 Tester', $1, 'EMPLOYEE', 'IT', 'test-hash', TRUE) RETURNING id",
        )
        .bind(&email)
        .fetch_one(pool)
        .await
        .unwrap();
        let token = format!("gl-be07-{uniq}-{}", Uuid::new_v4().simple());
        sqlx::query(
            "INSERT INTO sessions (user_id, token_hash, expires_at) \
             VALUES ($1, $2, NOW() + INTERVAL '1 hour')",
        )
        .bind(uid)
        .bind(crate::auth::hash_token(&token))
        .execute(pool)
        .await
        .unwrap();
        (uid, token)
    }

    async fn seeded_unread(pool: &PgPool, uid: Uuid) -> Uuid {
        sqlx::query_scalar(
            "INSERT INTO notifications (user_id, kind, title, body, ref_type, ref_id) \
             VALUES ($1, 'TEST', 'gl-be07 notice', 'body', 'ticket', $2) RETURNING id",
        )
        .bind(uid)
        .bind(Uuid::new_v4())
        .fetch_one(pool)
        .await
        .unwrap()
    }

    async fn read_at(pool: &PgPool, nid: Uuid) -> Option<chrono::DateTime<chrono::Utc>> {
        sqlx::query_scalar("SELECT read_at FROM notifications WHERE id = $1")
            .bind(nid)
            .fetch_one(pool)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn mark_read_and_read_all_are_post_only_get_does_not_mutate() {
        let Some(pool) = test_pool().await else { return };
        let (uid, token) = seeded_user_with_session(&pool).await;
        let first = seeded_unread(&pool, uid).await;
        let (base, server) = serve(pool.clone()).await;
        let client = reqwest::Client::new();

        // GET no longer mutates: 405 and the row stays unread.
        let res = client
            .get(format!("{base}/notifications/{first}/read"))
            .bearer_auth(&token)
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::METHOD_NOT_ALLOWED);
        assert!(read_at(&pool, first).await.is_none(), "GET must not mark read");

        // POST marks exactly that notification read.
        let res = client
            .post(format!("{base}/notifications/{first}/read"))
            .bearer_auth(&token)
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::NO_CONTENT);
        assert!(read_at(&pool, first).await.is_some(), "POST must mark read");

        // Same for read-all: GET 405 + no mutation, POST 204 + mutation.
        let second = seeded_unread(&pool, uid).await;
        let res = client
            .get(format!("{base}/notifications/read-all"))
            .bearer_auth(&token)
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::METHOD_NOT_ALLOWED);
        assert!(read_at(&pool, second).await.is_none(), "GET read-all must not mark");

        let res = client
            .post(format!("{base}/notifications/read-all"))
            .bearer_auth(&token)
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::NO_CONTENT);
        assert!(read_at(&pool, second).await.is_some(), "POST read-all must mark");

        server.abort();
    }
}

// ── R3-SEC-06 (#234): notify() never fans out to inactive users ───────────
#[cfg(test)]
mod r3_sec06_inactive_recipient_tests {
    use super::*;
    use sqlx::postgres::PgPoolOptions;

    async fn test_pool() -> Option<PgPool> {
        let url = std::env::var("TEST_DATABASE_URL")
            .unwrap_or_else(|_| "postgres://itms:***@localhost:5432/itms_test".to_string());
        match PgPoolOptions::new().max_connections(5).connect(&url).await {
            Ok(pool) => {
                sqlx::migrate!("./migrations")
                    .run(&pool)
                    .await
                    .expect("test DB migrations must apply");
                Some(pool)
            }
            Err(e) => {
                eprintln!("r3_sec06: skipping — no test DB ({e})");
                None
            }
        }
    }

    #[tokio::test]
    async fn inactive_recipient_gets_no_notification_or_email() {
        let Some(pool) = test_pool().await else {
            return;
        };
        let marker = Uuid::new_v4().simple().to_string();
        let mk = |label: &str, active: bool, pool: PgPool, marker: String| {
            let label = label.to_string();
            async move {
                sqlx::query_scalar::<_, Uuid>(
                    "INSERT INTO users (name, email, role, department, password_hash, active) \
                     VALUES ($1, $2, 'EMPLOYEE', 'IT', 'test-hash', $3) RETURNING id",
                )
                .bind(format!("sec06-{label}-{marker}"))
                .bind(format!("sec06-{label}-{marker}@example.com"))
                .bind(active)
                .fetch_one(&pool)
                .await
                .unwrap()
            }
        };
        let inactive = mk("inactive", false, pool.clone(), marker.clone()).await;
        let active = mk("active", true, pool.clone(), marker.clone()).await;
        let ref_id = Uuid::new_v4();

        notify(
            &pool,
            inactive,
            "SEC06_TEST",
            "for inactive",
            "body",
            "ticket",
            ref_id,
        )
        .await;
        notify(
            &pool,
            active,
            "SEC06_TEST",
            "for active",
            "body",
            "ticket",
            ref_id,
        )
        .await;

        let inactive_rows: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM notifications WHERE user_id = $1 AND kind = 'SEC06_TEST'",
        )
        .bind(inactive)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(
            inactive_rows, 0,
            "inactive user must get no in-app notification"
        );
        let inactive_mail: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM pending_emails WHERE ref_id = $1 AND subject LIKE '%for inactive%'")
                .bind(ref_id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(inactive_mail, 0, "inactive user must get no queued email");

        let active_rows: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM notifications WHERE user_id = $1 AND kind = 'SEC06_TEST'",
        )
        .bind(active)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(active_rows, 1, "active user still gets the notification");

        sqlx::query("DELETE FROM notifications WHERE user_id = ANY($1)")
            .bind([inactive, active])
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("DELETE FROM pending_emails WHERE ref_id = $1")
            .bind(ref_id)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("DELETE FROM users WHERE id = ANY($1)")
            .bind([inactive, active])
            .execute(&pool)
            .await
            .unwrap();
    }
}
