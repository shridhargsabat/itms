// Service catalog + request forms (P0-3, issue #51).
// Standardized intake forms (new laptop, access, password reset…) with
// dynamic form fields, auto-routing to the least-loaded AGENT, optional
// single-approver step (approval_required), one-click approve/reject.

use axum::{
    extract::{Extension, Path, Query, State},
    http::StatusCode,
    response::Json,
    routing::{get, patch, post},
    Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::{PgPool, Postgres, QueryBuilder};
use uuid::Uuid;

use crate::{
    audit::write,
    db::AppState,
    models::{
        CatalogItem, CreateCatalogRequest, CreateRequestInput, ServiceRequest,
        UpdateCatalogRequest, UpdateRequestInput,
    },
};
use super::{notifications::notify, AppError};

pub fn router() -> Router<AppState> {
    // Catalog: reads for all, mutations ADMIN-only.
    // Requests: create for all authenticated users; approve/reassign/status
    // transitions for ADMIN/AGENT; requester can cancel own SUBMITTED request.
    Router::new()
        .route("/catalog", get(list_catalog))
        .route("/", get(list_requests).post(create_request))
        .route("/{id}", get(get_request).patch(update_request))
        .route("/{id}/approve", post(approve_request))
        .route("/{id}/reject", post(reject_request))
        .merge(
            Router::new()
                .route("/catalog", post(create_catalog_item))
                .route("/catalog/{id}", patch(update_catalog_item))
                .route_layer(axum::middleware::from_fn(crate::routes::auth::require_admin)),
        )
}

const REQUEST_SELECT: &str = "SELECT r.id, r.request_number, r.catalog_item_id, r.requester_id, \
    r.subject, r.details, r.priority, r.status, r.assignee_id, r.approved_by, r.approved_at, \
    r.created_at, r.updated_at, \
    u.name AS requester_name, a.name AS assignee_name, \
    c.name AS catalog_name, c.code AS catalog_code \
    FROM service_requests r \
    JOIN users u ON u.id = r.requester_id \
    LEFT JOIN users a ON a.id = r.assignee_id \
    JOIN request_catalog_items c ON c.id = r.catalog_item_id";

const CATALOG_SELECT: &str = "SELECT id, code, name, description, category, approval_required, \
    form_fields, active, sort_order, created_at, updated_at FROM request_catalog_items";

// ── catalog ─────────────────────────────────────────────────────────────────

#[derive(Deserialize)]
pub struct CatalogQuery {
    pub include_inactive: Option<bool>,
}

async fn list_catalog(
    State(state): State<AppState>,
    Query(q): Query<CatalogQuery>,
) -> Result<Json<Vec<CatalogItem>>, AppError> {
    let items = if q.include_inactive.unwrap_or(false) {
        sqlx::query_as::<_, CatalogItem>(&format!("{CATALOG_SELECT} ORDER BY sort_order, name"))
            .fetch_all(&state.pool)
            .await?
    } else {
        sqlx::query_as::<_, CatalogItem>(&format!("{CATALOG_SELECT} WHERE active = TRUE ORDER BY sort_order, name"))
            .fetch_all(&state.pool)
            .await?
    };
    Ok(Json(items))
}

async fn create_catalog_item(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Json(body): Json<CreateCatalogRequest>,
) -> Result<(StatusCode, Json<CatalogItem>), AppError> {
    let code = body.code.trim().to_uppercase().replace(' ', "_");
    let name = body.name.trim();
    if code.is_empty() || name.is_empty() {
        return Err(AppError::new(StatusCode::BAD_REQUEST, "code and name are required"));
    }
    let item = sqlx::query_as::<_, CatalogItem>(
        "INSERT INTO request_catalog_items (code, name, description, category, approval_required, form_fields, active, sort_order) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) \
         RETURNING id, code, name, description, category, approval_required, form_fields, active, sort_order, created_at, updated_at",
    )
    .bind(&code)
    .bind(name)
    .bind(body.description)
    .bind(if body.category.trim().is_empty() { "IT" } else { body.category.trim() })
    .bind(body.approval_required)
    .bind(body.form_fields)
    .bind(body.active)
    .bind(body.sort_order)
    .fetch_one(&state.pool)
    .await
    .map_err(|e| {
        // R3-OPS-19 (#248): duplicate catalog code (the
        // request_catalog_items.code UNIQUE in 0007_requests.sql)
        // is a 409 conflict, not a 500 — masters.rs/locations.rs parity.
        if matches!(&e, sqlx::Error::Database(db) if db.is_unique_violation()) {
            AppError::new(StatusCode::CONFLICT, "catalog code already exists")
        } else {
            AppError::from(e)
        }
    })?;
    write(
        &state.pool,
        Some(actor_id),
        "CATALOG_CREATE",
        "request_catalog_item",
        item.id,
        json!({"code": code, "name": name, "approval_required": item.approval_required}),
    )
    .await?;
    Ok((StatusCode::CREATED, Json(item)))
}

async fn update_catalog_item(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Path(id): Path<Uuid>,
    Json(body): Json<UpdateCatalogRequest>,
) -> Result<Json<CatalogItem>, AppError> {
    let current = sqlx::query_as::<_, (String, String)>(
        "SELECT code, name FROM request_catalog_items WHERE id = $1",
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::not_found("catalog item not found"))?;

    let item = sqlx::query_as::<_, CatalogItem>(
        "UPDATE request_catalog_items SET \
            name = COALESCE($2, name), \
            description = CASE WHEN $3 THEN $4 ELSE COALESCE($4, description) END, \
            category = COALESCE($5, category), \
            approval_required = COALESCE($6, approval_required), \
            form_fields = COALESCE($7, form_fields), \
            active = COALESCE($8, active), \
            sort_order = COALESCE($9, sort_order), \
            updated_at = NOW() \
         WHERE id = $1 \
         RETURNING id, code, name, description, category, approval_required, form_fields, active, sort_order, created_at, updated_at",
    )
    .bind(id)
    .bind(body.name.as_deref().map(str::trim))
    .bind(body.description.is_some())
    .bind(body.description.flatten())
    .bind(body.category.as_deref().map(|c| c.trim()))
    .bind(body.approval_required)
    .bind(body.form_fields)
    .bind(body.active)
    .bind(body.sort_order)
    .fetch_one(&state.pool)
    .await?;
    write(
        &state.pool,
        Some(actor_id),
        "CATALOG_UPDATE",
        "request_catalog_item",
        id,
        json!({"code": current.0, "name": current.1}),
    )
    .await?;
    Ok(Json(item))
}

// ── requests ────────────────────────────────────────────────────────────────

#[derive(Deserialize)]
pub struct RequestQuery {
    pub mine: Option<bool>,
    pub status: Option<String>,
    pub assignee: Option<String>, // "me" | "unassigned" | uuid
    pub pending: Option<bool>,    // approval queue
    pub search: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

/// R3-OPS-01: `?assignee=` parsed structurally — `me` | `unassigned` | uuid.
/// Anything else 422s, so untrusted text never reaches SQL and the
/// `?assignee=' OR '1'='1` breakout is impossible by construction.
enum AssigneeFilter {
    Me,
    Unassigned,
    One(Uuid),
}

fn parse_assignee_filter(a: &str) -> Result<AssigneeFilter, AppError> {
    match a {
        "me" => Ok(AssigneeFilter::Me),
        "unassigned" => Ok(AssigneeFilter::Unassigned),
        _ => Uuid::parse_str(a)
            .map(AssigneeFilter::One)
            .map_err(|_| AppError::new(StatusCode::UNPROCESSABLE_ENTITY, "invalid assignee")),
    }
}

/// R3-OPS-01: shared WHERE builder for the data + count queries. Every
/// caller-controlled value is BOUND — `qb.sql()` never contains user text.
/// Pure over (&RequestQuery, role, actor) so tests assert the SQL shape
/// without a database.
fn push_request_filters<'a>(
    qb: &mut QueryBuilder<'a, Postgres>,
    q: &'a RequestQuery,
    role: &str,
    actor_id: Uuid,
) -> Result<(), AppError> {
    let is_agent = super::auth::is_staff_role(role);
    let show_all = is_agent && q.mine != Some(true) && q.pending != Some(true);
    qb.push(" WHERE 1 = 1");
    if !show_all && q.pending != Some(true) {
        qb.push(" AND r.requester_id = ").push_bind(actor_id);
    }
    if q.mine == Some(true) {
        qb.push(" AND r.requester_id = ").push_bind(actor_id);
    }
    if let Some(st) = q.status.as_deref() {
        if !matches!(
            st,
            "SUBMITTED" | "APPROVED" | "REJECTED" | "IN_PROGRESS" | "COMPLETED" | "CANCELLED"
        ) {
            return Err(AppError::new(StatusCode::UNPROCESSABLE_ENTITY, "invalid status"));
        }
        qb.push(" AND r.status = ").push_bind(st);
    }
    if q.pending == Some(true) {
        // SUBMITTED on approval-required catalog items
        qb.push(" AND r.status = 'SUBMITTED' AND c.approval_required = TRUE");
    }
    if let Some(a) = q.assignee.as_deref() {
        match parse_assignee_filter(a)? {
            AssigneeFilter::Me => {
                qb.push(" AND r.assignee_id = ").push_bind(actor_id);
            }
            AssigneeFilter::Unassigned => {
                qb.push(" AND r.assignee_id IS NULL");
            }
            AssigneeFilter::One(id) => {
                qb.push(" AND r.assignee_id = ").push_bind(id);
            }
        }
    }
    if let Some(s) = q.search.as_deref() {
        // TBE-11 escape + bind (same helper as tickets.rs): LIKE wildcards
        // neutralized, quotes never reach SQL text.
        let pat = format!("%{}%", super::tickets::escape_like(s));
        qb.push(" AND (r.request_number ILIKE ")
            .push_bind(pat.clone())
            .push(" ESCAPE '\\'");
        qb.push(" OR r.subject ILIKE ")
            .push_bind(pat.clone())
            .push(" ESCAPE '\\'");
        qb.push(" OR u.name ILIKE ")
            .push_bind(pat.clone())
            .push(" ESCAPE '\\'");
        qb.push(" OR c.name ILIKE ")
            .push_bind(pat)
            .push(" ESCAPE '\\'");
        qb.push(")");
    }
    Ok(())
}

async fn list_requests(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Query(q): Query<RequestQuery>,
) -> Result<impl axum::response::IntoResponse, AppError> {
    let pool = &state.pool;
    let role: String = sqlx::query_scalar("SELECT role FROM users WHERE id = $1")
        .bind(actor_id)
        .fetch_one(pool)
        .await?;

    // Non-agents see only their own requests unless they explicitly ask for
    // pending approvals (approvers = ADMIN/AGENT can see the queue).
    // R3-OPS-01: every filter is BOUND via QueryBuilder — no caller text is
    // interpolated into SQL (`?assignee=` and `?search=` were injectable).
    let is_agent = super::auth::is_staff_role(&role);
    if q.pending == Some(true) && !is_agent {
        // approval queue is agent-facing; non-agents get an empty list
        return Ok((crate::pagination::total_header(0), Json(vec![])));
    }
    let mut qb: QueryBuilder<Postgres> = QueryBuilder::new(REQUEST_SELECT);
    let mut cqb: QueryBuilder<Postgres> = QueryBuilder::new(
        "SELECT COUNT(*) FROM service_requests r \
         JOIN users u ON u.id = r.requester_id \
         LEFT JOIN users a ON a.id = r.assignee_id \
         JOIN request_catalog_items c ON c.id = r.catalog_item_id",
    );
    push_request_filters(&mut qb, &q, &role, actor_id)?;
    push_request_filters(&mut cqb, &q, &role, actor_id)?;

    // Count query mirrors the data query's joins + WHERE (u/a/c are 1:1 so
    // COUNT(*) is exact).
    let total: i64 = cqb.build_query_scalar().fetch_one(pool).await?;

    qb.push(" ORDER BY r.created_at DESC");
    let (limit, offset) = crate::pagination::page_params(q.limit, q.offset);
    crate::pagination::push_pagination(&mut qb, Some(limit.unwrap_or(100)), offset);

    let rows = qb.build().fetch_all(pool).await?;
    let requests = rows
        .iter()
        .map(|r| sqlx::FromRow::from_row(r).unwrap())
        .collect::<Vec<ServiceRequest>>();
    Ok((crate::pagination::total_header(total), Json(requests)))
}

async fn get_request(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Path(id): Path<Uuid>,
) -> Result<Json<serde_json::Value>, AppError> {
    let pool = &state.pool;
    let req: Option<ServiceRequest> =
        sqlx::query_as(&format!("{REQUEST_SELECT} WHERE r.id = $1"))
            .bind(id)
            .fetch_optional(pool)
            .await?;
    let Some(req) = req else {
        return Err(AppError::not_found("request not found"));
    };
    let role: String = sqlx::query_scalar("SELECT role FROM users WHERE id = $1")
        .bind(actor_id)
        .fetch_one(pool)
        .await?;
    if req.requester_id != actor_id && !super::auth::is_staff_role(&role) {
        return Err(AppError::new(StatusCode::FORBIDDEN, "not your request"));
    }
    Ok(Json(json!({ "request": req })))
}

/// Auto-route: assign to the active AGENT with the fewest open requests.
async fn pick_agent(pool: &PgPool) -> Result<Option<Uuid>, sqlx::Error> {
    let agent: Option<(Uuid, i64)> = sqlx::query_as(
        "SELECT u.id, COUNT(sr.id)::bigint AS load FROM users u \
         LEFT JOIN service_requests sr ON sr.assignee_id = u.id \
             AND sr.status IN ('SUBMITTED', 'APPROVED', 'IN_PROGRESS') \
         WHERE u.role = 'AGENT' AND u.active = TRUE \
         GROUP BY u.id ORDER BY load ASC, u.name ASC LIMIT 1",
    )
    .fetch_optional(pool)
    .await?;
    Ok(agent.map(|(id, _)| id))
}

/// GL-CT-07 (#346): catalog required-field validation, mirroring the
/// frontend create form (`f.required && !(answers[f.key] || '').trim()`).
/// `form_fields` is the catalog item's JSON field list; `details` is the
/// submitted answers object. Missing/null/empty-string (or empty
/// array/object) answers for required fields → 400 naming the fields.
/// Malformed form_fields (not an array) impose no requirements.
fn validate_catalog_required(form_fields: &Value, details: &Value) -> Result<(), AppError> {
    let Some(fields) = form_fields.as_array() else {
        return Ok(());
    };
    let mut missing: Vec<String> = Vec::new();
    for field in fields {
        if field.get("required").and_then(Value::as_bool) != Some(true) {
            continue;
        }
        let Some(key) = field
            .get("key")
            .and_then(Value::as_str)
            .filter(|k| !k.is_empty())
        else {
            continue;
        };
        let present = match details.get(key) {
            None | Some(Value::Null) => false,
            Some(Value::String(s)) => !s.trim().is_empty(),
            Some(Value::Array(a)) => !a.is_empty(),
            Some(Value::Object(o)) => !o.is_empty(),
            Some(_) => true,
        };
        if !present {
            missing.push(
                field
                    .get("label")
                    .and_then(Value::as_str)
                    .filter(|l| !l.trim().is_empty())
                    .unwrap_or(key)
                    .to_string(),
            );
        }
    }
    if missing.is_empty() {
        Ok(())
    } else {
        Err(AppError::new(
            StatusCode::BAD_REQUEST,
            format!("missing required catalog fields: {}", missing.join(", ")),
        ))
    }
}

async fn create_request(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Json(body): Json<CreateRequestInput>,
) -> Result<(StatusCode, Json<ServiceRequest>), AppError> {
    let pool = &state.pool;
    let catalog = sqlx::query_as::<_, (String, bool, Value)>(
        "SELECT name, approval_required, form_fields FROM request_catalog_items WHERE id = $1 AND active = TRUE",
    )
    .bind(body.catalog_item_id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::not_found("catalog item not found or inactive"))?;

    let subject = body.subject.trim();
    if subject.is_empty() {
        return Err(AppError::new(StatusCode::BAD_REQUEST, "subject is required"));
    }
    let priority = body.priority.trim().to_uppercase();
    if !matches!(priority.as_str(), "LOW" | "MEDIUM" | "HIGH" | "URGENT") {
        return Err(AppError::new(
            StatusCode::BAD_REQUEST,
            "priority must be LOW, MEDIUM, HIGH or URGENT",
        ));
    }

    // GL-CT-07 (#346): reject requests missing catalog required fields.
    let details = body.details.unwrap_or_else(|| json!({}));
    validate_catalog_required(&catalog.2, &details)?;

    // Request number: REQ-YYYY-NNNN. R3-OPS-16 (#245): COUNT(*)+1 raced
    // under concurrency (loser 500 instead of a distinct number). Allocate
    // from the yearly MAX numeric suffix and retry on unique conflict
    // (ON CONFLICT DO NOTHING — same shape as tickets), so concurrent
    // creates both succeed with distinct numbers.
    let agent = pick_agent(pool).await?;
    let year = chrono::Utc::now().format("%Y").to_string();
    let mut req: Option<ServiceRequest> = None;
    for attempt in 0..10 {
        let seq: i64 = sqlx::query_scalar(
            "SELECT COALESCE(MAX((substring(request_number FROM '([0-9]+)$'))::bigint), 0) + 1 \
             FROM service_requests WHERE request_number LIKE $1",
        )
        .bind(format!("REQ-{year}-%"))
        .fetch_one(pool)
        .await?;
        let n = seq + attempt;
        let request_number = format!("REQ-{year}-{n:04}");
        let inserted: Option<ServiceRequest> = sqlx::query_as::<_, ServiceRequest>(
            "INSERT INTO service_requests \
                (request_number, catalog_item_id, requester_id, subject, details, priority, status, assignee_id) \
             VALUES ($1, $2, $3, $4, $5, $6, \
                     CASE WHEN $7 THEN 'SUBMITTED' ELSE 'APPROVED' END, \
                     $8) \
             ON CONFLICT (request_number) DO NOTHING \
             RETURNING id, request_number, catalog_item_id, requester_id, subject, details, priority, status, \
                       assignee_id, approved_by, approved_at, created_at, updated_at, \
                       NULL::text AS requester_name, NULL::text AS assignee_name, \
                       NULL::text AS catalog_name, NULL::text AS catalog_code",
        )
        .bind(&request_number)
        .bind(body.catalog_item_id)
        .bind(actor_id)
        .bind(subject)
        .bind(&details)
        .bind(&priority)
        .bind(catalog.1) // approval_required
        .bind(agent)
        .fetch_optional(pool)
        .await?;
        match inserted {
            Some(r) => {
                req = Some(r);
                break;
            }
            None => {
                tracing::warn!("request number collision, retrying");
            }
        }
    }
    let req = req.ok_or_else(|| {
        AppError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "could not allocate a unique request number",
        )
    })?;
    let request_number = req.request_number.clone();

    // No approval needed → effectively pre-approved by the system.
    let status_note = if catalog.1 {
        "awaiting approval"
    } else {
        "auto-approved (no approval step), routed"
    };
    write(
        pool,
        Some(actor_id),
        "REQUEST_CREATE",
        "service_request",
        req.id,
        json!({"number": request_number, "catalog": catalog.0, "priority": priority, "status": req.status, "routed_to": agent.map(|a| a.to_string()).unwrap_or_else(|| "none".into())}),
    )
    .await?;

    // P1-2: notify the auto-routed agent
    if let Some(aid) = agent {
        notify(
            pool,
            aid,
            "REQUEST_ASSIGNED",
            &format!("New request: {}", subject),
            &format!("{} · {} · {} (assigned to you)", request_number, catalog.0, priority),
            "service_request",
            req.id,
        )
        .await;
    }

    let mut r = req;
    r.catalog_name = Some(catalog.0);
    if let Some(agent_id) = agent {
        let name: String = sqlx::query_scalar("SELECT name FROM users WHERE id = $1")
            .bind(agent_id)
            .fetch_one(pool)
            .await?;
        r.assignee_name = Some(name);
    }
    let _ = status_note;
    Ok((StatusCode::CREATED, Json(r)))
}

