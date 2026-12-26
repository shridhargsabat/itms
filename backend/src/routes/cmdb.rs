// CMDB graph: topology/impact reads (any authenticated user) plus admin-only
// relationship authoring (A1). Writes are mounted behind `require_admin`
// (apps.rs/assets.rs route_layer pattern) and audit-logged; the read CTEs
// stay cycle-safe via path guards.

use axum::extract::{Extension, Path, State};
use axum::http::StatusCode;
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::json;
use sqlx::PgPool;
use uuid::Uuid;

use crate::audit::write;
use crate::db::AppState;
use crate::models::{
    CiRelationship, ImpactResponse, ImpactedAsset, TopologyEdge, TopologyNode, TopologyResponse,
};

use super::{AppError, UuidPath};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/topology", get(topology))
        .route("/impact/{asset_id}", get(impact))
        .merge(
            Router::new()
                .route("/relationships", post(create_relationship))
                .route("/relationships/{id}", delete(delete_relationship))
                .route_layer(axum::middleware::from_fn(
                    crate::routes::auth::require_admin,
                )),
        )
}

/// GET /api/v1/cmdb/topology → {nodes: [...], edges: [...]}
async fn topology(State(state): State<AppState>) -> Result<Json<TopologyResponse>, AppError> {
    let nodes = sqlx::query_as::<_, TopologyNode>(
        "SELECT id, asset_tag, name, category, status FROM assets ORDER BY name",
    )
    .fetch_all(&state.pool)
    .await?;

    let edges = sqlx::query_as::<_, CiRelationship>(
        "SELECT id, parent_asset_id, child_asset_id, relationship_type, created_at \
         FROM ci_relationships ORDER BY created_at",
    )
    .fetch_all(&state.pool)
    .await?
    .into_iter()
    .map(|r| TopologyEdge {
        id: r.id,
        parent_asset_id: r.parent_asset_id,
        child_asset_id: r.child_asset_id,
        relationship_type: r.relationship_type,
    })
    .collect::<Vec<_>>();

    Ok(Json(TopologyResponse { nodes, edges }))
}

/// GET /api/v1/cmdb/impact/{asset_id} — recursive CTE traversing downstream
/// (parent → child) edges with a path-based cycle guard.
async fn impact(
    State(state): State<AppState>,
    Path(asset_id): Path<Uuid>,
) -> Result<Json<ImpactResponse>, AppError> {
    let root_exists: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM assets WHERE id = $1)")
        .bind(asset_id)
        .fetch_one(&state.pool)
        .await?;
    if !root_exists {
        return Err(AppError::not_found("asset not found"));
    }

    let impacted: Vec<ImpactedAsset> = sqlx::query_as::<_, ImpactedAsset>(
        r#"
        WITH RECURSIVE downstream AS (
            SELECT a.id AS asset_id, a.asset_tag, a.name, a.category, 0 AS depth,
                   ARRAY[a.id]::uuid[] AS path
            FROM assets a
            WHERE a.id = $1
            UNION ALL
            SELECT c.id, c.asset_tag, c.name, c.category, d.depth + 1,
                   d.path || c.id
            FROM downstream d
            JOIN ci_relationships r ON r.parent_asset_id = d.asset_id
            JOIN assets c ON c.id = r.child_asset_id
            WHERE NOT c.id = ANY(d.path)
        )
        SELECT asset_id, asset_tag, name, category, depth
        FROM downstream
        WHERE depth > 0
        ORDER BY depth, name
        "#,
    )
    .bind(asset_id)
    .fetch_all(&state.pool)
    .await?;

    let impact_count = impacted.len() as i64;
    Ok(Json(ImpactResponse {
        root_asset_id: asset_id,
        impact_count,
        impacted,
    }))
}

// ── Relationship authoring (admin only) ────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct CreateRelationshipRequest {
    pub parent_asset_id: Uuid,
    pub child_asset_id: Uuid,
    pub relationship_type: String,
}

