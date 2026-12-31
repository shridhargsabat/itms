"""Port of backend/src/routes/notifications.rs (route slices 132-210).

`notify`/`truncate_chars` (Rust lines 30-130) already live in
`itms.shared.notify` (F14) and are imported by the ticket/request handlers.
"""
from fastapi import APIRouter
from pydantic import BaseModel

from itms.app import Mount
from itms.auth_ctx import ME, Principal
from itms.db import DB, Db
from itms.models.rows import Notification
from itms.util import page_params, total_header
from itms.wire import JsonOut, QBool, QInt, project, query

router = APIRouter()
MOUNTS = [Mount("/notifications", router)]
COLS = "n.id, n.user_id, n.kind, n.title, n.body, n.ref_type, n.ref_id, n.read_at, n.created_at"


class NotificationQuery(BaseModel):
    limit: QInt | None = None
    offset: QInt | None = None
    unread: QBool | None = None


@router.get("")
def list_notifications(me: Principal = ME, params: NotificationQuery = query(NotificationQuery), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    where_sql = " WHERE n.user_id = $1"
    if params.unread is True:
        where_sql += " AND n.read_at IS NULL"
    total = db.scalar(f"SELECT COUNT(*) FROM notifications n{where_sql}", me.id)
    limit, offset = page_params(params.limit, params.offset)
    limit = 50 if limit is None else limit
    rows = db.fetch_all(
        f"SELECT {COLS} FROM notifications n{where_sql} ORDER BY n.created_at DESC LIMIT $2 OFFSET $3",
        me.id, limit, offset)
    return JsonOut([project(Notification, r) for r in rows], headers=total_header(total))