/// R3-OPS-07 (#236): update-side subject/priority validation, mirroring
/// `create_request` (trimmed subject required; priority allowlist) but as
/// 422 — a bogus priority previously hit the `service_requests.priority`
/// CHECK as a 500, an empty subject was stored verbatim. Returns the
/// normalized (trimmed / uppercased) values to bind.
fn validate_request_update_fields(
    subject: Option<&str>,
    priority: Option<&str>,
) -> Result<(Option<String>, Option<String>), AppError> {
    let subject = match subject {
        None => None,
        Some(s) if s.trim().is_empty() => {
            return Err(AppError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "subject is required",
            ));
        }
        Some(s) => Some(s.trim().to_string()),
    };
    let priority = match priority {
        None => None,
        Some(p) => {
            let p = p.trim().to_uppercase();
            if !matches!(p.as_str(), "LOW" | "MEDIUM" | "HIGH" | "URGENT") {
                return Err(AppError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "priority must be LOW, MEDIUM, HIGH or URGENT",
                ));
            }
            Some(p)
        }
    };
    Ok((subject, priority))
}

async fn update_request(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Path(id): Path<Uuid>,
    Json(body): Json<UpdateRequestInput>,
) -> Result<Json<ServiceRequest>, AppError> {
    let pool = &state.pool;
    let current = sqlx::query_as::<_, (Uuid, String, Option<Uuid>)>(
        "SELECT requester_id, status, assignee_id FROM service_requests WHERE id = $1",
    )
    .bind(id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::not_found("request not found"))?;
    let (requester_id, old_status, _) = current;

    let role: String = sqlx::query_scalar("SELECT role FROM users WHERE id = $1")
        .bind(actor_id)
        .fetch_one(pool)
        .await?;
    let is_agent = super::auth::is_staff_role(&role);

    if let Some(st) = body.status.as_deref() {
        if !matches!(st, "SUBMITTED" | "APPROVED" | "REJECTED" | "IN_PROGRESS" | "COMPLETED" | "CANCELLED") {
            return Err(AppError::new(StatusCode::BAD_REQUEST, "invalid status"));
        }
        // requester may only cancel their OWN request that is still awaiting
        // work (SUBMITTED/APPROVED) — never after work started or completed.
        if !is_agent {
            let allowed = actor_id == requester_id
                && st == "CANCELLED"
                && matches!(old_status.as_str(), "SUBMITTED" | "APPROVED");
            if !allowed {
                return Err(AppError::new(
                    StatusCode::FORBIDDEN,
                    "you may only cancel your own pending request",
                ));
            }
        }
    }
    // R3-OPS-07 (#236): subject/priority validated like create (422);
    // normalized values are what gets bound below.
    let (new_subject, new_priority) = validate_request_update_fields(
        body.subject.as_deref(),
        body.priority.as_deref(),
    )?;
    if body.assignee_id.is_some() && !is_agent {
        return Err(AppError::new(StatusCode::FORBIDDEN, "only IT support engineers can reassign"));
    }
    // R3-OPS-14 (#243): a random assignee UUID was a 500 FK violation.
    if let Some(Some(assignee_id)) = body.assignee_id {
        let exists: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM users WHERE id = $1)")
            .bind(assignee_id)
            .fetch_one(pool)
            .await?;
        if !exists {
            return Err(AppError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "invalid assignee_id",
            ));
        }
    }
    // R3-OPS-04: subject/priority edits need ownership too — status and
    // reassign were already gated, but anyone could rewrite anyone's
    // subject/priority.
    if !is_agent && (body.subject.is_some() || body.priority.is_some()) && actor_id != requester_id
    {
        return Err(AppError::new(
            StatusCode::FORBIDDEN,
            "only the requester or IT support engineers can edit this request",
        ));
    }

    let req = sqlx::query_as::<_, ServiceRequest>(
        "UPDATE service_requests SET \
            subject = COALESCE($3, subject), \
            priority = COALESCE($4, priority), \
            assignee_id = CASE WHEN $5 THEN $6 ELSE COALESCE($6, assignee_id) END, \
            status = COALESCE($7, status), \
            updated_at = NOW() \
         WHERE id = $1 \
         RETURNING id, request_number, catalog_item_id, requester_id, subject, details, priority, status, \
                   assignee_id, approved_by, approved_at, created_at, updated_at, \
                   (SELECT name FROM users WHERE id = requester_id) AS requester_name, \
                   (SELECT name FROM users WHERE id = assignee_id) AS assignee_name, \
                   (SELECT name FROM request_catalog_items WHERE id = catalog_item_id) AS catalog_name, \
                   (SELECT code FROM request_catalog_items WHERE id = catalog_item_id) AS catalog_code",
    )
    .bind(id)
    .bind(actor_id)
    .bind(new_subject.as_deref())
    .bind(new_priority.as_deref())
    .bind(body.assignee_id.is_some())
    .bind(body.assignee_id.flatten())
    .bind(body.status.clone())
    .fetch_one(pool)
    .await?;

    if let Some(st) = body.status.as_deref() {
        if st != old_status {
            write(
                pool,
                Some(actor_id),
                "REQUEST_STATUS",
                "service_request",
                id,
                json!({"number": req.request_number, "from": old_status, "to": st}),
            )
            .await?;
        }
    }
    Ok(Json(req))
}

