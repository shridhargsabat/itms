"""Port of backend/src/routes/audit.rs."""
from fastapi import APIRouter
from pydantic import BaseModel

from itms.app import Mount
from itms.auth_ctx import STAFF
from itms.db import DB, Db
from itms.models.rows import AuditLogEntry
from itms.util import page_params, total_header
from itms.wire import JsonOut, QInt, project, query

router = APIRouter()
MOUNTS = [Mount("/audit", router)]
COLS = "al.id, al.actor_id, al.action, al.target_type, al.target_id, al.diff, al.created_at, u.name AS actor_name"


class AuditLogParams(BaseModel):
    limit: QInt | None = None
    offset: QInt | None = None
    sort: str | None = None
    order: str | None = None


def audit_sort(col: str) -> str:
    """Whitelisted ORDER BY columns (audit.rs:31-40); unknown values fall back silently."""
    return {
        "created_at": "al.created_at",
        "actor_name": "u.name",
        "action": "al.action",
        "target_type": "al.target_type",
        "target_id": "al.target_id",
    }.get(col, "al.created_at")


@router.get("/log", dependencies=[STAFF])
def audit_log(params: AuditLogParams = query(AuditLogParams), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    # Always paginated (default 20) — audit logs grow without bound.
    limit, offset = page_params(params.limit, params.offset)
    limit = 20 if limit is None else limit

    total = db.scalar("SELECT COUNT(*) FROM audit_logs")

    # Only whitelisted fragments are interpolated (audit_sort / validated direction).
    order_sql = "ASC" if params.order == "asc" else "DESC"
    sort_sql = audit_sort(params.sort if params.sort is not None else "created_at")
    sql = (
        f"SELECT {COLS} FROM audit_logs al LEFT JOIN users u ON u.id = al.actor_id "
        f"ORDER BY {sort_sql} {order_sql} LIMIT $1 OFFSET $2"
    )

    entries = db.fetch_all(sql, limit, offset)
    return JsonOut([project(AuditLogEntry, r) for r in entries], headers=total_header(total))
