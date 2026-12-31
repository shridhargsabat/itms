"""Port of backend/src/routes/comments.rs (ticket comments, timeline, attachments)."""

import uuid

from fastapi import APIRouter
from pydantic import BaseModel

from itms.app import Mount
from itms.db import Db, Tx
from itms.errors import AppError, not_found
from itms.wire import parse_i64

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
