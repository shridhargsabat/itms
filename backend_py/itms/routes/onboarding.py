"""Port of backend/src/routes/onboarding.rs."""
from typing import Annotated

from fastapi import APIRouter
from pydantic import AliasChoices, BaseModel, Field
from starlette.responses import Response

from itms.app import Mount
from itms.auth_ctx import ADMIN, ME, Principal
from itms.db import DB, Db, Sql
from itms.errors import AppError, not_found
from itms.models.requests import (
    CreateOnboardingRequest,
    CreateTaskInput,
    UpdateOnboardingRequest,
    UpdateTaskRequest,
)
from itms.models.rows import OnboardingEvent, OnboardingTask
from itms.util import audit, escape_like, page_params, push_pagination, total_header
from itms.wire import JsonOut, QInt, json_body, plain_uuid_path, project, query

router = APIRouter()
MOUNTS = [Mount("/onboarding", router)]

EVENT_COLS = ("id, event_type, person_name, person_email, start_date, notes, status,"
              " created_by, created_at, updated_at")
TASK_COLS = ("t.id, t.event_id, t.title, t.category, t.due_date, t.status, t.asset_id,"
             " t.license_id, t.note, t.completed_by, t.completed_at, t.created_at, a.asset_tag")


class EventQuery(BaseModel):
    # serde renames `event_type` to `type` only (rename = "type"); no
    # populate_by_name, or `?event_type=` would also populate (Rust ignores it).
    event_type: Annotated[str | None, Field(validation_alias=AliasChoices("type"))] = None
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


@router.get("", dependencies=[ADMIN])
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


@router.get("/{id}", dependencies=[ADMIN])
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


TASK_CATEGORIES = ("ASSET", "LICENSE", "ACCESS", "RETURN", "DATA_WIPE", "OTHER")


def default_checklist(event_type: str, due):
    items = ([("Assign laptop/desktop from stock", "ASSET"),
              ("Create / verify email account", "ACCESS"),
              ("Grant shared drive & app access", "ACCESS"),
              ("Issue ID card & desk setup", "OTHER")]
             if event_type == "ONBOARDING" else
             [("Collect company assets", "RETURN"),
              ("Revoke email & app access", "ACCESS"),
              ("Data wipe on returned devices", "DATA_WIPE"),
              ("Exit clearance sign-off", "OTHER")])
    return [CreateTaskInput(title=t, category=c, due_date=due) for t, c in items]


@router.post("", dependencies=[ADMIN])
def create_event(me: Principal = ME, body: CreateOnboardingRequest = json_body(CreateOnboardingRequest),  # noqa: B008 - FastAPI Depends-in-default pattern
                 db: Db = DB):
    if body.event_type not in ("ONBOARDING", "OFFBOARDING"):
        raise AppError(400, "event_type must be ONBOARDING or OFFBOARDING")
    name, email = body.person_name.strip(), body.person_email.strip()
    if not name or not email:
        raise AppError(400, "person_name and person_email are required")
    tasks = body.tasks if body.tasks else default_checklist(body.event_type, body.start_date)
    # Validate every task BEFORE any write (B4 FK-existence parity -> 422).
    for t in tasks:
        if not t.title.strip():
            raise AppError(400, "task titles cannot be empty")
        if t.category.strip().upper() not in TASK_CATEGORIES:
            raise AppError(400, "invalid task category")
        if t.asset_id is not None and not db.scalar(
                "SELECT EXISTS(SELECT 1 FROM assets WHERE id = $1)", t.asset_id):
            raise AppError(422, "invalid asset_id")
        if t.license_id is not None and not db.scalar(
                "SELECT EXISTS(SELECT 1 FROM licenses WHERE id = $1)", t.license_id):
            raise AppError(422, "invalid license_id")
    with db.begin() as tx:
        row = tx.fetch_one(
            f"INSERT INTO onboarding_events (event_type, person_name, person_email, start_date, notes, created_by)"
            f" VALUES ($1, $2, $3, $4, $5, $6) RETURNING {EVENT_COLS},"
            " 0::bigint AS total_tasks, 0::bigint AS done_tasks, 0::bigint AS overdue_tasks",
            body.event_type, name, email, body.start_date, body.notes, me.id)
        for t in tasks:
            tx.execute(
                "INSERT INTO onboarding_tasks (event_id, title, category, due_date, asset_id, license_id, note)"
                " VALUES ($1, $2, $3, $4, $5, $6, $7)",
                row["id"], t.title.strip(), t.category.strip().upper(),
                t.due_date, t.asset_id, t.license_id, t.note)
        row["total_tasks"], row["done_tasks"], row["overdue_tasks"] = task_counts(tx, row["id"])
        audit(tx, me.id, "ONBOARDING_CREATE", "onboarding_event", row["id"],
              {"event_type": body.event_type, "person": f"{name} <{email}>", "tasks": len(tasks)})
    return JsonOut(project(OnboardingEvent, row), 201)



