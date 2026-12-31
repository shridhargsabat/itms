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

from fastapi import APIRouter

from itms.app import Mount
from itms.errors import AppError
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
