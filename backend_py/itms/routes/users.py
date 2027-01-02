"""Port of backend/src/routes/users.rs."""
import psycopg
from fastapi import APIRouter
from pydantic import BaseModel

from itms.app import Mount
from itms.auth_ctx import ADMIN, ME, STAFF, Principal
from itms.db import DB, Db, Sql
from itms.errors import AppError, not_found
from itms.models.rows import User
from itms.security import MIN_PASSWORD_LENGTH, hash_password, password_too_short
from itms.util import audit, escape_like, page_params, push_pagination, total_header
from itms.wire import In, JsonOut, QInt, json_body, plain_uuid_path, project, query

router = APIRouter()
MOUNTS = [Mount("/users", router)]

COLS = "id, email, name, role, department, active, created_at"

# Slice 41-170: helpers + list


def user_sort(col: str) -> str:
    return {
        "email": "email",
        "role": "role",
        "department": "department",
        "created_at": "created_at",
    }.get(col, "name")


def role_is_active(db, code: str) -> bool:
    """Role master check: the code must exist in `roles` and be active."""
    found = db.fetch_optional("SELECT code FROM roles WHERE code = $1 AND active", code)
    return found is not None


def bad_role() -> AppError:
    return AppError(400, "role must be an active role from the role master")


def search_pattern(search: str) -> str:
    return f"%{escape_like(search.strip())}%"


def normalize_email(raw: str):
    email = raw.strip().lower()
    if not email or "@" not in email:
        return None
    return email


class ListParams(BaseModel):
    search: str | None = None
    role: str | None = None
    department: str | None = None
    limit: QInt | None = None
    offset: QInt | None = None
    sort: str | None = None
    order: str | None = None


@router.get("", dependencies=[STAFF])
def list_users(params: ListParams = query(ListParams), db: Db = DB):  # noqa: B008
    qb = Sql(f"SELECT {COLS} FROM users WHERE 1=1")
    cqb = Sql("SELECT COUNT(*) FROM users WHERE 1=1")
    if params.search is not None and params.search.strip():
        like = search_pattern(params.search)
        for q in (qb, cqb):
            q.push(" AND (name ILIKE ").bind(like).push(" ESCAPE '\\'")
            q.push(" OR email ILIKE ").bind(like).push(" ESCAPE '\\'").push(")")
    if params.role:
        qb.push(" AND role = ").bind(params.role)
        cqb.push(" AND role = ").bind(params.role)
    if params.department:
        qb.push(" AND department = ").bind(params.department)
        cqb.push(" AND department = ").bind(params.department)
    qb.push(" ORDER BY ").push(user_sort(params.sort or "name"))
    qb.push(" DESC" if params.order == "desc" else " ASC")
    qb.push(", name ASC")
    limit, offset = page_params(params.limit, params.offset)
    if limit is None:
        limit = 100  # default page so an omitted limit cannot dump the whole table
    push_pagination(qb, limit, offset)
    rows = db.fetch_all(qb.text, *qb.args)
    if limit is not None:
        total = db.scalar(cqb.text, *cqb.args)
    else:
        total = len(rows)
    return JsonOut([project(User, r) for r in rows], headers=total_header(total))


def _constraint_conflict(e) -> bool:
    return bool(e.diag and e.diag.constraint_name)


# Slice 172-241: create


class CreateUser(In):
    email: str
    name: str
    role: str | None = None
    department: str | None = None
    password: str


def _hash_or_500(password: str) -> str:
    try:
        return hash_password(password)
    except Exception:  # noqa: BLE001 - Rust maps any hashing failure to this 500
        raise AppError(500, "password hashing failed") from None


