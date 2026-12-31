"""Port of backend/src/routes/portal.rs (employee self-service portal).

Every handler scopes by the session user (``me.id`` from ``require_auth``);
a client-supplied user id is never trusted. ``portal_apps`` is the
any-authenticated catalogue and takes no actor.
"""

import uuid

from fastapi import APIRouter

from itms import role_tiers
from itms.app import Mount
from itms.auth_ctx import ME, Principal
from itms.db import DB, Db
from itms.errors import AppError, not_found
from itms.models.requests import CreateTicketRequest
from itms.models.rows import Asset, LicenseAllocation, OnboardingTask
from itms.routes.apps import fetch_app_checks
from itms.routes.tickets import apply_status_transition, create_ticket_core
from itms.shared.asset_sql import ASSET_SELECT
from itms.shared.notify import notify
from itms.shared.ticket_rules import validate_status_value
from itms.util import audit
from itms.wire import BlankUuid, In, JsonOut, json_body, project, uuid_path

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


CAT_COLS = ("id", "name", "vendor", "license_type", "seats_total", "seats_used",
            "free_seats", "cost_per_seat", "currency", "pending_request_ticket_id")


@router.get("/licenses")
def my_licenses(me: Principal = ME, db: Db = DB):
    mine = fetch_my_seats(db, me.id)
    rows = db.fetch_all(
        "SELECT l.id, l.name, l.vendor, l.license_type, l.seats_total, "
        "(SELECT COUNT(*) FROM license_allocations a "
        " WHERE a.license_id = l.id AND a.revoked_at IS NULL) AS seats_used, "
        "(l.seats_total - (SELECT COUNT(*) FROM license_allocations a "
        " WHERE a.license_id = l.id AND a.revoked_at IS NULL))::bigint AS free_seats, "
        "l.cost_per_seat, l.currency, "
        "(SELECT t.id FROM tickets t "
        " WHERE t.license_id = l.id AND t.requester_id = $1 "
        "   AND t.status IN ('OPEN', 'IN_PROGRESS') "
        " ORDER BY t.created_at DESC LIMIT 1) AS pending_request_ticket_id "
        "FROM licenses l "
        "WHERE l.active = TRUE "
        "  AND (l.expiry_date IS NULL OR l.expiry_date >= CURRENT_DATE) "
        "ORDER BY l.name",
        me.id)
    catalogue = [{k: r[k] for k in CAT_COLS} for r in rows]
    return JsonOut({"mine": mine, "catalogue": catalogue})


