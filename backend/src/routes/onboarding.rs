// Onboarding / offboarding IT workflow (P0-1, issue #50).
// HR/admin raises a joiner/leaver event → prefilled checklist (assign assets
// from stock, revoke access, schedule return, data-wipe flag) → audit-logged,
// overdue-tracked. Event CRUD is ADMIN-only; task completion is open to any
// authenticated user (technicians execute the checklist).
// R3-OPS-05: task add/delete are ADMIN-only — technicians complete tasks
// but must not restructure the checklist (e.g. delete revoke-access).

use axum::{
    extract::{Extension, Path, Query, State},
    http::StatusCode,
    response::Json,
    routing::{delete, get, patch, post},
    Router,
};
use serde::Deserialize;
use serde_json::json;
use sqlx::{PgPool, Postgres, QueryBuilder};
use uuid::Uuid;

use crate::{
    audit::write,
    db::AppState,
    models::{
        CreateOnboardingRequest, CreateTaskInput, OnboardingEvent, OnboardingTask,
        UpdateOnboardingRequest, UpdateTaskRequest,
    },
};
use super::AppError;
use sqlx::Row;

pub fn router() -> Router<AppState> {
    // Reads open to any authenticated user; event CRUD + task add/delete
    // ADMIN-only (R3-OPS-05). Task status flips stay open — technicians
    // execute the checklist.
    Router::new()
        .route("/", get(list_events))
        .route("/{id}", get(get_event))
        .route("/tasks/{task_id}", patch(update_task))
        .merge(
            Router::new()
                .route("/", post(create_event))
                .route("/{id}", patch(update_event).delete(delete_event))
                .route("/{id}/tasks", post(add_task))
                .route("/tasks/{task_id}", delete(delete_task))
                .route_layer(axum::middleware::from_fn(
                    crate::routes::auth::require_admin,
                )),
        )
}

#[derive(Deserialize)]
pub struct EventQuery {
    #[serde(rename = "type")]
    pub event_type: Option<String>,
    pub status: Option<String>,
    pub search: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

const EVENT_SELECT: &str = "SELECT id, event_type, person_name, person_email, start_date, notes, \
    status, created_by, created_at, updated_at, \
    0::bigint AS total_tasks, 0::bigint AS done_tasks, 0::bigint AS overdue_tasks \
    FROM onboarding_events";

// ── list / get ──────────────────────────────────────────────────────────────

/// R3-OPS-02: shared WHERE builder for the data + count queries. Every
/// caller-controlled value is BOUND — `qb.sql()` never contains user text.
/// (The old "push_bind inlines dangerously" comment was wrong: push_bind
/// emits $N placeholders; raw format!-interpolation was the actual hole.)
/// Pure over &EventQuery so tests assert the SQL shape without a database.
fn push_event_filters<'a>(
    qb: &mut QueryBuilder<'a, Postgres>,
    q: &'a EventQuery,
) -> Result<(), AppError> {
    qb.push(" WHERE 1 = 1");
    if let Some(ty) = q.event_type.as_deref() {
        if !matches!(ty, "ONBOARDING" | "OFFBOARDING") {
            return Err(AppError::new(
                axum::http::StatusCode::UNPROCESSABLE_ENTITY,
                "event_type must be ONBOARDING or OFFBOARDING",
            ));
        }
        qb.push(" AND e.event_type = ").push_bind(ty);
    }
    if let Some(st) = q.status.as_deref() {
        if !matches!(st, "OPEN" | "CLOSED") {
            return Err(AppError::new(
                axum::http::StatusCode::UNPROCESSABLE_ENTITY,
                "status must be OPEN or CLOSED",
            ));
        }
        qb.push(" AND e.status = ").push_bind(st);
    }
    if let Some(s) = q.search.as_deref() {
        // TBE-11 escape + bind (same helper as tickets.rs): LIKE wildcards
        // neutralized, quotes never reach SQL text.
        let pat = format!("%{}%", super::tickets::escape_like(s));
        qb.push(" AND (e.person_name ILIKE ")
            .push_bind(pat.clone())
            .push(" ESCAPE '\\'");
        qb.push(" OR e.person_email ILIKE ")
            .push_bind(pat)
            .push(" ESCAPE '\\'");
        qb.push(")");
    }
    Ok(())
}

