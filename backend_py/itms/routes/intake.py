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

from fastapi import APIRouter, Request

from itms.app import Mount
from itms.auth_ctx import client_ip
from itms.db import DB, Db, Sql, Tx
from itms.errors import AppError
from itms.limits import Attempts
from itms.security import hash_password
from itms.settings import Settings
from itms.shared import sla_rules
from itms.shared.intake_gate import check_intake_token, check_sender_allowlist
from itms.shared.notify import notify
from itms.shared.ticket_rules import push_ticket_visibility_scope
from itms.util import audit
from itms.wire import In, JsonOut, json_body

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


class _Duplicate(Exception):
    """Internal: the Message-ID claim was lost — roll back, report duplicate."""


class _Quarantine(Exception):
    """Internal: the cited thread may not be appended to — roll back, then
    quarantine as a new ticket citing ``cited_ref`` (Rust quarantine path)."""

    def __init__(self, cited_ref: str) -> None:
        super().__init__(cited_ref)
        self.cited_ref = cited_ref


def _rust_debug_option_str(value: str | None) -> str:
    """Rust ``{:?}`` of Option<String> — used only for the thread-key
    quarantine citation (``thread:None`` / ``thread:Some("k")``)."""
    if value is None:
        return "None"
    escaped = (value.replace("\\", "\\\\").replace('"', '\\"')
               .replace("\n", "\\n").replace("\r", "\\r").replace("\t", "\\t"))
    return f'Some("{escaped}")'


def quarantine_as_new_ticket(db: Db, body: EmailIntakeInput, from_email: str,
                             subject_clean: str, cited_ref: str) -> dict:
    """TBE-15 quarantine: a reply that may not be linked (sender isn't a
    participant, or the target is closed/terminal) becomes a NEW ticket so
    the content is triaged instead of polluting other threads or being
    dropped."""
    try:
        with db.begin() as tx:
            requester = resolve_or_create_sender(tx, from_email, body.from_name)
            base_title = subject_clean if subject_clean else "Email request"
            full_title = f"[Quarantined reply to {cited_ref}] {base_title}"
            title = full_title[:MAX_TITLE_CHARS]
            # R2-BE-06 (#139): None = a concurrent delivery claimed the Message-ID.
            claimed = create_intake_ticket(tx, requester, title, body.body.strip(),
                                           body, from_email, cited_ref)
            if claimed is None:
                raise _Duplicate
            ticket_id, ticket_number = claimed
            result = {"kind": "ticket", "ticket_id": ticket_id,
                      "ticket_number": ticket_number, "quarantined_from": cited_ref}
    except _Duplicate:
        return duplicate_response(db, body.message_id)
    log.info("intake: quarantined reply citing %s as %s", cited_ref, ticket_number)
    return result


