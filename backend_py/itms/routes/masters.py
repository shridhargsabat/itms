"""Port of backend/src/routes/masters.rs."""
import psycopg
from fastapi import APIRouter
from starlette.responses import Response

from itms.app import Mount
from itms.auth_ctx import ADMIN, ME, Principal
from itms.db import DB, Db
from itms.errors import AppError, not_found
from itms.models.rows import LookupOption
from itms.shared.ticket_rules import ALLOWED_PRIORITIES, ALLOWED_STATUSES, ALLOWED_TICKET_TYPES
from itms.util import audit
from itms.wire import I32, In, JsonOut, json_body, plain_uuid_path, project

FAMILIES = ("department", "asset_category", "ticket_type", "ticket_priority", "ticket_status")
COLS = "id, family, code, label, sort_order, active, created_at"

router = APIRouter()
MOUNTS = [Mount("/masters", router)]


class CreateOption(In):
    family: str
    code: str
    label: str
    sort_order: I32 | None = None


class UpdateOption(In):
    label: str | None = None
    sort_order: I32 | None = None
    active: bool | None = None


def canonical_codes(family: str):
    return {"ticket_priority": ALLOWED_PRIORITIES, "ticket_type": ALLOWED_TICKET_TYPES,
            "ticket_status": ALLOWED_STATUSES}.get(family)


@router.get("")
def list_masters(db: Db = DB):
    rows = db.fetch_all(f"SELECT {COLS} FROM lookup_options ORDER BY family, sort_order, label")
    return JsonOut({f: [project(LookupOption, r) for r in rows if r["family"] == f] for f in FAMILIES})


@router.post("", dependencies=[ADMIN])
def create_option(me: Principal = ME, body: CreateOption = json_body(CreateOption), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    if body.family not in FAMILIES:
        raise AppError(400, "unknown family")
    if not body.code.strip() or not body.label.strip():
        raise AppError(400, "code and label required")
    code = body.code.strip().upper()
    allowed = canonical_codes(body.family)
    if allowed is not None and code not in allowed:
        raise AppError(400, f"code must be one of: {', '.join(allowed)} for this family")
    try:
        row = db.fetch_one(
            f"INSERT INTO lookup_options (family, code, label, sort_order) VALUES ($1, $2, $3, $4) RETURNING {COLS}",
            body.family, code, body.label.strip(), body.sort_order or 0)
    except psycopg.errors.IntegrityError as e:
        if e.diag.constraint_name:
            raise AppError(409, "code already exists in this family") from None
        raise
    audit(db, me.id, "MASTER_CREATE", "lookup_option", row["id"],
          {"old": {}, "new": {k: row[k] for k in ("family", "code", "label")}})
    return JsonOut(project(LookupOption, row), 201)


@router.patch("/{id}", dependencies=[ADMIN])
def update_option(me: Principal = ME, id=plain_uuid_path("id"),  # noqa: B008 - FastAPI Depends-in-default pattern
                  body: UpdateOption = json_body(UpdateOption), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    old = db.fetch_optional(f"SELECT {COLS} FROM lookup_options WHERE id = $1", id)
    if old is None:
        raise not_found("option not found")
    if body.label is not None and not body.label.strip():
        raise AppError(400, "label must not be empty")
    row = db.fetch_optional(
        "UPDATE lookup_options SET label = COALESCE($1, label), sort_order = COALESCE($2, sort_order), "
        f"active = COALESCE($3, active) WHERE id = $4 RETURNING {COLS}",
        None if body.label is None else body.label.strip(), body.sort_order, body.active, id)
    if row is None:
        raise not_found("option not found")
    keys = ("label", "sort_order", "active")
    audit(db, me.id, "MASTER_UPDATE", "lookup_option", id,
          {"old": {k: old[k] for k in keys}, "new": {k: row[k] for k in keys}})
    return JsonOut(project(LookupOption, row))


@router.delete("/{id}", dependencies=[ADMIN])
def delete_option(me: Principal = ME, id=plain_uuid_path("id"), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    if db.execute("DELETE FROM lookup_options WHERE id = $1", id) == 0:
        raise not_found("option not found")
    audit(db, me.id, "MASTER_DELETE", "lookup_option", id, {"old": {}, "new": {}})
    return Response(status_code=204)