async fn approve_request(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Path(id): Path<Uuid>,
) -> Result<Json<ServiceRequest>, AppError> {
    let pool = &state.pool;
    let role: String = sqlx::query_scalar("SELECT role FROM users WHERE id = $1")
        .bind(actor_id)
        .fetch_one(pool)
        .await?;
    if !super::auth::is_staff_role(&role) {
        return Err(AppError::new(StatusCode::FORBIDDEN, "only IT support engineers can approve"));
    }
    let exists = sqlx::query_as::<_, (String, String, bool)>(
        "SELECT r.request_number, r.status, c.approval_required FROM service_requests r \
         JOIN request_catalog_items c ON c.id = r.catalog_item_id WHERE r.id = $1",
    )
    .bind(id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::not_found("request not found"))?;
    if !exists.2 {
        return Err(AppError::new(
            StatusCode::BAD_REQUEST,
            "this catalog item does not require approval",
        ));
    }
    if exists.1 != "SUBMITTED" {
        return Err(AppError::new(
            StatusCode::BAD_REQUEST,
            format!("cannot approve request in state {}", exists.1),
        ));
    }

    let req = sqlx::query_as::<_, ServiceRequest>(
        "UPDATE service_requests SET status = 'APPROVED', approved_by = $2, approved_at = NOW(), updated_at = NOW() \
         WHERE id = $1 \
         RETURNING id, request_number, catalog_item_id, requester_id, subject, details, priority, status, \
                   assignee_id, approved_by, approved_at, created_at, updated_at, \
                   (SELECT name FROM users WHERE id = requester_id) AS requester_name, \
                   (SELECT name FROM users WHERE id = assignee_id) AS assignee_name, \
                   (SELECT name FROM request_catalog_items WHERE id = catalog_item_id) AS catalog_name, \
                   (SELECT code FROM request_catalog_items WHERE id = catalog_item_id) AS catalog_code",
    )
    .bind(id)
    .bind(actor_id)
    .fetch_one(pool)
    .await?;

    write(
        pool,
        Some(actor_id),
        "REQUEST_APPROVE",
        "service_request",
        id,
        json!({"number": exists.0}),
    )
    .await?;

    // P1-2: notify requester
    notify(
        pool,
        req.requester_id,
        "REQUEST_APPROVED",
        &format!("Request approved: {}", req.subject),
        &format!("{} was approved by {}.", req.request_number, req.approved_by.map(|_| "an IT support engineer").unwrap_or("an IT support engineer")),
        "service_request",
        req.id,
    )
    .await;

    Ok(Json(req))
}