def intake_email_core(db: Db, attempts: Attempts, settings: Settings, headers, ip: str,
                      body: EmailIntakeInput) -> dict:
    """Plain-function core of POST /intake/email (Rust ``intake_email``).

    Gate order kept exact (intake.rs:547-598): throttle -> from_email /
    message_id required -> thread_key normalize -> length prechecks ->
    token gate -> sender allowlist -> dedupe pre-check -> subject citation
    -> thread-key fallback (uncited only) -> request-reply / ticket-reply /
    new-ticket branches. The JSON body parse (axum ``Json`` extractor)
    precedes the handler in both stacks.
    """
    # GL-TKT-BE-06 (#347): per-IP throttle before any other work — bounds
    # both token guessing and valid-token spam.
    attempts.token_gate(f"intake:{ip}")
    from_email = body.from_email.strip().lower()
    if not from_email or "@" not in from_email:
        raise AppError(422, "from_email is required")
    # R2-BE-10 (#143): blank message_id is 422 (an empty key must never reach
    # the dedupe/insert path); blank thread_key normalizes to None for both
    # the thread lookup and every email_ingest insert below.
    message_id = body.message_id.strip()
    if not message_id:
        raise AppError(422, "message_id is required")
    body.message_id = message_id
    body.thread_key = normalize_thread_key(body.thread_key)
    validate_intake_lengths(body)

    # service-token gate (F16 shared): fail-closed + constant-time.
    check_intake_token(headers, settings.intake_token)
    # TBE-15 handler-layer sender allowlist (F16 shared, fail CLOSED).
    check_sender_allowlist(from_email, settings.intake_sender_allowlist)

    # 1. dedupe by Message-ID — idempotent redelivery is a no-op
    dup_kind = db.scalar_optional("SELECT kind FROM email_ingest WHERE message_id = $1",
                                  body.message_id)
    if dup_kind is not None:
        return {"duplicate": True, "kind": dup_kind}

    # 2. reply routing: [INC-xxxx]/[REQ-xxxx] in subject wins, then
    # thread-key linkage. TBE-14: the scan is case-insensitive and REQ-
    # numbers route to service_requests — never duplicate as new INCIDENTs.
    subject_clean = clean_subject(body.subject)
    cited = extract_ticket_number(body.subject)
    target_ticket: uuid.UUID | None = None
    target_request = None
    if cited is not None:
        if cited.startswith("REQ-"):
            target_request = db.fetch_optional(
                "SELECT id, request_number, status, requester_id, assignee_id "
                "FROM service_requests WHERE UPPER(request_number) = $1", cited)
        else:
            target_ticket = db.scalar_optional(
                "SELECT id FROM tickets WHERE UPPER(ticket_number) = $1", cited)
    # R4-LG-02 (#326): the thread-key fallback runs ONLY when there was no
    # explicit citation. A cited [INC-xxxx]/[REQ-xxxx] that misses must not
    # silently land on the thread's (different) ticket — it takes the
    # no-target path below and becomes a new ticket.
    if cited is None and target_ticket is None and target_request is None \
            and body.thread_key is not None:
        target_ticket = db.scalar_optional(
            "SELECT ticket_id FROM email_ingest "
            "WHERE thread_key = $1 AND ticket_id IS NOT NULL ORDER BY received_at DESC LIMIT 1",
            body.thread_key)

    if target_request is not None:
        # Reply to a service request -> notify its people (service requests
        # have no comment thread; the reply is recorded in email_ingest +
        # audit, never duplicated as an INCIDENT).
        request_id = target_request["id"]
        request_number = target_request["request_number"]
        try:
            with db.begin() as tx:
                sender = resolve_or_create_sender(tx, from_email, body.from_name)
                is_member = (sender == target_request["requester_id"]
                             or sender == target_request["assignee_id"])
                terminal = target_request["status"] in ("COMPLETED", "REJECTED", "CANCELLED")
                if not is_member or terminal:
                    # TBE-15: spoofed or late reply -> quarantine as a new ticket.
                    raise _Quarantine(request_number)
                # R2-BE-06 (#139): Message-ID claim — a concurrent
                # same-message delivery loses here and reports duplicate:true.
                if not try_insert_ingest(tx, body, None, from_email, "REPLY"):
                    raise _Duplicate
                audit(tx, sender, "REQUEST_EMAIL_REPLY", "service_request", request_id, {
                    "message_id": body.message_id,
                    "from": from_email,
                    "number": request_number,
                    "excerpt": body.body.strip()[:500],
                })
                result = {"kind": "request_reply", "request_id": request_id,
                          "request_number": request_number}
                recipients = [target_request["requester_id"]]
                if target_request["assignee_id"] is not None:
                    recipients.append(target_request["assignee_id"])
        except _Quarantine as q:
            return quarantine_as_new_ticket(db, body, from_email, subject_clean, q.cited_ref)
        except _Duplicate:
            return duplicate_response(db, body.message_id)
        # notify requester + assignee (skip the sender)
        for uid in recipients:
            if uid != sender:
                notify(db, uid, "REQUEST_EMAIL_REPLY", f"New email reply on {request_number}",
                       f"{from_email} wrote: {body.body.strip()[:120]}",
                       "service_request", request_id)
        return result

    if target_ticket is not None:
        # reply -> append comment on the linked ticket (attributed to the
        # sender). Atomic: sender user + comment + ingest row + audit, or
        # nothing.
        ticket_id = target_ticket
        try:
            with db.begin() as tx:
                sender = resolve_or_create_sender(tx, from_email, body.from_name)
                # R4-BE-03 (#317): lock the ticket row FOR UPDATE before
                # reading status so a concurrent close serializes first — a
                # reply then sees CLOSED and quarantines (parity with
                # comments::lock_ticket_for_mutation).
                ticket_status = tx.scalar_optional(
                    "SELECT status FROM tickets WHERE id = $1 FOR UPDATE", ticket_id)
                closed = ticket_status == "CLOSED"
                # TBE-15: link the reply ONLY if the sender is the requester,
                # the assignee, a prior commenter, or a mentioned user
                # (#336) — and the ticket isn't CLOSED (portal parity with
                # TBE-05). Anything else quarantines.
                if closed or not is_ticket_participant(tx, ticket_id, sender):
                    cited_ref = cited if cited is not None else (
                        f"thread:{_rust_debug_option_str(body.thread_key)}")
                    raise _Quarantine(cited_ref)
                # TBE-04: truncate past the 4000-char CHECK with a marker
                # (was: 500 + infinite cron retry). TBE-21: store trimmed.
                reply_body = truncate_with_marker(body.body.strip(), MAX_REPLY_CHARS)
                comment = tx.fetch_one(
                    "INSERT INTO ticket_comments (ticket_id, author_id, body) VALUES ($1, $2, $3) "
                    "RETURNING id, ticket_id, author_id, body, mentions, created_at",
                    ticket_id, sender, reply_body)
                # R2-BE-06 (#139): Message-ID claim — a concurrent
                # same-message delivery loses here and reports duplicate:true
                # (rollback drops the comment row above; no 23505).
                if not try_insert_ingest(tx, body, ticket_id, from_email, "REPLY"):
                    raise _Duplicate
                audit(tx, sender, "TICKET_EMAIL_REPLY", "ticket", ticket_id,
                      {"message_id": body.message_id, "from": from_email})
                result = {"kind": "reply", "ticket_id": ticket_id, "comment_id": comment["id"]}
        except _Quarantine as q:
            return quarantine_as_new_ticket(db, body, from_email, subject_clean, q.cited_ref)
        except _Duplicate:
            return duplicate_response(db, body.message_id)

        # notify participants — portal parity (TBE-32): requester +
        # assignee + prior commenters, skip the sender. R4-BE-05 delta:
        # inactive participants are excluded (parity with comments.rs).
        participants = db.fetch_all(
            "SELECT DISTINCT p.user_id FROM ("
            "    SELECT requester_id AS user_id FROM tickets WHERE id = $1"
            "    UNION SELECT assignee_id FROM tickets WHERE id = $1 AND assignee_id IS NOT NULL"
            "    UNION SELECT author_id FROM ticket_comments WHERE ticket_id = $1"
            " ) p JOIN users u ON u.id = p.user_id"
            " WHERE p.user_id IS NOT NULL AND p.user_id <> $2 AND u.active = TRUE",
            ticket_id, sender)
        for row in participants:
            notify(db, row["user_id"], "TICKET_COMMENT", "New email reply on your ticket",
                   f"{from_email} wrote: {body.body.strip()[:120]}", "ticket", ticket_id)
        return result

    # 3. new ticket — sender must map to a user (auto-create EMPLOYEE if
    # unknown). Atomic: requester user + ticket + SLA + ingest row + audit,
    # or nothing.
    try:
        with db.begin() as tx:
            requester = resolve_or_create_sender(tx, from_email, body.from_name)
            title = subject_clean if subject_clean else "Email request"
            # R2-BE-06 (#139): None = a concurrent delivery claimed the Message-ID.
            claimed = create_intake_ticket(tx, requester, title, body.body.strip(),
                                           body, from_email, None)
            if claimed is None:
                raise _Duplicate
            ticket_id, ticket_number = claimed
            result = {"kind": "ticket", "ticket_id": ticket_id, "ticket_number": ticket_number}
    except _Duplicate:
        return duplicate_response(db, body.message_id)
    return result


@router.post("/email")
def intake_email(request: Request, body: EmailIntakeInput = json_body(EmailIntakeInput),  # noqa: B008 - FastAPI Depends-in-default pattern
                 db: Db = DB):
    return JsonOut(intake_email_core(db, request.app.state.attempts,
                                     request.app.state.settings, request.headers,
                                     client_ip(request), body))
