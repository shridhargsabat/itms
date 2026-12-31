"""Port of backend/src/routes/comments.rs (ticket comments, timeline, attachments)."""

import uuid

import psycopg
from fastapi import APIRouter, Request
from pydantic import BaseModel
from starlette.responses import Response

from itms import role_tiers
from itms.app import Mount
from itms.auth_ctx import ME, Principal
from itms.db import DB, Db, Tx, jsonb
from itms.errors import AppError, not_found
from itms.models.requests import CreateCommentRequest
from itms.models.rows import TicketComment
from itms.shared.notify import notify
from itms.shared.ticket_rules import ensure_ticket_visible
from itms.util import audit
from itms.wire import JsonOut, json_body, parse_i64, project, uuid_path

MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024  # 10 MB
DEFAULT_THREAD_LIMIT = 100
MAX_THREAD_LIMIT = 500
MAX_COMMENT_CHARS = 4000
MAX_MENTIONS = 20
MAX_ATTACHMENTS_PER_TICKET = 20
MAX_ATTACHMENT_TOTAL_BYTES = 100 * 1024 * 1024

ALLOWED_CONTENT_TYPES = (
    "application/pdf",
    "application/json",
    "application/zip",
    "application/msword",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
    "text/plain",
    "text/csv",
    "text/markdown",
    "application/octet-stream",
)

router = APIRouter()
attachments_router = APIRouter()
MOUNTS = [Mount("/tickets", router), Mount("/attachments", attachments_router)]


def sanitize_content_type(raw: str | None) -> str:
    """Strip parameters, lowercase, keep only allowlisted types; else octet-stream."""
    normalized = (raw or "").split(";", 1)[0].strip().lower()
    return normalized if normalized in ALLOWED_CONTENT_TYPES else "application/octet-stream"


class ThreadListParams(BaseModel):
    limit: str | None = None
    offset: str | None = None


def _trimmed(v: str | None) -> str | None:
    if v is None:
        return None
    s = v.strip()
    return s or None


def parse_thread_page(p: ThreadListParams) -> tuple[int, int]:
    limit_s = _trimmed(p.limit)
    if limit_s is None:
        limit = DEFAULT_THREAD_LIMIT
    else:
        n = parse_i64(limit_s)
        if n is None or n < 1:
            raise AppError(422, f"invalid limit: {limit_s} (expected a positive integer)")
        limit = min(n, MAX_THREAD_LIMIT)
    offset_s = _trimmed(p.offset)
    if offset_s is None:
        offset = 0
    else:
        n = parse_i64(offset_s)
        if n is None:
            raise AppError(422, f"invalid offset: {offset_s} (expected an integer >= 0)")
        offset = max(n, 0)
    return limit, offset


def ensure_ticket(q: Db | Tx, ticket_id: uuid.UUID) -> tuple[str, str] | None:
    row = q.fetch_optional("SELECT title, status FROM tickets WHERE id = $1", ticket_id)
    return (row["title"], row["status"]) if row is not None else None


def reject_when_closed(status: str) -> None:
    if status == "CLOSED":
        raise AppError(422, "ticket is closed — reopen it before adding comments or attachments")


def lock_ticket_for_mutation(tx: Tx, ticket_id: uuid.UUID) -> tuple[str, str]:
    row = tx.fetch_optional("SELECT title, status FROM tickets WHERE id = $1 FOR UPDATE", ticket_id)
    if row is None:
        raise not_found("ticket not found")
    return row["title"], row["status"]


def check_attachment_quota(tx: Tx, ticket_id: uuid.UUID, new_bytes: int) -> None:
    row = tx.fetch_one(
        "SELECT COUNT(*) AS n, COALESCE(SUM(size_bytes), 0)::BIGINT AS total "
        "FROM ticket_attachments WHERE ticket_id = $1",
        ticket_id,
    )
    if row["n"] >= MAX_ATTACHMENTS_PER_TICKET:
        raise AppError(422, f"attachment limit reached: ticket already has {MAX_ATTACHMENTS_PER_TICKET} files")
    if row["total"] + new_bytes > MAX_ATTACHMENT_TOTAL_BYTES:
        raise AppError(413, "attachment quota exceeded: ticket already stores 100 MB")


def map_attachment_fk_violation(err: Exception) -> AppError:
    diag = getattr(err, "diag", None)
    constraint = getattr(diag, "constraint_name", None) or ""
    is_fk = getattr(err, "sqlstate", None) == "23503" or "fkey" in constraint
    if is_fk:
        if "ticket_id" in constraint:
            return not_found("ticket not found")
        return AppError(422, "uploader no longer exists")
    return AppError(500, "internal server error")


def _thread_params(request: Request) -> ThreadListParams:
    q = request.query_params
    return ThreadListParams(limit=q.get("limit"), offset=q.get("offset"))


COMMENT_COLS = "c.id, c.ticket_id, c.author_id, c.body, c.mentions, c.created_at, u.name AS author_name, u.role AS author_role"
ATTACHMENT_COLS = (
    "id, ticket_id, uploader_id, file_name, content_type, size_bytes, storage_key, created_at, uploader_name"
)


