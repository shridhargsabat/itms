"""Port of backend/src/routes/intake.rs.

Email-to-ticket intake: an external cron delivers sanitized email payloads
to POST /intake/email (public; the shared-secret token + sender allowlist
gates live in ``itms/shared/intake_gate.py``). Dedupe by Message-ID,
[INC-xxxx]/[REQ-xxxx] subject routing and thread-key linkage turn replies
into comments, unknown senders auto-create an EMPLOYEE user, and replies
from non-participants are quarantined as NEW tickets (TBE-15).

Gate order (Rust handler, intake.rs:547-598, kept exact):
throttle -> from_email/message_id required -> thread_key normalize ->
length prechecks -> token gate -> sender allowlist -> dedupe pre-check ->
subject citation -> thread-key fallback (uncited only) -> branches.
"""

import logging
import uuid

from fastapi import APIRouter

from itms.app import Mount
from itms.db import Db, Sql, Tx
from itms.errors import AppError
from itms.security import hash_password
from itms.shared import sla_rules
from itms.shared.ticket_rules import push_ticket_visibility_scope
from itms.util import audit
from itms.wire import In

log = logging.getLogger("itms")

router = APIRouter()
MOUNTS = [Mount("/intake", router, protected=False)]

# Column mirrors for the TBE-10 pre-checks (chars — Postgres VARCHAR counts
# characters, not bytes).
MAX_MESSAGE_ID_CHARS = 320
MAX_THREAD_KEY_CHARS = 320
MAX_FROM_EMAIL_CHARS = 255
MAX_FROM_NAME_CHARS = 120
MAX_SUBJECT_CHARS = 255
# ticket_comments.body CHECK(char_length(body) <= 4000) — replies past this
# are truncated with a marker (TBE-04), never 500.
MAX_REPLY_CHARS = 4000
MAX_TITLE_CHARS = 255
# Auto-created email users get a real masters department (TBE-32: was the
# free-text 'Unassigned', which exists in no lookup list).
AUTO_USER_DEPARTMENT = "IT"


class EmailIntakeInput(In):
    message_id: str
    thread_key: str | None = None
    from_email: str
    from_name: str | None = None
    subject: str
    body: str


def clean_subject(raw: str) -> str:
    s = raw.strip()
    # strip reply prefixes ("Re:", "RE:", "re:", "Fwd:" etc.)
    while True:
        parts = s.split(":", 1)
        head = parts[0].strip().upper()
        if len(parts) == 2 and head in ("RE", "RE ", "FW", "FWD", "R"):
            s = parts[1].strip()
        else:
            break
    # drop bracketed ticket number prefix: "[INC-0123] actual title"
    # (case-insensitive — "[inc-0123]" is the same ticket).
    # R2-BE-12 (#159): strip on a digit run after the prefix (even "[INC-1]"),
    # not on tag length — the old len>=8 kept short tags.
    trimmed = s.strip()
    if trimmed.startswith("["):
        rest = trimmed[1:]
        end = rest.find("]")
        if end != -1:
            tag = rest[:end].strip().upper()

            def is_ticket_tag(prefix: str) -> bool:
                if not tag.startswith(prefix):
                    return False
                suffix = tag[len(prefix):]
                return bool(suffix) and "0" <= suffix[0] <= "9"

            if is_ticket_tag("INC-") or is_ticket_tag("REQ-"):
                s = rest[end + 1:].strip().lstrip(":").strip()
    return s


def extract_ticket_number(subject: str) -> str | None:
    """Scan for an INC-xxxx / REQ-xxxx reference with ANY digit count (live
    numbers are 5+ digits — never truncate at a fixed window).
    Case-insensitive (TBE-14) and REQ-YYYY-NNNN aware. Returns the reference
    normalized to uppercase, matching stored ticket/request numbers."""
    upper = subject.upper()
    chars = list(upper)
    i = 0
    while i + 4 <= len(chars):
        is_inc = chars[i] == "I" and chars[i + 1] == "N" and chars[i + 2] == "C" and chars[i + 3] == "-"
        is_req = chars[i] == "R" and chars[i + 1] == "E" and chars[i + 2] == "Q" and chars[i + 3] == "-"
        if not is_inc and not is_req:
            i += 1
            continue
        # R2-BE-12 (#159): require a non-alnum boundary before the prefix —
        # "PRINC-123" must not match as "INC-123".
        if i > 0 and chars[i - 1].isalnum():
            i += 1
            continue
        j = i + 4
        # Consume digits plus internal dashes that are followed by more
        # digits (REQ-2026-0001); a trailing/double dash ends the run.
        while True:
            digits_start = j
            while j < len(chars) and "0" <= chars[j] <= "9":
                j += 1
            if (j > digits_start and j + 1 < len(chars) and chars[j] == "-"
                    and "0" <= chars[j + 1] <= "9"):
                j += 1  # consume the dash, loop consumes the next digit run
                continue
            break
        if j > i + 4:
            return upper[i:j] if j < len(chars) else upper[i:]
        i += 1
    return None


