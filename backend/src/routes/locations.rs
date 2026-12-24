use axum::extract::{Extension, Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, post, put};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::PgPool;
use uuid::Uuid;

use super::assets::ASSET_SELECT;
use crate::models::{Asset, Location, LocationWithCount};
use super::AppError;

/// #40: Location master (site/building/floor/room hierarchy).
/// Reads: any authed user. Writes: ADMIN only (same pattern as vendors).

pub async fn router() -> Router<super::AppState> {
    Router::new()
        .route("/", get(list_locations))
        .route("/{id}/assets", get(location_assets))
        .route("/", post(create_location))
        .route("/{id}", put(update_location).delete(delete_location))
}

fn require_admin(role: &str) -> Result<(), AppError> {
    if !super::auth::is_admin_role(role) {
        return Err(AppError::new(StatusCode::FORBIDDEN, "admin only"));
    }
    Ok(())
}

/// GL-CT-03 (#345): location search pattern — LIKE wildcards escaped via
/// the tickets helper; the caller adds `ESCAPE '\'` to the predicate.
fn search_pattern(search: &str) -> String {
    format!("%{}%", super::tickets::escape_like(&search.to_lowercase()))
}

#[derive(Debug, Deserialize)]
pub struct LocationListParams {
    pub search: Option<String>,
}

/// GET /locations — flat list with per-location asset counts.
/// Intentionally unpaginated: small master data, fetched whole for dropdowns.
pub async fn list_locations(
    State(state): State<super::AppState>,
    Query(params): Query<LocationListParams>,
) -> Result<Json<Vec<LocationWithCount>>, AppError> {
    let mut qb = sqlx::QueryBuilder::new(
        "SELECT l.id, l.site, l.building, l.floor, l.room, l.created_at, \
         (SELECT COUNT(*) FROM assets a WHERE a.location_id = l.id) AS asset_count \
         FROM locations l",
    );
    if let Some(search) = params.search.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let pat = search_pattern(search);
        qb.push(" WHERE LOWER(l.site || ' / ' || l.building || ' / ' || l.floor || ' / ' || l.room) LIKE ")
            .push_bind(pat)
            .push(" ESCAPE '\\'");
    }
    qb.push(" ORDER BY l.site, l.building, l.floor, l.room");
    let rows = qb.build_query_as::<LocationWithCount>().fetch_all(&state.pool).await?;
    Ok(Json(rows))
}

/// GET /locations/{id}/assets — assets currently at a location.
pub async fn location_assets(
    State(state): State<super::AppState>,
    Path(id): Path<uuid::Uuid>,
) -> Result<Json<Vec<Asset>>, AppError> {
    let ok: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM locations WHERE id = $1)")
        .bind(id).fetch_one(&state.pool).await?;
    if !ok {
        return Err(AppError::new(StatusCode::NOT_FOUND, "location not found"));
    }
    let rows = sqlx::query_as::<_, Asset>(&format!("{ASSET_SELECT} WHERE a.location_id = $1 ORDER BY a.asset_tag"))
        .bind(id)
        .fetch_all(&state.pool)
        .await?;
    Ok(Json(rows))
}

#[derive(Debug, Deserialize)]
pub struct LocationInput {
    pub site: Option<String>,
    pub building: Option<String>,
    pub floor: Option<String>,
    pub room: Option<String>,
}

fn normalize_input(body: &LocationInput) -> Result<(String, String, String, String), AppError> {
    let site = body.site.clone().unwrap_or_default().trim().to_string();
    let building = body.building.clone().unwrap_or_default().trim().to_string();
    let floor = body.floor.clone().unwrap_or_default().trim().to_string();
    let room = body.room.clone().unwrap_or_default().trim().to_string();
    if site.is_empty() && building.is_empty() && floor.is_empty() && room.is_empty() {
        return Err(AppError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "location needs at least one level (site/building/floor/room)",
        ));
    }
    Ok((site, building, floor, room))
}

fn unique_violation(e: &sqlx::Error) -> bool {
    matches!(e, sqlx::Error::Database(db) if db.is_unique_violation())
}