@router.get("/{ticket_id}/comments")
def list_comments(request: Request, me: Principal = ME,
                  ticket_id=uuid_path("ticket_id"), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    ensure_ticket_visible(db, ticket_id, me.id, me.role)
    if ensure_ticket(db, ticket_id) is None:
        raise not_found("ticket not found")
    limit, offset = parse_thread_page(_thread_params(request))
    rows = db.fetch_all(
        f"SELECT {COMMENT_COLS} FROM ticket_comments c JOIN users u ON u.id = c.author_id "
        "WHERE c.ticket_id = $1 ORDER BY c.created_at ASC, c.id ASC LIMIT $2 OFFSET $3",
        ticket_id, limit, offset,
    )
    return JsonOut([project(TicketComment, r) for r in rows])


@router.post("/{ticket_id}/comments")
def create_comment(me: Principal = ME,
                   ticket_id=uuid_path("ticket_id"),  # noqa: B008 - FastAPI Depends-in-default pattern
                   body: CreateCommentRequest = json_body(CreateCommentRequest),  # noqa: B008 - FastAPI Depends-in-default pattern
                   db: Db = DB):
    ensure_ticket_visible(db, ticket_id, me.id, me.role)
    body_text = body.body.strip()
    if not body_text:
        raise AppError(422, "comment body is required")
    if len(body_text) > MAX_COMMENT_CHARS:
        raise AppError(422, f"comment exceeds {MAX_COMMENT_CHARS} chars")
    mentions = sorted(set(body.mentions))
    if len(mentions) > MAX_MENTIONS:
        raise AppError(422, f"too many mentions (maximum {MAX_MENTIONS})")
    if mentions:
        found = db.scalar("SELECT COUNT(*) FROM users WHERE id = ANY($1::uuid[])", mentions)
        if found != len(mentions):
            raise AppError(422, "one or more mentioned users do not exist")
        active = db.scalar(
            "SELECT COUNT(*) FROM users WHERE id = ANY($1::uuid[]) AND active = TRUE", mentions)
        if active != len(mentions):
            raise AppError(422, "one or more mentioned users are inactive")
    mentions_json = jsonb([str(u) for u in mentions])

    with db.begin() as tx:
        subject, status = lock_ticket_for_mutation(tx, ticket_id)
        reject_when_closed(status)
        try:
            row = tx.fetch_one(
                "INSERT INTO ticket_comments (ticket_id, author_id, body, mentions) VALUES ($1, $2, $3, $4) "
                "RETURNING id, ticket_id, author_id, body, mentions, created_at, "
                "(SELECT name FROM users WHERE id = $2) AS author_name, "
                "(SELECT role FROM users WHERE id = $2) AS author_role",
                ticket_id, me.id, body_text, mentions_json,
            )
        except psycopg.Error as e:
            if getattr(e, "sqlstate", None) == "23503":
                raise AppError(422, "ticket or author no longer exists") from None
            raise
        audit(tx, me.id, "TICKET_COMMENT", "ticket", ticket_id,
              {"subject": subject, "comment": str(row["id"]), "mentions": len(mentions)})

    recipients = [
        r["user_id"]
        for r in db.fetch_all(
            "SELECT DISTINCT p.user_id FROM ("
            "SELECT requester_id AS user_id FROM tickets WHERE id = $1 "
            "UNION SELECT assignee_id FROM tickets WHERE id = $1 AND assignee_id IS NOT NULL "
            "UNION SELECT author_id FROM ticket_comments WHERE ticket_id = $1"
            ") p JOIN users u ON u.id = p.user_id "
            "WHERE p.user_id IS NOT NULL AND p.user_id <> $2 AND u.active = TRUE",
            ticket_id, me.id,
        )
    ]
    for m in mentions:
        if m != me.id and m not in recipients:
            recipients.append(m)
    for uid in recipients:
        notify(db, uid, "TICKET_COMMENT", f"New comment on {subject}", body_text, "ticket", ticket_id)
    return JsonOut(project(TicketComment, row), 201)


@router.delete("/{ticket_id}/comments/{comment_id}")
def delete_comment(me: Principal = ME,
                   ticket_id=uuid_path("ticket_id"),  # noqa: B008 - FastAPI Depends-in-default pattern
                   comment_id=uuid_path("comment_id"),  # noqa: B008 - FastAPI Depends-in-default pattern
                   db: Db = DB):
    ensure_ticket_visible(db, ticket_id, me.id, me.role)
    with db.begin() as tx:
        row = tx.fetch_optional(
            "SELECT body, author_id FROM ticket_comments WHERE id = $1 AND ticket_id = $2",
            comment_id, ticket_id)
        if row is None:
            raise not_found("comment not found")
        subject, status = lock_ticket_for_mutation(tx, ticket_id)
        reject_when_closed(status)
        user_role = tx.scalar("SELECT role FROM users WHERE id = $1", me.id)
        if row["author_id"] != me.id and not role_tiers.is_admin(user_role):
            raise AppError(403, "only the author or an admin can delete a comment")
        tx.execute("DELETE FROM ticket_comments WHERE id = $1", comment_id)
        audit(tx, me.id, "TICKET_COMMENT_DELETE", "ticket", ticket_id,
              {"subject": subject, "body": row["body"][:80]})
    return Response(status_code=204)
