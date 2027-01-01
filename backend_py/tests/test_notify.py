"""Ported from backend/src/routes/notifications.rs tests (same names).

Covers the F14 surface only: `truncate_chars` + `notify` (lines 30-130 of the
Rust module). The mark-read router tests in Rust belong to the notifications
route card (A8), not this helper.
"""

import logging
import uuid
from types import SimpleNamespace

from itms.shared.notify import (
    EMAIL_SUBJECT_MAX,
    EMAIL_TO_NAME_MAX,
    NOTIFICATION_TITLE_MAX,
    notify,
    truncate_chars,
)


def test_truncate_chars_cuts_on_char_boundaries():
    assert truncate_chars("", 5) == ""
    assert truncate_chars("abc", 5) == "abc"
    assert truncate_chars("abcde", 5) == "abcde"
    assert truncate_chars("abcdef", 5) == "abcde"
    # multibyte: 5 e-acutes cut to 3 chars, still valid UTF-8
    assert truncate_chars("ééééé", 3) == "ééé"
    assert len(truncate_chars("ééééé", 3)) == 3
    # caps match migration 0010 — change the migration first if these move
    assert NOTIFICATION_TITLE_MAX == 200
    assert EMAIL_SUBJECT_MAX == 255
    assert EMAIL_TO_NAME_MAX == 120


def test_notify_truncates_255_char_ticket_title_and_long_name(db):
    uniq = uuid.uuid4().hex
    # real (non-@itms.local) address so the email branch runs; 150-char
    # name fits users.name (255) but overflows to_name (120)
    email = f"r2-p2-notify-{uniq}@example.com"
    long_name = "N" * 150
    uid = db.scalar(
        "INSERT INTO users (name, email, role, department, password_hash, active) "
        "VALUES ($1, $2, 'EMPLOYEE', 'IT', 'test-hash', TRUE) RETURNING id",
        long_name,
        email,
    )
    try:
        # real ticket with a max-length (255) title — the old code dropped
        # both the notification and the queued email for it
        title255 = "T" * 255
        tid = db.scalar(
            "INSERT INTO tickets (ticket_number, title, description, requester_id) "
            "VALUES ($1, $2, 'truncate test', $3) RETURNING id",
            f"INC-8{uniq}Z",
            title255,
            uid,
        )
        try:
            notify(db, uid, "TEST_TRUNCATE", title255, "hello", "ticket", tid)

            stored_title = db.scalar(
                "SELECT title FROM notifications WHERE user_id = $1 AND ref_id = $2 "
                "ORDER BY created_at DESC LIMIT 1",
                uid,
                tid,
            )
            assert stored_title == "T" * 200, "notification title must be cut to VARCHAR(200)"

            row = db.fetch_one(
                "SELECT subject, to_name FROM pending_emails WHERE ref_id = $1 "
                "ORDER BY created_at DESC LIMIT 1",
                tid,
            )
            assert len(row["subject"]) == 255, "subject must be cut to VARCHAR(255)"
            assert row["subject"].startswith("[ITMS] "), f"subject keeps its prefix: {row['subject']}"
            assert row["subject"] == ("[ITMS] " + title255)[:255]
            assert row["to_name"] == "N" * 120, "to_name must be cut to VARCHAR(120)"
        finally:
            db.execute("DELETE FROM pending_emails WHERE ref_id = $1", tid)
            db.execute("DELETE FROM notifications WHERE ref_id = $1", tid)
            db.execute("DELETE FROM tickets WHERE id = $1", tid)
    finally:
        db.execute("DELETE FROM users WHERE id = $1", uid)


def test_inactive_recipient_gets_no_notification_or_email(db):
    marker = uuid.uuid4().hex

    def mk(label, active):
        return db.scalar(
            "INSERT INTO users (name, email, role, department, password_hash, active) "
            "VALUES ($1, $2, 'EMPLOYEE', 'IT', 'test-hash', $3) RETURNING id",
            f"sec06-{label}-{marker}",
            f"sec06-{label}-{marker}@example.com",
            active,
        )

    inactive = mk("inactive", False)
    active = mk("active", True)
    ref_id = uuid.uuid4()
    try:
        notify(db, inactive, "SEC06_TEST", "for inactive", "body", "ticket", ref_id)
        notify(db, active, "SEC06_TEST", "for active", "body", "ticket", ref_id)

        inactive_rows = db.scalar(
            "SELECT COUNT(*) FROM notifications WHERE user_id = $1 AND kind = 'SEC06_TEST'",
            inactive,
        )
        assert inactive_rows == 0, "inactive user must get no in-app notification"

        inactive_mail = db.scalar(
            "SELECT COUNT(*) FROM pending_emails WHERE ref_id = $1 AND subject LIKE '%for inactive%'",
            ref_id,
        )
        assert inactive_mail == 0, "inactive user must get no queued email"

        active_rows = db.scalar(
            "SELECT COUNT(*) FROM notifications WHERE user_id = $1 AND kind = 'SEC06_TEST'",
            active,
        )
        assert active_rows == 1, "active user still gets the notification"
    finally:
        db.execute("DELETE FROM notifications WHERE user_id = ANY($1)", [inactive, active])
        db.execute("DELETE FROM pending_emails WHERE ref_id = $1", ref_id)
        db.execute("DELETE FROM users WHERE id = ANY($1)", [inactive, active])


