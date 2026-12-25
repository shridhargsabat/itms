// P1-7 (issue #48): lite knowledge base — articles + canned responses +
// convert-resolved→article + suggest-at-creation. NO full portal/AI search.
// Guardrails: created_by/updated_by tracking (single KB owner), capture-at-close
// habit via the convert button, quarterly review is an ops cadence (not code).

use axum::extract::{Extension, Path, Query, State};
use axum::routing::{get, post};
use axum::http::StatusCode;
use axum::Json;
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use uuid::Uuid;

use crate::db::AppState;
use crate::routes::{AppError, UuidPath};

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct KbArticle {
    pub id: Uuid,
    pub ticket_type: String,
    pub title: String,
    pub body: String,
    pub source_ticket_id: Option<Uuid>,
    pub created_by: Option<Uuid>,
    pub updated_by: Option<Uuid>,
    pub created_at: chrono::DateTime<chrono::Utc>,
    pub updated_at: chrono::DateTime<chrono::Utc>,
    #[sqlx(default)]
    pub created_by_name: Option<String>,
    #[sqlx(default)]
    pub updated_by_name: Option<String>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct CannedResponse {
    pub id: Uuid,
    pub title: String,
    pub body: String,
    pub created_by: Option<Uuid>,
    pub created_at: chrono::DateTime<chrono::Utc>,
}

const ARTICLE_SELECT: &str = "SELECT a.id, a.ticket_type, a.title, a.body, a.source_ticket_id, \
     a.created_by, a.updated_by, a.created_at, a.updated_at, \
     cu.name AS created_by_name, uu.name AS updated_by_name \
     FROM kb_articles a \
     LEFT JOIN users cu ON cu.id = a.created_by \
     LEFT JOIN users uu ON uu.id = a.updated_by";

fn require_staff(role: &str) -> Result<(), AppError> {
    // TBE-27: strict allowlist via is_staff_role — the old EMPLOYEE-denylist
    // check failed OPEN for any unexpected role value.
    if !super::auth::is_staff_role(role) {
        return Err(AppError::new(
            StatusCode::FORBIDDEN,
            "IT support engineers and admins only",
        ));
    }
    Ok(())
}

/// Canonical ticket-type: trim + uppercase, default INCIDENT,
/// legacy "REQUEST" → "SERVICE_REQUEST".
fn normalize_type(raw: Option<&str>) -> String {
    let upper = raw.unwrap_or("INCIDENT").trim().to_uppercase();
    if upper.is_empty() {
        return "INCIDENT".to_string();
    }
    if upper == "REQUEST" {
        return "SERVICE_REQUEST".to_string();
    }
    upper
}

/// R3-OPS-06 (#235): resolve the ticket_type for a PUT. Absent keeps the
/// stored value; a present-but-empty/whitespace value is a 422 — it must
/// never silently reset the article to INCIDENT via `normalize_type("")`.
fn resolve_update_ticket_type(
    provided: Option<&str>,
    current: &str,
) -> Result<String, AppError> {
    match provided {
        None => Ok(normalize_type(Some(current))),
        Some(v) if v.trim().is_empty() => Err(AppError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "ticket_type must not be empty",
        )),
        Some(v) => Ok(normalize_type(Some(v))),
    }
}

/// GL-TKT-BE-05 (#345): KB list search condition — LIKE wildcards escaped
/// via the tickets helper, quotes doubled for the SQL literal, ESCAPE '\'
/// on each predicate.
fn search_filter(term: &str) -> String {
    let esc = super::tickets::escape_like(term).replace('\'', "''");
    format!("(a.title ILIKE '%{esc}%' ESCAPE '\\' OR a.body ILIKE '%{esc}%' ESCAPE '\\')")
}

/// GL-TKT-BE-05 (#345): one suggest token — wildcard-escaped, quote-doubled.
fn suggest_token(token: &str) -> String {
    super::tickets::escape_like(token).replace('\'', "''")
}

