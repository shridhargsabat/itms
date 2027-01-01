"""Port of backend/src/routes/comments.rs (ticket comments, timeline, attachments)."""

import unicodedata
import uuid
from pathlib import Path

import psycopg
from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool
from starlette.responses import Response

from itms import role_tiers
from itms.app import Mount
from itms.auth_ctx import ME, Principal
from itms.db import DB, Db, Tx, jsonb
from itms.errors import AppError, not_found
from itms.models.requests import CreateCommentRequest
from itms.models.rows import TicketAttachment, TicketComment
from itms.shared.notify import notify
from itms.shared.ticket_rules import ensure_ticket_visible
from itms.util import audit, content_disposition
from itms.wire import JsonOut, Upload, json_body, multipart_file, parse_i64, project, uuid_path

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


def _visible_upload():
    """Visibility (Rust handler's first statement) runs before the multipart
    body is parsed; the wire dep does the parsing once visibility passes."""
    inner = multipart_file(
        MAX_ATTACHMENT_BYTES + 1024 * 1024, AppError(413, "file exceeds 10 MB limit"))

    async def dep(request: Request, me: Principal = ME,
                  ticket_id=uuid_path("ticket_id"),  # noqa: B008 - FastAPI Depends-in-default pattern
                  db: Db = DB):
        # D3: dep is async (the multipart parser below must be awaited), so
        # run the sync visibility check in the threadpool instead of blocking
        # the event loop for up to the pool-checkout timeout. `Db` is the
        # pool handle — each query borrows a pooled connection per call
        # (db.py `_Queries._cursor`), unlike the thread-bound `Tx` — so
        # crossing threads here is safe. Ordering is unchanged: visibility
        # still runs (and raises) before the body is read.
        await run_in_threadpool(ensure_ticket_visible, db, ticket_id, me.id, me.role)
        upload: Upload | None = await inner.dependency(request)
        return ticket_id, upload

    return Depends(dep)


def _clean_file_name(file_name: str) -> str:
    base = file_name.replace("\\", "/").rsplit("/", 1)[-1]
    return "".join(c for c in base if unicodedata.category(c) != "Cc")[:200]


@router.post("/{ticket_id}/attachments")
def upload_attachment(request: Request,
                      up=_visible_upload(),  # noqa: B008 - FastAPI Depends-in-default pattern
                      me: Principal = ME, db: Db = DB):
    ticket_id, upload = up
    dir_path = Path(request.app.state.settings.upload_dir)
    try:
        dir_path.mkdir(parents=True, exist_ok=True)
    except OSError as e:
        raise AppError(500, f"cannot create upload dir: {e}") from None
    if upload is None or upload.filename is None:
        raise AppError(400, "missing file field")
    data = upload.data
    if len(data) > MAX_ATTACHMENT_BYTES:
        raise AppError(413, f"file exceeds 10 MB limit ({len(data)} bytes)")
    if not data:
        raise AppError(400, "file is empty")
    clean = _clean_file_name(upload.filename)
    if not clean:
        raise AppError(400, "invalid file name")
    content_type = sanitize_content_type(upload.content_type)

    abs_path: Path | None = None
    try:
        with db.begin() as tx:
            subject, status = lock_ticket_for_mutation(tx, ticket_id)
            reject_when_closed(status)
            check_attachment_quota(tx, ticket_id, len(data))
            # Canonical ticket segment rebuilt from the parsed UUID's integer
            # value: hex digits and hyphens only, by construction (an int
            # cannot encode a path separator). Equals str(ticket_id); the
            # user-supplied filename never reaches a filesystem path.
            _hex = f"{ticket_id.int:032x}"
            ticket_segment = f"{_hex[:8]}-{_hex[8:12]}-{_hex[12:16]}-{_hex[16:20]}-{_hex[20:]}"
            storage_key = f"{ticket_segment}/{uuid.uuid4()}.bin"
            abs_path = dir_path / storage_key
            try:
                abs_path.parent.mkdir(parents=True, exist_ok=True)
            except OSError as e:
                raise AppError(500, f"cannot create dir: {e}") from None
            try:
                abs_path.write_bytes(data)
            except OSError as e:
                raise AppError(500, f"cannot store file: {e}") from None
            try:
                row = tx.fetch_one(
                    "INSERT INTO ticket_attachments (ticket_id, uploader_id, file_name, content_type, size_bytes, storage_key) "
                    "VALUES ($1, $2, $3, $4, $5, $6) "
                    "RETURNING id, ticket_id, uploader_id, file_name, content_type, size_bytes, storage_key, created_at, "
                    "(SELECT name FROM users WHERE id = $2) AS uploader_name",
                    ticket_id, me.id, clean, content_type, len(data), storage_key,
                )
            except psycopg.Error as e:
                abs_path.unlink(missing_ok=True)
                raise map_attachment_fk_violation(e) from None
            try:
                audit(tx, me.id, "TICKET_ATTACH", "ticket", ticket_id,
                      {"subject": subject, "file": clean, "bytes": len(data)})
            except Exception:  # noqa: BLE001 - any audit failure removes the file and 500s (Rust AppError::from)
                abs_path.unlink(missing_ok=True)
                raise AppError(500, "internal server error") from None
    except AppError:
        raise
    except psycopg.Error:
        # Commit failed after the bytes landed: remove the orphan (Rust parity).
        if abs_path is not None:
            abs_path.unlink(missing_ok=True)
        raise AppError(500, "internal server error") from None
    return JsonOut(project(TicketAttachment, row), 201)