def _current_event(db, event_id):
    row = db.fetch_optional(
        "SELECT event_type, person_name FROM onboarding_events WHERE id = $1", event_id)
    if row is None:
        raise not_found("onboarding event not found")
    return row


@router.patch("/{id}", dependencies=[ADMIN])
def update_event(me: Principal = ME, id=plain_uuid_path("id"),  # noqa: B008 - FastAPI Depends-in-default pattern
                 body: UpdateOnboardingRequest = json_body(UpdateOnboardingRequest),  # noqa: B008 - FastAPI Depends-in-default pattern
                 db: Db = DB):
    current = _current_event(db, id)
    if body.status is not None and body.status not in ("OPEN", "CLOSED"):
        raise AppError(400, "status must be OPEN or CLOSED")
    # double_option: present-but-null start_date/notes clear the column.
    row = db.fetch_one(
        f"UPDATE onboarding_events SET person_name = COALESCE($2, person_name),"
        " person_email = COALESCE($3, person_email),"
        " start_date = CASE WHEN $4 THEN $5::date ELSE COALESCE($5::date, start_date) END,"
        " notes = CASE WHEN $6 THEN $7::text ELSE COALESCE($7::text, notes) END,"
        " status = COALESCE($8, status), updated_at = NOW() WHERE id = $1"
        f" RETURNING {EVENT_COLS}, 0::bigint AS total_tasks, 0::bigint AS done_tasks,"
        " 0::bigint AS overdue_tasks",
        id, body.person_name, body.person_email,
        body.given("start_date"), body.start_date,
        body.given("notes"), body.notes, body.status)
    row["total_tasks"], row["done_tasks"], row["overdue_tasks"] = task_counts(db, id)
    audit(db, me.id, "ONBOARDING_UPDATE", "onboarding_event", id,
          {"event_type": current["event_type"], "person": current["person_name"]})
    return JsonOut(project(OnboardingEvent, row))


