"""Port of backend/src/routes/licenses.rs."""
import math

from fastapi import APIRouter
from pydantic import BaseModel

from itms.app import Mount
from itms.auth_ctx import ADMIN
from itms.db import DB, Db, Sql
from itms.errors import AppError
from itms.models.rows import License
from itms.util import escape_like, page_params, push_pagination, total_header
from itms.wire import JsonOut, QBool, QInt, project, query

router = APIRouter()
MOUNTS = [Mount("/licenses", router)]

# Slice 26-138: money validation, list


def invalid_money(v: float) -> bool:
    return not math.isfinite(v) or v < 0.0


def validate_money(field: str, v: float | None) -> None:
    if v is not None and invalid_money(v):
        raise AppError(422, f"{field} must be >= 0")


LICENSE_SELECT = (
    "SELECT l.id, l.name, l.vendor, l.license_type, l.seats_total, "
    "(SELECT COUNT(*) FROM license_allocations a WHERE a.license_id = l.id AND a.revoked_at IS NULL) AS seats_used, "
    "l.cost_per_seat, l.cost_total, l.currency, l.expiry_date, l.renewal_cost, l.notes, l.active, "
    "l.created_at, l.updated_at FROM licenses l"
)


class LicenseQuery(BaseModel):
    search: str | None = None
    scope: str | None = None  # all | expired | expiring (90d)
    include_inactive: QBool | None = None
    limit: QInt | None = None
    offset: QInt | None = None


def push_license_filters(qb: Sql, q: LicenseQuery) -> None:
    """Shared WHERE builder for the data + count queries (R3-OPS-03)."""
    qb.push(" WHERE 1 = 1")
    if q.include_inactive is not True:
        qb.push(" AND l.active = TRUE")
    if q.search is not None:
        pat = f"%{escape_like(q.search)}%"
        qb.push(" AND (l.name ILIKE ").bind(pat).push(" ESCAPE '\\'")
        qb.push(" OR COALESCE(l.vendor, '') ILIKE ").bind(pat).push(" ESCAPE '\\'")
        qb.push(")")
    if q.scope == "expired":
        qb.push(" AND l.expiry_date IS NOT NULL AND l.expiry_date < CURRENT_DATE")
    elif q.scope == "expiring":
        qb.push(
            " AND l.expiry_date IS NOT NULL AND l.expiry_date >= CURRENT_DATE"
            " AND l.expiry_date <= CURRENT_DATE + 90"
        )
    elif q.scope in ("all", None):
        pass
    else:
        raise AppError(422, "scope must be all, expired or expiring")


@router.get("", dependencies=[ADMIN])
def list_licenses(params: LicenseQuery = query(LicenseQuery), db: Db = DB):  # noqa: B008
    qb = Sql(LICENSE_SELECT)
    cqb = Sql("SELECT COUNT(*) FROM licenses l")
    push_license_filters(qb, params)
    push_license_filters(cqb, params)
    total = db.scalar(cqb.text, *cqb.args)
    qb.push(" ORDER BY l.expiry_date ASC NULLS LAST, l.name")
    limit, offset = page_params(params.limit, params.offset)
    push_pagination(qb, 100 if limit is None else limit, offset)
    rows = db.fetch_all(qb.text, *qb.args)
    return JsonOut([project(License, r) for r in rows], headers=total_header(total))