def truncate_with_marker(s: str, max_chars: int) -> str:
    """TBE-04: truncate to ``max_chars`` characters with a visible marker
    instead of dying on the CHECK constraint (500 + infinite cron retry)."""
    if len(s) <= max_chars:
        return s
    marker = "… [message truncated]"
    keep = max(max_chars - len(marker), 0)
    return s[:keep] + marker


def normalize_thread_key(raw: str | None) -> str | None:
    """R2-BE-10 (#143): thread_key normalization — trim, and treat
    empty/whitespace-only as None. Applied to both the thread-key lookup and
    every email_ingest insert so blank keys neither link nor persist."""
    if raw is None:
        return None
    trimmed = raw.strip()
    return trimmed or None


def validate_intake_lengths(body: EmailIntakeInput) -> None:
    """TBE-10: VARCHAR pre-checks -> 422 (never Postgres length-violation
    500s). TBE-22: 422, consistent with the rest of the ticket API."""

    def check(field: str, length: int, max_chars: int) -> None:
        if length > max_chars:
            raise AppError(422, f"{field} exceeds {max_chars} characters")

    check("message_id", len(body.message_id), MAX_MESSAGE_ID_CHARS)
    if body.thread_key is not None:
        check("thread_key", len(body.thread_key), MAX_THREAD_KEY_CHARS)
    check("from_email", len(body.from_email.strip()), MAX_FROM_EMAIL_CHARS)
    if body.from_name is not None:
        check("from_name", len(body.from_name), MAX_FROM_NAME_CHARS)
    check("subject", len(body.subject), MAX_SUBJECT_CHARS)


def resolve_or_create_sender(tx: Tx, from_email: str, from_name: str | None) -> uuid.UUID:
    """Resolve the sender to a user id, auto-creating an EMPLOYEE when
    unknown. Auto-created users get a USER_CREATE audit row (TBE-08) and a
    real masters department (TBE-32). Runs inside the caller's transaction.
    R2-BE-01: an existing but INACTIVE sender is rejected (403) — never
    reused, never auto-reactivated. All call sites (new ticket, ticket
    reply, request reply, quarantine) route through here, so all are gated.
    """
    row = tx.fetch_optional("SELECT id, active FROM users WHERE LOWER(email) = $1", from_email)
    if row is not None:
        if not row["active"]:
            raise AppError(403, "sender account is inactive")
        return row["id"]
    if from_name is not None and from_name.strip():
        name = from_name.strip()
    else:
        name = from_email.split("@")[0]
    password = f"ep-{uuid.uuid4().hex}"
    try:
        pw_hash = hash_password(password)
    except Exception as e:
        raise AppError(500, "password hash failed") from e
    created = tx.scalar_optional(
        "INSERT INTO users (name, email, role, department, password_hash) "
        "VALUES ($1, $2, 'EMPLOYEE', $3, $4) "
        "ON CONFLICT (email) DO NOTHING RETURNING id",
        name, from_email, AUTO_USER_DEPARTMENT, pw_hash)
    # R2-BE-06 (#139): ON CONFLICT keeps a concurrent same-sender delivery
    # from 500ing on 23505 (and never poisons this tx) — reselect the winner.
    if created is None:
        winner = tx.fetch_optional("SELECT id, active FROM users WHERE LOWER(email) = $1", from_email)
        if winner is not None and winner["active"]:
            return winner["id"]
        if winner is not None:
            raise AppError(403, "sender account is inactive")
        raise AppError(500, "sender creation raced")
    audit(tx, None, "USER_CREATE", "user", created,
          {"email": from_email, "name": name, "role": "EMPLOYEE",
           "department": AUTO_USER_DEPARTMENT, "source": "email_intake"})
    log.info("intake: auto-created user %s (id %s)", from_email, created)
    return created


def try_insert_ingest(tx: Tx, body: EmailIntakeInput, ticket_id: uuid.UUID | None,
                      from_email: str, kind: str) -> bool:
    """R2-BE-06 (#139): claim the Message-ID idempotently. True = this
    delivery owns the message; False = a concurrent delivery won the race
    (ON CONFLICT DO NOTHING raises no 23505 and leaves the tx usable — the
    caller rolls back and reports duplicate:true)."""
    claimed = tx.scalar_optional(
        "INSERT INTO email_ingest (message_id, thread_key, ticket_id, from_email, from_name, subject, kind, body) "
        "VALUES ($1, $2, $3, $4, $5, $6, $7, $8) "
        "ON CONFLICT (message_id) DO NOTHING RETURNING kind",
        body.message_id, body.thread_key, ticket_id, from_email,
        body.from_name, body.subject, kind, body.body)
    return claimed is not None