// ---------------------------------------------------------------------------
// GET /kb/articles?ticket_type=&search=&limit=&offset=
#[derive(Deserialize)]
pub struct ArticleListQuery {
    pub ticket_type: Option<String>,
    pub search: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

pub async fn list_articles(
    State(state): State<AppState>,
    Query(q): Query<ArticleListQuery>,
) -> Result<impl axum::response::IntoResponse, AppError> {
    let mut conds: Vec<String> = vec![];
    if let Some(tt) = q.ticket_type.as_deref().filter(|s| !s.is_empty() && *s != "ALL") {
        let normalized = normalize_type(Some(tt));
        if normalized == "SERVICE_REQUEST" {
            // Match historical 'REQUEST' rows too.
            conds.push("a.ticket_type IN ('SERVICE_REQUEST', 'REQUEST')".to_string());
        } else {
            conds.push(format!("a.ticket_type = '{}'", normalized.replace('\'', "''")));
        }
    }
    if let Some(term) = q.search.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        conds.push(search_filter(term));
    }
    let where_sql = if conds.is_empty() {
        String::new()
    } else {
        format!(" WHERE {}", conds.join(" AND "))
    };

    // Count query mirrors the same WHERE (joins are 1:1, COUNT(*) is exact).
    let total: i64 = sqlx::query_scalar(&format!("SELECT COUNT(*) FROM kb_articles a{where_sql}"))
        .fetch_one(&state.pool)
        .await?;

    let mut sql = String::from(ARTICLE_SELECT);
    sql.push_str(&where_sql);
    sql.push_str(" ORDER BY a.updated_at DESC");
    let (limit, offset) = crate::pagination::page_params(q.limit, q.offset);
    let limit = limit.unwrap_or(50);
    sql.push_str(&format!(" LIMIT {limit} OFFSET {offset}"));

    let rows = sqlx::query_as::<_, KbArticle>(&sql)
        .fetch_all(&state.pool)
        .await?;
    Ok((crate::pagination::total_header(total), Json(rows)))
}

// GET /kb/articles/{id}
pub async fn get_article(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<Json<KbArticle>, AppError> {
    let row = sqlx::query_as::<_, KbArticle>(&format!("{ARTICLE_SELECT} WHERE a.id = $1"))
        .bind(id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::new(StatusCode::NOT_FOUND, "article not found"))?;
    Ok(Json(row))
}

// POST /kb/articles
#[derive(Deserialize)]
pub struct CreateArticleRequest {
    pub ticket_type: Option<String>,
    pub title: String,
    pub body: String,
}

pub async fn create_article(
    State(state): State<AppState>,
    Extension(uid): Extension<Uuid>,
    Extension(role): Extension<String>,
    Json(body): Json<CreateArticleRequest>,
) -> Result<(StatusCode, Json<KbArticle>), AppError> {
    require_staff(&role)?;
    if body.title.trim().is_empty() || body.body.trim().is_empty() {
        return Err(AppError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "title and body are required",
        ));
    }
    let ticket_type = normalize_type(body.ticket_type.as_deref());
    let id = sqlx::query_scalar::<_, Uuid>(
        "INSERT INTO kb_articles (ticket_type, title, body, created_by, updated_by) \
         VALUES ($1, $2, $3, $4, $4) RETURNING id",
    )
    .bind(&ticket_type)
    .bind(body.title.trim())
    .bind(body.body.trim())
    .bind(uid)
    .fetch_one(&state.pool)
    .await?;
    sqlx::query(
        "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff) \
         VALUES ($1, 'KB_ARTICLE_CREATED', 'kb_article', $2, $3)",
    )
    .bind(uid)
    .bind(id)
    .bind(serde_json::json!({"ticket_type": ticket_type, "title": body.title.trim()}))
    .execute(&state.pool)
    .await?;
    Ok((
        StatusCode::CREATED,
        Json(
            sqlx::query_as::<_, KbArticle>(&format!("{ARTICLE_SELECT} WHERE a.id = $1"))
                .bind(id)
                .fetch_one(&state.pool)
                .await?,
        ),
    ))
}

// PUT /kb/articles/{id}
#[derive(Deserialize)]
pub struct UpdateArticleRequest {
    pub ticket_type: Option<String>,
    pub title: Option<String>,
    pub body: Option<String>,
}

