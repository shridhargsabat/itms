"""Port of backend/src/routes/locations.rs (slices 17-146, 148-240)."""
import psycopg
from fastapi import APIRouter
from starlette.responses import Response

from itms import role_tiers
from itms.app import Mount
from itms.auth_ctx import ME, STAFF, Principal
from itms.db import DB, Db
from itms.errors import AppError, not_found
from itms.models.rows import Asset, Location, LocationWithCount
from itms.shared.asset_sql import ASSET_SELECT
from itms.util import audit, escape_like
from itms.wire import In, JsonOut, json_body, plain_uuid_path, project

router = APIRouter()
MOUNTS = [Mount("/locations", router)]

LOC_COLS = "id, site, building, floor, room, created_at"


def require_admin(role: str) -> None:
    if not role_tiers.is_admin(role):
        raise AppError(403, "admin only")


def search_pattern(search: str) -> str:
    return f"%{escape_like(search.lower())}%"


class LocationInput(In):
    site: str | None = None
    building: str | None = None
    floor: str | None = None
    room: str | None = None


def normalize_input(body: LocationInput) -> tuple[str, str, str, str]:
    site = (body.site or "").strip()
    building = (body.building or "").strip()
    floor = (body.floor or "").strip()
    room = (body.room or "").strip()
    if not (site or building or floor or room):
        raise AppError(422, "location needs at least one level (site/building/floor/room)")
    return site, building, floor, room


def _audit_diff(row) -> dict:
    return {"site": row["site"], "building": row["building"], "floor": row["floor"], "room": row["room"]}


@router.get("")
def list_locations(search: str | None = None, db: Db = DB):
    sql = ("SELECT l.id, l.site, l.building, l.floor, l.room, l.created_at, "
           "(SELECT COUNT(*) FROM assets a WHERE a.location_id = l.id) AS asset_count FROM locations l")
    term = (search or "").strip()
    args: tuple = ()
    if term:
        sql += " WHERE LOWER(l.site || ' / ' || l.building || ' / ' || l.floor || ' / ' || l.room) LIKE $1 ESCAPE '\\'"
        args = (search_pattern(term),)
    sql += " ORDER BY l.site, l.building, l.floor, l.room"
    return JsonOut([project(LocationWithCount, r) for r in db.fetch_all(sql, *args)])


@router.get("/{id}/assets", dependencies=[STAFF])
def location_assets(id=plain_uuid_path("id"), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    if not db.scalar("SELECT EXISTS(SELECT 1 FROM locations WHERE id = $1)", id):
        raise not_found("location not found")
    rows = db.fetch_all(f"{ASSET_SELECT} WHERE a.location_id = $1 ORDER BY a.asset_tag", id)
    return JsonOut([project(Asset, r) for r in rows])


@router.post("")
def create_location(me: Principal = ME, body: LocationInput = json_body(LocationInput), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    require_admin(me.role)
    site, building, floor, room = normalize_input(body)
    try:
        row = db.fetch_one(
            f"INSERT INTO locations (site, building, floor, room) VALUES ($1, $2, $3, $4) RETURNING {LOC_COLS}",
            site, building, floor, room)
    except psycopg.errors.IntegrityError as e:
        if e.diag.constraint_name:
            raise AppError(409, "location already exists") from None
        raise
    audit(db, me.id, "LOCATION_CREATED", "location", row["id"], _audit_diff(row))
    return JsonOut(project(Location, row), 201)


@router.put("/{id}")
def update_location(me: Principal = ME, id=plain_uuid_path("id"),  # noqa: B008 - FastAPI Depends-in-default pattern
                    body: LocationInput = json_body(LocationInput), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    require_admin(me.role)
    site, building, floor, room = normalize_input(body)
    try:
        row = db.fetch_optional(
            f"UPDATE locations SET site = $2, building = $3, floor = $4, room = $5 WHERE id = $1 RETURNING {LOC_COLS}",
            id, site, building, floor, room)
    except psycopg.errors.IntegrityError as e:
        if e.diag.constraint_name:
            raise AppError(409, "location already exists") from None
        raise
    if row is None:
        raise not_found("location not found")
    audit(db, me.id, "LOCATION_UPDATED", "location", row["id"], _audit_diff(row))
    return JsonOut(project(Location, row))


@router.delete("/{id}")
def delete_location(me: Principal = ME, id=plain_uuid_path("id"), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    require_admin(me.role)
    if db.scalar("SELECT EXISTS(SELECT 1 FROM assets WHERE location_id = $1)", id):
        raise AppError(409, "location still has assets — move them first")
    existing = db.fetch_optional(f"SELECT {LOC_COLS} FROM locations WHERE id = $1", id)
    if db.execute("DELETE FROM locations WHERE id = $1", id) == 0:
        raise not_found("location not found")
    audit(db, me.id, "LOCATION_DELETED", "location", id,
          _audit_diff(existing) if existing is not None else {})
    return Response(status_code=204)
