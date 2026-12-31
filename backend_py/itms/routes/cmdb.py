"""Port of backend/src/routes/cmdb.rs (slices 23-170, 172-280)."""
from fastapi import APIRouter

from itms.app import Mount
from itms.db import DB, Db
from itms.errors import AppError, not_found
from itms.models.rows import ImpactResponse, ImpactedAsset, TopologyEdge, TopologyNode
from itms.wire import JsonOut, plain_uuid_path, project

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


@router.get("/topology")
def topology(db: Db = DB):
    nodes = db.fetch_all(
        "SELECT id, asset_tag, name, category, status FROM assets ORDER BY name")
    edges = db.fetch_all(
        f"SELECT {REL_COLS} FROM ci_relationships ORDER BY created_at")
    return JsonOut({
        "nodes": [project(TopologyNode, r) for r in nodes],
        "edges": [project(TopologyEdge, r) for r in edges],
    })


@router.get("/impact/{asset_id}")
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
