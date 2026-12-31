"""Port of backend/src/routes/templates.rs (slices 30-142, 154-273)."""
import uuid
from datetime import datetime

import psycopg
from fastapi import APIRouter
from pydantic import BaseModel

from itms import role_tiers
from itms.app import Mount
from itms.auth_ctx import ME, Principal
from itms.db import DB, Db
from itms.errors import AppError
from itms.shared.ticket_rules import validate_priority, validate_ticket_type
from itms.util import audit
from itms.wire import In, JsonOut, json_body, project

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
