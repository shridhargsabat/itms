"""Port of backend/src/routes/templates.rs (slices 30-142, 154-273)."""
import uuid
from datetime import datetime

import psycopg
from fastapi import APIRouter
from pydantic import BaseModel
from starlette.responses import Response

from itms import role_tiers
from itms.app import Mount
from itms.auth_ctx import ME, Principal
from itms.db import DB, Db
from itms.errors import AppError, not_found
from itms.shared.ticket_rules import (
    validate_priority,
    validate_ticket_type,
    validate_ticket_type_update,
)
from itms.util import audit
from itms.wire import In, JsonOut, json_body, plain_uuid_path, project

router = APIRouter()
MOUNTS = [Mount("/templates", router)]


class TicketTemplate(BaseModel):
    id: uuid.UUID
    name: str
    ticket_type: str
    priority: str
    description: str
    active: bool
    created_by: uuid.UUID | None
    updated_by: uuid.UUID | None
    created_at: datetime
    updated_at: datetime
    created_by_name: str | None = None  # #[sqlx(default)] in Rust


TEMPLATE_SELECT = (
    "SELECT t.id, t.name, "
    "CASE WHEN t.ticket_type = 'REQUEST' THEN 'SERVICE_REQUEST' ELSE t.ticket_type END AS ticket_type, "
    "t.priority, t.description, t.active, "
    "t.created_by, t.updated_by, t.created_at, t.updated_at, "
    "cu.name AS created_by_name "
    "FROM ticket_templates t "
    "LEFT JOIN users cu ON cu.id = t.created_by"
)


def require_staff(role: str) -> None:
    # templates.rs: strict allowlist via is_staff_role (TBE-27).
    if not role_tiers.is_staff(role):
        raise AppError(403, "IT support engineers and admins only")


def map_template_write_error(err: Exception) -> AppError:
    diag = getattr(err, "diag", None)
    sqlstate = getattr(err, "sqlstate", None) or (getattr(diag, "sqlstate", None) if diag else None)
    if sqlstate == "23505":
        return AppError(409, "template name already exists")
    constraint = (getattr(diag, "constraint_name", None) or "") if diag else ""
    if sqlstate == "23503" or "fkey" in constraint:
        return AppError(422, "author no longer exists")
    raise err


def _fetch_one(q, tid: uuid.UUID) -> dict:
    return q.fetch_one(f"{TEMPLATE_SELECT} WHERE t.id = $1", tid)


class CreateTemplateRequest(In):
    name: str
    ticket_type: str | None = None
    priority: str | None = None
    description: str | None = None


@router.get("")
def list_templates(active_only: str | None = None, db: Db = DB):
    rows = db.fetch_all(
        f"{TEMPLATE_SELECT} WHERE $1::boolean = FALSE OR t.active = TRUE ORDER BY t.name",
        active_only == "1",
    )
    return JsonOut([project(TicketTemplate, r) for r in rows])


@router.post("")
def create_template(me: Principal = ME, body: CreateTemplateRequest = json_body(CreateTemplateRequest),  # noqa: B008 - FastAPI Depends-in-default pattern
                    db: Db = DB):
    require_staff(me.role)
    if not body.name.strip():
        raise AppError(422, "name is required")
    ticket_type = validate_ticket_type(body.ticket_type)
    priority = "MEDIUM" if body.priority is None else validate_priority(body.priority)
    name = body.name.strip()
    description = (body.description or "").strip()
    with db.begin() as tx:
        try:
            tid = tx.scalar(
                "INSERT INTO ticket_templates (name, ticket_type, priority, description, created_by, updated_by) "
                "VALUES ($1, $2, $3, $4, $5, $5) RETURNING id",
                name, ticket_type, priority, description, me.id,
            )
        except psycopg.errors.IntegrityError as e:
            raise map_template_write_error(e) from None
        audit(tx, me.id, "TEMPLATE_CREATED", "ticket_template", tid, {"name": name})
    return JsonOut(project(TicketTemplate, _fetch_one(db, tid)), 201)


class UpdateTemplateRequest(In):
    name: str | None = None
    ticket_type: str | None = None
    priority: str | None = None
    description: str | None = None
    active: bool | None = None


@router.put("/{id}")
def update_template(me: Principal = ME, id=plain_uuid_path("id"),  # noqa: B008 - FastAPI Depends-in-default pattern
                    body: UpdateTemplateRequest = json_body(UpdateTemplateRequest),  # noqa: B008 - FastAPI Depends-in-default pattern
                    db: Db = DB):
    require_staff(me.role)
    if body.name is not None and not body.name.strip():
        raise AppError(422, "name is required")
    new_name = None if body.name is None else body.name.strip()
    new_type = validate_ticket_type_update(body.ticket_type)
    new_priority = None if body.priority is None else validate_priority(body.priority)
    new_desc = None if body.description is None else body.description.strip()
    with db.begin() as tx:
        # SELECT ... FOR UPDATE serializes against a concurrent DELETE (R4-BE-07).
        current = tx.fetch_optional(
            "SELECT name, ticket_type, priority, description, active FROM ticket_templates WHERE id = $1 FOR UPDATE",
            id,
        )
        if current is None:
            raise not_found("template not found")
        try:
            affected = tx.execute(
                "UPDATE ticket_templates SET name = $2, ticket_type = $3, priority = $4, "
                "description = $5, active = $6, updated_by = $7, updated_at = NOW() WHERE id = $1",
                id,
                current["name"] if new_name is None else new_name,
                current["ticket_type"] if new_type is None else new_type,
                current["priority"] if new_priority is None else new_priority,
                current["description"] if new_desc is None else new_desc,
                current["active"] if body.active is None else body.active,
                me.id,
            )
        except psycopg.errors.IntegrityError as e:
            raise map_template_write_error(e) from None
        if affected == 0:
            raise not_found("template not found")
        audit(tx, me.id, "TEMPLATE_UPDATED", "ticket_template", id, {})
        # Fetch inside the tx (still holding the row lock) like Rust.
        updated = project(TicketTemplate, _fetch_one(tx, id))
    return JsonOut(updated)


@router.delete("/{id}")
def delete_template(me: Principal = ME, id=plain_uuid_path("id"), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    if not role_tiers.is_admin(me.role):
        raise AppError(403, "admins only")
    with db.begin() as tx:
        if tx.execute("DELETE FROM ticket_templates WHERE id = $1", id) == 0:
            raise not_found("template not found")
        audit(tx, me.id, "TEMPLATE_DELETED", "ticket_template", id, {})
    return Response(status_code=204)
