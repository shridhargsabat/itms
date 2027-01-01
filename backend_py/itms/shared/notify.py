"""Shared notification hook — port of `notify` in Rust `routes/notifications.rs:30-130`.

`notify` writes the in-app notification row and, for real addresses (never
`@itms.local`), a `pending_emails` row drained by the external mailer cron.
Best-effort: failures are logged, never raised to the caller.
"""

import logging
import uuid

from itms.db import Db, Tx

__all__ = ["notify", "truncate_chars"]

log = logging.getLogger("itms")

# VARCHAR caps from migration 0010 — notify() truncates to these so a
# long-titled ticket or user never drops notices (#136 R2-BE-03).
# tickets.title allows 255 chars but notifications.title only 200, and
# users.name allows 255 while pending_emails.to_name only 120.
NOTIFICATION_TITLE_MAX = 200
EMAIL_SUBJECT_MAX = 255
EMAIL_TO_NAME_MAX = 120


def truncate_chars(s: str, max_chars: int) -> str:
    """Hard-cut truncation by character count (no marker).

    Python strings are sequences of code points, so slicing never splits a
    multibyte character mid-code-point — same guarantee as the Rust
    `char_indices` cut.
    """
    return s[:max_chars]


def _safe_error(e: Exception) -> str:
    """Log-safe DB error text: never ``str(e)`` — psycopg appends DETAIL,
    which holds row values such as emails and queued-mail bodies (reset
    links). Mirrors ``itms.errors``: ``diag.message_primary`` or the
    exception type name."""
    diag = getattr(e, "diag", None)
    primary = getattr(diag, "message_primary", None) if diag is not None else None
    return primary or type(e).__name__


def notify(
    db: Db | Tx,
    user_id: uuid.UUID,
    kind: str,
    title: str,
    body: str,
    ref_type: str,
    ref_id: uuid.UUID,
) -> None:
    """Insert the in-app notification (+ queued email for real addresses).

    Best-effort — failures are logged, never fail the caller (Rust parity).
    """
    # R3-SEC-06 (#234): never fan out to inactive (or missing) users — a
    # deactivated assignee must get neither the in-app row nor a queued
    # email. Checked here centrally so every caller is covered.
    try:
        active = db.scalar_optional("SELECT active FROM users WHERE id = $1", user_id)
    except Exception as e:  # noqa: BLE001 - best-effort hook: log and return, never raise (Rust parity)
        log.error("notify: recipient lookup failed: %s", _safe_error(e))
        return
    if active is not True:
        return

    # #136 R2-BE-03: truncate to the VARCHAR caps — a 255-char ticket
    # title would otherwise overflow notifications.title (200) and the
    # whole notice (in-app AND email) would be dropped.
    title_trunc = truncate_chars(title, NOTIFICATION_TITLE_MAX)
    try:
        db.execute(
            "INSERT INTO notifications (user_id, kind, title, body, ref_type, ref_id) "
            "VALUES ($1, $2, $3, $4, $5, $6)",
            user_id,
            kind,
            title_trunc,
            body,
            ref_type,
            ref_id,
        )
    except Exception as e:  # noqa: BLE001 - best-effort hook: log and continue to email (Rust parity)
        log.error("notify: insert failed: %s", _safe_error(e))

    # outbound email — only for real addresses (skip @itms.local seed users).
    # Rust `.ok().flatten()`: lookup errors are swallowed silently.
    try:
        email = db.fetch_optional(
            "SELECT email, name FROM users WHERE id = $1 AND active = TRUE "
            "AND email NOT LIKE '%@itms.local'",
            user_id,
        )
    except Exception:  # noqa: BLE001 - Rust `.ok()`: lookup errors swallowed silently
        email = None
    if email is not None:
        to, name = email["email"], email["name"]
        # #136: "[ITMS] " + a long title overflows subject (255), and
        # users.name (255) overflows to_name (120) — truncate both.
        subject = truncate_chars(f"[ITMS] {title}", EMAIL_SUBJECT_MAX)
        to_name = truncate_chars(name, EMAIL_TO_NAME_MAX) if name is not None else None
        mail_body = f"{body}\n\n—\nITMS {ref_type} {ref_id}\nhttps://itms.ai-automation-hub.tech"
        try:
            db.execute(
                "INSERT INTO pending_emails (to_email, to_name, subject, body, kind, ref_type, ref_id) "
                "VALUES ($1, $2, $3, $4, $5, $6, $7)",
                to,
                to_name,
                subject,
                mail_body,
                kind,
                ref_type,
                ref_id,
            )
        except Exception as e:  # noqa: BLE001 - best-effort hook: log, never raise (Rust parity)
            log.error("notify: email queue insert failed: %s", _safe_error(e))