pub async fn update_article(
    State(state): State<AppState>,
    Extension(uid): Extension<Uuid>,
    Extension(role): Extension<String>,
    Path(id): Path<Uuid>,
    Json(body): Json<UpdateArticleRequest>,
) -> Result<Json<KbArticle>, AppError> {
    require_staff(&role)?;
    let current: Option<(String, String, String)> = sqlx::query_as(
        "SELECT ticket_type, title, body FROM kb_articles WHERE id = $1",
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?;
    let Some((tt, title, b)) = current else {
        return Err(AppError::new(StatusCode::NOT_FOUND, "article not found"));
    };
    let new_tt = resolve_update_ticket_type(body.ticket_type.as_deref(), &tt)?;
    let new_title = body.title.map(|s| s.trim().to_string()).unwrap_or(title);
    let new_body = body.body.map(|s| s.trim().to_string()).unwrap_or(b);
    // GL-TKT-BE-04 (#347): the SELECT above is only the pre-image for partial
    // fields — a concurrent delete between it and the UPDATE must not write a
    // phantom audit row or 500 on the re-read. rows_affected==0 means the row
    // vanished (or never existed): 404, and no audit row.
    let res = sqlx::query(
        "UPDATE kb_articles SET ticket_type = $2, title = $3, body = $4, \
         updated_by = $5, updated_at = NOW() WHERE id = $1",
    )
    .bind(id)
    .bind(&new_tt)
    .bind(&new_title)
    .bind(&new_body)
    .bind(uid)
    .execute(&state.pool)
    .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::new(StatusCode::NOT_FOUND, "article not found"));
    }
    sqlx::query(
        "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff) \
         VALUES ($1, 'KB_ARTICLE_UPDATED', 'kb_article', $2, '{}')",
    )
    .bind(uid)
    .bind(id)
    .execute(&state.pool)
    .await?;
    let row = sqlx::query_as::<_, KbArticle>(&format!("{ARTICLE_SELECT} WHERE a.id = $1"))
        .bind(id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::new(StatusCode::NOT_FOUND, "article not found"))?;
    Ok(Json(row))
}

