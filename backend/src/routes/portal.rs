// Employee self-service portal (Opus B5, issue #446).
//
// Every handler except `portal_apps` scopes by the SESSION user
// (`Extension(actor_id)` from `require_auth`) — a client-supplied user id
// is never trusted: the ticket create body may carry a forged
// `requester_id`, which is parsed and then ignored (the requester is
// always the caller). Cross-user reads return empty results / 404, never
// another user's rows. Exception: `portal_apps` (`GET /apps`, F12 prep
// #474) is the any-authenticated catalogue behind the `require_auth` nest
// layer — it takes no actor and returns the whole active-license +
// discovered-app catalogue (filtered by `q` when given).

use axum::extract::{Extension, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

use crate::db::AppState;
use crate::models::{Asset, CreateTicketRequest, LicenseAllocation, OnboardingTask, Ticket};

use super::{AppError, UuidPath};

pub fn router() -> Router<AppState> {
    // Any authenticated user (the api_router `require_auth` layer gates the
    // whole nest); self-scoping happens per-handler on `actor_id`.
    Router::new()
        .route("/summary", get(summary))
        .route("/assets", get(my_assets))
        .route("/licenses", get(my_licenses))
        .route("/licenses/{id}/release", post(release_seat))
        .route("/tickets", post(create_portal_ticket))
        .route("/tickets/{id}/status", patch(portal_ticket_status))
        .route("/team", get(team))
        .route("/apps", get(portal_apps))
}

/// One of my active seats, flattened with its license summary (shared by
/// `/summary` seats and `/licenses` mine so the shapes can't drift).
#[derive(Debug, Serialize, sqlx::FromRow)]
struct MySeat {
    pub license_id: Uuid,
    pub name: String,
    pub vendor: Option<String>,
    pub license_type: String,
    pub cost_per_seat: Option<f64>,
    pub currency: String,
    pub assigned_at: DateTime<Utc>,
    pub last_used_at: Option<DateTime<Utc>>,
}

async fn fetch_my_seats(pool: &sqlx::PgPool, me: Uuid) -> Result<Vec<MySeat>, AppError> {
    let seats = sqlx::query_as::<_, MySeat>(
        "SELECT a.license_id, l.name, l.vendor, l.license_type, l.cost_per_seat, \
                l.currency, a.assigned_at, a.last_used_at \
         FROM license_allocations a JOIN licenses l ON l.id = a.license_id \
         WHERE a.user_id = $1 AND a.revoked_at IS NULL ORDER BY l.name",
    )
    .bind(me)
    .fetch_all(pool)
    .await?;
    Ok(seats)
}

#[derive(Debug, Serialize, sqlx::FromRow)]
struct RecentTicket {
    pub id: Uuid,
    pub ticket_number: String,
    pub title: String,
    pub status: String,
    pub priority: String,
    pub updated_at: DateTime<Utc>,
}

/// The caller's current onboarding/offboarding event (matched by email,
/// latest open event first) with its tasks, or `None`.
async fn fetch_my_onboarding(
    pool: &sqlx::PgPool,
    email: &str,
) -> Result<Option<serde_json::Value>, AppError> {
    let event: Option<(Uuid, String, Option<NaiveDate>)> = sqlx::query_as(
        "SELECT id, event_type, start_date FROM onboarding_events \
         WHERE LOWER(person_email) = LOWER($1) \
         ORDER BY CASE WHEN status = 'OPEN' THEN 0 ELSE 1 END, created_at DESC LIMIT 1",
    )
    .bind(email)
    .fetch_optional(pool)
    .await?;
    let Some((event_id, event_type, start_date)) = event else {
        return Ok(None);
    };
    let tasks = sqlx::query_as::<_, OnboardingTask>(
        "SELECT t.id, t.event_id, t.title, t.category, t.due_date, t.status, t.asset_id, \
                t.license_id, t.note, t.completed_by, t.completed_at, t.created_at, \
                a.asset_tag \
         FROM onboarding_tasks t LEFT JOIN assets a ON a.id = t.asset_id \
         WHERE t.event_id = $1 ORDER BY t.created_at ASC",
    )
    .bind(event_id)
    .fetch_all(pool)
    .await?;
    Ok(Some(
        json!({ "event_type": event_type, "start_date": start_date, "tasks": tasks }),
    ))
}

/// GET /api/v1/portal/summary — everything the portal Home page needs.
async fn summary(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
) -> Result<Json<serde_json::Value>, AppError> {
    let pool = &state.pool;
    let me: Option<(Uuid, String, String, String)> =
        sqlx::query_as("SELECT id, name, email, department FROM users WHERE id = $1")
            .bind(actor_id)
            .fetch_optional(pool)
            .await?;
    let Some((my_id, my_name, my_email, my_department)) = me else {
        return Err(AppError::not_found("user not found"));
    };

    let devices = sqlx::query_as::<_, Asset>(
        &format!(
            "{} WHERE a.assigned_to_user_id = $1 AND a.status != 'RETIRED' ORDER BY a.asset_tag",
            super::assets::ASSET_SELECT
        ),
    )
    .bind(actor_id)
    .fetch_all(pool)
    .await?;

    let seats = fetch_my_seats(pool, actor_id).await?;

    let open_requests: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM tickets WHERE requester_id = $1 \
         AND status IN ('OPEN', 'IN_PROGRESS')",
    )
    .bind(actor_id)
    .fetch_one(pool)
    .await?;

    let recent_tickets = sqlx::query_as::<_, RecentTicket>(
        "SELECT id, ticket_number, title, status, priority, updated_at FROM tickets \
         WHERE requester_id = $1 ORDER BY updated_at DESC, created_at DESC LIMIT 10",
    )
    .bind(actor_id)
    .fetch_all(pool)
    .await?;

    let onboarding = fetch_my_onboarding(pool, &my_email).await?;

    Ok(Json(json!({
        "user": { "id": my_id, "name": my_name, "email": my_email, "department": my_department },
        "devices": devices,
        "seats": seats,
        "open_requests": open_requests,
        "recent_tickets": recent_tickets,
        "onboarding": onboarding,
    })))
}

/// GET /api/v1/portal/assets — my active assets (same shape as `/assets/{id}`).
async fn my_assets(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
) -> Result<Json<Vec<Asset>>, AppError> {
    let assets = sqlx::query_as::<_, Asset>(
        &format!(
            "{} WHERE a.assigned_to_user_id = $1 AND a.status != 'RETIRED' ORDER BY a.asset_tag",
            super::assets::ASSET_SELECT
        ),
    )
    .bind(actor_id)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(assets))
}

#[derive(Debug, Serialize, sqlx::FromRow)]
struct CatalogueLicense {
    pub id: Uuid,
    pub name: String,
    pub vendor: Option<String>,
    pub license_type: String,
    pub seats_total: i32,
    pub seats_used: i64,
    pub free_seats: i64,
    pub cost_per_seat: Option<f64>,
    pub currency: String,
    pub pending_request_ticket_id: Option<Uuid>,
}