async fn list_events(
    State(state): State<AppState>,
    Query(q): Query<EventQuery>,
) -> Result<impl axum::response::IntoResponse, AppError> {
    let pool = &state.pool;

    // R3-OPS-02: every filter is BOUND via QueryBuilder — no caller text is
    // interpolated into SQL (`?search=` was injectable).
    let mut qb: QueryBuilder<Postgres> = QueryBuilder::new(
        "SELECT e.id, e.event_type, e.person_name, e.person_email, e.start_date, e.notes, \
                e.status, e.created_by, e.created_at, e.updated_at, \
                COUNT(t.id)::bigint AS total_tasks, \
                COUNT(t.id) FILTER (WHERE t.status = 'DONE')::bigint AS done_tasks, \
                COUNT(t.id) FILTER (WHERE t.status = 'PENDING' AND t.due_date IS NOT NULL \
                    AND t.due_date < CURRENT_DATE)::bigint AS overdue_tasks \
         FROM onboarding_events e \
         LEFT JOIN onboarding_tasks t ON t.event_id = e.id",
    );
    let mut cqb: QueryBuilder<Postgres> =
        QueryBuilder::new("SELECT COUNT(*) FROM onboarding_events e");
    push_event_filters(&mut qb, &q)?;
    push_event_filters(&mut cqb, &q)?;

    // Count query shares the WHERE (no join needed for the event rows).
    let total: i64 = cqb.build_query_scalar().fetch_one(pool).await?;

    qb.push(" GROUP BY e.id ORDER BY e.created_at DESC");
    let (limit, offset) = crate::pagination::page_params(q.limit, q.offset);
    crate::pagination::push_pagination(&mut qb, Some(limit.unwrap_or(100)), offset);

    let rows = qb.build().fetch_all(pool).await?;
    let events = rows
        .iter()
        .map(|r| {
            let mut e: OnboardingEvent = sqlx::FromRow::from_row(r).unwrap();
            e.total_tasks = r.try_get("total_tasks").unwrap_or(0);
            e.done_tasks = r.try_get("done_tasks").unwrap_or(0);
            e.overdue_tasks = r.try_get("overdue_tasks").unwrap_or(0);
            e
        })
        .collect::<Vec<_>>();
    Ok((crate::pagination::total_header(total), Json(events)))
}

