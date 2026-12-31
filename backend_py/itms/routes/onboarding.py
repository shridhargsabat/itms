"""Port of backend/src/routes/onboarding.rs."""
from typing import Annotated

from fastapi import APIRouter
from pydantic import AliasChoices, BaseModel, ConfigDict, Field

from itms.app import Mount
from itms.db import DB, Db, Sql
from itms.errors import AppError, not_found
from itms.models.rows import OnboardingEvent, OnboardingTask
from itms.util import escape_like, page_params, push_pagination, total_header
from itms.wire import JsonOut, QInt, plain_uuid_path, project, query

router = APIRouter()
MOUNTS = [Mount("/onboarding", router)]

EVENT_COLS = ("id, event_type, person_name, person_email, start_date, notes, status,"
              " created_by, created_at, updated_at")
TASK_COLS = ("t.id, t.event_id, t.title, t.category, t.due_date, t.status, t.asset_id,"
             " t.license_id, t.note, t.completed_by, t.completed_at, t.created_at, a.asset_tag")


class EventQuery(BaseModel):
    # serde renames `event_type` to the `type` query param.
    model_config = ConfigDict(populate_by_name=True)
    event_type: Annotated[str | None, Field(validation_alias=AliasChoices("type", "event_type"))] = None
    status: str | None = None
    search: str | None = None
    limit: Annotated[int, QInt] | None = None
    offset: Annotated[int, QInt] | None = None


def task_counts(executor, event_id):
    """QA D2: (total, done, overdue) task counts for one event."""
    row = executor.fetch_one(
        "SELECT COUNT(*)::bigint AS total_tasks,"
        " COUNT(*) FILTER (WHERE status = 'DONE')::bigint AS done_tasks,"
        " COUNT(*) FILTER (WHERE status = 'PENDING' AND due_date IS NOT NULL"
        " AND due_date < CURRENT_DATE)::bigint AS overdue_tasks"
        " FROM onboarding_tasks WHERE event_id = $1", event_id)
    return row["total_tasks"], row["done_tasks"], row["overdue_tasks"]


def push_event_filters(qb: Sql, q: EventQuery) -> None:
    """R3-OPS-02: shared WHERE builder; every value is bound, never in SQL text."""
    qb.push(" WHERE 1 = 1")
    if q.event_type is not None:
        if q.event_type not in ("ONBOARDING", "OFFBOARDING"):
            raise AppError(422, "event_type must be ONBOARDING or OFFBOARDING")
        qb.push(" AND e.event_type = ").bind(q.event_type)
    if q.status is not None:
        if q.status not in ("OPEN", "CLOSED"):
            raise AppError(422, "status must be OPEN or CLOSED")
        qb.push(" AND e.status = ").bind(q.status)
    if q.search is not None:
        pat = f"%{escape_like(q.search)}%"
        qb.push(" AND (e.person_name ILIKE ").bind(pat).push(" ESCAPE '\\'")
        qb.push(" OR e.person_email ILIKE ").bind(pat).push(" ESCAPE '\\'")
        qb.push(")")


@router.get("")
def list_events(q: EventQuery = query(EventQuery), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    qb = Sql(
        "SELECT e.id, e.event_type, e.person_name, e.person_email, e.start_date, e.notes,"
        " e.status, e.created_by, e.created_at, e.updated_at,"
        " COUNT(t.id)::bigint AS total_tasks,"
        " COUNT(t.id) FILTER (WHERE t.status = 'DONE')::bigint AS done_tasks,"
        " COUNT(t.id) FILTER (WHERE t.status = 'PENDING' AND t.due_date IS NOT NULL"
        " AND t.due_date < CURRENT_DATE)::bigint AS overdue_tasks"
        " FROM onboarding_events e"
        " LEFT JOIN onboarding_tasks t ON t.event_id = e.id")
    cqb = Sql("SELECT COUNT(*) FROM onboarding_events e")
    push_event_filters(qb, q)
    push_event_filters(cqb, q)
    total = db.scalar(cqb.text, *cqb.args)
    qb.push(" GROUP BY e.id ORDER BY e.created_at DESC")
    limit, offset = page_params(q.limit, q.offset)
    push_pagination(qb, 100 if limit is None else limit, offset)
    rows = db.fetch_all(qb.text, *qb.args)
    return JsonOut([project(OnboardingEvent, r) for r in rows], headers=total_header(total))


@router.get("/{id}")
def get_event(id=plain_uuid_path("id"), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    row = db.fetch_optional(
        f"SELECT {EVENT_COLS}, 0::bigint AS total_tasks, 0::bigint AS done_tasks,"
        " 0::bigint AS overdue_tasks FROM onboarding_events WHERE id = $1", id)
    if row is None:
        raise not_found("onboarding event not found")
    row["total_tasks"], row["done_tasks"], row["overdue_tasks"] = task_counts(db, id)
    tasks = db.fetch_all(
        f"SELECT {TASK_COLS} FROM onboarding_tasks t"
        " LEFT JOIN assets a ON a.id = t.asset_id"
        " WHERE t.event_id = $1 ORDER BY t.created_at ASC", id)
    return JsonOut({"event": project(OnboardingEvent, row),
                    "tasks": [project(OnboardingTask, t) for t in tasks]})