async fn reject_request(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Path(id): Path<Uuid>,
) -> Result<Json<ServiceRequest>, AppError> {
    let pool = &state.pool;
    let role: String = sqlx::query_scalar("SELECT role FROM users WHERE id = $1")
        .bind(actor_id)
        .fetch_one(pool)
        .await?;
    if !super::auth::is_staff_role(&role) {
        return Err(AppError::new(StatusCode::FORBIDDEN, "only IT support engineers can reject"));
    }
    let number =
        sqlx::query_as::<_, (String, String)>("SELECT request_number, status FROM service_requests WHERE id = $1")
            .bind(id)
            .fetch_optional(pool)
            .await?
            .ok_or_else(|| AppError::not_found("request not found"))?;
    if number.1 != "SUBMITTED" {
        return Err(AppError::new(
            StatusCode::BAD_REQUEST,
            format!("cannot reject request in state {}", number.1),
        ));
    }

    let req = sqlx::query_as::<_, ServiceRequest>(
        "UPDATE service_requests SET status = 'REJECTED', approved_by = $2, approved_at = NOW(), updated_at = NOW() \
         WHERE id = $1 \
         RETURNING id, request_number, catalog_item_id, requester_id, subject, details, priority, status, \
                   assignee_id, approved_by, approved_at, created_at, updated_at, \
                   (SELECT name FROM users WHERE id = requester_id) AS requester_name, \
                   (SELECT name FROM users WHERE id = assignee_id) AS assignee_name, \
                   (SELECT name FROM request_catalog_items WHERE id = catalog_item_id) AS catalog_name, \
                   (SELECT code FROM request_catalog_items WHERE id = catalog_item_id) AS catalog_code",
    )
    .bind(id)
    .bind(actor_id)
    .fetch_one(pool)
    .await?;

    write(
        pool,
        Some(actor_id),
        "REQUEST_REJECT",
        "service_request",
        id,
        json!({"number": number.0}),
    )
    .await?;

    // P1-2: notify requester
    notify(
        pool,
        req.requester_id,
        "REQUEST_REJECTED",
        &format!("Request rejected: {}", req.subject),
        &format!("{} was rejected.", req.request_number),
        "service_request",
        req.id,
    )
    .await;

    Ok(Json(req))
}