// DELETE /kb/articles/{id} (admin only)
pub async fn delete_article(
    State(state): State<AppState>,
    Extension(uid): Extension<Uuid>,
    Extension(role): Extension<String>,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, AppError> {
    if !super::auth::is_admin_role(&role) {
        return Err(AppError::new(StatusCode::FORBIDDEN, "admins only"));
    }
    let res = sqlx::query("DELETE FROM kb_articles WHERE id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::new(StatusCode::NOT_FOUND, "article not found"));
    }
    sqlx::query(
        "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff) \
         VALUES ($1, 'KB_ARTICLE_DELETED', 'kb_article', $2, '{}')",
    )
    .bind(uid)
    .bind(id)
    .execute(&state.pool)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

// ---------------------------------------------------------------------------
// GET /kb/canned
pub async fn list_canned(
    State(state): State<AppState>,
) -> Result<Json<Vec<CannedResponse>>, AppError> {
    let rows = sqlx::query_as::<_, CannedResponse>(
        "SELECT id, title, body, created_by, created_at FROM canned_responses \
         ORDER BY title",
    )
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}

// POST /kb/canned
#[derive(Deserialize)]
pub struct CreateCannedRequest {
    pub title: String,
    pub body: String,
}

pub async fn create_canned(
    State(state): State<AppState>,
    Extension(uid): Extension<Uuid>,
    Extension(role): Extension<String>,
    Json(body): Json<CreateCannedRequest>,
) -> Result<(StatusCode, Json<CannedResponse>), AppError> {
    require_staff(&role)?;
    if body.title.trim().is_empty() || body.body.trim().is_empty() {
        return Err(AppError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "title and body are required",
        ));
    }
    let id = sqlx::query_scalar::<_, Uuid>(
        "INSERT INTO canned_responses (title, body, created_by) VALUES ($1, $2, $3) RETURNING id",
    )
    .bind(body.title.trim())
    .bind(body.body.trim())
    .bind(uid)
    .fetch_one(&state.pool)
    .await?;
    Ok((
        StatusCode::CREATED,
        Json(
            sqlx::query_as::<_, CannedResponse>(
                "SELECT id, title, body, created_by, created_at FROM canned_responses WHERE id = $1",
            )
            .bind(id)
            .fetch_one(&state.pool)
            .await?,
        ),
    ))
}

// DELETE /kb/canned/{id} (admin only)
pub async fn delete_canned(
    State(state): State<AppState>,
    Extension(uid): Extension<Uuid>,
    Extension(role): Extension<String>,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, AppError> {
    if !super::auth::is_admin_role(&role) {
        return Err(AppError::new(StatusCode::FORBIDDEN, "admins only"));
    }
    let res = sqlx::query("DELETE FROM canned_responses WHERE id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::new(StatusCode::NOT_FOUND, "canned response not found"));
    }
    Ok(StatusCode::NO_CONTENT)
}

// ---------------------------------------------------------------------------
// POST /tickets/{id}/convert-to-article — capture-at-close habit
#[derive(Deserialize)]
pub struct ConvertRequest {
    pub title: Option<String>,
    pub body: Option<String>,
}

pub async fn convert_to_article(
    State(state): State<AppState>,
    Extension(uid): Extension<Uuid>,
    Extension(role): Extension<String>,
    UuidPath(ticket_id): UuidPath<Uuid>,
    Json(body): Json<ConvertRequest>,
) -> Result<(StatusCode, Json<KbArticle>), AppError> {
    require_staff(&role)?;
    // R4-BE-04 (#318): one tx + per-ticket advisory xact lock makes
    // check-then-insert atomic — a concurrent convert for the same ticket
    // blocks here, then sees the committed article and returns it instead of
    // inserting a duplicate (kb_articles.source_ticket_id has no UNIQUE).
    let mut tx = state.pool.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))")
        .bind(ticket_id)
        .execute(&mut *tx)
        .await?;
    let ticket: Option<(String, String, String, String)> = sqlx::query_as(
        "SELECT ticket_type, status, title, description FROM tickets WHERE id = $1",
    )
    .bind(ticket_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((tt, status, ttitle, tdesc)) = ticket else {
        return Err(AppError::new(StatusCode::NOT_FOUND, "ticket not found"));
    };
    if status != "RESOLVED" && status != "CLOSED" {
        return Err(AppError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "only resolved or closed tickets can become articles",
        ));
    }
    // Idempotent on source_ticket_id: re-converting returns the existing
    // article instead of inserting a duplicate row.
    let existing: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM kb_articles WHERE source_ticket_id = $1 ORDER BY updated_at DESC LIMIT 1",
    )
    .bind(ticket_id)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(existing_id) = existing {
        let custom_title = body.title.clone().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        let custom_body = body.body.clone().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        if custom_title.is_some() || custom_body.is_some() {
            let current: Option<(String, String)> = sqlx::query_as(
                "SELECT title, body FROM kb_articles WHERE id = $1",
            )
            .bind(existing_id)
            .fetch_optional(&mut *tx)
            .await?;
            if let Some((cur_title, cur_body)) = current {
                sqlx::query(
                    "UPDATE kb_articles SET title = $2, body = $3, \
                     updated_by = $4, updated_at = NOW() WHERE id = $1",
                )
                .bind(existing_id)
                .bind(custom_title.unwrap_or(cur_title))
                .bind(custom_body.unwrap_or(cur_body))
                .bind(uid)
                .execute(&mut *tx)
                .await?;
            }
        }
        // TBE-08: ticket-side row so the conversion shows in the timeline.
        sqlx::query(
            "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff) \
             VALUES ($1, 'TICKET_CONVERT', 'ticket', $2, $3)",
        )
        .bind(uid)
        .bind(ticket_id)
        .bind(serde_json::json!({"article_id": existing_id, "reconvert": true}))
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        return Ok((
            StatusCode::OK,
            Json(
                sqlx::query_as::<_, KbArticle>(&format!("{ARTICLE_SELECT} WHERE a.id = $1"))
                    .bind(existing_id)
                    .fetch_one(&state.pool)
                    .await?,
            ),
        ));
    }
    let tt = normalize_type(Some(&tt));
    let title = body.title.clone().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("{ttitle} (how it was fixed)"));
    let body_text = body.body.clone().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            format!(
                "Resolution for {ttitle}.\n\nTicket description:\n{tdesc}\n\n---\n\
                 Converted from ticket (capture-at-close)."
            )
        });
    let id = sqlx::query_scalar::<_, Uuid>(
        "INSERT INTO kb_articles (ticket_type, title, body, source_ticket_id, created_by, updated_by) \
         VALUES ($1, $2, $3, $4, $5, $5) RETURNING id",
    )
    .bind(&tt)
    .bind(&title)
    .bind(&body_text)
    .bind(ticket_id)
    .bind(uid)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff) \
         VALUES ($1, 'KB_ARTICLE_FROM_TICKET', 'kb_article', $2, $3)",
    )
    .bind(uid)
    .bind(id)
    .bind(serde_json::json!({"ticket_id": ticket_id, "title": title}))
    .execute(&mut *tx)
    .await?;
    // TBE-08: ticket-side row so the conversion shows in the timeline
    // (previously only the kb_article-side row existed — invisible there).
    sqlx::query(
        "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff) \
         VALUES ($1, 'TICKET_CONVERT', 'ticket', $2, $3)",
    )
    .bind(uid)
    .bind(ticket_id)
    .bind(serde_json::json!({"article_id": id, "title": title}))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(
            sqlx::query_as::<_, KbArticle>(&format!("{ARTICLE_SELECT} WHERE a.id = $1"))
                .bind(id)
                .fetch_one(&state.pool)
                .await?,
        ),
    ))
}