/// GET /api/v1/portal/licenses — my seats + the requestable catalogue,
/// marking licenses I already have an open seat-request ticket for.
/// Requestable = active AND not expired (`expiry_date` today or later, or
/// NULL) — the workspace expired rule (`expiry_date < CURRENT_DATE`,
/// licenses.rs) inverted. Held seats (`mine`) are NOT expiry-filtered, so
/// giving back an expired licence's seat stays possible.
async fn my_licenses(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
) -> Result<Json<serde_json::Value>, AppError> {
    let pool = &state.pool;
    let mine = fetch_my_seats(pool, actor_id).await?;
    let catalogue = sqlx::query_as::<_, CatalogueLicense>(
        "SELECT l.id, l.name, l.vendor, l.license_type, l.seats_total, \
                (SELECT COUNT(*) FROM license_allocations a \
                 WHERE a.license_id = l.id AND a.revoked_at IS NULL) AS seats_used, \
                (l.seats_total - (SELECT COUNT(*) FROM license_allocations a \
                 WHERE a.license_id = l.id AND a.revoked_at IS NULL))::bigint AS free_seats, \
                l.cost_per_seat, l.currency, \
                (SELECT t.id FROM tickets t \
                 WHERE t.license_id = l.id AND t.requester_id = $1 \
                   AND t.status IN ('OPEN', 'IN_PROGRESS') \
                 ORDER BY t.created_at DESC LIMIT 1) AS pending_request_ticket_id \
         FROM licenses l \
         WHERE l.active = TRUE \
           AND (l.expiry_date IS NULL OR l.expiry_date >= CURRENT_DATE) \
         ORDER BY l.name",
    )
    .bind(actor_id)
    .fetch_all(pool)
    .await?;
    Ok(Json(json!({ "mine": mine, "catalogue": catalogue })))
}

/// POST /api/v1/portal/licenses/{id}/release — revoke MY active seat;
/// 404 when I hold none (another user's seat on the license is untouched).
async fn release_seat(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    UuidPath(license_id): UuidPath<Uuid>,
) -> Result<Json<LicenseAllocation>, AppError> {
    let pool = &state.pool;
    let mut tx = pool.begin().await?;
    let alloc = sqlx::query_as::<_, LicenseAllocation>(
        "UPDATE license_allocations SET revoked_at = NOW() \
         WHERE license_id = $1 AND user_id = $2 AND revoked_at IS NULL \
         RETURNING id, license_id, user_id, assigned_at, revoked_at, \
                   (SELECT name FROM users WHERE id = $2) AS user_name, \
                   (SELECT email FROM users WHERE id = $2) AS user_email",
    )
    .bind(license_id)
    .bind(actor_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(alloc) = alloc else {
        return Err(AppError::not_found("no active seat on this license"));
    };
    let license_name: Option<String> =
        sqlx::query_scalar("SELECT name FROM licenses WHERE id = $1")
            .bind(license_id)
            .fetch_optional(&mut *tx)
            .await?;
    crate::audit::write(
        &mut *tx,
        Some(actor_id),
        "PORTAL_SEAT_RELEASED",
        "license",
        license_id,
        json!({
            "license_id": license_id,
            "license_name": license_name,
            "allocation_id": alloc.id,
        }),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(alloc))
}

#[derive(Debug, Deserialize)]
pub struct PortalCreateTicketRequest {
    pub title: String,
    #[serde(default)]
    pub description: String,
    pub priority: Option<String>,
    pub ticket_type: Option<String>,
    /// Parsed only to be discarded: the requester is ALWAYS the session
    /// user, whatever a client sends here.
    #[serde(default)]
    #[allow(dead_code)]
    pub requester_id: Option<Uuid>,
    #[serde(default, deserialize_with = "crate::models::empty_string_as_none_uuid")]
    pub asset_id: Option<Uuid>,
    #[serde(default, deserialize_with = "crate::models::empty_string_as_none_uuid")]
    pub license_id: Option<Uuid>,
}

/// POST /api/v1/portal/tickets — file a ticket as myself. An optional
/// asset must be MINE (422 otherwise); an optional license must exist
/// (422 via the shared create path). Creation itself reuses
/// `tickets::create_ticket` verbatim (number retry, SLA, audit, notify).
async fn create_portal_ticket(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Extension(role): Extension<String>,
    Json(body): Json<PortalCreateTicketRequest>,
) -> Result<(StatusCode, Json<Ticket>), AppError> {
    if let Some(asset_id) = body.asset_id {
        let mine: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM assets WHERE id = $1 AND assigned_to_user_id = $2)",
        )
        .bind(asset_id)
        .bind(actor_id)
        .fetch_one(&state.pool)
        .await?;
        if !mine {
            return Err(AppError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "asset not found or not assigned to you",
            ));
        }
    }
    // requester_id from the body is deliberately not forwarded (forged
    // requesters are ignored); actor_id is the requester, always.
    let _ = body.requester_id;
    let create_body = CreateTicketRequest {
        title: body.title,
        description: body.description,
        ticket_type: body.ticket_type,
        priority: body.priority,
        requester_id: Some(actor_id),
        assignee_id: None,
        asset_id: body.asset_id,
        license_id: body.license_id,
    };
    super::tickets::create_ticket(
        State(state),
        Extension(actor_id),
        Extension(role),
        Json(create_body),
    )
    .await
}

#[derive(Debug, Deserialize)]
pub struct PortalTicketStatusRequest {
    pub status: String,
}

/// PATCH /api/v1/portal/tickets/{id}/status — requester self-service:
/// RESOLVED = "It's solved now", OPEN = "It came back, reopen". Only the
/// ticket's requester may use it (cross-user → 404, no existence leak) and
/// only targets RESOLVED/OPEN are offered. The transition still goes
/// through the shared whitelist (`allowed_transitions`): RESOLVED is legal
/// only from IN_PROGRESS, OPEN from IN_PROGRESS/RESOLVED/CLOSED — e.g. an
/// OPEN ticket cannot jump straight to RESOLVED (422, same as staff IP).
async fn portal_ticket_status(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    UuidPath(ticket_id): UuidPath<Uuid>,
    Json(body): Json<PortalTicketStatusRequest>,
) -> Result<Json<Ticket>, AppError> {
    let new_status = super::tickets::validate_status_value(&body.status)?;
    if new_status != "RESOLVED" && new_status != "OPEN" {
        return Err(AppError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "portal status actions support RESOLVED (solved) or OPEN (reopen) only",
        ));
    }
    let pool = &state.pool;
    let requester: Option<Uuid> =
        sqlx::query_scalar("SELECT requester_id FROM tickets WHERE id = $1")
            .bind(ticket_id)
            .fetch_optional(pool)
            .await?;
    match requester {
        Some(r) if r == actor_id => {}
        _ => return Err(AppError::not_found("ticket not found")),
    }

    let (updated, old_status) =
        super::tickets::apply_ticket_status_transition(pool, actor_id, ticket_id, &new_status)
            .await?;

    // The actor is the requester, so the only other party to notify is the
    // assignee (mirror of the staff status path's fan-out).
    if let Some(assignee) = updated.assignee_id {
        if assignee != actor_id {
            super::notifications::notify(
                pool,
                assignee,
                "TICKET_STATUS",
                &format!("{} → {}", updated.ticket_number, new_status.replace('_', " ")),
                &format!(
                    "Status of {} changed from {} to {}",
                    updated.title,
                    old_status.replace('_', " "),
                    new_status.replace('_', " ")
                ),
                "ticket",
                ticket_id,
            )
            .await;
        }
    }
    Ok(Json(updated))
}

#[derive(Debug, Clone, Serialize)]
struct NextMove {
    /// Stored onboarding `event_type`: `ONBOARDING` (joins) or
    /// `OFFBOARDING` (leaves) — F12 maps these to its Joins/Leaves chips.
    pub kind: String,
    pub date: Option<NaiveDate>,
}