// ── dashboard metric: open requests ─────────────────────────────────────────

pub async fn open_request_count(pool: &PgPool) -> Result<i64, sqlx::Error> {
    let n: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM service_requests WHERE status IN ('SUBMITTED', 'APPROVED', 'IN_PROGRESS')",
    )
    .fetch_one(pool)
    .await?;
    Ok(n)
}

#[cfg(test)]
mod r3_p1_regression_tests {
    use super::*;
    use axum::response::IntoResponse;

    /// GL-CT-07 (#346): required catalog fields must be present + non-empty;
    /// optional fields and malformed form_fields impose nothing.
    #[test]
    fn catalog_required_fields_enforced() {
        let fields = json!([
            {"key":"employee_name","label":"Employee name","type":"text","required":true},
            {"key":"justification","label":"Justification","type":"textarea","required":true},
            {"key":"model_preference","label":"Model preference","type":"select","required":false}
        ]);
        // All required answered → ok (optional may be absent).
        assert!(validate_catalog_required(
            &fields,
            &json!({"employee_name": "Ada", "justification": "new joiner"})
        )
        .is_ok());
        // Missing required → 400 naming the field label.
        let err = validate_catalog_required(&fields, &json!({"employee_name": "Ada"})).unwrap_err();
        assert_eq!(err.status, StatusCode::BAD_REQUEST);
        assert!(err.message.contains("Justification"), "got: {}", err.message);
        // Empty/whitespace/null answers count as missing (frontend parity).
        for bad in [
            json!({"employee_name": "", "justification": "x"}),
            json!({"employee_name": "   ", "justification": "x"}),
            json!({"employee_name": null, "justification": "x"}),
            json!({}),
            json!(null),
        ] {
            assert!(
                validate_catalog_required(&fields, &bad).is_err(),
                "must reject details={bad}"
            );
        }
        // Non-string present values count as answered.
        assert!(validate_catalog_required(
            &fields,
            &json!({"employee_name": 42, "justification": ["because"]})
        )
        .is_ok());
        // Malformed form_fields → no requirements.
        assert!(validate_catalog_required(&json!({}), &json!({})).is_ok());
        assert!(validate_catalog_required(&json!([]), &json!({})).is_ok());
    }