// ---------------------------------------------------------------------------
// GET /kb/suggest?query= — lightweight ILIKE match, top 3 (title match first)
pub async fn suggest(
    State(state): State<AppState>,
    Query(q): Query<ArticleListQuery>,
) -> Result<Json<Vec<KbArticle>>, AppError> {
    let term = q.search.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let Some(term) = term else {
        return Ok(Json(vec![]));
    };
    let tokens: Vec<String> = term.split_whitespace().map(suggest_token).collect();
    // tokenized AND match: every word must appear in title OR body (lite search)
    let cond: String = tokens
        .iter()
        .map(|t| format!("(a.title ILIKE '%{t}%' ESCAPE '\\' OR a.body ILIKE '%{t}%' ESCAPE '\\')"))
        .collect::<Vec<_>>()
        .join(" AND ");
    let rows = sqlx::query_as::<_, KbArticle>(&format!(
        "{ARTICLE_SELECT} WHERE {cond} \
         ORDER BY (a.title ILIKE '%{}%' ESCAPE '\\') DESC, a.updated_at DESC LIMIT 3",
        tokens[0]
    ))
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/articles", get(list_articles).post(create_article))
        .route("/articles/{id}", get(get_article).put(update_article).delete(delete_article))
        .route("/canned", get(list_canned).post(create_canned))
        .route("/canned/{id}", axum::routing::delete(delete_canned))
        .route("/suggest", get(suggest))
}

use axum::Router;

/// R4-BE-04 (#318) DB-backed test: two concurrent converts yield exactly one
/// article and the same id. TEST_DATABASE_URL-with-skip pattern.
#[cfg(test)]
mod tests {
    use super::*;
    use axum::extract::Extension as AxExtension;
    use sqlx::postgres::PgPoolOptions;

    /// GL-TKT-BE-05 (#345): search condition escapes wildcards, doubles
    /// quotes, and carries ESCAPE '\' on both predicates.
    #[test]
    fn search_filter_escapes_wildcards_and_quotes() {
        assert_eq!(
            search_filter("printer"),
            "(a.title ILIKE '%printer%' ESCAPE '\\' OR a.body ILIKE '%printer%' ESCAPE '\\')"
        );
        assert_eq!(
            search_filter("100%_x\\y"),
            "(a.title ILIKE '%100\\%\\_x\\\\y%' ESCAPE '\\' OR a.body ILIKE '%100\\%\\_x\\\\y%' ESCAPE '\\')"
        );
        assert_eq!(
            search_filter("o'clock %"),
            "(a.title ILIKE '%o''clock \\%%' ESCAPE '\\' OR a.body ILIKE '%o''clock \\%%' ESCAPE '\\')"
        );
        assert_eq!(suggest_token("a_b%"), "a\\_b\\%");
    }