async fn get_event(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<Json<serde_json::Value>, AppError> {
    let pool = &state.pool;
    let event = sqlx::query_as::<_, OnboardingEvent>(
        "SELECT id, event_type, person_name, person_email, start_date, notes, status, \
                created_by, created_at, updated_at, \
                0::bigint AS total_tasks, 0::bigint AS done_tasks, 0::bigint AS overdue_tasks \
         FROM onboarding_events WHERE id = $1",
    )
    .bind(id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::not_found("onboarding event not found"))?;

    let tasks = sqlx::query_as::<_, OnboardingTask>(
        "SELECT t.id, t.event_id, t.title, t.category, t.due_date, t.status, t.asset_id, \
                t.note, t.completed_by, t.completed_at, t.created_at, a.asset_tag \
         FROM onboarding_tasks t \
         LEFT JOIN assets a ON a.id = t.asset_id \
         WHERE t.event_id = $1 ORDER BY t.created_at ASC",
    )
    .bind(id)
    .fetch_all(pool)
    .await?;

    Ok(Json(json!({ "event": event, "tasks": tasks })))
}

// ── create ──────────────────────────────────────────────────────────────────

fn default_checklist(event_type: &str, due: Option<chrono::NaiveDate>) -> Vec<CreateTaskInput> {
    let items: &[(&str, &str)] = if event_type == "ONBOARDING" {
        &[
            ("Assign laptop/desktop from stock", "ASSET"),
            ("Create / verify email account", "ACCESS"),
            ("Grant shared drive & app access", "ACCESS"),
            ("Issue ID card & desk setup", "OTHER"),
        ]
    } else {
        &[
            ("Collect company assets", "RETURN"),
            ("Revoke email & app access", "ACCESS"),
            ("Data wipe on returned devices", "DATA_WIPE"),
            ("Exit clearance sign-off", "OTHER"),
        ]
    };
    items
        .iter()
        .map(|(title, cat)| CreateTaskInput {
            title: title.to_string(),
            category: cat.to_string(),
            due_date: due,
            asset_id: None,
            note: None,
        })
        .collect()
}

async fn create_event(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Json(body): Json<CreateOnboardingRequest>,
) -> Result<(StatusCode, Json<OnboardingEvent>), AppError> {
    let pool = &state.pool;
    if !matches!(body.event_type.as_str(), "ONBOARDING" | "OFFBOARDING") {
        return Err(AppError::new(axum::http::StatusCode::BAD_REQUEST, "event_type must be ONBOARDING or OFFBOARDING"));
    }
    let name = body.person_name.trim();
    let email = body.person_email.trim();
    if name.is_empty() || email.is_empty() {
        return Err(AppError::new(axum::http::StatusCode::BAD_REQUEST, "person_name and person_email are required"));
    }

    // Task list: caller-provided (non-empty) else the standard checklist.
    let tasks = match body.tasks {
        Some(t) if !t.is_empty() => t,
        _ => default_checklist(&body.event_type, body.start_date),
    };

    // Validate every task BEFORE any write — previously a bad 3rd task left
    // an event + 2 tasks behind with no rollback.
    for t in &tasks {
        if t.title.trim().is_empty() {
            return Err(AppError::new(axum::http::StatusCode::BAD_REQUEST, "task titles cannot be empty"));
        }
        if !matches!(
            t.category.trim().to_uppercase().as_str(),
            "ASSET" | "LICENSE" | "ACCESS" | "RETURN" | "DATA_WIPE" | "OTHER"
        ) {
            return Err(AppError::new(axum::http::StatusCode::BAD_REQUEST, "invalid task category"));
        }
    }

    // Atomic: event + all tasks + audit, or nothing.
    let mut tx = pool.begin().await?;
    let event = sqlx::query_as::<_, OnboardingEvent>(
        "INSERT INTO onboarding_events (event_type, person_name, person_email, start_date, notes, created_by) \
         VALUES ($1, $2, $3, $4, $5, $6) \
         RETURNING id, event_type, person_name, person_email, start_date, notes, status, created_by, \
                   created_at, updated_at, 0::bigint AS total_tasks, 0::bigint AS done_tasks, 0::bigint AS overdue_tasks",
    )
    .bind(body.event_type.clone())
    .bind(name)
    .bind(email)
    .bind(body.start_date)
    .bind(body.notes)
    .bind(actor_id)
    .fetch_one(&mut *tx)
    .await?;

    for t in &tasks {
        let title = t.title.trim();
        let cat = t.category.trim().to_uppercase();
        sqlx::query(
            "INSERT INTO onboarding_tasks (event_id, title, category, due_date, asset_id, note) \
             VALUES ($1, $2, $3, $4, $5, $6)",
        )
        .bind(event.id)
        .bind(title)
        .bind(cat)
        .bind(t.due_date)
        .bind(t.asset_id)
        .bind(t.note.clone())
        .execute(&mut *tx)
        .await?;
    }

    write(
        &mut *tx,
        Some(actor_id),
        "ONBOARDING_CREATE",
        "onboarding_event",
        event.id,
        json!({"event_type": body.event_type, "person": format!("{name} <{email}>"), "tasks": tasks.len()}),
    )
    .await?;
    tx.commit().await?;

    let mut ev = event;
    ev.total_tasks = tasks.len() as i64;
    Ok((StatusCode::CREATED, Json(ev)))
}

// ── update / delete event (ADMIN) ───────────────────────────────────────────

async fn update_event(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Path(id): Path<Uuid>,
    Json(body): Json<UpdateOnboardingRequest>,
) -> Result<Json<OnboardingEvent>, AppError> {
    let pool = &state.pool;
    let current = sqlx::query_as::<_, (String, String)>(
        "SELECT event_type, person_name FROM onboarding_events WHERE id = $1",
    )
    .bind(id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::not_found("onboarding event not found"))?;

    if let Some(st) = body.status.as_deref() {
        if !matches!(st, "OPEN" | "CLOSED") {
            return Err(AppError::new(axum::http::StatusCode::BAD_REQUEST, "status must be OPEN or CLOSED"));
        }
    }

    // Explicit null clears (double_option pattern from P0-4).
    let event = sqlx::query_as::<_, OnboardingEvent>(
        "UPDATE onboarding_events SET \
            person_name = COALESCE($2, person_name), \
            person_email = COALESCE($3, person_email), \
            start_date = CASE WHEN $4 THEN $5 ELSE COALESCE($5, start_date) END, \
            notes = CASE WHEN $6 THEN $7 ELSE COALESCE($7, notes) END, \
            status = COALESCE($8, status), \
            updated_at = NOW() \
         WHERE id = $1 \
         RETURNING id, event_type, person_name, person_email, start_date, notes, status, \
                   created_by, created_at, updated_at, \
                   0::bigint AS total_tasks, 0::bigint AS done_tasks, 0::bigint AS overdue_tasks",
    )
    .bind(id)
    .bind(body.person_name)
    .bind(body.person_email)
    .bind(body.start_date.is_some())
    .bind(body.start_date.flatten())
    .bind(body.notes.is_some())
    .bind(body.notes.flatten())
    .bind(body.status)
    .fetch_one(pool)
    .await?;

    write(
        pool,
        Some(actor_id),
        "ONBOARDING_UPDATE",
        "onboarding_event",
        id,
        json!({"event_type": current.0, "person": current.1}),
    )
    .await?;
    Ok(Json(event))
}

async fn delete_event(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, AppError> {
    let pool = &state.pool;
    let current = sqlx::query_as::<_, (String, String)>(
        "SELECT event_type, person_name FROM onboarding_events WHERE id = $1",
    )
    .bind(id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::not_found("onboarding event not found"))?;

    sqlx::query("DELETE FROM onboarding_events WHERE id = $1")
        .bind(id)
        .execute(pool)
        .await?;

    write(
        pool,
        Some(actor_id),
        "ONBOARDING_DELETE",
        "onboarding_event",
        id,
        json!({"event_type": current.0, "person": current.1}),
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

// ── tasks ───────────────────────────────────────────────────────────────────

async fn add_task(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Path(event_id): Path<Uuid>,
    Json(body): Json<CreateTaskInput>,
) -> Result<(StatusCode, Json<OnboardingTask>), AppError> {
    let pool = &state.pool;
    let title = body.title.trim();
    if title.is_empty() {
        return Err(AppError::new(axum::http::StatusCode::BAD_REQUEST, "title is required"));
    }
    let cat = body.category.trim().to_uppercase();
    if !matches!(cat.as_str(), "ASSET" | "LICENSE" | "ACCESS" | "RETURN" | "DATA_WIPE" | "OTHER") {
        return Err(AppError::new(axum::http::StatusCode::BAD_REQUEST, "invalid category"));
    }

    // R3-OPS-12 (#241): unchecked FKs (path event_id, body asset_id)
    // surfaced as 500 FK violations. Event is a path resource → 404;
    // a body FK miss → 422 (assets.rs vendor/location parity).
    let event_exists: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM onboarding_events WHERE id = $1)")
            .bind(event_id)
            .fetch_one(pool)
            .await?;
    if !event_exists {
        return Err(AppError::not_found("onboarding event not found"));
    }
    if let Some(asset_id) = body.asset_id {
        let asset_exists: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM assets WHERE id = $1)")
                .bind(asset_id)
                .fetch_one(pool)
                .await?;
        if !asset_exists {
            return Err(AppError::new(
                axum::http::StatusCode::UNPROCESSABLE_ENTITY,
                "invalid asset_id",
            ));
        }
    }

    let task = sqlx::query_as::<_, OnboardingTask>(
        "INSERT INTO onboarding_tasks (event_id, title, category, due_date, asset_id, note) \
         VALUES ($1, $2, $3, $4, $5, $6) \
         RETURNING id, event_id, title, category, due_date, status, asset_id, note, \
                   completed_by, completed_at, created_at, NULL::text AS asset_tag",
    )
    .bind(event_id)
    .bind(title)
    .bind(cat)
    .bind(body.due_date)
    .bind(body.asset_id)
    .bind(body.note)
    .fetch_one(pool)
    .await?;

    write(
        pool,
        Some(actor_id),
        "ONBOARDING_TASK_ADD",
        "onboarding_task",
        task.id,
        json!({"title": task.title}),
    )
    .await?;
    Ok((StatusCode::CREATED, Json(task)))
}

async fn update_task(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Path(task_id): Path<Uuid>,
    Json(body): Json<UpdateTaskRequest>,
) -> Result<Json<serde_json::Value>, AppError> {
    let pool = &state.pool;
    let current = sqlx::query_as::<_, OnboardingTask>(
        "SELECT id, event_id, title, category, due_date, status, asset_id, note, \
                completed_by, completed_at, created_at, NULL::text AS asset_tag \
         FROM onboarding_tasks WHERE id = $1",
    )
    .bind(task_id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::not_found("onboarding task not found"))?;

    let new_status = body.status.as_deref().map(|s| s.trim().to_uppercase());
    if let Some(st) = &new_status {
        if !matches!(st.as_str(), "PENDING" | "DONE") {
            return Err(AppError::new(axum::http::StatusCode::BAD_REQUEST, "status must be PENDING or DONE"));
        }
    }

    // R3-OPS-08 (#237): apply the add_task validations on update — a bogus
    // category hit the DB CHECK as a 500, an empty title was stored
    // verbatim. Both 422 (assets.rs update parity); asset_id FK likewise.
    if let Some(title) = body.title.as_deref() {
        if title.trim().is_empty() {
            return Err(AppError::new(
                axum::http::StatusCode::UNPROCESSABLE_ENTITY,
                "title must not be empty",
            ));
        }
    }
    if let Some(cat) = body.category.as_deref() {
        let cat = cat.trim().to_uppercase();
        if !matches!(cat.as_str(), "ASSET" | "LICENSE" | "ACCESS" | "RETURN" | "DATA_WIPE" | "OTHER") {
            return Err(AppError::new(
                axum::http::StatusCode::UNPROCESSABLE_ENTITY,
                "invalid category",
            ));
        }
    }
    if let Some(Some(asset_id)) = body.asset_id {
        let asset_exists: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM assets WHERE id = $1)")
                .bind(asset_id)
                .fetch_one(pool)
                .await?;
        if !asset_exists {
            return Err(AppError::new(
                axum::http::StatusCode::UNPROCESSABLE_ENTITY,
                "invalid asset_id",
            ));
        }
    }

    // R3-OPS-22 (#251): task update + asset auto-move/history/audit in ONE
    // transaction — if the asset write fails, the task flip rolls back so a
    // retry re-attempts the whole move instead of skipping a DONE task.
    let mut tx = pool.begin().await?;
    let task = sqlx::query_as::<_, OnboardingTask>(
        "UPDATE onboarding_tasks SET \
            title = COALESCE($3, title), \
            category = COALESCE($4, category), \
            due_date = CASE WHEN $5 THEN $6 ELSE COALESCE($6, due_date) END, \
            asset_id = CASE WHEN $7 THEN $8 ELSE COALESCE($8, asset_id) END, \
            note = CASE WHEN $9 THEN $10 ELSE COALESCE($10, note) END, \
            status = COALESCE($11, status), \
            completed_by = CASE WHEN $11 = 'DONE' THEN $2 ELSE NULL END, \
            completed_at = CASE WHEN $11 = 'DONE' THEN NOW() ELSE NULL END \
         WHERE id = $1 \
         RETURNING id, event_id, title, category, due_date, status, asset_id, note, \
                   completed_by, completed_at, created_at, \
                   (SELECT asset_tag FROM assets WHERE id = asset_id) AS asset_tag",
    )
    .bind(task_id)
    .bind(actor_id)
    .bind(body.title.as_deref().map(str::trim))
    .bind(body.category.as_deref().map(|c| c.trim().to_uppercase()))
    .bind(body.due_date.is_some())
    .bind(body.due_date.flatten())
    .bind(body.asset_id.is_some())
    .bind(body.asset_id.flatten())
    .bind(body.note.is_some())
    .bind(body.note.flatten())
    .bind(new_status)
    .fetch_one(&mut *tx)
    .await?;

    // Auto asset transitions when an ASSET/RETURN task flips to DONE:
    // ONBOARDING → link the person (if an active ITMS user matches the email)
    // and move the asset to ASSIGNED; OFFBOARDING → unassign + IN_STOCK.
    // This is the ghost-asset killer: separation always recovers hardware.
    if task.status == "DONE" && current.status != "DONE" {
        if let Some(asset_id) = task.asset_id {
            let ev: Option<(String, String)> = sqlx::query_as(
                "SELECT e.event_type, e.person_email FROM onboarding_events e \
                 JOIN onboarding_tasks t ON t.event_id = e.id WHERE t.id = $1",
            )
            .bind(task_id)
            .fetch_optional(&mut *tx)
            .await?;
            if let Some((event_type, person_email)) = ev {
                if event_type == "ONBOARDING" {
                    let target: Option<(Uuid, String)> = sqlx::query_as(
                        "SELECT id, name FROM users WHERE email = $1 AND active = TRUE",
                    )
                    .bind(&person_email)
                    .fetch_optional(&mut *tx)
                    .await?;
                    if let Some((uid, uname)) = target {
                        let from_status: String =
                            sqlx::query_scalar("SELECT status FROM assets WHERE id = $1")
                                .bind(asset_id)
                                .fetch_one(&mut *tx)
                                .await?;
                        sqlx::query(
                            "UPDATE assets SET status = 'ASSIGNED', assigned_to_user_id = $2, updated_at = NOW() \
                             WHERE id = $1",
                        )
                        .bind(asset_id)
                        .bind(uid)
                        .execute(&mut *tx)
                        .await?;
                        sqlx::query(
                            "INSERT INTO asset_lifecycle_events (asset_id, from_status, to_status, actor_id, note) \
                             VALUES ($1, $2, 'ASSIGNED', $3, $4)",
                        )
                        .bind(asset_id)
                        .bind(from_status)
                        .bind(actor_id)
                        .bind(format!("auto-assigned via onboarding checklist → {uname}"))
                        .execute(&mut *tx)
                        .await?;
                    }
                } else {
                    let from_status: String =
                        sqlx::query_scalar("SELECT status FROM assets WHERE id = $1")
                            .bind(asset_id)
                            .fetch_one(&mut *tx)
                            .await?;
                    sqlx::query(
                        "UPDATE assets SET status = 'IN_STOCK', assigned_to_user_id = NULL, updated_at = NOW() \
                         WHERE id = $1",
                    )
                    .bind(asset_id)
                    .execute(&mut *tx)
                    .await?;
                    sqlx::query(
                        "INSERT INTO asset_lifecycle_events (asset_id, from_status, to_status, actor_id, note) \
                         VALUES ($1, $2, 'IN_STOCK', $3, $4)",
                    )
                    .bind(asset_id)
                    .bind(from_status)
                    .bind(actor_id)
                    .bind("returned via offboarding checklist")
                    .execute(&mut *tx)
                    .await?;
                }
            }
        }
    }

    write(
        &mut *tx,
        Some(actor_id),
        "ONBOARDING_TASK_UPDATE",
        "onboarding_task",
        task_id,
        json!({"title": task.title, "status": task.status}),
    )
    .await?;
    tx.commit().await?;

    Ok(Json(json!({ "task": task })))
}

async fn delete_task(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Path(task_id): Path<Uuid>,
) -> Result<StatusCode, AppError> {
    let pool = &state.pool;
    let title: Option<String> =
        sqlx::query_scalar("SELECT title FROM onboarding_tasks WHERE id = $1")
            .bind(task_id)
            .fetch_optional(pool)
            .await?;
    let Some(title) = title else {
        return Err(AppError::not_found("onboarding task not found"));
    };
    sqlx::query("DELETE FROM onboarding_tasks WHERE id = $1")
        .bind(task_id)
        .execute(pool)
        .await?;
    write(
        pool,
        Some(actor_id),
        "ONBOARDING_TASK_DELETE",
        "onboarding_task",
        task_id,
        json!({"title": title}),
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

// ── dashboard metric: overdue onboarding tasks ──────────────────────────────

pub async fn overdue_task_count(pool: &PgPool) -> Result<i64, sqlx::Error> {
    let n: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM onboarding_tasks t \
         JOIN onboarding_events e ON e.id = t.event_id \
         WHERE e.status = 'OPEN' AND t.status = 'PENDING' \
           AND t.due_date IS NOT NULL AND t.due_date < CURRENT_DATE",
    )
    .fetch_one(pool)
    .await?;
    Ok(n)
}

#[cfg(test)]
mod r3_p1_regression_tests {
    use super::*;
    use axum::response::IntoResponse;

    const DEFAULT_TEST_DB_URL: &str = "postgres://itms:itms@localhost:5432/itms_test";

    fn query_with(search: Option<&str>) -> EventQuery {
        EventQuery {
            event_type: None,
            status: None,
            search: search.map(str::to_string),
            limit: None,
            offset: None,
        }
    }

    // ── R3-OPS-02: no caller text in SQL ─────────────────────────────────

    #[test]
    fn search_injection_never_reaches_sql_text() {
        for payload in ["' OR '1'='1", "'; DROP TABLE users; --", "%_\\"] {
            let q = query_with(Some(payload));
            let mut qb: QueryBuilder<Postgres> =
                QueryBuilder::new("SELECT COUNT(*) FROM onboarding_events e");
            push_event_filters(&mut qb, &q).unwrap();
            let sql = qb.sql().to_string();
            assert!(!sql.contains(payload), "payload leaked into SQL: {sql}");
        }
    }

    // ── DB-backed (TEST_DATABASE_URL, skipped when absent) ───────────────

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
                eprintln!("r3_p1 (onboarding): skipping — no test DB at {url} ({e})");
                None
            }
        }
    }

    fn test_state(pool: sqlx::PgPool) -> AppState {
        AppState {
            pool,
            login_attempts: Default::default(),
            opencode_api_key: None,
        }
    }

    async fn create_user(pool: &sqlx::PgPool, tag: &str, role: &str) -> Uuid {
        let email = format!("r3-p1-{tag}-{}@example.com", Uuid::new_v4().simple());
        sqlx::query_scalar(
            "INSERT INTO users (name, email, role, department, password_hash, active) \
             VALUES ('R3 P1 Tester', $1, $2, 'IT', 'test-hash', TRUE) RETURNING id",
        )
        .bind(&email)
        .bind(role)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    async fn bearer(pool: &sqlx::PgPool, user: Uuid) -> String {
        let token = format!(
            "r3p1-{}-{}",
            Uuid::new_v4().simple(),
            Uuid::new_v4().simple()
        );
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

    async fn create_event(pool: &sqlx::PgPool, by: Uuid, name: &str) -> Uuid {
        sqlx::query_scalar(
            "INSERT INTO onboarding_events (event_type, person_name, person_email, created_by) \
             VALUES ('ONBOARDING', $1, 'r3p1@example.com', $2) RETURNING id",
        )
        .bind(name)
        .bind(by)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    async fn create_task(pool: &sqlx::PgPool, event: Uuid, title: &str) -> Uuid {
        sqlx::query_scalar(
            "INSERT INTO onboarding_tasks (event_id, title, category) \
             VALUES ($1, $2, 'ACCESS') RETURNING id",
        )
        .bind(event)
        .bind(title)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn injection_search_returns_no_rows_but_legit_search_works() {
        let Some(pool) = test_pool().await else {
            return;
        };
        let state = test_state(pool.clone());
        let admin = create_user(&pool, "ob-seed", "ADMIN").await;
        let uniq = Uuid::new_v4().simple().to_string();
        create_event(&pool, admin, &format!("r3p1 alice Anderson {uniq}")).await;
        create_event(&pool, admin, "r3p1 bob Baker").await;

        let q = query_with(Some("' OR '1'='1"));
        let res = list_events(State(state.clone()), Query(q))
            .await
            .unwrap()
            .into_response();
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(res.headers()["x-total-count"].to_str().unwrap(), "0");

        let q = query_with(Some(&uniq));
        let res = list_events(State(state), Query(q))
            .await
            .unwrap()
            .into_response();
        assert_eq!(res.headers()["x-total-count"].to_str().unwrap(), "1");
    }

    // ── R3-OPS-05: task add/delete admin-only, completion open ────────────
    // Router-level gate: exercised end-to-end (serve + reqwest) through the
    // real middleware stack.

    async fn serve(pool: sqlx::PgPool) -> (String, tokio::task::JoinHandle<()>) {
        let state = test_state(pool);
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

    #[tokio::test]
    async fn task_add_delete_require_admin_but_completion_stays_open() {
        let Some(pool) = test_pool().await else {
            return;
        };
        let admin = create_user(&pool, "ob-admin", "ADMIN").await;
        let emp = create_user(&pool, "ob-emp", "EMPLOYEE").await;
        let admin_tok = bearer(&pool, admin).await;
        let emp_tok = bearer(&pool, emp).await;
        let event = create_event(&pool, admin, "r3p1 carol").await;
        let task = create_task(&pool, event, "r3p1 revoke access").await;
        let (base, server) = serve(pool.clone()).await;
        let client = reqwest::Client::new();

        // EMPLOYEE cannot add tasks.
        let res = client
            .post(format!("{base}/onboarding/{event}/tasks"))
            .bearer_auth(&emp_tok)
            .json(&serde_json::json!({"title": "sneaky", "category": "ACCESS"}))
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::FORBIDDEN);

        // EMPLOYEE cannot delete tasks.
        let res = client
            .delete(format!("{base}/onboarding/tasks/{task}"))
            .bearer_auth(&emp_tok)
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::FORBIDDEN);

        // EMPLOYEE can still complete tasks (status flip stays open).
        let res = client
            .patch(format!("{base}/onboarding/tasks/{task}"))
            .bearer_auth(&emp_tok)
            .json(&serde_json::json!({"status": "DONE"}))
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::OK);

        // ADMIN can delete.
        let task2 = create_task(&pool, event, "r3p1 temp").await;
        let res = client
            .delete(format!("{base}/onboarding/tasks/{task2}"))
            .bearer_auth(&admin_tok)
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::NO_CONTENT);

        server.abort();
    }

    // ── R3-OPS-08 (#237) + R3-OPS-12 (#241): update_task validations, ──────
    // add_task FK existence. Bogus category/empty title were 500/verbatim;
    // random event/asset ids were 500 FK violations.

    fn task_input(title: &str, asset_id: Option<Uuid>) -> CreateTaskInput {
        CreateTaskInput {
            title: title.to_string(),
            category: "ACCESS".to_string(),
            due_date: None,
            asset_id,
            note: None,
        }
    }

    fn task_update(title: Option<&str>, category: Option<&str>, asset_id: Option<Option<Uuid>>) -> UpdateTaskRequest {
        UpdateTaskRequest {
            title: title.map(str::to_string),
            category: category.map(str::to_string),
            due_date: None,
            asset_id,
            note: None,
            status: None,
        }
    }

    #[tokio::test]
    async fn update_task_validation_and_add_task_fk_checks() {
        let Some(pool) = test_pool().await else { return };
        let state = test_state(pool.clone());
        let admin = create_user(&pool, "ob-p2-admin", "ADMIN").await;
        let marker = Uuid::new_v4().simple().to_string();
        let event = create_event(&pool, admin, &format!("r3p2 event {marker}")).await;
        let task = create_task(&pool, event, &format!("r3p2 task {marker}")).await;
        let random = Uuid::new_v4();

        // #237: bogus category → 422, stored category untouched.
        let err = update_task(
            State(state.clone()), Extension(admin), Path(task),
            Json(task_update(None, Some("bogus"), None)),
        ).await.unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "invalid category");
        let stored: String = sqlx::query_scalar("SELECT category FROM onboarding_tasks WHERE id = $1")
            .bind(task).fetch_one(&pool).await.unwrap();
        assert_eq!(stored, "ACCESS");

        // #237: empty title → 422.
        let err = update_task(
            State(state.clone()), Extension(admin), Path(task),
            Json(task_update(Some("   "), None, None)),
        ).await.unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "title must not be empty");

        // Same-site FK: random asset_id on update → 422, not 500.
        let err = update_task(
            State(state.clone()), Extension(admin), Path(task),
            Json(task_update(None, None, Some(Some(random)))),
        ).await.unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "invalid asset_id");

        // #241: random path event_id → 404.
        let err = add_task(
            State(state.clone()), Extension(admin), Path(random),
            Json(task_input("r3p2 orphan task", None)),
        ).await.unwrap_err();
        assert_eq!(err.status, StatusCode::NOT_FOUND);

        // #241: real event + random asset_id → 422.
        let err = add_task(
            State(state.clone()), Extension(admin), Path(event),
            Json(task_input("r3p2 orphan asset task", Some(random))),
        ).await.unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "invalid asset_id");

        // Valid add still works.
        let (code, Json(created)) = add_task(
            State(state.clone()), Extension(admin), Path(event),
            Json(task_input(&format!("r3p2 valid {marker}"), None)),
        ).await.unwrap();
        assert_eq!(code, StatusCode::CREATED);
        assert_eq!(created.event_id, event);
    }
}