    const DEFAULT_TEST_DB_URL: &str = "postgres://itms:itms@localhost:5432/itms_test";

    fn query_with(search: Option<&str>, assignee: Option<&str>) -> RequestQuery {
        RequestQuery {
            mine: None,
            status: None,
            assignee: assignee.map(str::to_string),
            pending: None,
            search: search.map(str::to_string),
            limit: None,
            offset: None,
        }
    }

    fn filtered_sql(q: &RequestQuery, role: &str, actor: Uuid) -> String {
        let mut qb: QueryBuilder<Postgres> = QueryBuilder::new(REQUEST_SELECT);
        push_request_filters(&mut qb, q, role, actor).unwrap();
        qb.sql().to_string()
    }

    // ── R3-OPS-01: no caller text in SQL ─────────────────────────────────

    #[test]
    fn search_injection_never_reaches_sql_text() {
        let actor = Uuid::new_v4();
        for payload in ["' OR '1'='1", "'; DROP TABLE users; --", "%_\\", "me'--"] {
            let q = query_with(Some(payload), None);
            let sql = filtered_sql(&q, "EMPLOYEE", actor);
            assert!(!sql.contains(payload), "payload leaked into SQL: {sql}");
        }
        let sql = filtered_sql(&query_with(Some("' OR '1'='1"), None), "EMPLOYEE", actor);
        assert!(!sql.contains("' OR '"), "boolean breakout in SQL: {sql}");
    }

    #[test]
    fn assignee_garbage_rejected_with_422() {
        let actor = Uuid::new_v4();
        for bad in ["' OR '1'='1", "not-a-uuid", "", "me ", "NULL"] {
            let q = query_with(None, Some(bad));
            let mut qb: QueryBuilder<Postgres> = QueryBuilder::new(REQUEST_SELECT);
            let err = push_request_filters(&mut qb, &q, "ADMIN", actor).unwrap_err();
            assert_eq!(
                err.status,
                StatusCode::UNPROCESSABLE_ENTITY,
                "input {bad:?}"
            );
        }
    }