@router.delete("/{ticket_id}/attachments/{attachment_id}")
def delete_attachment(request: Request, me: Principal = ME,
                      ticket_id=uuid_path("ticket_id"),  # noqa: B008 - FastAPI Depends-in-default pattern
                      attachment_id=uuid_path("attachment_id"),  # noqa: B008 - FastAPI Depends-in-default pattern
                      db: Db = DB):
    ensure_ticket_visible(db, ticket_id, me.id, me.role)
    storage_key = None
    with db.begin() as tx:
        row = tx.fetch_optional(
            "SELECT file_name, storage_key, uploader_id FROM ticket_attachments WHERE id = $1 AND ticket_id = $2",
            attachment_id, ticket_id)
        if row is None:
            raise not_found("attachment not found")
        storage_key = row["storage_key"]
        subject, status = lock_ticket_for_mutation(tx, ticket_id)
        reject_when_closed(status)
        user_role = tx.scalar("SELECT role FROM users WHERE id = $1", me.id)
        if row["uploader_id"] != me.id and not role_tiers.is_admin(user_role):
            raise AppError(403, "only the uploader or an admin can delete an attachment")
        tx.execute("DELETE FROM ticket_attachments WHERE id = $1", attachment_id)
        audit(tx, me.id, "TICKET_ATTACH_DELETE", "ticket", ticket_id,
              {"subject": subject, "file": row["file_name"]})
    if storage_key:
        abs_path = Path(request.app.state.settings.upload_dir) / storage_key
        if abs_path.exists():
            abs_path.unlink(missing_ok=True)
    return Response(status_code=204)


@attachments_router.get("/{attachment_id}/download")
def download_attachment(request: Request, me: Principal = ME,
                        attachment_id=uuid_path("attachment_id"),  # noqa: B008 - FastAPI Depends-in-default pattern
                        db: Db = DB):
    row = db.fetch_optional(
        "SELECT file_name, storage_key, content_type, size_bytes, ticket_id FROM ticket_attachments WHERE id = $1",
        attachment_id)
    if row is None:
        raise not_found("attachment not found")
    ensure_ticket_visible(db, row["ticket_id"], me.id, me.role)
    abs_path = Path(request.app.state.settings.upload_dir) / row["storage_key"]
    try:
        data = abs_path.read_bytes()
    except OSError:
        raise AppError(500, "stored file missing on disk") from None
    return Response(
        content=data,
        headers={
            "content-type": sanitize_content_type(row["content_type"]),
            "content-disposition": content_disposition(row["file_name"]),
            "content-length": str(row["size_bytes"]),
        },
    )


@router.get("/{ticket_id}/timeline")
def ticket_timeline(request: Request, me: Principal = ME,
                    ticket_id=uuid_path("ticket_id"), db: Db = DB):  # noqa: B008 - FastAPI Depends-in-default pattern
    ensure_ticket_visible(db, ticket_id, me.id, me.role)
    if ensure_ticket(db, ticket_id) is None:
        raise not_found("ticket not found")
    limit, offset = parse_thread_page(_thread_params(request))
    comments = db.fetch_all(
        "SELECT id, ticket_id, author_id, body, mentions, created_at, author_name, author_role FROM ("
        "SELECT c.id, c.ticket_id, c.author_id, c.body, c.mentions, c.created_at, "
        "u.name AS author_name, u.role AS author_role "
        "FROM ticket_comments c JOIN users u ON u.id = c.author_id "
        "WHERE c.ticket_id = $1 ORDER BY c.created_at DESC, c.id DESC LIMIT $2 OFFSET $3) newest "
        "ORDER BY created_at ASC, id ASC",
        ticket_id, limit, offset,
    )
    changes = [
        {
            "id": r["id"],
            "kind": "change",
            "actor": r["name"] if r["name"] is not None else "System",
            "action": r["action"],
            "at": r["created_at"],
            "details": r["diff"],
        }
        for r in db.fetch_all(
            "SELECT id, name, action, created_at, diff FROM ("
            "SELECT al.id, u.name, al.action, al.created_at, COALESCE(al.diff, '{}'::jsonb) AS diff "
            "FROM audit_logs al LEFT JOIN users u ON u.id = al.actor_id "
            "WHERE al.target_type = 'ticket' AND al.target_id = $1 "
            "AND (al.action LIKE 'TICKET_%' OR al.action = 'SLA_ESCALATE') "
            "ORDER BY al.created_at DESC, al.id DESC LIMIT $2 OFFSET $3) newest "
            "ORDER BY created_at ASC, id ASC",
            ticket_id, limit, offset,
        )
    ]
    attachments = db.fetch_all(
        f"SELECT {ATTACHMENT_COLS} FROM ("
        "SELECT a.id, a.ticket_id, a.uploader_id, a.file_name, a.content_type, a.size_bytes, a.storage_key, a.created_at, "
        "u.name AS uploader_name "
        "FROM ticket_attachments a JOIN users u ON u.id = a.uploader_id "
        "WHERE a.ticket_id = $1 ORDER BY a.created_at DESC, a.id DESC LIMIT $2 OFFSET $3) newest "
        "ORDER BY created_at ASC, id ASC",
        ticket_id, limit, offset,
    )
    return JsonOut({
        "comments": [project(TicketComment, r) for r in comments],
        "changes": changes,
        "attachments": [project(TicketAttachment, r) for r in attachments],
    })
