"""Port of backend/src/routes/portal.rs (employee self-service portal).

Every handler scopes by the session user (``me.id`` from ``require_auth``);
a client-supplied user id is never trusted. ``portal_apps`` is the
any-authenticated catalogue and takes no actor.
"""


from fastapi import APIRouter

from itms.app import Mount
from itms.auth_ctx import ME, Principal
from itms.db import DB, Db
from itms.errors import not_found
from itms.models.rows import Asset, OnboardingTask
from itms.shared.asset_sql import ASSET_SELECT
from itms.wire import JsonOut, project

router = APIRouter()
MOUNTS = [Mount("/portal", router)]

MY_SEAT_COLS = ("license_id", "name", "vendor", "license_type", "cost_per_seat",
               "currency", "assigned_at", "last_used_at")


def fetch_my_seats(db: Db, me):
    """My active seats flattened with license summary (summary + licenses)."""
    rows = db.fetch_all(
        "SELECT a.license_id, l.name, l.vendor, l.license_type, l.cost_per_seat, "
        "l.currency, a.assigned_at, a.last_used_at "
        "FROM license_allocations a JOIN licenses l ON l.id = a.license_id "
        "WHERE a.user_id = $1 AND a.revoked_at IS NULL ORDER BY l.name",
        me)
    return [{k: r[k] for k in MY_SEAT_COLS} for r in rows]


def fetch_my_onboarding(db: Db, email: str):
    """Caller's current onboarding/offboarding event (email-matched)."""
    event = db.fetch_optional(
        "SELECT id, event_type, start_date FROM onboarding_events "
        "WHERE LOWER(person_email) = LOWER($1) "
        "ORDER BY CASE WHEN status = 'OPEN' THEN 0 ELSE 1 END, created_at DESC LIMIT 1",
        email)
    if event is None:
        return None
    tasks = db.fetch_all(
        "SELECT t.id, t.event_id, t.title, t.category, t.due_date, t.status, t.asset_id, "
        "t.license_id, t.note, t.completed_by, t.completed_at, t.created_at, "
        "a.asset_tag "
        "FROM onboarding_tasks t LEFT JOIN assets a ON a.id = t.asset_id "
        "WHERE t.event_id = $1 ORDER BY t.created_at ASC",
        event["id"])
    return {"event_type": event["event_type"], "start_date": event["start_date"],
            "tasks": [project(OnboardingTask, t) for t in tasks]}


@router.get("/summary")
def summary(me: Principal = ME, db: Db = DB):
    me_row = db.fetch_optional(
        "SELECT id, name, email, department FROM users WHERE id = $1", me.id)
    if me_row is None:
        raise not_found("user not found")
    devices = db.fetch_all(
        f"{ASSET_SELECT} WHERE a.assigned_to_user_id = $1 AND a.status != 'RETIRED' "
        "ORDER BY a.asset_tag",
        me.id)
    seats = fetch_my_seats(db, me.id)
    open_requests = db.scalar(
        "SELECT COUNT(*) FROM tickets WHERE requester_id = $1 "
        "AND status IN ('OPEN', 'IN_PROGRESS')",
        me.id)
    recent = db.fetch_all(
        "SELECT id, ticket_number, title, status, priority, updated_at FROM tickets "
        "WHERE requester_id = $1 ORDER BY updated_at DESC, created_at DESC LIMIT 10",
        me.id)
    recent_tickets = [{k: r[k] for k in
                       ("id", "ticket_number", "title", "status", "priority", "updated_at")}
                      for r in recent]
    onboarding = fetch_my_onboarding(db, me_row["email"])
    return JsonOut({
        "user": {"id": me_row["id"], "name": me_row["name"],
                 "email": me_row["email"], "department": me_row["department"]},
        "devices": [project(Asset, d) for d in devices],
        "seats": seats,
        "open_requests": open_requests,
        "recent_tickets": recent_tickets,
        "onboarding": onboarding,
    })


@router.get("/assets")
def my_assets(me: Principal = ME, db: Db = DB):
    rows = db.fetch_all(
        f"{ASSET_SELECT} WHERE a.assigned_to_user_id = $1 AND a.status != 'RETIRED' "
        "ORDER BY a.asset_tag",
        me.id)
    return JsonOut([project(Asset, a) for a in rows])