    const DEFAULT_TEST_DB_URL: &str = "postgres://itms_test:testpw_r4@127.0.0.1:55434/itms_test";

    async fn test_pool() -> Option<sqlx::PgPool> {
        let url = std::env::var("TEST_DATABASE_URL").unwrap_or_else(|_| DEFAULT_TEST_DB_URL.to_string());
        match PgPoolOptions::new().max_connections(5).connect(&url).await {
            Ok(pool) => {
                sqlx::migrate!("./migrations").run(&pool).await.expect("test DB migrations must apply");
                Some(pool)
            }
            Err(e) => {
                eprintln!("r4 kb tests: skipping — no test DB at {url} ({e})");
                None
            }
        }
    }

    fn test_state(pool: sqlx::PgPool) -> AppState {
        AppState { pool, login_attempts: Default::default(), opencode_api_key: None }
    }

    async fn create_user(pool: &sqlx::PgPool, role: &str) -> Uuid {
        let email = format!("r4-be04-{}@example.com", Uuid::new_v4().simple());
        sqlx::query_scalar(
            "INSERT INTO users (name, email, role, department, password_hash, active) \
             VALUES ('R4 BE04', $1, $2, 'IT', 'test-hash', TRUE) RETURNING id",
        )
        .bind(&email).bind(role).fetch_one(pool).await.unwrap()
    }

    #[tokio::test]
    async fn r4_concurrent_convert_creates_one_article() {
        let Some(pool) = test_pool().await else { return };
        let staff = create_user(&pool, "AGENT").await;
        let requester = create_user(&pool, "EMPLOYEE").await;
        let number = format!("INC-R4K{:09}", rand::random::<u32>() % 1_000_000_000);
        let tid: Uuid = sqlx::query_scalar(
            "INSERT INTO tickets (ticket_number, title, description, requester_id, status) \
             VALUES ($1, 'r4 kb ticket', 'fixed it', $2, 'RESOLVED') RETURNING id",
        )
        .bind(&number).bind(requester).fetch_one(&pool).await.unwrap();

        let state1 = test_state(pool.clone());
        let state2 = test_state(pool.clone());
        let convert = move |st: AppState| async move {
            convert_to_article(
                State(st),
                AxExtension(staff),
                AxExtension("AGENT".to_string()),
                UuidPath(tid),
                Json(ConvertRequest { title: None, body: None }),
            ).await
        };
        let h1 = tokio::spawn(convert(state1));
        let h2 = tokio::spawn(convert(state2));
        let (r1, r2) = tokio::join!(h1, h2);
        let (c1, a1) = r1.unwrap().unwrap();
        let (c2, a2) = r2.unwrap().unwrap();
        assert_eq!(a1.id, a2.id, "both concurrent callers get the same article id");
        assert!(
            matches!(c1, StatusCode::CREATED | StatusCode::OK) && matches!(c2, StatusCode::CREATED | StatusCode::OK),
            "statuses {c1} {c2}"
        );
        assert!(c1 == StatusCode::CREATED || c2 == StatusCode::CREATED, "exactly one creates");
        let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM kb_articles WHERE source_ticket_id = $1")
            .bind(tid).fetch_one(&pool).await.unwrap();
        assert_eq!(1, n, "exactly one kb row per source_ticket_id");
    }