/// POST /locations (admin) — writes a LOCATION_CREATED audit row (#333).
pub async fn create_location(
    State(state): State<super::AppState>,
    Extension(role): Extension<String>,
    Extension(actor_id): Extension<Uuid>,
    Json(body): Json<LocationInput>,
) -> Result<(StatusCode, Json<Location>), AppError> {
    require_admin(&role)?;
    let (site, building, floor, room) = normalize_input(&body)?;
    let row = sqlx::query_as::<_, Location>(
        "INSERT INTO locations (site, building, floor, room) VALUES ($1, $2, $3, $4) \
         RETURNING id, site, building, floor, room, created_at",
    )
    .bind(&site).bind(&building).bind(&floor).bind(&room)
    .fetch_one(&state.pool)
    .await
    .map_err(|e| {
        if unique_violation(&e) {
            AppError::new(StatusCode::CONFLICT, "location already exists")
        } else {
            AppError::from(e)
        }
    })?;
    sqlx::query(
        "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff) \
         VALUES ($1, 'LOCATION_CREATED', 'location', $2, $3)",
    )
    .bind(actor_id)
    .bind(row.id)
    .bind(json!({
        "site": &row.site,
        "building": &row.building,
        "floor": &row.floor,
        "room": &row.room,
    }))
    .execute(&state.pool)
    .await?;
    Ok((StatusCode::CREATED, Json(row)))
}

/// PUT /locations/{id} (admin) — writes a LOCATION_UPDATED audit row (#333).
pub async fn update_location(
    State(state): State<super::AppState>,
    Extension(role): Extension<String>,
    Extension(actor_id): Extension<Uuid>,
    Path(id): Path<uuid::Uuid>,
    Json(body): Json<LocationInput>,
) -> Result<Json<Location>, AppError> {
    require_admin(&role)?;
    let (site, building, floor, room) = normalize_input(&body)?;
    let row = sqlx::query_as::<_, Location>(
        "UPDATE locations SET site = $2, building = $3, floor = $4, room = $5 \
         WHERE id = $1 RETURNING id, site, building, floor, room, created_at",
    )
    .bind(id).bind(&site).bind(&building).bind(&floor).bind(&room)
    .fetch_optional(&state.pool)
    .await
    .map_err(|e| {
        if unique_violation(&e) {
            AppError::new(StatusCode::CONFLICT, "location already exists")
        } else {
            AppError::from(e)
        }
    })?
    .ok_or_else(|| AppError::new(StatusCode::NOT_FOUND, "location not found"))?;
    sqlx::query(
        "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff) \
         VALUES ($1, 'LOCATION_UPDATED', 'location', $2, $3)",
    )
    .bind(actor_id)
    .bind(row.id)
    .bind(json!({
        "site": &row.site,
        "building": &row.building,
        "floor": &row.floor,
        "room": &row.room,
    }))
    .execute(&state.pool)
    .await?;
    Ok(Json(row))
}