#[derive(Debug, Serialize)]
struct TeamPerson {
    pub id: Uuid,
    pub name: String,
    pub email: String,
    pub department: String,
    pub role_code: String,
    /// Display name from `roles.name` for `role_code` (fallback: the code
    /// itself when the role row is absent).
    pub role: String,
    /// The single formatted location path (`site / building / floor / room`)
    /// across this person's assigned assets; `None` when they hold no
    /// located asset or their assets sit at more than one distinct path.
    /// (`users` has no site column — this is derived, never invented.)
    pub site: Option<String>,
    /// Their current onboarding/offboarding event (email-matched, latest
    /// open first — the `fetch_my_onboarding` rule), if any.
    pub next_move: Option<NextMove>,
}

#[derive(Debug, Serialize)]
struct ItContact {
    pub id: Uuid,
    pub name: String,
    pub email: String,
    pub role_code: String,
    /// Display name from `roles.name` (fallback: the code).
    pub role: String,
    /// Single formatted location path across assigned assets (see
    /// `TeamPerson::site`); `None` when none or multiple.
    pub site: Option<String>,
    pub next_move: Option<NextMove>,
}

/// GET /api/v1/portal/team — my department's colleagues (excluding me) and
/// the staff-tier IT contacts. Tiering goes through the roles tier module
/// (`tier_of`/`tier_allows_staff`), never literal role strings.
async fn team(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
) -> Result<Json<serde_json::Value>, AppError> {
    let pool = &state.pool;
    let mine: Option<String> =
        sqlx::query_scalar("SELECT department FROM users WHERE id = $1")
            .bind(actor_id)
            .fetch_optional(pool)
            .await?;
    let Some(department) = mine else {
        return Err(AppError::not_found("user not found"));
    };

    // Raw person rows: (id, name, email, role_code, department).
    type PersonRow = (Uuid, String, String, String, String);
    // A blank department must not "match" every other blank-department user.
    let colleague_rows: Vec<PersonRow> = if department.trim().is_empty() {
        Vec::new()
    } else {
        sqlx::query_as(
            "SELECT id, name, email, role, department FROM users \
             WHERE department = $1 AND id != $2 AND active = TRUE ORDER BY name",
        )
        .bind(&department)
        .bind(actor_id)
        .fetch_all(pool)
        .await?
    };

    let candidates = sqlx::query_as::<_, PersonRow>(
        "SELECT id, name, email, role, department FROM users WHERE active = TRUE ORDER BY name",
    )
    .fetch_all(pool)
    .await?;
    let contact_rows: Vec<PersonRow> = candidates
        .into_iter()
        .filter(|(_, _, _, role, _)| {
            crate::roles::tier_allows_staff(crate::roles::tier_of(role).as_deref())
        })
        .collect();

    // Enrichment (F12 prep #474, blueprint row 17): role display names from
    // the roles master, each person's site derived from their assigned
    // assets' locations, and each person's next onboarding/offboarding move.
    let role_names: std::collections::HashMap<String, String> =
        sqlx::query_as::<_, (String, String)>("SELECT code, name FROM roles")
            .fetch_all(pool)
            .await?
            .into_iter()
            .collect();
    let display_role = |code: &str| {
        role_names
            .get(code)
            .cloned()
            .unwrap_or_else(|| code.to_string())
    };

    let person_ids: Vec<Uuid> = colleague_rows
        .iter()
        .chain(&contact_rows)
        .map(|(id, ..)| *id)
        .collect();
    let site_rows: Vec<(Uuid, String)> = sqlx::query_as(
        "SELECT a.assigned_to_user_id, \
                concat_ws(' / ', NULLIF(l.site, ''), NULLIF(l.building, ''), \
                                   NULLIF(l.floor, ''), NULLIF(l.room, '')) \
         FROM assets a JOIN locations l ON l.id = a.location_id \
         WHERE a.assigned_to_user_id = ANY($1::uuid[]) AND a.status != 'RETIRED'",
    )
    .bind(&person_ids)
    .fetch_all(pool)
    .await?;
    // Single distinct non-empty path per person; a second distinct path
    // collapses the entry to None (multi-site people show no single site).
    let mut sites: std::collections::HashMap<Uuid, Option<String>> =
        std::collections::HashMap::new();
    for (uid, path) in site_rows {
        if path.is_empty() {
            continue;
        }
        match sites.entry(uid) {
            std::collections::hash_map::Entry::Vacant(e) => {
                e.insert(Some(path));
            }
            std::collections::hash_map::Entry::Occupied(mut e) => {
                if e.get().as_deref() != Some(path.as_str()) {
                    e.insert(None);
                }
            }
        }
    }

    let emails: Vec<String> = colleague_rows
        .iter()
        .chain(&contact_rows)
        .map(|(_, _, email, ..)| email.to_lowercase())
        .collect();
    let move_rows: Vec<(String, String, Option<NaiveDate>)> = sqlx::query_as(
        "SELECT LOWER(person_email), event_type, start_date FROM onboarding_events \
         WHERE LOWER(person_email) = ANY($1::text[]) \
         ORDER BY CASE WHEN status = 'OPEN' THEN 0 ELSE 1 END, created_at DESC",
    )
    .bind(&emails)
    .fetch_all(pool)
    .await?;
    let mut moves: std::collections::HashMap<String, NextMove> =
        std::collections::HashMap::new();
    for (email, kind, date) in move_rows {
        moves.entry(email).or_insert(NextMove { kind, date });
    }

    // (`moves.get(..).cloned()`, never `remove`: a staff colleague appears in
    // BOTH lists and must carry the move in each.)
    let colleagues: Vec<TeamPerson> = colleague_rows
        .into_iter()
        .map(|(id, name, email, role_code, dept)| TeamPerson {
            site: sites.get(&id).cloned().flatten(),
            next_move: moves.get(&email.to_lowercase()).cloned(),
            role: display_role(&role_code),
            id,
            name,
            email,
            department: dept,
            role_code,
        })
        .collect();
    let it_contacts: Vec<ItContact> = contact_rows
        .into_iter()
        .map(|(id, name, email, role_code, _dept)| ItContact {
            site: sites.get(&id).cloned().flatten(),
            next_move: moves.get(&email.to_lowercase()).cloned(),
            role: display_role(&role_code),
            id,
            name,
            email,
            role_code,
        })
        .collect();

    Ok(Json(json!({
        "department": department,
        "colleagues": colleagues,
        "it_contacts": it_contacts,
    })))
}

#[derive(Debug, Deserialize)]
pub struct PortalAppsQuery {
    pub q: Option<String>,
}

/// GET /api/v1/portal/apps?q= — the employee "Can I use this app?" catalogue
/// (F12 prep #474). Unlike `GET /apps/check` (B1), an empty/missing `q`
/// returns the WHOLE catalogue — active licenses (verdict YES) + every
/// discovered app (verdict by status) — because the portal page lists
/// everything before the employee types. Rows/verdicts come from the shared
/// `apps::fetch_app_checks` read (`// TRANSLATION`: same business rule, wider
/// cap); `/apps` list stays staff-tier and `/apps/check` keeps its
/// empty→`[]` contract untouched.
async fn portal_apps(
    State(state): State<AppState>,
    Query(q): Query<PortalAppsQuery>,
) -> Result<Json<Vec<super::apps::AppCheckResult>>, AppError> {
    let needle = q.q.as_deref().unwrap_or("").trim();
    let rows = super::apps::fetch_app_checks(&state.pool, needle, 500).await?;
    Ok(Json(rows))
}

// ── Tests (B5 #446) ──────────────────────────────────────────────────────────
// DB-backed (TEST_DATABASE_URL skip pattern, uuid-unique markers): handler
// level for the self-scoping matrices, real-router for the auth gates.
#[cfg(test)]
mod tests {
    use super::*;
    use crate::routes::UuidPath;
    use axum::response::IntoResponse;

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
                eprintln!("portal (b5): skipping — no test DB at {url} ({e})");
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