class _BrokenDb:
    """Every call raises — notify must log and swallow, never propagate."""

    def scalar_optional(self, *args):
        raise RuntimeError("recipient lookup boom")

    def fetch_optional(self, *args):
        raise RuntimeError("email lookup boom")

    def execute(self, *args):
        raise RuntimeError("insert boom")


def test_notify_never_raises_on_db_failure():
    assert notify(_BrokenDb(), uuid.uuid4(), "TEST", "t", "b", "ticket", uuid.uuid4()) is None


class _FailingInsertDb:
    """Active recipient; the notifications insert fails, the email insert works."""

    def __init__(self):
        self.inserted = []

    def scalar_optional(self, sql, *args):
        return True

    def fetch_optional(self, sql, *args):
        return {"email": "real@example.com", "name": "N" * 150}

    def execute(self, sql, *args):
        if sql.startswith("INSERT INTO notifications"):
            raise RuntimeError("notifications insert boom")
        self.inserted.append((sql, args))
        return 1


def test_notify_continues_to_email_after_notification_insert_failure():
    # Rust parity: a failed in-app insert is logged, then the email branch
    # still runs (notifications.rs:91-104) — one failure must not drop both.
    fake = _FailingInsertDb()
    ref_id = uuid.uuid4()
    notify(fake, uuid.uuid4(), "TEST", "T" * 255, "hello", "ticket", ref_id)

    assert len(fake.inserted) == 1
    sql, args = fake.inserted[0]
    assert sql.startswith("INSERT INTO pending_emails")
    to_email, to_name, subject, body, kind, ref_type, bound_ref = args
    assert to_email == "real@example.com"
    assert to_name == "N" * 120
    assert subject == ("[ITMS] " + "T" * 255)[:255]
    assert body == f"hello\n\n—\nITMS ticket {ref_id}\nhttps://itms.ai-automation-hub.tech"
    assert (kind, ref_type, bound_ref) == ("TEST", "ticket", ref_id)


class _MissingUserDb:
    def scalar_optional(self, sql, *args):
        return None

    def fetch_optional(self, *args):  # pragma: no cover - must not be reached
        raise AssertionError("missing recipient must short-circuit before any insert")

    def execute(self, *args):  # pragma: no cover - must not be reached
        raise AssertionError("missing recipient must short-circuit before any insert")


def test_notify_missing_recipient_is_silent_noop():
    assert notify(_MissingUserDb(), uuid.uuid4(), "TEST", "t", "b", "ticket", uuid.uuid4()) is None


# --- D6: DB errors are logged via diag.message_primary / type name only ---

_SECRET = "victim@example.com reset-link-secret-token"


class _DiagError(Exception):
    """psycopg-shaped error: str() carries DETAIL row values (secret),
    diag.message_primary is the safe primary message."""

    def __init__(self, message):
        super().__init__(message)
        self.diag = SimpleNamespace(
            message_primary="duplicate key value violates unique constraint"
        )


class _DiagBrokenDb:
    def scalar_optional(self, *args):
        raise _DiagError(f"insert failed DETAIL: Key (email)=({_SECRET}) already exists")

    def fetch_optional(self, *args):
        raise _DiagError(f"lookup failed DETAIL: {_SECRET}")

    def execute(self, *args):
        raise _DiagError(f"exec failed DETAIL: {_SECRET}")


class _DiagFailingInsertDb:
    """Active recipient; both inserts raise diag errors carrying secrets."""

    def scalar_optional(self, sql, *args):
        return True

    def fetch_optional(self, sql, *args):
        return {"email": "real@example.com", "name": "N"}

    def execute(self, sql, *args):
        raise _DiagError(f"insert failed DETAIL: {_SECRET}")


def test_notify_db_errors_log_primary_only_never_row_values(caplog):
    with caplog.at_level(logging.ERROR, logger="itms"):
        notify(_DiagBrokenDb(), uuid.uuid4(), "TEST", "t", "b", "ticket", uuid.uuid4())
    assert "duplicate key value violates unique constraint" in caplog.text
    assert _SECRET not in caplog.text
    assert "victim@example.com" not in caplog.text
    assert "reset-link-secret-token" not in caplog.text


def test_notify_insert_and_email_errors_log_primary_only(caplog):
    with caplog.at_level(logging.ERROR, logger="itms"):
        notify(_DiagFailingInsertDb(), uuid.uuid4(), "TEST", "t", "b", "ticket", uuid.uuid4())
    assert caplog.text.count("duplicate key value violates unique constraint") == 2
    assert "notify: insert failed:" in caplog.text
    assert "notify: email queue insert failed:" in caplog.text
    assert _SECRET not in caplog.text


def test_notify_non_db_error_logs_type_name_only(caplog):
    class _PlainBrokenDb:
        def scalar_optional(self, *args):
            raise RuntimeError(f"boom {_SECRET}")

        def fetch_optional(self, *args):  # pragma: no cover - not reached
            raise AssertionError("unreachable")

        def execute(self, *args):  # pragma: no cover - not reached
            raise AssertionError("unreachable")

    with caplog.at_level(logging.ERROR, logger="itms"):
        notify(_PlainBrokenDb(), uuid.uuid4(), "TEST", "t", "b", "ticket", uuid.uuid4())
    assert "RuntimeError" in caplog.text
    assert _SECRET not in caplog.text
    assert "boom" not in caplog.text