/// R3-OPS-25 (#292): invalid `?type=`/`?status=` filters are 422, not 400.
/// DB-free: the filter builder is pure.
#[cfg(test)]
mod r3_ops25_tests {
    use super::*;
    use sqlx::QueryBuilder;

    #[test]
    fn invalid_event_filters_are_422() {
        for q in [
            EventQuery {
                event_type: Some("BOGUS".to_string()),
                status: None,
                search: None,
                limit: None,
                offset: None,
            },
            EventQuery {
                event_type: None,
                status: Some("BOGUS".to_string()),
                search: None,
                limit: None,
                offset: None,
            },
        ] {
            let mut qb: QueryBuilder<Postgres> =
                QueryBuilder::new("SELECT 1 FROM onboarding_events e");
            let err = push_event_filters(&mut qb, &q).unwrap_err();
            assert_eq!(
                err.status,
                axum::http::StatusCode::UNPROCESSABLE_ENTITY
            );
        }
    }
}

// ── R3-OPS-22 (#251): update_task asset auto-move is transactional ────────
#[cfg(test)]
mod r3_ops22_tx_tests {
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
                eprintln!("r3_ops22: skipping — no test DB ({e})");
                None
            }
        }
    }

    fn done_update() -> UpdateTaskRequest {
        UpdateTaskRequest {
            title: None,
            category: None,
            due_date: None,
            asset_id: None,
            note: None,
            status: Some("DONE".to_string()),
        }
    }

    #[tokio::test]
    async fn failed_asset_move_rolls_back_task_flip() {
        let Some(pool) = test_pool().await else {
            return;
        };
        let marker = Uuid::new_v4().simple().to_string();
        let state = AppState {
            pool: pool.clone(),
            login_attempts: Default::default(),
            opencode_api_key: None,
        };
        let mk_user = |label: &str, pool: sqlx::PgPool, marker: String| {
            let label = label.to_string();
            async move {
                sqlx::query_scalar::<_, Uuid>(
                    "INSERT INTO users (name, email, role, department, password_hash, active) \
                     VALUES ($1, $2, 'EMPLOYEE', 'IT', 'test-hash', TRUE) RETURNING id",
                )
                .bind(format!("ops22-{label}-{marker}"))
                .bind(format!("ops22-{label}-{marker}@example.com"))
                .fetch_one(&pool)
                .await
                .unwrap()
            }
        };
        let actor = mk_user("actor", pool.clone(), marker.clone()).await;
        let person = mk_user("person", pool.clone(), marker.clone()).await;
        let person_email: String = sqlx::query_scalar("SELECT email FROM users WHERE id = $1")
            .bind(person)
            .fetch_one(&pool)
            .await
            .unwrap();
        let asset: Uuid = sqlx::query_scalar(
            "INSERT INTO assets (asset_tag, name, category, serial_number, status) \
             VALUES ($1, 'ops22 laptop', 'LAPTOP', $2, 'IN_STOCK') RETURNING id",
        )
        .bind(format!("OPS22-{marker}"))
        .bind(format!("SER-OPS22-{marker}"))
        .fetch_one(&pool)
        .await
        .unwrap();
        let event: Uuid = sqlx::query_scalar(
            "INSERT INTO onboarding_events (event_type, person_name, person_email, created_by) \
             VALUES ('ONBOARDING', 'Ops22 Person', $1, $2) RETURNING id",
        )
        .bind(&person_email)
        .bind(actor)
        .fetch_one(&pool)
        .await
        .unwrap();
        let task: Uuid = sqlx::query_scalar(
            "INSERT INTO onboarding_tasks (event_id, title, category, asset_id) \
             VALUES ($1, 'issue laptop', 'ASSET', $2) RETURNING id",
        )
        .bind(event)
        .bind(asset)
        .fetch_one(&pool)
        .await
        .unwrap();

        // Force the lifecycle-history INSERT (the step after the asset
        // UPDATE) to fail for this asset only.
        sqlx::query("DROP TRIGGER IF EXISTS ops22_fail_trg ON asset_lifecycle_events")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "CREATE OR REPLACE FUNCTION ops22_fail() RETURNS trigger AS $$ \
             BEGIN RAISE EXCEPTION 'ops22 forced failure'; END; $$ LANGUAGE plpgsql",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(&format!(
            "CREATE TRIGGER ops22_fail_trg BEFORE INSERT ON asset_lifecycle_events \
             FOR EACH ROW WHEN (NEW.asset_id = '{asset}') EXECUTE FUNCTION ops22_fail()"
        ))
        .execute(&pool)
        .await
        .unwrap();

        let res = update_task(
            State(state.clone()),
            Extension(actor),
            Path(task),
            Json(done_update()),
        )
        .await;
        assert!(
            res.is_err(),
            "forced lifecycle failure must error the whole update"
        );

        let (task_status, completed_at): (String, Option<chrono::DateTime<chrono::Utc>>) =
            sqlx::query_as("SELECT status, completed_at FROM onboarding_tasks WHERE id = $1")
                .bind(task)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(
            task_status, "PENDING",
            "task flip must roll back with the asset move"
        );
        assert!(completed_at.is_none());
        let (asset_status, assignee): (String, Option<Uuid>) =
            sqlx::query_as("SELECT status, assigned_to_user_id FROM assets WHERE id = $1")
                .bind(asset)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(asset_status, "IN_STOCK");
        assert!(assignee.is_none());
        let hist: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM asset_lifecycle_events WHERE asset_id = $1")
                .bind(asset)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(hist, 0);

        sqlx::query("DROP TRIGGER IF EXISTS ops22_fail_trg ON asset_lifecycle_events")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("DROP FUNCTION IF EXISTS ops22_fail()")
            .execute(&pool)
            .await
            .unwrap();

        // Retry now succeeds end-to-end (the pre-fix bug stranded DONE tasks).
        let Json(body) = update_task(
            State(state.clone()),
            Extension(actor),
            Path(task),
            Json(done_update()),
        )
        .await
        .expect("retry after trigger removal must succeed");
        assert_eq!(body["task"]["status"], "DONE");
        let (asset_status, assignee): (String, Option<Uuid>) =
            sqlx::query_as("SELECT status, assigned_to_user_id FROM assets WHERE id = $1")
                .bind(asset)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(asset_status, "ASSIGNED");
        assert_eq!(assignee, Some(person));
        let hist: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM asset_lifecycle_events WHERE asset_id = $1 AND to_status = 'ASSIGNED'")
                .bind(asset)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(hist, 1);

        sqlx::query("DELETE FROM audit_logs WHERE target_id = $1")
            .bind(task)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("DELETE FROM asset_lifecycle_events WHERE asset_id = $1")
            .bind(asset)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("DELETE FROM assets WHERE id = $1")
            .bind(asset)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("DELETE FROM onboarding_events WHERE id = $1")
            .bind(event)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("DELETE FROM users WHERE email LIKE $1")
            .bind(format!("ops22-%-{marker}@example.com"))
            .execute(&pool)
            .await
            .unwrap();
    }
}
