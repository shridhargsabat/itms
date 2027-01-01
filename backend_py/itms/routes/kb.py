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
from starlette.responses import Response

from itms import role_tiers
from itms.app import Mount
from itms.auth_ctx import ME, Principal
from itms.db import DB, Db
from itms.errors import AppError, not_found
from itms.util import audit, escape_like, page_params, total_header
from itms.wire import In, JsonOut, QInt, json_body, plain_uuid_path, project, query, uuid_path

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


def require_admin(role: str) -> None:
    if not role_tiers.is_admin(role):
        raise AppError(403, "admins only")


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


def like_pattern(term: str) -> str:
    """P-6: bound LIKE pattern for a search term — wildcards escaped via
    the tickets helper so percent/underscore/backslash stay literal under
    the ESCAPE clause, then wrapped in percent signs. The caller binds
    the result as a query parameter; quotes need no doubling once bound
    (previously the term was escaped, quote-doubled, and interpolated
    into the SQL text)."""
    return f"%{escape_like(term)}%"


class ArticleListQuery(BaseModel):
    ticket_type: str | None = None
    search: str | None = None
    limit: QInt | None = None
    offset: QInt | None = None


@router.get("/articles")
def list_articles(params: ArticleListQuery = query(ArticleListQuery), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    # P-6: every user-supplied value is a bound parameter ($n), never
    # interpolated into the SQL text; conds carry only static fragments
    # plus placeholder numbers derived from len(params).
    conds: list[str] = []
    bind: list = []
    if params.ticket_type and params.ticket_type != "ALL":
        normalized = normalize_type(params.ticket_type)
        if normalized == "SERVICE_REQUEST":
            # Match historical 'REQUEST' rows too (static literals only).
            conds.append("a.ticket_type IN ('SERVICE_REQUEST', 'REQUEST')")
        else:
            bind.append(normalized)
            conds.append(f"a.ticket_type = ${len(bind)}")
    term = params.search.strip() if params.search is not None else ""
    if term:
        bind.append(like_pattern(term))
        ph = f"${len(bind)}"
        conds.append(f"(a.title ILIKE {ph} ESCAPE '\\' OR a.body ILIKE {ph} ESCAPE '\\')")
    where_sql = f" WHERE {' AND '.join(conds)}" if conds else ""

    # Count query mirrors the same WHERE (joins are 1:1, COUNT(*) is exact).
    total = db.scalar(f"SELECT COUNT(*) FROM kb_articles a{where_sql}", *bind)

    sql = ARTICLE_SELECT + where_sql + " ORDER BY a.updated_at DESC"
    limit, offset = page_params(params.limit, params.offset)
    limit = 50 if limit is None else limit
    bind.extend((limit, offset))
    sql += f" LIMIT ${len(bind) - 1} OFFSET ${len(bind)}"

    rows = db.fetch_all(sql, *bind)
    return JsonOut([project(KbArticle, r) for r in rows], headers=total_header(total))


@router.get("/articles/{id}")
def get_article(id=plain_uuid_path("id"), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    row = db.fetch_optional(f"{ARTICLE_SELECT} WHERE a.id = $1", id)
    if row is None:
        raise not_found("article not found")
    return JsonOut(project(KbArticle, row))


class CreateArticleRequest(In):
    ticket_type: str | None = None
    title: str
    body: str


@router.post("/articles")
def create_article(me: Principal = ME, body: CreateArticleRequest = json_body(CreateArticleRequest), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    require_staff(me.role)
    if not body.title.strip() or not body.body.strip():
        raise AppError(422, "title and body are required")
    ticket_type = normalize_type(body.ticket_type)
    article_id = db.scalar(
        "INSERT INTO kb_articles (ticket_type, title, body, created_by, updated_by) "
        "VALUES ($1, $2, $3, $4, $4) RETURNING id",
        ticket_type, body.title.strip(), body.body.strip(), me.id)
    audit(db, me.id, "KB_ARTICLE_CREATED", "kb_article", article_id,
          {"ticket_type": ticket_type, "title": body.title.strip()})
    row = db.fetch_one(f"{ARTICLE_SELECT} WHERE a.id = $1", article_id)
    return JsonOut(project(KbArticle, row), 201)


class UpdateArticleRequest(In):
    ticket_type: str | None = None
    title: str | None = None
    body: str | None = None


@router.put("/articles/{id}")
def update_article(me: Principal = ME, id=plain_uuid_path("id"),  # noqa: B008 - FastAPI Depends-in-default pattern
                   body: UpdateArticleRequest = json_body(UpdateArticleRequest), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    require_staff(me.role)
    current = db.fetch_optional(
        "SELECT ticket_type, title, body FROM kb_articles WHERE id = $1", id)
    if current is None:
        raise not_found("article not found")
    new_tt = resolve_update_ticket_type(body.ticket_type, current["ticket_type"])
    new_title = body.title.strip() if body.title is not None else current["title"]
    new_body = body.body.strip() if body.body is not None else current["body"]
    # GL-TKT-BE-04 (#347): the SELECT above is only the pre-image for partial
    # fields — a concurrent delete between it and the UPDATE must not write a
    # phantom audit row or 500 on the re-read. rows_affected==0 means the row
    # vanished (or never existed): 404, and no audit row.
    if db.execute(
        "UPDATE kb_articles SET ticket_type = $2, title = $3, body = $4, "
        "updated_by = $5, updated_at = NOW() WHERE id = $1",
        id, new_tt, new_title, new_body, me.id) == 0:
        raise not_found("article not found")
    audit(db, me.id, "KB_ARTICLE_UPDATED", "kb_article", id, {})
    row = db.fetch_optional(f"{ARTICLE_SELECT} WHERE a.id = $1", id)
    if row is None:
        raise not_found("article not found")
    return JsonOut(project(KbArticle, row))


@router.delete("/articles/{id}")
def delete_article(me: Principal = ME, id=plain_uuid_path("id"), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    require_admin(me.role)
    if db.execute("DELETE FROM kb_articles WHERE id = $1", id) == 0:
        raise not_found("article not found")
    audit(db, me.id, "KB_ARTICLE_DELETED", "kb_article", id, {})
    return Response(status_code=204)


CANNED_SELECT = "SELECT id, title, body, created_by, created_at FROM canned_responses"


@router.get("/canned")
def list_canned(db: Db = DB):
    rows = db.fetch_all(f"{CANNED_SELECT} ORDER BY title")
    return JsonOut([project(CannedResponse, r) for r in rows])


class CreateCannedRequest(In):
    title: str
    body: str


@router.post("/canned")
def create_canned(me: Principal = ME, body: CreateCannedRequest = json_body(CreateCannedRequest), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    require_staff(me.role)
    if not body.title.strip() or not body.body.strip():
        raise AppError(422, "title and body are required")
    canned_id = db.scalar(
        "INSERT INTO canned_responses (title, body, created_by) VALUES ($1, $2, $3) RETURNING id",
        body.title.strip(), body.body.strip(), me.id)
    row = db.fetch_one(f"{CANNED_SELECT} WHERE id = $1", canned_id)
    return JsonOut(project(CannedResponse, row), 201)


@router.delete("/canned/{id}")
def delete_canned(me: Principal = ME, id=plain_uuid_path("id"), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    require_admin(me.role)
    if db.execute("DELETE FROM canned_responses WHERE id = $1", id) == 0:
        raise not_found("canned response not found")
    return Response(status_code=204)


class ConvertRequest(In):
    title: str | None = None
    body: str | None = None


def _trimmed_or_none(value: str | None) -> str | None:
    trimmed = value.strip() if value is not None else ""
    return trimmed or None


@tickets_router.post("/{id}/convert-to-article")
def convert_to_article(me: Principal = ME, id=uuid_path("id"),  # noqa: B008 - FastAPI Depends-in-default pattern
                       body: ConvertRequest = json_body(ConvertRequest), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    require_staff(me.role)
    # R4-BE-04 (#318): one tx + per-ticket advisory xact lock makes
    # check-then-insert atomic — a concurrent convert for the same ticket
    # blocks here, then sees the committed article and returns it instead of
    # inserting a duplicate (kb_articles.source_ticket_id has no UNIQUE).
    with db.begin() as tx:
        tx.execute("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", str(id))
        ticket = tx.fetch_optional(
            "SELECT ticket_type, status, title, description FROM tickets WHERE id = $1", id)
        if ticket is None:
            raise not_found("ticket not found")
        if ticket["status"] not in ("RESOLVED", "CLOSED"):
            raise AppError(422, "only resolved or closed tickets can become articles")
        # Idempotent on source_ticket_id: re-converting returns the existing
        # article instead of inserting a duplicate row.
        existing_id = tx.scalar_optional(
            "SELECT id FROM kb_articles WHERE source_ticket_id = $1 ORDER BY updated_at DESC LIMIT 1", id)
        if existing_id is not None:
            custom_title = _trimmed_or_none(body.title)
            custom_body = _trimmed_or_none(body.body)
            if custom_title is not None or custom_body is not None:
                current = tx.fetch_optional(
                    "SELECT title, body FROM kb_articles WHERE id = $1", existing_id)
                if current is not None:
                    tx.execute(
                        "UPDATE kb_articles SET title = $2, body = $3, "
                        "updated_by = $4, updated_at = NOW() WHERE id = $1",
                        existing_id,
                        custom_title if custom_title is not None else current["title"],
                        custom_body if custom_body is not None else current["body"],
                        me.id)
            # TBE-08: ticket-side row so the conversion shows in the timeline.
            audit(tx, me.id, "TICKET_CONVERT", "ticket", id,
                  {"article_id": existing_id, "reconvert": True})
            article_id, status = existing_id, 200
        else:
            tt = normalize_type(ticket["ticket_type"])
            title = _trimmed_or_none(body.title) or f"{ticket['title']} (how it was fixed)"
            body_text = _trimmed_or_none(body.body) or (
                f"Resolution for {ticket['title']}.\n\n"
                f"Ticket description:\n{ticket['description']}\n\n---\n"
                "Converted from ticket (capture-at-close).")
            article_id = tx.scalar(
                "INSERT INTO kb_articles (ticket_type, title, body, source_ticket_id, created_by, updated_by) "
                "VALUES ($1, $2, $3, $4, $5, $5) RETURNING id",
                tt, title, body_text, id, me.id)
            audit(tx, me.id, "KB_ARTICLE_FROM_TICKET", "kb_article", article_id,
                  {"ticket_id": id, "title": title})
            # TBE-08: ticket-side row so the conversion shows in the timeline
            # (previously only the kb_article-side row existed — invisible there).
            audit(tx, me.id, "TICKET_CONVERT", "ticket", id,
                  {"article_id": article_id, "title": title})
            status = 201
    row = db.fetch_one(f"{ARTICLE_SELECT} WHERE a.id = $1", article_id)
    return JsonOut(project(KbArticle, row), status)


@router.get("/suggest")
def suggest(params: ArticleListQuery = query(ArticleListQuery), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    # Reads the `search` field (ArticleListQuery), like the Rust handler.
    term = params.search.strip() if params.search is not None else ""
    if not term:
        return JsonOut([])
    tokens = term.split()
    # Tokenized AND match: every word must appear in title OR body (lite search).
    # P-6: bind each token's LIKE pattern as a parameter ($1..$n reused
    # for the title/body pair and, for $1, the title-match ORDER BY).
    bind = [like_pattern(t) for t in tokens]
    cond = " AND ".join(
        f"(a.title ILIKE ${i + 1} ESCAPE '\\' OR a.body ILIKE ${i + 1} ESCAPE '\\')"
        for i in range(len(tokens)))
    rows = db.fetch_all(
        f"{ARTICLE_SELECT} WHERE {cond} "
        f"ORDER BY (a.title ILIKE $1 ESCAPE '\\') DESC, a.updated_at DESC LIMIT 3", *bind)
    return JsonOut([project(KbArticle, r) for r in rows])