    #[test]
    fn assignee_literals_and_uuid_accepted() {
        let actor = Uuid::new_v4();
        let other = Uuid::new_v4();
        let sql = filtered_sql(&query_with(None, Some("me")), "ADMIN", actor);
        assert!(sql.contains("r.assignee_id = $"), "{sql}");
        let sql = filtered_sql(&query_with(None, Some("unassigned")), "ADMIN", actor);
        assert!(sql.contains("r.assignee_id IS NULL"), "{sql}");
        let sql = filtered_sql(&query_with(None, Some(&other.to_string())), "ADMIN", actor);
        assert!(sql.contains("r.assignee_id = $"), "{sql}");
        assert!(
            !sql.contains(&other.to_string()),
            "uuid interpolated: {sql}"
        );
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
                eprintln!("r3_p1 (requests): skipping — no test DB at {url} ({e})");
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

    async fn create_catalog_item(pool: &sqlx::PgPool) -> Uuid {
        let code = format!("R3P1-{}", Uuid::new_v4().simple());
        sqlx::query_scalar(
            "INSERT INTO request_catalog_items (code, name, active) \
             VALUES ($1, 'r3 p1 item', TRUE) RETURNING id",
        )
        .bind(&code)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    async fn create_request(
        pool: &sqlx::PgPool,
        item: Uuid,
        requester: Uuid,
        subject: &str,
    ) -> Uuid {
        let number = format!("REQ-R3P1-{}", Uuid::new_v4().simple());
        sqlx::query_scalar(
            "INSERT INTO service_requests (request_number, catalog_item_id, requester_id, subject) \
             VALUES ($1, $2, $3, $4) RETURNING id",
        )
        .bind(&number)
        .bind(item)
        .bind(requester)
        .bind(subject)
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
        let emp = create_user(&pool, "req-emp", "EMPLOYEE").await;
        let item = create_catalog_item(&pool).await;
        create_request(&pool, item, emp, "r3p1 alpha laptop").await;
        create_request(&pool, item, emp, "r3p1 beta monitor").await;

        // Classic breakout: bound code matches the literal string → zero rows
        // (vulnerable code returned BOTH rows).
        let q = query_with(Some("' OR '1'='1"), None);
        let res = list_requests(State(state.clone()), Extension(emp), Query(q))
            .await
            .unwrap()
            .into_response();
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(res.headers()["x-total-count"].to_str().unwrap(), "0");
        let body = axum::body::to_bytes(res.into_body(), 1024 * 1024)
            .await
            .unwrap();
        let arr: Vec<serde_json::Value> = serde_json::from_slice(&body).unwrap();
        assert!(arr.is_empty());

        // ...and a legit search still works through the same path.
        let q = query_with(Some("r3p1 alpha"), None);
        let res = list_requests(State(state), Extension(emp), Query(q))
            .await
            .unwrap()
            .into_response();
        assert_eq!(res.headers()["x-total-count"].to_str().unwrap(), "1");
    }

    #[tokio::test]
    async fn injection_assignee_is_422_not_500() {
        let Some(pool) = test_pool().await else {
            return;
        };
        let state = test_state(pool.clone());
        let emp = create_user(&pool, "req-emp2", "EMPLOYEE").await;
        let q = query_with(None, Some("' OR '1'='1"));
        let err = match list_requests(State(state), Extension(emp), Query(q)).await {
            Ok(_) => panic!("injection assignee should be 422"),
            Err(e) => e,
        };
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
    }

    // ── R3-OPS-04: subject/priority need ownership ───────────────────────

    fn update_body(subject: Option<&str>, priority: Option<&str>) -> UpdateRequestInput {
        UpdateRequestInput {
            status: None,
            assignee_id: None,
            priority: priority.map(str::to_string),
            subject: subject.map(str::to_string),
        }
    }

    #[tokio::test]
    async fn non_owner_cannot_edit_subject_or_priority() {
        let Some(pool) = test_pool().await else {
            return;
        };
        let state = test_state(pool.clone());
        let owner = create_user(&pool, "req-owner", "EMPLOYEE").await;
        let other = create_user(&pool, "req-other", "EMPLOYEE").await;
        let agent = create_user(&pool, "req-agent", "AGENT").await;
        let item = create_catalog_item(&pool).await;
        let id = create_request(&pool, item, owner, "r3p1 owner subject").await;

        let err = update_request(
            State(state.clone()),
            Extension(other),
            Path(id),
            Json(update_body(Some("pwned"), Some("URGENT"))),
        )
        .await
        .unwrap_err();
        assert_eq!(err.status, StatusCode::FORBIDDEN);
        // Untouched on the denied path.
        let subject: String =
            sqlx::query_scalar("SELECT subject FROM service_requests WHERE id = $1")
                .bind(id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(subject, "r3p1 owner subject");

        // Owner can still self-edit; agents can edit any.
        let _ = update_request(
            State(state.clone()),
            Extension(owner),
            Path(id),
            Json(update_body(Some("owner edit"), None)),
        )
        .await
        .unwrap();
        let _ = update_request(
            State(state),
            Extension(agent),
            Path(id),
            Json(update_body(None, Some("LOW"))),
        )
        .await
        .unwrap();
    }
}

/// R3-OPS-25 (#292): invalid `?status=` on the list endpoint is a 422
/// (same as tickets/assets-alerts), not 400. DB-free: the filter builder
/// is pure.
#[cfg(test)]
mod r3_ops25_tests {
    use super::*;
    use sqlx::QueryBuilder;

    #[test]
    fn invalid_status_filter_is_422() {
        let q = RequestQuery {
            mine: None,
            status: Some("BOGUS".to_string()),
            assignee: None,
            pending: None,
            search: None,
            limit: None,
            offset: None,
        };
        let mut qb: QueryBuilder<Postgres> = QueryBuilder::new("SELECT 1 FROM requests r");
        let err = push_request_filters(&mut qb, &q, "ADMIN", Uuid::new_v4()).unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "invalid status");
    }
}

/// R3-P2 batch C (#235–#249): update validation, assignee FK, catalog 409.
#[cfg(test)]
mod r3_p2_regression_tests {
    use super::*;

    // ── R3-OPS-07 (#236): pure update-field validation ────────────────────

    #[test]
    fn update_fields_reject_bogus_priority_and_empty_subject() {
        let err = validate_request_update_fields(None, Some("bogus")).unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "priority must be LOW, MEDIUM, HIGH or URGENT");
        for empty in ["", "   "] {
            let err = validate_request_update_fields(Some(empty), None).unwrap_err();
            assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
            assert_eq!(err.message, "subject is required");
        }
        // Absent stays absent; present values are normalized.
        assert_eq!(
            validate_request_update_fields(None, None).unwrap(),
            (None, None)
        );
        assert_eq!(
            validate_request_update_fields(Some("  new laptop "), Some(" high ")).unwrap(),
            (Some("new laptop".to_string()), Some("HIGH".to_string()))
        );
    }

    // ── DB-backed (TEST_DATABASE_URL, skipped when absent) ───────────────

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
                eprintln!("r3_p2 (requests): skipping — no test DB at {url} ({e})");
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

    async fn seed_user(pool: &sqlx::PgPool, tag: &str, role: &str) -> Uuid {
        let email = format!("r3-p2-{tag}-{}@example.com", Uuid::new_v4().simple());
        sqlx::query_scalar(
            "INSERT INTO users (name, email, role, department, password_hash, active) \
             VALUES ('R3 P2 Tester', $1, $2, 'IT', 'test-hash', TRUE) RETURNING id",
        )
        .bind(&email)
        .bind(role)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    async fn seed_request(pool: &sqlx::PgPool, requester: Uuid) -> Uuid {
        let code = format!("R3P2-{}", Uuid::new_v4().simple());
        let item: Uuid = sqlx::query_scalar(
            "INSERT INTO request_catalog_items (code, name, active) VALUES ($1, 'r3p2 item', TRUE) RETURNING id",
        )
        .bind(&code)
        .fetch_one(pool)
        .await
        .unwrap();
        let number = format!("REQ-R3P2-{}", Uuid::new_v4().simple());
        sqlx::query_scalar(
            "INSERT INTO service_requests (request_number, catalog_item_id, requester_id, subject) \
             VALUES ($1, $2, $3, 'r3p2 subject') RETURNING id",
        )
        .bind(&number)
        .bind(item)
        .bind(requester)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    fn update_input(
        subject: Option<&str>,
        priority: Option<&str>,
        assignee_id: Option<Option<Uuid>>,
    ) -> UpdateRequestInput {
        UpdateRequestInput {
            status: None,
            assignee_id,
            priority: priority.map(str::to_string),
            subject: subject.map(str::to_string),
        }
    }

    /// R3-OPS-07 (#236) + R3-OPS-14 (#243): bogus priority / empty subject /
    /// random assignee are 422 (were 500 CHECK/FK or verbatim storage);
    /// a valid lowercase priority still updates (stored uppercased).
    #[tokio::test]
    async fn update_request_validation_and_assignee_fk() {
        let Some(pool) = test_pool().await else { return };
        let state = test_state(pool.clone());
        let owner = seed_user(&pool, "req-owner", "EMPLOYEE").await;
        let agent = seed_user(&pool, "req-agent", "AGENT").await;
        let id = seed_request(&pool, owner).await;

        let err = update_request(
            State(state.clone()),
            Extension(owner),
            Path(id),
            Json(update_input(None, Some("bogus"), None)),
        )
        .await
        .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "priority must be LOW, MEDIUM, HIGH or URGENT");

        let err = update_request(
            State(state.clone()),
            Extension(owner),
            Path(id),
            Json(update_input(Some("  "), None, None)),
        )
        .await
        .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "subject is required");

        let err = update_request(
            State(state.clone()),
            Extension(agent),
            Path(id),
            Json(update_input(None, None, Some(Some(Uuid::new_v4())))),
        )
        .await
        .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "invalid assignee_id");

        let stored: (String, String) =
            sqlx::query_as("SELECT subject, priority FROM service_requests WHERE id = $1")
                .bind(id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(stored, ("r3p2 subject".to_string(), "MEDIUM".to_string()));

        let ok = update_request(
            State(state),
            Extension(owner),
            Path(id),
            Json(update_input(Some("r3p2 renamed"), Some("high"), None)),
        )
        .await
        .unwrap();
        assert_eq!(ok.0.subject, "r3p2 renamed");
        assert_eq!(ok.0.priority, "HIGH");
    }

    /// R3-OPS-19 (#248): duplicate catalog code → 409, not 500.
    #[tokio::test]
    async fn duplicate_catalog_code_is_409() {
        let Some(pool) = test_pool().await else { return };
        let state = test_state(pool.clone());
        let actor = seed_user(&pool, "catalog-actor", "ADMIN").await;
        let code = format!("R3P2DUP{}", Uuid::new_v4().simple());
        let body = |code: String| CreateCatalogRequest {
            code,
            name: "r3p2 dup item".to_string(),
            description: None,
            category: "IT".to_string(),
            approval_required: false,
            form_fields: json!([]),
            active: true,
            sort_order: 0,
        };
        let (created, Json(item)) = create_catalog_item(
            State(state.clone()),
            Extension(actor),
            Json(body(code.clone())),
        )
        .await
        .unwrap();
        assert_eq!(created, StatusCode::CREATED);
        assert_eq!(item.code, code.to_uppercase());

        // Same code (handler uppercases, so case differs here on purpose).
        let err = create_catalog_item(
            State(state),
            Extension(actor),
            Json(body(code.to_lowercase())),
        )
        .await
        .unwrap_err();
        assert_eq!(err.status, StatusCode::CONFLICT);
        assert_eq!(err.message, "catalog code already exists");
    }
}

// ── R3-OPS-16 (#245): concurrent creates get distinct request numbers ─────
#[cfg(test)]
mod r3_ops16_concurrent_create_tests {
    use super::*;