    async fn mk_user(
        pool: &sqlx::PgPool,
        marker: &str,
        label: &str,
        role: &str,
        department: &str,
        active: bool,
    ) -> Uuid {
        sqlx::query_scalar(
            "INSERT INTO users (name, email, role, department, password_hash, active) \
             VALUES ($1, $2, $3, $4, 'test-hash', $5) RETURNING id",
        )
        .bind(format!("b5-{label}-{marker}"))
        .bind(format!("b5-{label}-{marker}@example.com"))
        .bind(role)
        .bind(department)
        .bind(active)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    async fn mk_asset(
        pool: &sqlx::PgPool,
        marker: &str,
        label: &str,
        assigned: Option<Uuid>,
        status: &str,
    ) -> Uuid {
        sqlx::query_scalar(
            "INSERT INTO assets (asset_tag, name, category, serial_number, status, assigned_to_user_id) \
             VALUES ($1, $2, 'LAPTOP', $3, $4, $5) RETURNING id",
        )
        .bind(format!("B5-{marker}-{label}"))
        .bind(format!("b5 asset {label} {marker}"))
        .bind(format!("B5SN-{marker}-{label}"))
        .bind(status)
        .bind(assigned)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    async fn mk_license(
        pool: &sqlx::PgPool,
        marker: &str,
        label: &str,
        seats_total: i32,
    ) -> Uuid {
        sqlx::query_scalar(
            "INSERT INTO licenses (name, vendor, license_type, seats_total, active) \
             VALUES ($1, 'B5Vendor', 'SUBSCRIPTION', $2, TRUE) RETURNING id",
        )
        .bind(format!("b5 lic {label} {marker}"))
        .bind(seats_total)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    /// Licence with an expiry offset in days from CURRENT_DATE (None = no
    /// expiry). SQL-side arithmetic so the boundary is the DB's today.
    async fn mk_license_expiry(
        pool: &sqlx::PgPool,
        marker: &str,
        label: &str,
        seats_total: i32,
        expiry_offset_days: Option<i32>,
        active: bool,
    ) -> Uuid {
        sqlx::query_scalar(
            "INSERT INTO licenses (name, vendor, license_type, seats_total, expiry_date, active) \
             VALUES ($1, 'B5Vendor', 'SUBSCRIPTION', $2, \
                     CASE WHEN $3::int IS NULL THEN NULL ELSE CURRENT_DATE + $3 END, $4) \
             RETURNING id",
        )
        .bind(format!("b5 lic {label} {marker}"))
        .bind(seats_total)
        .bind(expiry_offset_days)
        .bind(active)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    async fn mk_ticket(
        pool: &sqlx::PgPool,
        marker: &str,
        label: &str,
        requester: Uuid,
        status: &str,
        license_id: Option<Uuid>,
    ) -> Uuid {
        sqlx::query_scalar(
            "INSERT INTO tickets (ticket_number, title, description, ticket_type, priority, status, source, requester_id, license_id) \
             VALUES ($1, $2, 'd', 'INCIDENT', 'MEDIUM', $3, 'PORTAL', $4, $5) RETURNING id",
        )
        .bind(format!("B5T-{marker}-{label}"))
        .bind(format!("b5 ticket {label} {marker}"))
        .bind(status)
        .bind(requester)
        .bind(license_id)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    async fn cleanup(pool: &sqlx::PgPool, marker: &str, license_ids: &[Uuid]) {
        let pat = format!("%{marker}%");
        sqlx::query("DELETE FROM ticket_comments WHERE ticket_id IN (SELECT id FROM tickets WHERE ticket_number LIKE $1)")
            .bind(&pat).execute(pool).await.ok();
        sqlx::query("DELETE FROM notifications WHERE ref_id IN (SELECT id FROM tickets WHERE ticket_number LIKE $1)")
            .bind(&pat).execute(pool).await.ok();
        sqlx::query("DELETE FROM audit_logs WHERE target_id = ANY($1::uuid[]) OR actor_id IN (SELECT id FROM users WHERE email LIKE $2)")
            .bind(license_ids).bind(format!("b5-%-{marker}@example.com")).execute(pool).await.ok();
        sqlx::query("DELETE FROM tickets WHERE ticket_number LIKE $1")
            .bind(&pat).execute(pool).await.ok();
        sqlx::query("DELETE FROM license_allocations WHERE license_id = ANY($1::uuid[])")
            .bind(license_ids).execute(pool).await.ok();
        sqlx::query("DELETE FROM licenses WHERE id = ANY($1::uuid[])")
            .bind(license_ids).execute(pool).await.ok();
        sqlx::query("DELETE FROM onboarding_events WHERE person_email LIKE $1")
            .bind(format!("%{marker}@example.com")).execute(pool).await.ok();
        sqlx::query("DELETE FROM assets WHERE asset_tag LIKE $1")
            .bind(&pat).execute(pool).await.ok();
        sqlx::query("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)")
            .bind(format!("%{marker}@example.com")).execute(pool).await.ok();
        sqlx::query("DELETE FROM users WHERE email LIKE $1")
            .bind(format!("%{marker}@example.com")).execute(pool).await.ok();
    }

    #[tokio::test]
    async fn summary_and_assets_are_self_scoped() {
        let Some(pool) = test_pool().await else { return };
        let state = test_state(pool.clone());
        let marker = Uuid::new_v4().simple().to_string();
        let a = mk_user(&pool, &marker, "a", "EMPLOYEE", "ENG", true).await;
        let b = mk_user(&pool, &marker, "b", "EMPLOYEE", "ENG", true).await;
        let asset_a = mk_asset(&pool, &marker, "aa", Some(a), "ASSIGNED").await;
        let _asset_a_retired = mk_asset(&pool, &marker, "ar", Some(a), "RETIRED").await;
        let asset_b = mk_asset(&pool, &marker, "bb", Some(b), "ASSIGNED").await;
        let lic_a = mk_license(&pool, &marker, "la", 5).await;
        let lic_b = mk_license(&pool, &marker, "lb", 5).await;
        for (lic, user) in [(lic_a, a), (lic_b, b)] {
            sqlx::query("INSERT INTO license_allocations (license_id, user_id) VALUES ($1, $2)")
                .bind(lic).bind(user).execute(&pool).await.unwrap();
        }
        let ticket_a = mk_ticket(&pool, &marker, "ta", a, "OPEN", None).await;
        let _ticket_a_done = mk_ticket(&pool, &marker, "td", a, "RESOLVED", None).await;
        let ticket_b = mk_ticket(&pool, &marker, "tb", b, "OPEN", None).await;
        // Onboarding event for A only (matched by email).
        let a_email: String = sqlx::query_scalar("SELECT email FROM users WHERE id = $1")
            .bind(a).fetch_one(&pool).await.unwrap();
        let event_id: Uuid = sqlx::query_scalar(
            "INSERT INTO onboarding_events (event_type, person_name, person_email, start_date) \
             VALUES ('ONBOARDING', 'New Joiner', $1, CURRENT_DATE) RETURNING id",
        )
        .bind(&a_email).fetch_one(&pool).await.unwrap();
        sqlx::query("INSERT INTO onboarding_tasks (event_id, title, category) VALUES ($1, $2, 'ACCESS')")
            .bind(event_id).bind(format!("b5 task {marker}")).execute(&pool).await.unwrap();

        let Json(v) = summary(State(state.clone()), Extension(a)).await.unwrap();
        assert_eq!(v["user"]["id"], json!(a.to_string()));
        let device_ids: Vec<String> = v["devices"].as_array().unwrap().iter()
            .map(|d| d["id"].as_str().unwrap().to_string()).collect();
        assert_eq!(device_ids, vec![asset_a.to_string()], "A sees only own non-retired device");
        assert!(!device_ids.contains(&asset_b.to_string()));
        assert_eq!(v["seats"].as_array().unwrap().len(), 1);
        assert_eq!(v["seats"][0]["license_id"], json!(lic_a.to_string()));
        assert_eq!(v["open_requests"], json!(1), "only A's OPEN ticket counts");
        let recent: Vec<String> = v["recent_tickets"].as_array().unwrap().iter()
            .map(|t| t["id"].as_str().unwrap().to_string()).collect();
        assert!(recent.contains(&ticket_a.to_string()));
        assert!(!recent.contains(&ticket_b.to_string()), "B's ticket must not leak");
        assert_eq!(v["onboarding"]["event_type"], json!("ONBOARDING"));
        assert_eq!(v["onboarding"]["tasks"].as_array().unwrap().len(), 1);
        assert!(v["onboarding"]["tasks"][0]["title"].as_str().unwrap().contains(&marker));

        let Json(vb) = summary(State(state.clone()), Extension(b)).await.unwrap();
        assert!(vb["onboarding"].is_null(), "event is A's, not B's");
        assert_eq!(vb["seats"][0]["license_id"], json!(lic_b.to_string()));

        let Json(assets) = my_assets(State(state), Extension(a)).await.unwrap();
        assert_eq!(assets.len(), 1);
        assert_eq!(assets[0].id, asset_a);

        cleanup(&pool, &marker, &[lic_a, lic_b]).await;
    }

    #[tokio::test]
    async fn portal_licenses_pending_and_release_self_scoped() {
        let Some(pool) = test_pool().await else { return };
        let state = test_state(pool.clone());
        let marker = Uuid::new_v4().simple().to_string();
        let a = mk_user(&pool, &marker, "a", "EMPLOYEE", "ENG", true).await;
        let b = mk_user(&pool, &marker, "b", "EMPLOYEE", "ENG", true).await;
        let lic = mk_license(&pool, &marker, "shared", 5).await;
        for user in [a, b] {
            sqlx::query("INSERT INTO license_allocations (license_id, user_id) VALUES ($1, $2)")
                .bind(lic).bind(user).execute(&pool).await.unwrap();
        }
        let ticket_a = mk_ticket(&pool, &marker, "pa", a, "OPEN", Some(lic)).await;
        let ticket_b = mk_ticket(&pool, &marker, "pb", b, "OPEN", Some(lic)).await;

        let Json(va) = my_licenses(State(state.clone()), Extension(a)).await.unwrap();
        assert_eq!(va["mine"].as_array().unwrap().len(), 1);
        let cat_a = va["catalogue"].as_array().unwrap().iter()
            .find(|c| c["id"] == json!(lic.to_string())).expect("catalogue row");
        assert_eq!(cat_a["pending_request_ticket_id"], json!(ticket_a.to_string()));
        assert_eq!(cat_a["seats_used"], json!(2));
        assert_eq!(cat_a["free_seats"], json!(3));

        let Json(vb) = my_licenses(State(state.clone()), Extension(b)).await.unwrap();
        let cat_b = vb["catalogue"].as_array().unwrap().iter()
            .find(|c| c["id"] == json!(lic.to_string())).expect("catalogue row");
        assert_eq!(cat_b["pending_request_ticket_id"], json!(ticket_b.to_string()));

        // Release revokes ONLY mine.
        let Json(alloc) = release_seat(State(state.clone()), Extension(a), UuidPath(lic)).await.unwrap();
        assert_eq!(alloc.user_id, a);
        let (a_revoked, b_revoked): (bool, bool) = sqlx::query_as(
            "SELECT bool_and(revoked_at IS NOT NULL) FILTER (WHERE user_id = $2), \
                    bool_and(revoked_at IS NOT NULL) FILTER (WHERE user_id = $3) \
             FROM license_allocations WHERE license_id = $1",
        )
        .bind(lic).bind(a).bind(b).fetch_one(&pool).await.unwrap();
        assert!(a_revoked, "A's seat revoked");
        assert!(!b_revoked, "B's seat must stay active");
        let audits: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM audit_logs WHERE action = 'PORTAL_SEAT_RELEASED' AND actor_id = $1 AND target_id = $2",
        )
        .bind(a).bind(lic).fetch_one(&pool).await.unwrap();
        assert_eq!(audits, 1);

        let err = release_seat(State(state.clone()), Extension(a), UuidPath(lic)).await.unwrap_err();
        assert_eq!(err.status, StatusCode::NOT_FOUND, "second release: no active seat");

        cleanup(&pool, &marker, &[lic]).await;
    }

    /// Expired licences are never offered for request: the catalogue keeps
    /// licences expiring TODAY (still requestable that day), in the future,
    /// and with no expiry — but drops one that expired yesterday (and any
    /// inactive licence). Matches the workspace expired rule
    /// (`expiry_date < CURRENT_DATE`, licenses.rs). My held seat on the
    /// expired licence still shows under `mine` (give-back stays possible);
    /// only the requestable catalogue excludes it.
    #[tokio::test]
    async fn portal_licenses_catalogue_expiry_boundary() {
        let Some(pool) = test_pool().await else { return };
        let state = test_state(pool.clone());
        let marker = Uuid::new_v4().simple().to_string();
        let a = mk_user(&pool, &marker, "a", "EMPLOYEE", "ENG", true).await;
        let expired = mk_license_expiry(&pool, &marker, "yday", 5, Some(-1), true).await;
        let today = mk_license_expiry(&pool, &marker, "today", 5, Some(0), true).await;
        let future = mk_license_expiry(&pool, &marker, "future", 5, Some(30), true).await;
        let no_expiry = mk_license_expiry(&pool, &marker, "noexp", 5, None, true).await;
        let inactive = mk_license_expiry(&pool, &marker, "inact", 5, Some(30), false).await;
        // A holds a seat on the expired licence; B holds 2 seats on today's.
        let b = mk_user(&pool, &marker, "b", "EMPLOYEE", "ENG", true).await;
        sqlx::query("INSERT INTO license_allocations (license_id, user_id) VALUES ($1, $2)")
            .bind(expired).bind(a).execute(&pool).await.unwrap();
        let c = mk_user(&pool, &marker, "c", "EMPLOYEE", "ENG", true).await;
        for user in [b, c] {
            sqlx::query("INSERT INTO license_allocations (license_id, user_id) VALUES ($1, $2)")
                .bind(today).bind(user).execute(&pool).await.unwrap();
        }

        let Json(v) = my_licenses(State(state.clone()), Extension(a)).await.unwrap();
        let cat_ids: Vec<String> = v["catalogue"].as_array().unwrap().iter()
            .filter(|r| r["name"].as_str().unwrap_or_default().contains(&marker))
            .map(|r| r["id"].as_str().unwrap().to_string()).collect();
        assert!(cat_ids.contains(&today.to_string()), "expires today = still requestable: {cat_ids:?}");
        assert!(cat_ids.contains(&future.to_string()), "future expiry requestable: {cat_ids:?}");
        assert!(cat_ids.contains(&no_expiry.to_string()), "no expiry requestable: {cat_ids:?}");
        assert!(!cat_ids.contains(&expired.to_string()), "expired yesterday must never be offered: {cat_ids:?}");
        assert!(!cat_ids.contains(&inactive.to_string()), "inactive licence excluded: {cat_ids:?}");
        // Seat counts ride the same query: today's row counts its 2 holders.
        let today_row = v["catalogue"].as_array().unwrap().iter()
            .find(|r| r["id"] == json!(today.to_string())).expect("today catalogue row");
        assert_eq!(today_row["seats_used"], json!(2));
        assert_eq!(today_row["free_seats"], json!(3));
        // Held seat on the expired licence remains in `mine` (give-back).
        let mine = v["mine"].as_array().unwrap();
        assert!(mine.iter().any(|s| s["license_id"] == json!(expired.to_string())),
            "held seat on expired licence stays in mine: {mine:?}");

        // The portal Apps catalogue must not verdict an expired licence YES.
        let Json(apps) = portal_apps(
            State(state), Query(PortalAppsQuery { q: Some(marker.clone()) }),
        ).await.unwrap();
        let app_names: Vec<String> = apps.iter().map(|r| r.name.clone()).collect();
        assert!(app_names.iter().any(|n| n.contains("today") && n.contains(&marker)),
            "today licence in portal apps: {app_names:?}");
        assert!(!app_names.iter().any(|n| n.contains("yday")),
            "expired licence absent from portal apps: {app_names:?}");

        cleanup(&pool, &marker, &[expired, today, future, no_expiry, inactive]).await;
    }

    #[tokio::test]
    async fn portal_create_ticket_ignores_forged_requester_and_validates() {
        let Some(pool) = test_pool().await else { return };
        let state = test_state(pool.clone());
        let marker = Uuid::new_v4().simple().to_string();
        let a = mk_user(&pool, &marker, "a", "EMPLOYEE", "ENG", true).await;
        let b = mk_user(&pool, &marker, "b", "EMPLOYEE", "ENG", true).await;
        let asset_a = mk_asset(&pool, &marker, "ca", Some(a), "ASSIGNED").await;
        let asset_b = mk_asset(&pool, &marker, "cb", Some(b), "ASSIGNED").await;
        let lic = mk_license(&pool, &marker, "cl", 5).await;

        let body = |asset_id, license_id| PortalCreateTicketRequest {
            title: format!("b5 portal ticket {marker}"),
            description: "help".to_string(),
            priority: None,
            ticket_type: None,
            requester_id: Some(b), // forged — must be ignored
            asset_id,
            license_id,
        };
        let (code, Json(created)) = create_portal_ticket(
            State(state.clone()), Extension(a), Extension("EMPLOYEE".to_string()),
            Json(body(Some(asset_a), Some(lic))),
        ).await.expect("portal create must succeed");
        assert_eq!(code, StatusCode::CREATED);
        assert_eq!(created.requester_id, a, "forged requester ignored");
        assert_eq!(created.asset_id, Some(asset_a));
        assert_eq!(created.license_id, Some(lic));
        assert_eq!(created.status, "OPEN");

        // Another user's asset → 422.
        let err = create_portal_ticket(
            State(state.clone()), Extension(a), Extension("EMPLOYEE".to_string()),
            Json(body(Some(asset_b), None)),
        ).await.unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert!(err.message.contains("not assigned to you"), "message: {}", err.message);

        // Nonexistent license → 422.
        let err = create_portal_ticket(
            State(state.clone()), Extension(a), Extension("EMPLOYEE".to_string()),
            Json(body(None, Some(Uuid::new_v4()))),
        ).await.unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert!(err.message.contains("license not found"), "message: {}", err.message);

        cleanup(&pool, &marker, &[lic]).await;
    }

    #[tokio::test]
    async fn portal_status_actions_scope_and_whitelist() {
        let Some(pool) = test_pool().await else { return };
        let state = test_state(pool.clone());
        let marker = Uuid::new_v4().simple().to_string();
        let a = mk_user(&pool, &marker, "a", "EMPLOYEE", "ENG", true).await;
        let b = mk_user(&pool, &marker, "b", "EMPLOYEE", "ENG", true).await;
        let t_prog = mk_ticket(&pool, &marker, "prog", a, "IN_PROGRESS", None).await;
        let t_open = mk_ticket(&pool, &marker, "open", a, "OPEN", None).await;
        let t_b = mk_ticket(&pool, &marker, "bt", b, "IN_PROGRESS", None).await;

        let status_body = |s: &str| PortalTicketStatusRequest { status: s.to_string() };

        // IN_PROGRESS → RESOLVED ("It's solved now") is legal.
        let Json(t) = portal_ticket_status(State(state.clone()), Extension(a), UuidPath(t_prog), Json(status_body("RESOLVED"))).await.unwrap();
        assert_eq!(t.status, "RESOLVED");
        let audits: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM audit_logs WHERE action = 'TICKET_STATUS' AND actor_id = $1 AND target_id = $2",
        ).bind(a).bind(t_prog).fetch_one(&pool).await.unwrap();
        assert_eq!(audits, 1, "status audit = timeline entry");

        // RESOLVED → OPEN ("It came back, reopen") is legal.
        let Json(t) = portal_ticket_status(State(state.clone()), Extension(a), UuidPath(t_prog), Json(status_body("OPEN"))).await.unwrap();
        assert_eq!(t.status, "OPEN");

        // OPEN → RESOLVED skips a whitelist hop → 422 (whitelist untouched).
        let err = portal_ticket_status(State(state.clone()), Extension(a), UuidPath(t_open), Json(status_body("RESOLVED"))).await.unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert!(err.message.contains("illegal status transition"), "message: {}", err.message);

        // Cross-user → 404 (no existence leak).
        let err = portal_ticket_status(State(state.clone()), Extension(a), UuidPath(t_b), Json(status_body("RESOLVED"))).await.unwrap_err();
        assert_eq!(err.status, StatusCode::NOT_FOUND);

        // Only RESOLVED/OPEN targets are offered on the portal.
        let err = portal_ticket_status(State(state.clone()), Extension(a), UuidPath(t_open), Json(status_body("IN_PROGRESS"))).await.unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert!(err.message.contains("RESOLVED (solved) or OPEN"), "message: {}", err.message);

        cleanup(&pool, &marker, &[]).await;
    }

    #[tokio::test]
    async fn portal_team_scoping_and_tier_contacts() {
        let Some(pool) = test_pool().await else { return };
        let state = test_state(pool.clone());
        let marker = Uuid::new_v4().simple().to_string();
        let a = mk_user(&pool, &marker, "a", "EMPLOYEE", "ENG", true).await;
        let b = mk_user(&pool, &marker, "b", "EMPLOYEE", "ENG", true).await;
        let c = mk_user(&pool, &marker, "c", "EMPLOYEE", "HR", true).await;
        let staff = mk_user(&pool, &marker, "staff", "AGENT", "HR", true).await;
        let admin = mk_user(&pool, &marker, "admin", "ADMIN", "IT", true).await;
        let inactive_staff = mk_user(&pool, &marker, "idead", "AGENT", "ENG", false).await;

        // Enrichment seeds (#474 row 17): B's single located asset → site;
        // admin's two locations → site null (multi-site); B has an open
        // OFFBOARDING move; staff has none.
        let loc1: Uuid = sqlx::query_scalar(
            "INSERT INTO locations (site, building) VALUES ($1, 'B1') RETURNING id",
        )
        .bind(format!("F12Site-{marker}"))
        .fetch_one(&pool)
        .await
        .unwrap();
        let loc2: Uuid = sqlx::query_scalar(
            "INSERT INTO locations (site, building) VALUES ($1, 'B2') RETURNING id",
        )
        .bind(format!("F12Other-{marker}"))
        .fetch_one(&pool)
        .await
        .unwrap();
        let asset_b = mk_asset(&pool, &marker, "tb1", Some(b), "ASSIGNED").await;
        sqlx::query("UPDATE assets SET location_id = $1 WHERE id = $2")
            .bind(loc1).bind(asset_b).execute(&pool).await.unwrap();
        let asset_admin1 = mk_asset(&pool, &marker, "ta1", Some(admin), "ASSIGNED").await;
        let asset_admin2 = mk_asset(&pool, &marker, "ta2", Some(admin), "ASSIGNED").await;
        sqlx::query("UPDATE assets SET location_id = $1 WHERE id = ANY($2::uuid[])")
            .bind(loc1).bind([asset_admin1]).execute(&pool).await.unwrap();
        sqlx::query("UPDATE assets SET location_id = $1 WHERE id = $2")
            .bind(loc2).bind(asset_admin2).execute(&pool).await.unwrap();
        let b_email: String = sqlx::query_scalar("SELECT email FROM users WHERE id = $1")
            .bind(b).fetch_one(&pool).await.unwrap();
        sqlx::query(
            "INSERT INTO onboarding_events (event_type, person_name, person_email, start_date) \
             VALUES ('OFFBOARDING', 'Leaver', $1, '2099-01-01')",
        )
        .bind(&b_email).execute(&pool).await.unwrap();

        let Json(v) = team(State(state), Extension(a)).await.unwrap();
        assert_eq!(v["department"], json!("ENG"));
        let ids = |key: &str| -> Vec<String> {
            v[key].as_array().unwrap().iter()
                .map(|p| p["id"].as_str().unwrap().to_string()).collect()
        };
        let colleagues = ids("colleagues");
        assert!(colleagues.contains(&b.to_string()), "same-dept colleague listed");
        assert!(!colleagues.contains(&a.to_string()), "self excluded");
        assert!(!colleagues.contains(&c.to_string()), "other department excluded");
        assert!(!colleagues.contains(&inactive_staff.to_string()), "inactive excluded");
        let contacts = ids("it_contacts");
        assert!(contacts.contains(&staff.to_string()), "staff tier is an IT contact");
        assert!(contacts.contains(&admin.to_string()), "admin tier is an IT contact");
        assert!(!contacts.contains(&a.to_string()));
        assert!(!contacts.contains(&inactive_staff.to_string()));

        // Enrichment (#474 row 17): role display names come from `roles`;
        // site is the single located asset path (multi-site → null);
        // next_move is the email-matched open event.
        let by_id = |key: &str, id: Uuid| {
            v[key].as_array().unwrap().iter()
                .find(|p| p["id"] == json!(id.to_string()))
                .unwrap_or_else(|| panic!("{key} row for {id}"))
                .clone()
        };
        let agent_name: String = sqlx::query_scalar("SELECT name FROM roles WHERE code = 'AGENT'")
            .fetch_one(&pool).await.unwrap();
        let employee_name: String =
            sqlx::query_scalar("SELECT name FROM roles WHERE code = 'EMPLOYEE'")
                .fetch_one(&pool).await.unwrap();
        let brow = by_id("colleagues", b);
        assert_eq!(brow["role_code"], json!("EMPLOYEE"));
        assert_eq!(brow["role"], json!(employee_name));
        assert_eq!(brow["site"], json!(format!("F12Site-{marker} / B1")));
        assert_eq!(brow["next_move"]["kind"], json!("OFFBOARDING"));
        assert_eq!(brow["next_move"]["date"], json!("2099-01-01"));
        let srow = by_id("it_contacts", staff);
        assert_eq!(srow["role_code"], json!("AGENT"));
        assert_eq!(srow["role"], json!(agent_name));
        assert!(srow["site"].is_null(), "staff holds no located asset");
        assert!(srow["next_move"].is_null(), "staff has no move event");
        let arow = by_id("it_contacts", admin);
        assert!(arow["site"].is_null(), "two distinct locations → no single site");

        cleanup(&pool, &marker, &[]).await;
        sqlx::query("DELETE FROM locations WHERE site LIKE $1")
            .bind(format!("%{marker}%")).execute(&pool).await.ok();
    }

    #[tokio::test]
    async fn grant_seat_allocates_resolves_comments_idempotent() {
        let Some(pool) = test_pool().await else { return };
        let state = test_state(pool.clone());
        let marker = Uuid::new_v4().simple().to_string();
        let staff = mk_user(&pool, &marker, "staff", "AGENT", "IT", true).await;
        let a = mk_user(&pool, &marker, "a", "EMPLOYEE", "ENG", true).await;
        let lic = mk_license(&pool, &marker, "grant", 5).await;
        let lic_name: String = sqlx::query_scalar("SELECT name FROM licenses WHERE id = $1")
            .bind(lic).fetch_one(&pool).await.unwrap();
        let ticket = mk_ticket(&pool, &marker, "gt", a, "OPEN", Some(lic)).await;
        let ticket_no_lic = mk_ticket(&pool, &marker, "gn", a, "OPEN", None).await;

        // Employee → 403 (staff gate).
        let err = super::super::tickets::grant_ticket_seat(
            State(state.clone()), Extension(a), Extension("EMPLOYEE".to_string()), UuidPath(ticket),
        ).await.unwrap_err();
        assert_eq!(err.status, StatusCode::FORBIDDEN);

        // No license_id → 422.
        let err = super::super::tickets::grant_ticket_seat(
            State(state.clone()), Extension(staff), Extension("AGENT".to_string()), UuidPath(ticket_no_lic),
        ).await.unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert!(err.message.contains("no license_id"), "message: {}", err.message);

        // Staff grant: allocates + RESOLVED (OPEN→IN_PROGRESS→RESOLVED) + comment + audit.
        let Json(t) = super::super::tickets::grant_ticket_seat(
            State(state.clone()), Extension(staff), Extension("AGENT".to_string()), UuidPath(ticket),
        ).await.unwrap();
        assert_eq!(t.status, "RESOLVED");
        assert_eq!(t.license_id, Some(lic));
        let allocs: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM license_allocations WHERE license_id = $1 AND user_id = $2 AND revoked_at IS NULL",
        ).bind(lic).bind(a).fetch_one(&pool).await.unwrap();
        assert_eq!(allocs, 1);
        let comment: String = sqlx::query_scalar(
            "SELECT body FROM ticket_comments WHERE ticket_id = $1 AND author_id = $2 ORDER BY created_at DESC LIMIT 1",
        ).bind(ticket).bind(staff).fetch_one(&pool).await.unwrap();
        assert_eq!(comment, format!("You now have a {lic_name} seat. Sign in with your work account."));
        let audits: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM audit_logs WHERE action = 'TICKET_SEAT_GRANTED' AND actor_id = $1 AND target_id = $2",
        ).bind(staff).bind(ticket).fetch_one(&pool).await.unwrap();
        assert_eq!(audits, 1);

        // Repeat call: idempotent — still one allocation, still one grant comment.
        let Json(t2) = super::super::tickets::grant_ticket_seat(
            State(state.clone()), Extension(staff), Extension("AGENT".to_string()), UuidPath(ticket),
        ).await.unwrap();
        assert_eq!(t2.status, "RESOLVED");
        let allocs: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM license_allocations WHERE license_id = $1 AND user_id = $2 AND revoked_at IS NULL",
        ).bind(lic).bind(a).fetch_one(&pool).await.unwrap();
        assert_eq!(allocs, 1, "no duplicate seat on repeat grant");
        let comments: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM ticket_comments WHERE ticket_id = $1 AND author_id = $2",
        ).bind(ticket).bind(staff).fetch_one(&pool).await.unwrap();
        assert_eq!(comments, 1, "no duplicate comment on repeat grant");

