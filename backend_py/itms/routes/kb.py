"""Port of backend/src/routes/kb.rs
(slices 50-167 · 177-323 · 332-384 · 394-529 · 531-565).

Mounts two prefixes: ``/kb`` (this router, nested in Rust) and
``/tickets`` (the single ``convert-to-article`` route registered at the
top level in Rust ``routes/mod.rs``).
"""

import uuid
from datetime import datetime

from fastapi import APIRouter
from pydantic import BaseModel

from itms import role_tiers
from itms.app import Mount
from itms.db import DB, Db
from itms.errors import AppError, not_found
from itms.util import escape_like, page_params, total_header
from itms.wire import JsonOut, QInt, plain_uuid_path, project, query

router = APIRouter()
tickets_router = APIRouter()
MOUNTS = [Mount("/kb", router), Mount("/tickets", tickets_router)]


class KbArticle(BaseModel):
    id: uuid.UUID
    ticket_type: str
    title: str
    body: str
    source_ticket_id: uuid.UUID | None
    created_by: uuid.UUID | None
    updated_by: uuid.UUID | None
    created_at: datetime
    updated_at: datetime
    created_by_name: str | None = None  # #[sqlx(default)]
    updated_by_name: str | None = None  # #[sqlx(default)]


class CannedResponse(BaseModel):
    id: uuid.UUID
    title: str
    body: str
    created_by: uuid.UUID | None
    created_at: datetime


ARTICLE_SELECT = (
    "SELECT a.id, a.ticket_type, a.title, a.body, a.source_ticket_id, "
    "a.created_by, a.updated_by, a.created_at, a.updated_at, "
    "cu.name AS created_by_name, uu.name AS updated_by_name "
    "FROM kb_articles a "
    "LEFT JOIN users cu ON cu.id = a.created_by "
    "LEFT JOIN users uu ON uu.id = a.updated_by"
)


def require_staff(role: str) -> None:
    # TBE-27: strict allowlist via is_staff_role — the old EMPLOYEE-denylist
    # check failed OPEN for any unexpected role value.
    if not role_tiers.is_staff(role):
        raise AppError(403, "IT support engineers and admins only")


def normalize_type(raw: str | None) -> str:
    """Canonical ticket-type: trim + uppercase, default INCIDENT,
    legacy "REQUEST" -> "SERVICE_REQUEST"."""
    upper = ("INCIDENT" if raw is None else raw).strip().upper()
    if not upper:
        return "INCIDENT"
    if upper == "REQUEST":
        return "SERVICE_REQUEST"
    return upper


def resolve_update_ticket_type(provided: str | None, current: str) -> str:
    """R3-OPS-06 (#235): resolve the ticket_type for a PUT. Absent keeps the
    stored value; a present-but-empty/whitespace value is a 422 — it must
    never silently reset the article to INCIDENT via normalize_type("")."""
    if provided is None:
        return normalize_type(current)
    if not provided.strip():
        raise AppError(422, "ticket_type must not be empty")
    return normalize_type(provided)


def search_filter(term: str) -> str:
    """GL-TKT-BE-05 (#345): KB list search condition — LIKE wildcards escaped
    via the tickets helper, quotes doubled for the SQL literal, ESCAPE '\\'
    on each predicate."""
    esc = escape_like(term).replace("'", "''")
    return f"(a.title ILIKE '%{esc}%' ESCAPE '\\' OR a.body ILIKE '%{esc}%' ESCAPE '\\')"


def suggest_token(token: str) -> str:
    """GL-TKT-BE-05 (#345): one suggest token — wildcard-escaped, quote-doubled."""
    return escape_like(token).replace("'", "''")


class ArticleListQuery(BaseModel):
    ticket_type: str | None = None
    search: str | None = None
    limit: QInt | None = None
    offset: QInt | None = None


@router.get("/articles")
def list_articles(params: ArticleListQuery = query(ArticleListQuery), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    conds: list[str] = []
    if params.ticket_type and params.ticket_type != "ALL":
        normalized = normalize_type(params.ticket_type)
        if normalized == "SERVICE_REQUEST":
            # Match historical 'REQUEST' rows too.
            conds.append("a.ticket_type IN ('SERVICE_REQUEST', 'REQUEST')")
        else:
            conds.append(f"a.ticket_type = '{normalized.replace(chr(39), chr(39) * 2)}'")
    term = params.search.strip() if params.search is not None else ""
    if term:
        conds.append(search_filter(term))
    where_sql = f" WHERE {' AND '.join(conds)}" if conds else ""

    # Count query mirrors the same WHERE (joins are 1:1, COUNT(*) is exact).
    total = db.scalar(f"SELECT COUNT(*) FROM kb_articles a{where_sql}")

    sql = ARTICLE_SELECT + where_sql + " ORDER BY a.updated_at DESC"
    limit, offset = page_params(params.limit, params.offset)
    limit = 50 if limit is None else limit
    sql += f" LIMIT {limit} OFFSET {offset}"

    rows = db.fetch_all(sql)
    return JsonOut([project(KbArticle, r) for r in rows], headers=total_header(total))


@router.get("/articles/{id}")
def get_article(id=plain_uuid_path("id"), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    row = db.fetch_optional(f"{ARTICLE_SELECT} WHERE a.id = $1", id)
    if row is None:
        raise not_found("article not found")
    return JsonOut(project(KbArticle, row))