    async fn test_pool() -> Option<sqlx::PgPool> {
        let url = std::env::var("TEST_DATABASE_URL")
            .unwrap_or_else(|_| "postgres://itms:***@localhost:5432/itms_test".to_string());
        match sqlx::postgres::PgPoolOptions::new()
            .max_connections(10)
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
                eprintln!("r3_ops16: skipping — no test DB ({e})");
                None
            }
        }
    }

    fn input(item: Uuid, subject: String) -> CreateRequestInput {
        CreateRequestInput {
            catalog_item_id: item,
            subject,
            details: None,
            priority: "MEDIUM".to_string(),
        }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn concurrent_creates_both_succeed_with_distinct_numbers() {
        let Some(pool) = test_pool().await else {
            return;
        };
        let marker = Uuid::new_v4().simple().to_string();
        let state = AppState {
            pool: pool.clone(),
            login_attempts: Default::default(),
            opencode_api_key: None,
        };
        let requester: Uuid = sqlx::query_scalar(
            "INSERT INTO users (name, email, role, department, password_hash, active) \
             VALUES ('Ops16 Requester', $1, 'EMPLOYEE', 'IT', 'test-hash', TRUE) RETURNING id",
        )
        .bind(format!("ops16-{marker}@example.com"))
        .fetch_one(&pool)
        .await
        .unwrap();
        let item: Uuid = sqlx::query_scalar(
            "INSERT INTO request_catalog_items (code, name, active) VALUES ($1, 'ops16 item', TRUE) RETURNING id",
        )
        .bind(format!("OPS16-{marker}"))
        .fetch_one(&pool)
        .await
        .unwrap();

        let mut created_ids: Vec<Uuid> = Vec::new();
        for round in 0..5 {
            let (s1, s2) = (state.clone(), state.clone());
            let (m1, m2) = (marker.clone(), marker.clone());
            let h1 = tokio::spawn(async move {
                create_request(
                    State(s1),
                    Extension(requester),
                    Json(input(item, format!("ops16 a {m1}-{round}"))),
                )
                .await
            });
            let h2 = tokio::spawn(async move {
                create_request(
                    State(s2),
                    Extension(requester),
                    Json(input(item, format!("ops16 b {m2}-{round}"))),
                )
                .await
            });
            let (r1, r2) = (h1.await.unwrap(), h2.await.unwrap());
            let (_, Json(req1)) =
                r1.unwrap_or_else(|e| panic!("round {round} create A failed: {e:?}"));
            let (_, Json(req2)) =
                r2.unwrap_or_else(|e| panic!("round {round} create B failed: {e:?}"));
            assert_ne!(
                req1.request_number, req2.request_number,
                "round {round}: concurrent creates must not share a number"
            );
            created_ids.push(req1.id);
            created_ids.push(req2.id);
        }

        sqlx::query("DELETE FROM notifications WHERE ref_id = ANY($1)")
            .bind(&created_ids)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("DELETE FROM audit_logs WHERE target_id = ANY($1)")
            .bind(&created_ids)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("DELETE FROM service_requests WHERE id = ANY($1)")
            .bind(&created_ids)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("DELETE FROM request_catalog_items WHERE id = $1")
            .bind(item)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("DELETE FROM users WHERE id = $1")
            .bind(requester)
            .execute(&pool)
            .await
            .unwrap();
    }
}