        cleanup(&pool, &marker, &[lic]).await;
    }

    /// F12 prep (#474): the portal Apps-check catalogue browses ALL rows on
    /// empty q (licenses YES + discovered apps by status) and filters on q —
    /// the behaviour `/apps/check` deliberately does NOT have (empty→[]).
    #[tokio::test]
    async fn portal_apps_browse_all_and_search() {
        let Some(pool) = test_pool().await else { return };
        let state = test_state(pool.clone());
        let marker = Uuid::new_v4().simple().to_string();
        let lic = mk_license(&pool, &marker, "appscat", 5).await;
        for (label, status) in [
            ("ok", "APPROVED"),
            ("no", "BLOCKED"),
            ("rev", "IN_REVIEW"),
            ("new", "NEW"),
        ] {
            sqlx::query(
                "INSERT INTO discovered_apps (name, purpose, status) VALUES ($1, $2, $3)",
            )
            .bind(format!("F12App{label}-{marker}"))
            .bind(format!("purpose {label}"))
            .bind(status)
            .execute(&pool)
            .await
            .unwrap();
        }

        let q = |s: Option<&str>| Query(PortalAppsQuery { q: s.map(str::to_string) });
        fn find<'a>(
            rows: &'a [super::super::apps::AppCheckResult],
            needle: &str,
        ) -> &'a super::super::apps::AppCheckResult {
            rows.iter()
                .find(|r| r.name.to_lowercase().contains(needle))
                .unwrap_or_else(|| panic!("missing row for {needle}: {rows:?}"))
        }

        // Browse-all: empty q returns the catalogue, verdicts by status.
        let Json(all) = portal_apps(State(state.clone()), q(None)).await.unwrap();
        let lic_row = find(&all, "appscat");
        assert_eq!(lic_row.verdict, "YES", "license rides as APPROVED");
        assert_eq!(lic_row.reason, "Approved for work.");
        assert_eq!(find(&all, "f12appok").verdict, "YES");
        assert_eq!(find(&all, "f12appno").verdict, "NO");
        assert_eq!(find(&all, "f12appno").reason, "Please stop using it.");
        assert_eq!(find(&all, "f12apprev").verdict, "NOT_YET");
        assert_eq!(find(&all, "f12apprev").reason, "IT is checking it now.");
        assert_eq!(find(&all, "f12appnew").reason, "Nobody has checked it yet.");
        assert_eq!(find(&all, "f12appok").what, "purpose ok");

        // Whitespace-only q also browses (same needle trim as /apps/check).
        // Marker-filtered, never global lengths: concurrent tests share
        // this DB and insert their own licenses/discovered_apps between
        // the two calls, so whole-catalogue counts can legitimately drift.
        let Json(ws) = portal_apps(State(state.clone()), q(Some("  ")))
            .await
            .unwrap();
        let marked_names = |rows: &[super::super::apps::AppCheckResult]| {
            let mut names: Vec<String> = rows
                .iter()
                .filter(|r| r.name.contains(&marker))
                .map(|r| r.name.clone())
                .collect();
            names.sort();
            names
        };
        let all_marked = marked_names(&all);
        let ws_marked = marked_names(&ws);
        assert_eq!(
            all_marked.len(),
            5,
            "seeded marker rows in browse-all (1 license + 4 apps): {all_marked:?}"
        );
        assert_eq!(
            ws_marked.len(),
            5,
            "seeded marker rows in whitespace browse-all: {ws_marked:?}"
        );
        assert_eq!(
            ws_marked, all_marked,
            "whitespace q = browse-all (marker rows)"
        );

        // Search filters; a needle matching nothing returns [].
        let Json(hit) = portal_apps(State(state.clone()), q(Some(&marker)))
            .await
            .unwrap();
        assert!(hit.iter().all(|r| r.name.contains(&marker)));
        assert_eq!(
            marked_names(&hit),
            all_marked,
            "search by marker = marker rows"
        );
        let Json(miss) = portal_apps(
            State(state),
            q(Some(&format!("nomatch-{marker}"))),
        )
        .await
        .unwrap();
        assert!(miss.is_empty(), "no-match search returns []");

        sqlx::query("DELETE FROM discovered_apps WHERE name LIKE $1")
            .bind(format!("%{marker}%"))
            .execute(&pool)
            .await
            .ok();
        cleanup(&pool, &marker, &[lic]).await;
    }

    /// Router gates through the real api_router: unauth 401; employee 200 on
    /// portal reads + ticket create; employee 403 on grant-seat; staff 200.
    #[tokio::test]
    async fn portal_router_gates_401_200_403() {
        let Some(pool) = test_pool().await else { return };
        let marker = Uuid::new_v4().simple().to_string();
        let state = test_state(pool.clone());
        let mk_session_user = |label: &str, role: &str| {
            let label = label.to_string();
            let role = role.to_string();
            let pool = pool.clone();
            let marker = marker.clone();
            async move {
                let uid = mk_user(&pool, &marker, &label, &role, "ENG", true).await;
                let token = format!("b5gate-{label}-{marker}-{}", Uuid::new_v4().simple());
                sqlx::query(
                    "INSERT INTO sessions (user_id, token_hash, expires_at) \
                     VALUES ($1, $2, NOW() + INTERVAL '1 hour')",
                )
                .bind(uid)
                .bind(crate::auth::hash_token(&token))
                .execute(&pool)
                .await
                .unwrap();
                (uid, token)
            }
        };
        let (emp_id, emp_token) = mk_session_user("emp", "EMPLOYEE").await;
        let (_staff_id, staff_token) = mk_session_user("staff", "AGENT").await;
        let lic = mk_license(&pool, &marker, "gate", 5).await;
        let ticket = mk_ticket(&pool, &marker, "gate", emp_id, "OPEN", Some(lic)).await;

        let app = crate::routes::api_router(state.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            axum::serve(listener, app.with_state(state).into_make_service())
                .await
                .unwrap();
        });
        let client = reqwest::Client::new();

        for path in ["/portal/summary", "/portal/assets", "/portal/licenses", "/portal/team", "/portal/apps"] {
            let res = client.get(format!("{base}{path}")).send().await.unwrap();
            assert_eq!(res.status(), reqwest::StatusCode::UNAUTHORIZED, "unauth {path}");
            let res = client.get(format!("{base}{path}")).bearer_auth(&emp_token).send().await.unwrap();
            assert_eq!(res.status(), reqwest::StatusCode::OK, "employee {path}");
        }

        // Employee files a portal ticket over HTTP (201, requester = self).
        let res = client
            .post(format!("{base}/portal/tickets"))
            .bearer_auth(&emp_token)
            .json(&json!({ "title": format!("b5 http ticket {marker}"), "description": "via portal" }))
            .send().await.unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::CREATED, "employee portal create");
        let created: serde_json::Value = res.json().await.unwrap();
        assert_eq!(created["requester_id"], json!(emp_id.to_string()));

        // grant-seat: employee 403, staff 200.
        let grant_path = format!("{base}/tickets/{ticket}/grant-seat");
        let res = client.post(&grant_path).bearer_auth(&emp_token).send().await.unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::FORBIDDEN, "employee grant-seat");
        let res = client.post(&grant_path).bearer_auth(&staff_token).send().await.unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::OK, "staff grant-seat");
        let granted: serde_json::Value = res.json().await.unwrap();
        assert_eq!(granted["status"], json!("RESOLVED"));

        server.abort();
        cleanup(&pool, &marker, &[lic]).await;
    }
}