@router.post("", dependencies=[ADMIN])
def create_user(me: Principal = ME, body: CreateUser = json_body(CreateUser), db: Db = DB):  # noqa: B008
    email = normalize_email(body.email)
    if email is None:
        raise AppError(400, "valid email and name required")
    if not body.name.strip():
        raise AppError(400, "valid email and name required")
    role = body.role if body.role is not None else "EMPLOYEE"
    if not role_is_active(db, role):
        raise bad_role()
    if password_too_short(body.password):
        raise AppError(400, f"password must be at least {MIN_PASSWORD_LENGTH} characters")
    department = body.department if body.department is not None else "IT"
    password_hash = _hash_or_500(body.password)
    try:
        row = db.fetch_one(
            f"INSERT INTO users (email, name, role, department, password_hash) "
            f"VALUES ($1, $2, $3, $4, $5) RETURNING {COLS}",
            email, body.name.strip(), role, department, password_hash)
    except psycopg.errors.IntegrityError as e:
        if _constraint_conflict(e):
            raise AppError(409, "email already exists") from None
        raise
    audit(db, me.id, "USER_CREATE", "user", row["id"],
          {"old": {}, "new": {"email": row["email"], "name": row["name"],
                              "role": row["role"], "department": row["department"]}})
    return JsonOut(project(User, row), 201)


# Slice 243-386: update (+ session revocation)


class UpdateUser(In):
    email: str | None = None
    name: str | None = None
    role: str | None = None
    department: str | None = None
    active: bool | None = None
    password: str | None = None


def _password_hash_for_update(password):
    if password is None:
        return None
    if password_too_short(password):
        raise AppError(400, f"password must be at least {MIN_PASSWORD_LENGTH} characters")
    return _hash_or_500(password)


@router.patch("/{id}", dependencies=[ADMIN])
def update_user(me: Principal = ME, id=plain_uuid_path("id"),  # noqa: B008
                body: UpdateUser = json_body(UpdateUser), db: Db = DB):  # noqa: B008
    existing = db.fetch_optional(f"SELECT {COLS} FROM users WHERE id = $1", id)
    if existing is None:
        raise not_found("user not found")
    if existing["email"] == "admin@itms.local" and body.active is False:
        raise AppError(400, "cannot disable the seed admin")
    if body.role is not None and not role_is_active(db, body.role):
        raise bad_role()
    new_email = None
    if body.email is not None:
        new_email = normalize_email(body.email)
        if new_email is None:
            raise AppError(400, "valid email required")
    if id == me.id:
        if body.role is not None and body.role != existing["role"]:
            raise AppError(400, "cannot change your own role")
        if body.active is False:
            raise AppError(400, "cannot deactivate your own account")
    password_hash = _password_hash_for_update(body.password)
    try:
        row = db.fetch_optional(
            "UPDATE users SET email = COALESCE($1, email), name = COALESCE($2, name), "
            "role = COALESCE($3, role), department = COALESCE($4, department), "
            "active = COALESCE($5, active), password_hash = COALESCE($6, password_hash) "
            f"WHERE id = $7 RETURNING {COLS}",
            new_email,
            None if body.name is None else body.name.strip(),
            body.role, body.department, body.active, password_hash, id)
    except psycopg.errors.IntegrityError as e:
        if _constraint_conflict(e):
            raise AppError(409, "email already exists") from None
        raise
    if row is None:
        raise not_found("user not found")
    # R3-SEC-01 (#229) users.rs:353-361: security-relevant changes revoke the
    # target's sessions immediately. Name/department/email-only edits and
    # reactivation do NOT revoke.
    revoke_sessions = (
        body.password is not None
        or body.active is False
        or (body.role is not None and body.role != existing["role"])
    )
    if revoke_sessions:
        db.execute("DELETE FROM sessions WHERE user_id = $1", id)
    new = {"email": row["email"], "name": row["name"], "role": row["role"],
           "department": row["department"], "active": row["active"]}
    if body.password is not None:
        new["password_changed"] = True
    audit(db, me.id, "USER_UPDATE", "user", row["id"],
          {"old": {k: existing[k] for k in ("email", "name", "role", "department", "active")},
           "new": new})
    return JsonOut(project(User, row))


# Slice 388-397: test helper


def role_of(db, id) -> str | None:
    """Small helper so tests can fetch a user's role without a session roundtrip."""
    try:
        row = db.fetch_optional("SELECT role FROM users WHERE id = $1", id)
    except Exception:  # noqa: BLE001 - Rust: .ok().flatten()
        return None
    return None if row is None else row["role"]