def duplicate_response(db: Db, message_id: str) -> dict:
    """Duplicate receipt for a lost Message-ID race: same shape as the
    pre-check fast path ({duplicate:true, kind}) so a raced redelivery is
    indistinguishable from an idempotent retry."""
    try:
        kind = db.scalar_optional("SELECT kind FROM email_ingest WHERE message_id = $1", message_id)
    except Exception:  # noqa: BLE001 - Rust .unwrap_or(None): lookup errors swallowed
        kind = None
    if kind is not None:
        return {"duplicate": True, "kind": kind}
    return {"duplicate": True}


def create_intake_ticket(tx: Tx, requester: uuid.UUID, title: str, description: str,
                         body: EmailIntakeInput, from_email: str,
                         quarantined_from: str | None) -> tuple[uuid.UUID, str] | None:
    """Shared new-ticket insert for the intake paths (genuinely-new mail AND
    quarantined replies): number alloc + ticket + SLA + ingest row + audit.
    ``quarantined_from`` carries the cited reference when this ticket is a
    TBE-15 quarantine (else None). Runs inside the caller's transaction.
    Returns None when a concurrent delivery claimed the Message-ID first
    (R2-BE-06) — the caller rolls back and reports duplicate:true."""
    # NOTE: inside the tx, number races use ON CONFLICT DO NOTHING + retry (a
    # unique-violation *error* would poison the whole tx).
    for attempt in range(10):
        next_num = tx.scalar(
            "SELECT COALESCE(MAX((substring(ticket_number FROM '([0-9]+)$'))::bigint), COUNT(*)) + 1 FROM tickets")
        ticket_number = f"INC-{next_num + attempt:04d}"
        row = tx.fetch_optional(
            "INSERT INTO tickets (ticket_number, title, description, ticket_type, priority, status, "
            "source, requester_id, assignee_id, asset_id) "
            "VALUES ($1, $2, $3, 'INCIDENT', 'MEDIUM', 'OPEN', 'EMAIL', $4, NULL, NULL) "
            "ON CONFLICT (ticket_number) DO NOTHING "
            "RETURNING id, ticket_number, title, description, ticket_type, priority, status, source, "
            "requester_id, assignee_id, asset_id, created_at, updated_at, "
            "NULL::timestamptz AS sla_due_at, NULL::timestamptz AS sla_escalated_at, "
            "NULL::text AS requester_name, NULL::text AS assignee_name, "
            "NULL::text AS asset_tag, NULL::text AS asset_name",
            ticket_number, title, description, requester)
        if row is None:
            log.warning("intake: ticket number %s collided, retrying", ticket_number)
            continue
        sla_rules.set_sla_due(tx, row["id"], row["priority"], "OPEN", row["created_at"], False)
        # R2-BE-06 (#139): Message-ID claim — a lost race returns None and the
        # caller rolls back (no 23505, tx stays usable).
        if not try_insert_ingest(tx, body, row["id"], from_email, "TICKET"):
            return None
        diff = {"message_id": body.message_id, "from": from_email, "number": ticket_number}
        if quarantined_from is not None:
            diff["quarantined_from"] = quarantined_from
            diff["quarantine_reason"] = "sender is not a participant of the cited ticket/request"
        audit(tx, requester, "TICKET_EMAIL_INTAKE", "ticket", row["id"], diff)
        return row["id"], ticket_number
    raise AppError(500, "could not allocate a unique ticket number")


def is_ticket_participant(tx: Tx, ticket_id: uuid.UUID, sender: uuid.UUID) -> bool:
    """TBE-15: is the sender allowed to append to this ticket? Requester,
    assignee, a prior commenter, or a user mentioned in a comment — the same
    visibility scope as the portal (R4-BE-01 #315, GL-TKT-BE-02 #336) via the
    shared ``push_ticket_visibility_scope`` helper, so the two predicates
    can't drift. Anyone else is quarantined."""
    q = Sql("SELECT EXISTS(SELECT 1 FROM tickets t WHERE t.id = ")
    q.bind(ticket_id)
    q.push(" AND ")
    push_ticket_visibility_scope(q, "t", sender)
    q.push(")")
    return tx.scalar(q.text, *q.args)