@router.delete("/{id}", dependencies=[ADMIN])
def delete_event(me: Principal = ME, id=plain_uuid_path("id"), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    current = _current_event(db, id)
    db.execute("DELETE FROM onboarding_events WHERE id = $1", id)
    audit(db, me.id, "ONBOARDING_DELETE", "onboarding_event", id,
          {"event_type": current["event_type"], "person": current["person_name"]})
    return Response(status_code=204)


TASK_RETURNING = ("id, event_id, title, category, due_date, status, asset_id, license_id, note,"
                  " completed_by, completed_at, created_at")


@router.post("/{id}/tasks", dependencies=[ADMIN])
def add_task(me: Principal = ME, id=plain_uuid_path("id"),  # noqa: B008 - FastAPI Depends-in-default pattern
             body: CreateTaskInput = json_body(CreateTaskInput),  # noqa: B008 - FastAPI Depends-in-default pattern
             db: Db = DB):
    title = body.title.strip()
    if not title:
        raise AppError(400, "title is required")
    cat = body.category.strip().upper()
    if cat not in TASK_CATEGORIES:
        raise AppError(400, "invalid category")
    if not db.scalar("SELECT EXISTS(SELECT 1 FROM onboarding_events WHERE id = $1)", id):
        raise not_found("onboarding event not found")
    if body.asset_id is not None and not db.scalar(
            "SELECT EXISTS(SELECT 1 FROM assets WHERE id = $1)", body.asset_id):
        raise AppError(422, "invalid asset_id")
    if body.license_id is not None and not db.scalar(
            "SELECT EXISTS(SELECT 1 FROM licenses WHERE id = $1)", body.license_id):
        raise AppError(422, "invalid license_id")
    row = db.fetch_one(
        "INSERT INTO onboarding_tasks (event_id, title, category, due_date, asset_id, license_id, note)"
        f" VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING {TASK_RETURNING}, NULL::text AS asset_tag",
        id, title, cat, body.due_date, body.asset_id, body.license_id, body.note)
    audit(db, me.id, "ONBOARDING_TASK_ADD", "onboarding_task", row["id"], {"title": row["title"]})
    return JsonOut(project(OnboardingTask, row), 201)


def _asset_leg(tx, actor_id, task_id, asset_id, event_type, person_email, person):
    """Lifecycle write-through for a completed ASSET task (R3-OPS-22)."""
    effects = []
    arow = tx.fetch_optional(
        "SELECT status, assigned_to_user_id, asset_tag FROM assets WHERE id = $1", asset_id)
    if arow is None:
        return [{"type": "SKIPPED",
                 "detail": f"asset {asset_id} not found; nothing to change"}]
    from_status, assigned_to, tag = arow["status"], arow["assigned_to_user_id"], arow["asset_tag"]
    if event_type == "ONBOARDING":
        if person is None:
            return [{"type": "SKIPPED",
                     "detail": f"no active ITMS user for {person_email}; asset {tag} not assigned"}]
        uid, uname = person
        if assigned_to == uid and from_status == "ASSIGNED":
            return [{"type": "SKIPPED", "detail": f"asset {tag} already assigned to {uname}"}]
        tx.execute("UPDATE assets SET status = 'ASSIGNED', assigned_to_user_id = $2,"
                   " updated_at = NOW() WHERE id = $1", asset_id, uid)
        tx.execute("INSERT INTO asset_lifecycle_events (asset_id, from_status, to_status, actor_id, note)"
                   " VALUES ($1, $2, 'ASSIGNED', $3, $4)",
                   asset_id, from_status, actor_id,
                   f"auto-assigned via onboarding checklist → {uname}")
        effects.append({"type": "ASSET_ASSIGNED",
                        "detail": f"asset {tag} assigned to {uname} <{person_email}>"})
        audit(tx, actor_id, "ONBOARDING_ASSET_ASSIGNED", "asset", asset_id,
              {"asset_tag": tag, "user": uname, "email": person_email, "task_id": task_id})
    else:  # OFFBOARDING: release only a currently-assigned asset.
        if assigned_to is None:
            return [{"type": "SKIPPED",
                     "detail": f"asset {tag} is not assigned; nothing to release"}]
        tx.execute("UPDATE assets SET status = 'IN_STOCK', assigned_to_user_id = NULL,"
                   " updated_at = NOW() WHERE id = $1", asset_id)
        tx.execute("INSERT INTO asset_lifecycle_events (asset_id, from_status, to_status, actor_id, note)"
                   " VALUES ($1, $2, 'IN_STOCK', $3, $4)",
                   asset_id, from_status, actor_id, "returned via offboarding checklist")
        effects.append({"type": "ASSET_RELEASED",
                        "detail": f"asset {tag} released to stock for {person_email}"})
        audit(tx, actor_id, "ONBOARDING_ASSET_RELEASED", "asset", asset_id,
              {"asset_tag": tag, "email": person_email, "task_id": task_id})
    return effects


@router.patch("/tasks/{task_id}", dependencies=[ADMIN])
def update_task(me: Principal = ME, task_id=plain_uuid_path("task_id"),  # noqa: B008 - FastAPI Depends-in-default pattern
                body: UpdateTaskRequest = json_body(UpdateTaskRequest),  # noqa: B008 - FastAPI Depends-in-default pattern
                db: Db = DB):
    current = db.fetch_optional(
        f"SELECT {TASK_RETURNING}, NULL::text AS asset_tag FROM onboarding_tasks WHERE id = $1",
        task_id)
    if current is None:
        raise not_found("onboarding task not found")
    new_status = None if body.status is None else body.status.strip().upper()
    if new_status is not None and new_status not in ("PENDING", "DONE"):
        raise AppError(400, "status must be PENDING or DONE")
    if body.title is not None and not body.title.strip():
        raise AppError(422, "title must not be empty")
    if body.category is not None and body.category.strip().upper() not in TASK_CATEGORIES:
        raise AppError(422, "invalid category")
    if body.given("asset_id") and body.asset_id is not None and not db.scalar(
            "SELECT EXISTS(SELECT 1 FROM assets WHERE id = $1)", body.asset_id):
        raise AppError(422, "invalid asset_id")
    if body.given("license_id") and body.license_id is not None and not db.scalar(
            "SELECT EXISTS(SELECT 1 FROM licenses WHERE id = $1)", body.license_id):
        raise AppError(422, "invalid license_id")
    # Task flip + asset move/history/audit in ONE transaction (R3-OPS-22).
    effects = []
    with db.begin() as tx:
        row = tx.fetch_one(
            "UPDATE onboarding_tasks SET"
            " title = COALESCE($3, title), category = COALESCE($4, category),"
            " due_date = CASE WHEN $5 THEN $6::date ELSE COALESCE($6::date, due_date) END,"
            " asset_id = CASE WHEN $7 THEN $8::uuid ELSE COALESCE($8::uuid, asset_id) END,"
            " license_id = CASE WHEN $12 THEN $13::uuid ELSE COALESCE($13::uuid, license_id) END,"
            " note = CASE WHEN $9 THEN $10::text ELSE COALESCE($10::text, note) END,"
            " status = COALESCE($11, status),"
            " completed_by = CASE WHEN $11::text = 'DONE' THEN $2 ELSE NULL END,"
            " completed_at = CASE WHEN $11::text = 'DONE' THEN NOW() ELSE NULL END"
            " WHERE id = $1"
            f" RETURNING {TASK_RETURNING},"
            " (SELECT asset_tag FROM assets WHERE id = asset_id) AS asset_tag",
            task_id, me.id,
            None if body.title is None else body.title.strip(),
            None if body.category is None else body.category.strip().upper(),
            body.given("due_date"), body.due_date,
            body.given("asset_id"), body.asset_id,
            body.given("note"), body.note,
            new_status,
            body.given("license_id"), body.license_id)
        if row["status"] == "DONE" and current["status"] != "DONE" and (
                row["asset_id"] is not None or row["license_id"] is not None):
            ev = tx.fetch_optional(
                "SELECT e.event_type, e.person_email FROM onboarding_events e"
                " JOIN onboarding_tasks t ON t.event_id = e.id WHERE t.id = $1", task_id)
            if ev is not None:
                prow = tx.fetch_optional(
                    "SELECT id, name FROM users WHERE LOWER(email) = LOWER($1) AND active = TRUE",
                    ev["person_email"])
                person = None if prow is None else (prow["id"], prow["name"])
                if row["asset_id"] is not None:
                    effects += _asset_leg(tx, me.id, task_id, row["asset_id"],
                                          ev["event_type"], ev["person_email"], person)
                if row["license_id"] is not None:
                    effects += _license_leg(tx, me.id, task_id, row["license_id"],
                                            ev["event_type"], ev["person_email"], person)
        audit(tx, me.id, "ONBOARDING_TASK_UPDATE", "onboarding_task", task_id,
              {"title": row["title"], "status": row["status"], "effects": effects})
    return JsonOut({"task": project(OnboardingTask, row), "effects": effects})


def _license_leg(tx, actor_id, task_id, license_id, event_type, person_email, person):
    """Seat write-through for a completed LICENSE task.

    Rust-exact mirror of the onboarding license leg: FOR UPDATE lock, then
    inactive -> over-limit -> duplicate checks reported as SKIPPED effects
    (never errors), and the ONBOARDING_SEAT_* audit — which differ from
    shared/seats.allocate_seat (error-raising, dup-before-capacity,
    LICENSE_ASSIGN audit), so this leg stays inline for parity.
    """
    if person is None:
        return [{"type": "SKIPPED",
                 "detail": f"no active ITMS user for {person_email};"
                           f" no seat change on license {license_id}"}]
    uid, uname = person
    if event_type == "ONBOARDING":
        lic = tx.fetch_optional(
            "SELECT name, seats_total, active FROM licenses WHERE id = $1 FOR UPDATE", license_id)
        if lic is None:
            return [{"type": "SKIPPED",
                     "detail": f"license {license_id} not found; seat not assigned"}]
        lname, seats_total = lic["name"], lic["seats_total"]
        if not lic["active"]:
            return [{"type": "SKIPPED", "detail": f"license {lname} is inactive; seat not assigned"}]
        used = tx.scalar("SELECT COUNT(*) FROM license_allocations"
                         " WHERE license_id = $1 AND revoked_at IS NULL", license_id)
        if used >= seats_total:
            return [{"type": "SKIPPED",
                     "detail": f"no seats left on {lname} ({seats_total}/{seats_total} used)"}]
        dup = tx.scalar("SELECT EXISTS(SELECT 1 FROM license_allocations WHERE license_id = $1"
                        " AND user_id = $2 AND revoked_at IS NULL)", license_id, uid)
        if dup:
            return [{"type": "SKIPPED", "detail": f"{uname} already has a seat on {lname}"}]
        tx.execute("INSERT INTO license_allocations (license_id, user_id) VALUES ($1, $2)",
                   license_id, uid)
        audit(tx, actor_id, "ONBOARDING_SEAT_ASSIGNED", "license", license_id,
              {"license": lname, "user": uname, "email": person_email, "task_id": task_id})
        return [{"type": "SEAT_ASSIGNED",
                 "detail": f"seat on {lname} assigned to {uname} <{person_email}>"}]
    # OFFBOARDING: revoke the person's active seat, if any.
    lname = tx.scalar_optional("SELECT name FROM licenses WHERE id = $1", license_id)
    revoked = tx.scalar_optional(
        "UPDATE license_allocations SET revoked_at = NOW()"
        " WHERE license_id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING id",
        license_id, uid)
    if revoked is None:
        return [{"type": "SKIPPED",
                 "detail": f"no active seat on license {license_id} for {person_email};"
                           " nothing to revoke"}]
    lname = lname or str(license_id)
    audit(tx, actor_id, "ONBOARDING_SEAT_REVOKED", "license", license_id,
          {"license": lname, "user": uname, "email": person_email, "task_id": task_id})
    return [{"type": "SEAT_REVOKED", "detail": f"seat on {lname} revoked for {uname} <{person_email}>"}]


@router.delete("/tasks/{task_id}", dependencies=[ADMIN])
def delete_task(me: Principal = ME, task_id=plain_uuid_path("task_id"), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    title = db.scalar_optional("SELECT title FROM onboarding_tasks WHERE id = $1", task_id)
    if title is None:
        raise not_found("onboarding task not found")
    db.execute("DELETE FROM onboarding_tasks WHERE id = $1", task_id)
    audit(db, me.id, "ONBOARDING_TASK_DELETE", "onboarding_task", task_id, {"title": title})
    return Response(status_code=204)


def overdue_task_count(db) -> int:
    """Dashboard metric: overdue PENDING tasks on OPEN events."""
    return db.scalar(
        "SELECT COUNT(*) FROM onboarding_tasks t"
        " JOIN onboarding_events e ON e.id = t.event_id"
        " WHERE e.status = 'OPEN' AND t.status = 'PENDING'"
        " AND t.due_date IS NOT NULL AND t.due_date < CURRENT_DATE")