/// DELETE /locations/{id} (admin) — blocked while assets reference it.
/// Writes a LOCATION_DELETED audit row (#333).
pub async fn delete_location(
    State(state): State<super::AppState>,
    Extension(role): Extension<String>,
    Extension(actor_id): Extension<Uuid>,
    Path(id): Path<uuid::Uuid>,
) -> Result<StatusCode, AppError> {
    require_admin(&role)?;
    let in_use: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM assets WHERE location_id = $1)")
        .bind(id).fetch_one(&state.pool).await?;
    if in_use {
        return Err(AppError::new(
            StatusCode::CONFLICT,
            "location still has assets — move them first",
        ));
    }
    // Capture the row for the audit diff before it disappears.
    let existing: Option<Location> = sqlx::query_as::<_, Location>(
        "SELECT id, site, building, floor, room, created_at FROM locations WHERE id = $1",
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?;
    let deleted = sqlx::query("DELETE FROM locations WHERE id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;
    if deleted.rows_affected() == 0 {
        return Err(AppError::new(StatusCode::NOT_FOUND, "location not found"));
    }
    let diff = match &existing {
        Some(loc) => json!({
            "site": &loc.site,
            "building": &loc.building,
            "floor": &loc.floor,
            "room": &loc.room,
        }),
        None => json!({}),
    };
    sqlx::query(
        "INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff) \
         VALUES ($1, 'LOCATION_DELETED', 'location', $2, $3)",
    )
    .bind(actor_id)
    .bind(id)
    .bind(diff)
    .execute(&state.pool)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod location_audit_tests {
    use super::*;
    use crate::db::AppState;

    /// GL-CT-03 (#345): pattern lowercases (LIKE over LOWER(...)) and
    /// escapes wildcards.
    #[test]
    fn search_pattern_escapes_and_lowercases() {
        assert_eq!(search_pattern("HQ"), "%hq%");
        assert_eq!(search_pattern("100%_x"), "%100\\%\\_x%");
    }

    async fn test_pool() -> Option<sqlx::PgPool> {
        match std::env::var("TEST_DATABASE_URL") {
            Ok(url) => match sqlx::postgres::PgPoolOptions::new()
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
                    eprintln!("skipping DB-backed location audit test ({e})");
                    None
                }
            },
            Err(_) => {
                eprintln!("skipping DB-backed location audit test (TEST_DATABASE_URL unset)");
                None
            }
        }
    }

    /// #333: location create/update/delete each write an audit row
    /// attributed to the acting admin.
    #[tokio::test]
    async fn location_mutations_write_attributed_audit_rows() {
        let Some(pool) = test_pool().await else {
            return;
        };
        let marker = Uuid::new_v4().simple().to_string();
        let state = AppState {
            pool: pool.clone(),
            login_attempts: Default::default(),
            opencode_api_key: None,
        };
        let actor: Uuid = sqlx::query_scalar(
            "INSERT INTO users (name, email, role, department, password_hash, active) \
             VALUES ($1, $2, 'ADMIN', 'IT', 'test-hash', TRUE) RETURNING id",
        )
        .bind(format!("gl333-actor-{marker}"))
        .bind(format!("gl333-actor-{marker}@example.com"))
        .fetch_one(&pool)
        .await
        .expect("seed actor");

        let (code, Json(created)) = create_location(
            State(state.clone()),
            Extension("ADMIN".to_string()),
            Extension(actor),
            Json(LocationInput {
                site: Some(format!("GL333-{marker}")),
                building: Some("B1".to_string()),
                floor: None,
                room: None,
            }),
        )
        .await
        .expect("create location");
        assert_eq!(code, StatusCode::CREATED);

        let Json(_) = update_location(
            State(state.clone()),
            Extension("ADMIN".to_string()),
            Extension(actor),
            Path(created.id),
            Json(LocationInput {
                site: Some(format!("GL333-{marker}")),
                building: Some("B1".to_string()),
                floor: None,
                room: Some("R2".to_string()),
            }),
        )
        .await
        .expect("update location");

        let status = delete_location(
            State(state.clone()),
            Extension("ADMIN".to_string()),
            Extension(actor),
            Path(created.id),
        )
        .await
        .expect("delete location");
        assert_eq!(status, StatusCode::NO_CONTENT);

        for action in ["LOCATION_CREATED", "LOCATION_UPDATED", "LOCATION_DELETED"] {
            let audit_actor: Option<Uuid> = sqlx::query_scalar(
                "SELECT actor_id FROM audit_logs WHERE target_id = $1 AND action = $2 \
                 ORDER BY created_at DESC LIMIT 1",
            )
            .bind(created.id)
            .bind(action)
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(audit_actor, Some(actor), "action: {action}");
        }

        sqlx::query("DELETE FROM audit_logs WHERE target_id = $1")
            .bind(created.id)
            .execute(&pool)
            .await
            .expect("cleanup audit");
        sqlx::query("DELETE FROM users WHERE email LIKE $1")
            .bind(format!("gl333-actor-{marker}@example.com"))
            .execute(&pool)
            .await
            .expect("cleanup users");
    }
}