/// Trim + uppercase, then require `^[A-Z0-9_]{1,50}$` (seed values such as
/// `RUNS_ON` / `CONNECTS_TO`). Anything else is a 422 — never a DB CHECK 500.
fn validate_relationship_type(raw: &str) -> Result<String, AppError> {
    let normalized = raw.trim().to_uppercase();
    let valid = !normalized.is_empty()
        && normalized.len() <= 50
        && normalized
            .chars()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_');
    if !valid {
        return Err(AppError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "invalid relationship_type",
        ));
    }
    Ok(normalized)
}

fn is_unique_violation(e: &sqlx::Error) -> bool {
    matches!(e, sqlx::Error::Database(db) if db.is_unique_violation())
}

fn is_foreign_key_violation(e: &sqlx::Error) -> bool {
    matches!(e, sqlx::Error::Database(db) if db.code().as_deref() == Some("23503"))
}

/// Mirror of the impact CTE: adding parent→child creates a cycle iff the
/// child already reaches the parent via existing parent→child edges. The
/// path array keeps the walk cycle-safe on legacy cyclic data.
async fn would_create_cycle(
    pool: &PgPool,
    parent_asset_id: Uuid,
    child_asset_id: Uuid,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar::<_, bool>(
        r#"
        WITH RECURSIVE reach AS (
            SELECT $1::uuid AS asset_id, ARRAY[$1]::uuid[] AS path
            UNION ALL
            SELECT r.child_asset_id, reach.path || r.child_asset_id
            FROM reach
            JOIN ci_relationships r ON r.parent_asset_id = reach.asset_id
            WHERE NOT r.child_asset_id = ANY(reach.path)
        )
        SELECT EXISTS(SELECT 1 FROM reach WHERE asset_id = $2)
        "#,
    )
    .bind(child_asset_id)
    .bind(parent_asset_id)
    .fetch_one(pool)
    .await
}

/// POST /api/v1/cmdb/relationships — admin only (route_layer). 201 + row,
/// CI_RELATIONSHIP_CREATED audit.
pub async fn create_relationship(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    Json(body): Json<CreateRelationshipRequest>,
) -> Result<(StatusCode, Json<CiRelationship>), AppError> {
    let pool = &state.pool;
    let relationship_type = validate_relationship_type(&body.relationship_type)?;
    if body.parent_asset_id == body.child_asset_id {
        return Err(AppError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "parent and child must differ",
        ));
    }

    let found: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM assets WHERE id = ANY($1)")
        .bind(vec![body.parent_asset_id, body.child_asset_id])
        .fetch_one(pool)
        .await?;
    if found != 2 {
        return Err(AppError::not_found("asset not found"));
    }

    if would_create_cycle(pool, body.parent_asset_id, body.child_asset_id).await? {
        return Err(AppError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "relationship would create a cycle",
        ));
    }

    // Race-safe duplicate handling: map the UNIQUE violation from the
    // insert itself (no existence pre-check to race against).
    let row = sqlx::query_as::<_, CiRelationship>(
        "INSERT INTO ci_relationships (parent_asset_id, child_asset_id, relationship_type) \
         VALUES ($1, $2, $3) \
         RETURNING id, parent_asset_id, child_asset_id, relationship_type, created_at",
    )
    .bind(body.parent_asset_id)
    .bind(body.child_asset_id)
    .bind(&relationship_type)
    .fetch_one(pool)
    .await
    .map_err(|e| {
        if is_unique_violation(&e) {
            AppError::new(StatusCode::CONFLICT, "relationship already exists")
        } else if is_foreign_key_violation(&e) {
            // Asset deleted between the existence check and the insert.
            AppError::not_found("asset not found")
        } else {
            AppError::from(e)
        }
    })?;

    write(
        pool,
        Some(actor_id),
        "CI_RELATIONSHIP_CREATED",
        "ci_relationship",
        row.id,
        json!({
            "parent_asset_id": row.parent_asset_id,
            "child_asset_id": row.child_asset_id,
            "relationship_type": row.relationship_type,
        }),
    )
    .await?;
    Ok((StatusCode::CREATED, Json(row)))
}