@router.post("/licenses/{id}/release")
def release_seat(me: Principal = ME, id=uuid_path("id"), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    with db.begin() as tx:
        alloc = tx.fetch_optional(
            "UPDATE license_allocations SET revoked_at = NOW() "
            "WHERE license_id = $1 AND user_id = $2 AND revoked_at IS NULL "
            "RETURNING id, license_id, user_id, assigned_at, revoked_at, "
            "(SELECT name FROM users WHERE id = $2) AS user_name, "
            "(SELECT email FROM users WHERE id = $2) AS user_email",
            id, me.id)
        if alloc is None:
            raise not_found("no active seat on this license")
        alloc = project(LicenseAllocation, alloc)
        license_name = tx.scalar_optional("SELECT name FROM licenses WHERE id = $1", id)
        audit(tx, me.id, "PORTAL_SEAT_RELEASED", "license", id,
              {"license_id": id, "license_name": license_name,
               "allocation_id": alloc["id"]})
    return JsonOut(alloc)


class PortalCreateTicketRequest(In):
    title: str
    description: str = ""
    priority: str | None = None
    ticket_type: str | None = None
    # Parsed only to be discarded: requester is ALWAYS the session user.
    # Plain uuid (Rust Option<Uuid>): "" is a 422 here, unlike asset/license.
    requester_id: uuid.UUID | None = None
    asset_id: BlankUuid = None
    license_id: BlankUuid = None


@router.post("/tickets")
def create_portal_ticket(me: Principal = ME, body: PortalCreateTicketRequest = json_body(PortalCreateTicketRequest), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    if body.asset_id is not None and not db.scalar(
            "SELECT EXISTS(SELECT 1 FROM assets WHERE id = $1 AND assigned_to_user_id = $2)",
            body.asset_id, me.id):
        raise AppError(422, "asset not found or not assigned to you")
    create_body = CreateTicketRequest(
        title=body.title, description=body.description, ticket_type=body.ticket_type,
        priority=body.priority, requester_id=me.id, assignee_id=None,
        asset_id=body.asset_id, license_id=body.license_id)
    return JsonOut(create_ticket_core(db, me.id, me.role, create_body), 201)


class PortalTicketStatusRequest(In):
    status: str


@router.patch("/tickets/{id}/status")
def portal_ticket_status(me: Principal = ME, id=uuid_path("id"), body: PortalTicketStatusRequest = json_body(PortalTicketStatusRequest), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    new_status = validate_status_value(body.status)
    if new_status not in ("RESOLVED", "OPEN"):
        raise AppError(422, "portal status actions support RESOLVED (solved) or OPEN (reopen) only")
    requester = db.scalar_optional("SELECT requester_id FROM tickets WHERE id = $1", id)
    if requester != me.id:
        raise not_found("ticket not found")
    updated, old_status = apply_status_transition(db, me.id, id, new_status)
    assignee = updated["assignee_id"]
    if assignee is not None and assignee != me.id:
        notify(db, assignee, "TICKET_STATUS",
               f"{updated['ticket_number']} → {new_status.replace('_', ' ')}",
               f"Status of {updated['title']} changed from "
               f"{old_status.replace('_', ' ')} to {new_status.replace('_', ' ')}",
               "ticket", id)
    return JsonOut(updated)


@router.get("/team")
def team(me: Principal = ME, db: Db = DB):
    department = db.scalar_optional("SELECT department FROM users WHERE id = $1", me.id)
    if department is None:
        raise not_found("user not found")
    if department.strip():
        colleague_rows = db.fetch_all(
            "SELECT id, name, email, role, department FROM users "
            "WHERE department = $1 AND id != $2 AND active = TRUE ORDER BY name",
            department, me.id)
    else:
        colleague_rows = []
    candidates = db.fetch_all(
        "SELECT id, name, email, role, department FROM users WHERE active = TRUE ORDER BY name")
    contact_rows = [r for r in candidates if role_tiers.is_staff(r["role"])]

    role_names = {r["code"]: r["name"] for r in
                  db.fetch_all("SELECT code, name FROM roles")}

    def display_role(code):
        return role_names.get(code, code)

    person_ids = [r["id"] for r in [*colleague_rows, *contact_rows]]
    sites = {}
    if person_ids:
        for row in db.fetch_all(
                "SELECT a.assigned_to_user_id, "
                "concat_ws(' / ', NULLIF(l.site, ''), NULLIF(l.building, ''), "
                "NULLIF(l.floor, ''), NULLIF(l.room, '')) AS path "
                "FROM assets a JOIN locations l ON l.id = a.location_id "
                "WHERE a.assigned_to_user_id = ANY($1::uuid[]) AND a.status != 'RETIRED'",
                person_ids):
            path = row["path"]
            if not path:
                continue
            uid = row["assigned_to_user_id"]
            if uid not in sites:
                sites[uid] = path
            elif sites[uid] != path:
                sites[uid] = None

    emails = [r["email"].lower() for r in [*colleague_rows, *contact_rows]]
    moves = {}
    if emails:
        for row in db.fetch_all(
                "SELECT LOWER(person_email) AS email, event_type, start_date "
                "FROM onboarding_events WHERE LOWER(person_email) = ANY($1::text[]) "
                "ORDER BY CASE WHEN status = 'OPEN' THEN 0 ELSE 1 END, created_at DESC",
                emails):
            moves.setdefault(row["email"],
                             {"kind": row["event_type"], "date": row["start_date"]})

    colleagues = [{
        "id": r["id"], "name": r["name"], "email": r["email"],
        "department": r["department"], "role_code": r["role"],
        "role": display_role(r["role"]),
        "site": sites.get(r["id"]),
        "next_move": moves.get(r["email"].lower()),
    } for r in colleague_rows]
    it_contacts = [{
        "id": r["id"], "name": r["name"], "email": r["email"],
        "role_code": r["role"], "role": display_role(r["role"]),
        "site": sites.get(r["id"]),
        "next_move": moves.get(r["email"].lower()),
    } for r in contact_rows]
    return JsonOut({"department": department, "colleagues": colleagues,
                    "it_contacts": it_contacts})


@router.get("/apps")
def portal_apps(q: str | None = None, db: Db = DB):
    needle = (q or "").strip()
    return JsonOut(fetch_app_checks(db, needle, 500))


@router.get("/assets")
def my_assets(me: Principal = ME, db: Db = DB):
    rows = db.fetch_all(
        f"{ASSET_SELECT} WHERE a.assigned_to_user_id = $1 AND a.status != 'RETIRED' "
        "ORDER BY a.asset_tag",
        me.id)
    return JsonOut([project(Asset, a) for a in rows])
