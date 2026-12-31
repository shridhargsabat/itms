"""Inbound-mail intake gates (port of ``routes/intake.rs:25-47, 93-159``).

Service-token gate shared by ``/intake`` and the SLA cron sweep, plus the
handler-layer sender allowlist. Both fail CLOSED: an empty/unset expected
token or allowlist denies everything (503) instead of leaving the endpoint
open. ``expected`` / ``allowlist_raw`` are parameters (callers pass
``Settings.intake_token`` / ``Settings.intake_sender_allowlist``), mirroring
the Rust predicates so they stay unit-testable without env races.

All secret comparisons use :func:`hmac.compare_digest` on UTF-8 bytes --
never ``==`` on secrets -- and every allowlist entry is compared (no early
break), matching the Rust ``subtle::ConstantTimeEq`` behaviour.

The token throttle (``intake.rs:49-91``) is intentionally not here: the plan
assigns it to ``itms/limits.py`` alongside the login limiter it shares state
with.
"""

import hmac
from collections.abc import Mapping

from itms.errors import AppError

__all__ = ["check_intake_token", "check_sender_allowlist", "is_sender_allowed"]

_INTAKE_TOKEN_HEADER = "x-intake-token"


def _presented_token(headers: Mapping[str, str | bytes]) -> str:
    """Header value as ``str``, mirroring axum ``HeaderValue::to_str``:
    a missing header or a non-ASCII value reads as the empty string."""
    raw: str | bytes | None = headers.get(_INTAKE_TOKEN_HEADER)
    if raw is None:  # plain dicts may carry differently-cased keys
        for key, value in headers.items():
            if key.lower() == _INTAKE_TOKEN_HEADER:
                raw = value
                break
    if raw is None:
        return ""
    if isinstance(raw, bytes):
        try:
            return raw.decode("ascii")
        except UnicodeDecodeError:
            return ""
    return raw


def _ct_eq(a: str, b: str) -> bool:
    return hmac.compare_digest(a.encode(), b.encode())


def check_intake_token(headers: Mapping[str, str | bytes], expected: str) -> None:
    """Fail closed when ``expected`` is empty (503); the presented
    ``x-intake-token`` must match it in constant time (401 otherwise)."""
    if expected == "":
        raise AppError(503, "intake not configured")
    if not _ct_eq(_presented_token(headers), expected):
        raise AppError(401, "invalid intake token")


def is_sender_allowed(from_email: str, allowlist_raw: str) -> bool:
    """Pure predicate: comma-separated exact addresses and ``@domain``
    suffix entries (case-insensitive, trimmed). ``@domain`` matches only
    that exact domain (no subdomain wildcard). Every entry is compared
    (no early break); length mismatches simply never match."""
    sender = from_email.strip().lower()
    if sender == "" or "@" not in sender:
        return False
    sender_domain = sender.rsplit("@", 1)[-1]
    any_rule = False
    allowed = False
    for raw_entry in allowlist_raw.split(","):
        entry = raw_entry.strip().lower()
        if entry == "":
            continue
        if entry.startswith("@"):
            domain = entry[1:]
            if domain == "":
                continue
            any_rule = True
            allowed |= _ct_eq(sender_domain, domain)
        else:
            if "@" not in entry:
                continue
            any_rule = True
            allowed |= _ct_eq(sender, entry)
    return any_rule and allowed


def check_sender_allowlist(from_email: str, allowlist_raw: str) -> None:
    """Deny when the allowlist has no usable rule (503, fail CLOSED) or
    when the sender is not listed (403)."""
    configured = False
    for raw in allowlist_raw.split(","):
        t = raw.strip()
        if t == "":
            continue
        if t.startswith("@"):
            if t[1:].strip() != "":
                configured = True
                break
        elif "@" in t:
            configured = True
            break
    if not configured:
        raise AppError(503, "intake sender allowlist not configured")
    if not is_sender_allowed(from_email, allowlist_raw):
        raise AppError(403, "sender not allowed")