    /// GL-TKT-BE-04 (#347): a successful update writes exactly one audit row;
    /// updating a missing article is 404 and writes NO phantom audit row.
    #[tokio::test]
    async fn gl_tkt_be04_update_missing_article_404_no_phantom_audit() {
        let Some(pool) = test_pool().await else { return };
        let staff = create_user(&pool, "AGENT").await;
        let uniq = Uuid::new_v4().simple().to_string();

        let article_id: Uuid = sqlx::query_scalar(
            "INSERT INTO kb_articles (ticket_type, title, body, created_by, updated_by) \
             VALUES ('INCIDENT', $1, 'body v1', $2, $2) RETURNING id",
        )
        .bind(format!("gl be04 {uniq}")).bind(staff).fetch_one(&pool).await.unwrap();

        // Happy path: row updated, exactly one KB_ARTICLE_UPDATED audit row.
        let out = update_article(
            State(test_state(pool.clone())),
            AxExtension(staff),
            AxExtension("AGENT".to_string()),
            Path(article_id),
            Json(UpdateArticleRequest {
                ticket_type: None,
                title: Some(format!("gl be04 updated {uniq}")),
                body: Some("body v2".to_string()),
            }),
        ).await.unwrap();
        assert_eq!(format!("gl be04 updated {uniq}"), out.0.title);
        assert_eq!("body v2", out.0.body);
        let audits: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM audit_logs WHERE action = 'KB_ARTICLE_UPDATED' AND target_id = $1",
        )
        .bind(article_id).fetch_one(&pool).await.unwrap();
        assert_eq!(1, audits, "one audit row for the successful update");

        // Missing article: 404 and zero audit rows for that (non-existent) id.
        let missing = Uuid::new_v4();
        let err = update_article(
            State(test_state(pool.clone())),
            AxExtension(staff),
            AxExtension("AGENT".to_string()),
            Path(missing),
            Json(UpdateArticleRequest {
                ticket_type: None,
                title: Some("nope".to_string()),
                body: Some("body v2".to_string()),
            }),
        ).await.unwrap_err();
        assert_eq!(StatusCode::NOT_FOUND, err.status);
        let phantom: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM audit_logs WHERE action = 'KB_ARTICLE_UPDATED' AND target_id = $1",
        )
        .bind(missing).fetch_one(&pool).await.unwrap();
        assert_eq!(0, phantom, "no phantom audit row for a missing article");
    }

    /// R3-OPS-06 (#235): PUT with empty/whitespace ticket_type is 422 and
    /// keeps the stored type (never resets to INCIDENT); absent keeps it.
    #[test]
    fn resolve_update_ticket_type_rejects_empty_keeps_absent() {
        for empty in ["", "   "] {
            let err = resolve_update_ticket_type(Some(empty), "SERVICE_REQUEST").unwrap_err();
            assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
            assert_eq!(err.message, "ticket_type must not be empty");
        }
        assert_eq!(
            resolve_update_ticket_type(None, "SERVICE_REQUEST").unwrap(),
            "SERVICE_REQUEST"
        );
        assert_eq!(
            resolve_update_ticket_type(Some(" request "), "INCIDENT").unwrap(),
            "SERVICE_REQUEST"
        );
    }

    #[tokio::test]
    async fn empty_ticket_type_update_is_422_and_keeps_stored_type() {
        let Some(pool) = test_pool().await else { return };
        let staff = create_user(&pool, "AGENT").await;
        let uniq = Uuid::new_v4().simple().to_string();
        let article_id: Uuid = sqlx::query_scalar(
            "INSERT INTO kb_articles (ticket_type, title, body, created_by, updated_by) \
             VALUES ('SERVICE_REQUEST', $1, 'body', $2, $2) RETURNING id",
        )
        .bind(format!("r3p2 kb {uniq}")).bind(staff).fetch_one(&pool).await.unwrap();

        let err = update_article(
            State(test_state(pool.clone())),
            AxExtension(staff),
            AxExtension("AGENT".to_string()),
            Path(article_id),
            Json(UpdateArticleRequest {
                ticket_type: Some("".to_string()),
                title: None,
                body: None,
            }),
        ).await.unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        let stored: String =
            sqlx::query_scalar("SELECT ticket_type FROM kb_articles WHERE id = $1")
                .bind(article_id).fetch_one(&pool).await.unwrap();
        assert_eq!(stored, "SERVICE_REQUEST");
    }
}
