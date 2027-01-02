"""Port of backend/src/routes/cmdb.rs (slices 23-170, 172-280)."""
import uuid

import psycopg
from fastapi import APIRouter
from starlette.responses import Response

from itms.app import Mount
from itms.auth_ctx import ADMIN, ME, STAFF, Principal
from itms.db import DB, Db
from itms.errors import AppError, not_found
from itms.models.rows import CiRelationship, ImpactedAsset, ImpactResponse, TopologyEdge, TopologyNode
from itms.util import audit
from itms.wire import In, JsonOut, json_body, plain_uuid_path, project, uuid_path

router = APIRouter()
MOUNTS = [Mount("/cmdb", router)]

REL_COLS = "id, parent_asset_id, child_asset_id, relationship_type, created_at"


def validate_relationship_type(raw: str) -> str:
    normalized = raw.strip().upper()
    valid = (bool(normalized) and len(normalized.encode()) <= 50
             and all(c.isascii() and (c.isupper() or c.isdigit() or c == "_") for c in normalized))
    if not valid:
        raise AppError(422, "invalid relationship_type")
    return normalized


def would_create_cycle(db, parent_asset_id, child_asset_id) -> bool:
    return bool(db.scalar(
        """
        WITH RECURSIVE reach AS (
            SELECT $1::uuid AS asset_id, ARRAY[$1]::uuid[] AS path
            UNION ALL
            SELECT r.child_asset_id, reach.path || r.child_asset_id
            FROM reach
            JOIN ci_relationships r ON r.parent_asset_id = reach.asset_id
            WHERE NOT r.child_asset_id = ANY(reach.path)
        )
        SELECT EXISTS(SELECT 1 FROM reach WHERE asset_id = $2)
        """, child_asset_id, parent_asset_id))


@router.get("/topology", dependencies=[STAFF])
def topology(db: Db = DB):
    nodes = db.fetch_all(
        "SELECT id, asset_tag, name, category, status FROM assets ORDER BY name")
    edges = db.fetch_all(
        f"SELECT {REL_COLS} FROM ci_relationships ORDER BY created_at")
    return JsonOut({
        "nodes": [project(TopologyNode, r) for r in nodes],
        "edges": [project(TopologyEdge, r) for r in edges],
    })


@router.get("/impact/{asset_id}", dependencies=[STAFF])
def impact(asset_id=plain_uuid_path("asset_id"), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    if not db.scalar("SELECT EXISTS(SELECT 1 FROM assets WHERE id = $1)", asset_id):
        raise not_found("asset not found")
    impacted = db.fetch_all(
        """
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
        """, asset_id)
    return JsonOut(project(ImpactResponse, {
        "root_asset_id": asset_id,
        "impact_count": len(impacted),
        "impacted": [project(ImpactedAsset, r) for r in impacted],
    }))


class CreateRelationshipRequest(In):
    parent_asset_id: uuid.UUID
    child_asset_id: uuid.UUID
    relationship_type: str


@router.post("/relationships", dependencies=[ADMIN])
def create_relationship(me: Principal = ME,
                        body: CreateRelationshipRequest = json_body(CreateRelationshipRequest),  # noqa: B008
                        db: Db = DB):
    relationship_type = validate_relationship_type(body.relationship_type)
    if body.parent_asset_id == body.child_asset_id:
        raise AppError(422, "parent and child must differ")
    found = db.scalar("SELECT COUNT(*) FROM assets WHERE id = ANY($1)",
                      [body.parent_asset_id, body.child_asset_id])
    if found != 2:
        raise not_found("asset not found")
    if would_create_cycle(db, body.parent_asset_id, body.child_asset_id):
        raise AppError(422, "relationship would create a cycle")
    try:
        row = db.fetch_one(
            f"INSERT INTO ci_relationships (parent_asset_id, child_asset_id, relationship_type) "
            f"VALUES ($1, $2, $3) RETURNING {REL_COLS}",
            body.parent_asset_id, body.child_asset_id, relationship_type)
    except psycopg.errors.UniqueViolation:
        raise AppError(409, "relationship already exists") from None
    except psycopg.errors.ForeignKeyViolation:
        raise not_found("asset not found") from None
    audit(db, me.id, "CI_RELATIONSHIP_CREATED", "ci_relationship", row["id"],
          {"parent_asset_id": row["parent_asset_id"], "child_asset_id": row["child_asset_id"],
           "relationship_type": row["relationship_type"]})
    return JsonOut(project(CiRelationship, row), 201)


@router.delete("/relationships/{id}", dependencies=[ADMIN])
def delete_relationship(me: Principal = ME, id=uuid_path("id"), db: Db = DB):  # noqa: B008
    existing = db.fetch_optional(f"SELECT {REL_COLS} FROM ci_relationships WHERE id = $1", id)
    if existing is None:
        raise not_found("relationship not found")
    db.execute("DELETE FROM ci_relationships WHERE id = $1", id)
    audit(db, me.id, "CI_RELATIONSHIP_DELETED", "ci_relationship", id,
          {"parent_asset_id": existing["parent_asset_id"], "child_asset_id": existing["child_asset_id"],
           "relationship_type": existing["relationship_type"]})
    return Response(status_code=204)