/// DELETE /api/v1/cmdb/relationships/{id} — admin only (route_layer).
/// 204 + CI_RELATIONSHIP_DELETED audit; unknown id → 404.
pub async fn delete_relationship(
    State(state): State<AppState>,
    Extension(actor_id): Extension<Uuid>,
    UuidPath(id): UuidPath<Uuid>,
) -> Result<StatusCode, AppError> {
    let pool = &state.pool;
    let existing: Option<CiRelationship> = sqlx::query_as(
        "SELECT id, parent_asset_id, child_asset_id, relationship_type, created_at \
         FROM ci_relationships WHERE id = $1",
    )
    .bind(id)
    .fetch_optional(pool)
    .await?;
    let Some(existing) = existing else {
        return Err(AppError::not_found("relationship not found"));
    };

    sqlx::query("DELETE FROM ci_relationships WHERE id = $1")
        .bind(id)
        .execute(pool)
        .await?;

    write(
        pool,
        Some(actor_id),
        "CI_RELATIONSHIP_DELETED",
        "ci_relationship",
        id,
        json!({
            "parent_asset_id": existing.parent_asset_id,
            "child_asset_id": existing.child_asset_id,
            "relationship_type": existing.relationship_type,
        }),
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;
    use sqlx::PgPool;

    const DEFAULT_TEST_DB_URL: &str = "postgres://itms_test:itms_test@127.0.0.1:55434/itms_test";

    fn lazy_state() -> AppState {
        let pool = sqlx::postgres::PgPoolOptions::new()
            .max_connections(1)
            .connect_lazy("postgres://localhost/itms_unit_test")
            .expect("lazy pool URL must parse");
        AppState {
            pool,
            login_attempts: Default::default(),
            opencode_api_key: None,
        }
    }

    async fn test_pool() -> Option<PgPool> {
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
                eprintln!("cmdb tests: skipping — no test DB ({e})");
                None
            }
        }
    }

    fn state_for(pool: &PgPool) -> AppState {
        AppState {
            pool: pool.clone(),
            login_attempts: Default::default(),
            opencode_api_key: None,
        }
    }

    fn rel(parent: Uuid, child: Uuid, ty: &str) -> CreateRelationshipRequest {
        CreateRelationshipRequest {
            parent_asset_id: parent,
            child_asset_id: child,
            relationship_type: ty.to_string(),
        }
    }

    async fn mk_asset(pool: &PgPool, marker: &str, label: &str) -> Uuid {
        sqlx::query_scalar::<_, Uuid>(
            "INSERT INTO assets (asset_tag, name, category, serial_number, status) \
             VALUES ($1, $2, 'SERVER', $3, 'IN_STOCK') RETURNING id",
        )
        .bind(format!("CMDB-{label}-{marker}"))
        .bind(format!("cmdb-{label}-{marker}"))
        .bind(format!("CMDBSN-{label}-{marker}"))
        .fetch_one(pool)
        .await
        .unwrap()
    }

    async fn mk_user(pool: &PgPool, marker: &str, label: &str, role: &str) -> Uuid {
        sqlx::query_scalar::<_, Uuid>(
            "INSERT INTO users (name, email, role, department, password_hash, active) \
             VALUES ($1, $2, $3, 'IT', 'test-hash', TRUE) RETURNING id",
        )
        .bind(format!("cmdb-{label}-{marker}"))
        .bind(format!("cmdb-{label}-{marker}@example.com"))
        .bind(role)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    async fn cleanup(pool: &PgPool, marker: &str, edge_ids: &[Uuid]) {
        if !edge_ids.is_empty() {
            sqlx::query("DELETE FROM audit_logs WHERE target_id = ANY($1)")
                .bind(edge_ids.to_vec())
                .execute(pool)
                .await
                .expect("cleanup audit");
        }
        sqlx::query(
            "DELETE FROM ci_relationships WHERE parent_asset_id IN \
                     (SELECT id FROM assets WHERE asset_tag LIKE $1)",
        )
        .bind(format!("%{marker}%"))
        .execute(pool)
        .await
        .expect("cleanup relationships");
        sqlx::query("DELETE FROM assets WHERE asset_tag LIKE $1")
            .bind(format!("%{marker}%"))
            .execute(pool)
            .await
            .expect("cleanup assets");
        sqlx::query(
            "DELETE FROM sessions WHERE user_id IN \
                     (SELECT id FROM users WHERE email LIKE $1)",
        )
        .bind(format!("%{marker}@example.com"))
        .execute(pool)
        .await
        .expect("cleanup sessions");
        sqlx::query("DELETE FROM users WHERE email LIKE $1")
            .bind(format!("%{marker}@example.com"))
            .execute(pool)
            .await
            .expect("cleanup users");
    }

    // ── pure validation ──────────────────────────────────────────────────

    #[test]
    fn relationship_type_normalizes_and_validates() {
        assert_eq!(validate_relationship_type(" runs_on ").unwrap(), "RUNS_ON");
        assert_eq!(
            validate_relationship_type("connects_to").unwrap(),
            "CONNECTS_TO"
        );
        assert_eq!(validate_relationship_type("A1_B2").unwrap(), "A1_B2");
        assert_eq!(
            validate_relationship_type(&"A".repeat(50)).unwrap(),
            "A".repeat(50)
        );
        for bad in [
            "",
            "   ",
            "has space",
            "hy-phen",
            "type!",
            "types/runs",
            "café",
        ] {
            let err = validate_relationship_type(bad).unwrap_err();
            assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY, "case {bad:?}");
            assert_eq!(err.message, "invalid relationship_type");
        }
        let err = validate_relationship_type(&"A".repeat(51)).unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "invalid relationship_type");
    }

    #[tokio::test]
    async fn create_validation_is_422_before_db() {
        // Invalid type and self-link are rejected before any DB work, so a
        // lazy (unconnected) pool suffices — same shape as apps.rs.
        let err = create_relationship(
            State(lazy_state()),
            Extension(Uuid::new_v4()),
            Json(rel(Uuid::new_v4(), Uuid::new_v4(), "bad type!")),
        )
        .await
        .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "invalid relationship_type");

        let same = Uuid::new_v4();
        let err = create_relationship(
            State(lazy_state()),
            Extension(Uuid::new_v4()),
            Json(rel(same, same, "RUNS_ON")),
        )
        .await
        .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "parent and child must differ");
    }

    // ── DB-backed handler cycle ──────────────────────────────────────────

    #[tokio::test]
    async fn relationship_authoring_cycle_audit_and_topology() {
        let Some(pool) = test_pool().await else {
            return;
        };
        let marker = Uuid::new_v4().simple().to_string();
        let state = state_for(&pool);
        let actor = mk_user(&pool, &marker, "actor", "ADMIN").await;
        let a = mk_asset(&pool, &marker, "a").await;
        let b = mk_asset(&pool, &marker, "b").await;
        let c = mk_asset(&pool, &marker, "c").await;
        let missing = Uuid::new_v4();
        let mut edge_ids: Vec<Uuid> = Vec::new();

        // Unknown asset (either side) → 404.
        for (parent, child) in [(a, missing), (missing, a)] {
            let err = create_relationship(
                State(state.clone()),
                Extension(actor),
                Json(rel(parent, child, "RUNS_ON")),
            )
            .await
            .unwrap_err();
            assert_eq!(err.status, StatusCode::NOT_FOUND);
            assert_eq!(err.message, "asset not found");
        }

        // Self-link → 422.
        let err = create_relationship(
            State(state.clone()),
            Extension(actor),
            Json(rel(a, a, "RUNS_ON")),
        )
        .await
        .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "parent and child must differ");

        // Create A→B: 201, normalized type, topology contains the edge.
        let (code, Json(edge)) = create_relationship(
            State(state.clone()),
            Extension(actor),
            Json(rel(a, b, " runs_on ")),
        )
        .await
        .unwrap();
        assert_eq!(code, StatusCode::CREATED);
        assert_eq!(edge.parent_asset_id, a);
        assert_eq!(edge.child_asset_id, b);
        assert_eq!(edge.relationship_type, "RUNS_ON");
        edge_ids.push(edge.id);
        let Json(topo) = topology(State(state.clone())).await.unwrap();
        assert!(topo.edges.iter().any(|e| e.id == edge.id));

        // Duplicate (same pair+type, any case) → 409.
        let err = create_relationship(
            State(state.clone()),
            Extension(actor),
            Json(rel(a, b, "runs_on")),
        )
        .await
        .unwrap_err();
        assert_eq!(err.status, StatusCode::CONFLICT);
        assert_eq!(err.message, "relationship already exists");

        // 2-node cycle B→A → 422.
        let err = create_relationship(
            State(state.clone()),
            Extension(actor),
            Json(rel(b, a, "RUNS_ON")),
        )
        .await
        .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "relationship would create a cycle");

        // Chain B→C is fine; closing the 3-node loop C→A → 422.
        let (code, Json(bc)) = create_relationship(
            State(state.clone()),
            Extension(actor),
            Json(rel(b, c, "CONNECTS_TO")),
        )
        .await
        .unwrap();
        assert_eq!(code, StatusCode::CREATED);
        edge_ids.push(bc.id);
        let err = create_relationship(
            State(state.clone()),
            Extension(actor),
            Json(rel(c, a, "CONNECTS_TO")),
        )
        .await
        .unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.message, "relationship would create a cycle");

        // Impact read still works over the authored chain (A→B→C).
        let Json(impact) = impact(State(state.clone()), Path(a)).await.unwrap();
        assert_eq!(impact.impact_count, 2);

        // Audit row for the create carries actor + parent/child/type diff.
        let (audit_actor, action, diff): (Uuid, String, Value) = sqlx::query_as(
            "SELECT actor_id, action, diff FROM audit_logs \
             WHERE target_id = $1 AND action = 'CI_RELATIONSHIP_CREATED'",
        )
        .bind(edge.id)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(audit_actor, actor);
        assert_eq!(action, "CI_RELATIONSHIP_CREATED");
        assert_eq!(diff["parent_asset_id"], json!(a.to_string()));
        assert_eq!(diff["child_asset_id"], json!(b.to_string()));
        assert_eq!(diff["relationship_type"], "RUNS_ON");

        // DELETE unknown → 404.
        let err = delete_relationship(
            State(state.clone()),
            Extension(actor),
            UuidPath(Uuid::new_v4()),
        )
        .await
        .unwrap_err();
        assert_eq!(err.status, StatusCode::NOT_FOUND);
        assert_eq!(err.message, "relationship not found");

        // DELETE A→B → 204, absent from topology, delete audit row lands.
        assert_eq!(
            delete_relationship(State(state.clone()), Extension(actor), UuidPath(edge.id))
                .await
                .unwrap(),
            StatusCode::NO_CONTENT
        );
        let Json(topo) = topology(State(state.clone())).await.unwrap();
        assert!(!topo.edges.iter().any(|e| e.id == edge.id));
        let (del_actor, del_diff): (Uuid, Value) = sqlx::query_as(
            "SELECT actor_id, diff FROM audit_logs \
             WHERE target_id = $1 AND action = 'CI_RELATIONSHIP_DELETED'",
        )
        .bind(edge.id)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(del_actor, actor);
        assert_eq!(del_diff["parent_asset_id"], json!(a.to_string()));
        assert_eq!(del_diff["child_asset_id"], json!(b.to_string()));
        assert_eq!(del_diff["relationship_type"], "RUNS_ON");

        cleanup(&pool, &marker, &edge_ids).await;
    }

    // ── Router-level admin gate through the real api_router ─────────────

    #[tokio::test]
    async fn router_gates_non_admin_403_and_admin_writes() {
        let Some(pool) = test_pool().await else {
            return;
        };
        let marker = Uuid::new_v4().simple().to_string();
        let state = state_for(&pool);
        let mk_session_user = |label: &str, role: &str| {
            let label = label.to_string();
            let role = role.to_string();
            let pool = pool.clone();
            let marker = marker.clone();
            async move {
                let uid = mk_user(&pool, &marker, &label, &role).await;
                let token = format!("cmdb-{label}-{marker}-{}", Uuid::new_v4().simple());
                sqlx::query(
                    "INSERT INTO sessions (user_id, token_hash, expires_at) \
                     VALUES ($1, $2, NOW() + INTERVAL '1 hour')",
                )
                .bind(uid)
                .bind(crate::auth::hash_token(&token))
                .execute(&pool)
                .await
                .unwrap();
                token
            }
        };
        let emp_token = mk_session_user("emp", "EMPLOYEE").await;
        let agent_token = mk_session_user("agent", "AGENT").await;
        let admin_token = mk_session_user("admin", "ADMIN").await;
        let a = mk_asset(&pool, &marker, "ga").await;
        let b = mk_asset(&pool, &marker, "gb").await;

        let app = crate::routes::api_router(state.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            axum::serve(listener, app.with_state(state).into_make_service())
                .await
                .unwrap();
        });
        let client = reqwest::Client::new();
        let body = json!({
            "parent_asset_id": a,
            "child_asset_id": b,
            "relationship_type": "RUNS_ON",
        });

        // Unauthenticated → 401.
        let res = client
            .post(format!("{base}/cmdb/relationships"))
            .json(&body)
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::UNAUTHORIZED);

        // EMPLOYEE and AGENT → 403 on POST and DELETE; reads stay open.
        for token in [&emp_token, &agent_token] {
            let res = client
                .post(format!("{base}/cmdb/relationships"))
                .bearer_auth(token)
                .json(&body)
                .send()
                .await
                .unwrap();
            assert_eq!(
                res.status(),
                reqwest::StatusCode::FORBIDDEN,
                "POST non-admin"
            );
            let res = client
                .delete(format!("{base}/cmdb/relationships/{}", Uuid::new_v4()))
                .bearer_auth(token)
                .send()
                .await
                .unwrap();
            assert_eq!(
                res.status(),
                reqwest::StatusCode::FORBIDDEN,
                "DELETE non-admin"
            );
        }
        let res = client
            .get(format!("{base}/cmdb/topology"))
            .bearer_auth(&emp_token)
            .send()
            .await
            .unwrap();
        assert_eq!(
            res.status(),
            reqwest::StatusCode::OK,
            "employee topology read"
        );

        // Admin POST → 201 with the CiRelationship shape; DELETE → 204,
        // second DELETE → 404.
        let res = client
            .post(format!("{base}/cmdb/relationships"))
            .bearer_auth(&admin_token)
            .json(&body)
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::CREATED, "admin POST");
        let created: Value = res.json().await.unwrap();
        let edge_id = Uuid::parse_str(created["id"].as_str().unwrap()).unwrap();
        assert_eq!(created["parent_asset_id"], json!(a.to_string()));
        assert_eq!(created["child_asset_id"], json!(b.to_string()));
        assert_eq!(created["relationship_type"], "RUNS_ON");
        assert!(created["created_at"].as_str().is_some());

        let res = client
            .delete(format!("{base}/cmdb/relationships/{edge_id}"))
            .bearer_auth(&admin_token)
            .send()
            .await
            .unwrap();
        assert_eq!(
            res.status(),
            reqwest::StatusCode::NO_CONTENT,
            "admin DELETE"
        );
        let res = client
            .delete(format!("{base}/cmdb/relationships/{edge_id}"))
            .bearer_auth(&admin_token)
            .send()
            .await
            .unwrap();
        assert_eq!(
            res.status(),
            reqwest::StatusCode::NOT_FOUND,
            "admin DELETE again"
        );

        server.abort();
        // The 403 delete probes used a random id that never existed; only the
        // real edge needs audit cleanup (asset cleanup cascades the edge row,
        // already deleted above).
        cleanup(&pool, &marker, &[edge_id]).await;
    }
}
