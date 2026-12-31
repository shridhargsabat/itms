"""Port of the Rust unit tests in ``routes/intake.rs`` for the intake gates
(``wave1a_tests`` token tests + ``sender_allowlist_tests``). Rust test names
kept. The throttle tests (``token_throttle_*``) belong to ``limits.py``."""

import hmac

import pytest

from itms.errors import AppError
from itms.shared.intake_gate import (
    check_intake_token,
    check_sender_allowlist,
    is_sender_allowed,
)


def _err(fn, *args) -> AppError:
    with pytest.raises(AppError) as excinfo:
        fn(*args)
    return excinfo.value


# ── check_intake_token (Rust wave1a_tests) ──────────────────────────────────


def test_fails_closed_when_token_unconfigured():
    # empty expected denies even a matching (empty) presented token
    err = _err(check_intake_token, {}, "")
    assert err.status == 503
    assert err.message == "intake not configured"
    err = _err(check_intake_token, {"x-intake-token": ""}, "")
    assert err.status == 503


def test_rejects_wrong_and_missing_tokens():
    err = _err(check_intake_token, {}, "s3cret")
    assert err.status == 401
    assert err.message == "invalid intake token"
    err = _err(check_intake_token, {"x-intake-token": "wrong"}, "s3cret")
    assert err.status == 401
    # same-length mismatch must also fail (not just a length check)
    err = _err(check_intake_token, {"x-intake-token": "s3creu"}, "s3cret")
    assert err.status == 401


def test_accepts_exact_token():
    check_intake_token({"x-intake-token": "s3cret-token-value"}, "s3cret-token-value")


def test_token_comparison_is_constant_time_on_bytes(monkeypatch):
    calls = []
    real = hmac.compare_digest

    def spy(a, b):
        calls.append((a, b))
        return real(a, b)

    monkeypatch.setattr(hmac, "compare_digest", spy)
    check_intake_token({"x-intake-token": "s3cret"}, "s3cret")
    assert calls == [(b"s3cret", b"s3cret")]
    assert all(isinstance(a, bytes) and isinstance(b, bytes) for a, b in calls)


# ── sender allowlist (Rust sender_allowlist_tests) ──────────────────────────


def test_exact_match_allows_listed_sender():
    assert is_sender_allowed("alice@example.com", "alice@example.com")
    assert is_sender_allowed(
        "alice@example.com", "bob@corp.example,alice@example.com,@other.org"
    )
    assert not is_sender_allowed("eve@example.com", "alice@example.com")
    check_sender_allowlist("alice@example.com", "alice@example.com")
    err = _err(check_sender_allowlist, "eve@example.com", "alice@example.com")
    assert err.status == 403
    assert err.message == "sender not allowed"


def test_at_domain_match_allows_exact_domain_only():
    assert is_sender_allowed("bob@trusted.com", "@trusted.com")
    assert is_sender_allowed(
        "bob@trusted.com", "alice@example.com, @trusted.com"
    )
    assert not is_sender_allowed("bob@other.com", "@trusted.com")
    # no subdomain wildcard: sub.trusted.com is NOT covered by @trusted.com
    assert not is_sender_allowed("bob@sub.trusted.com", "@trusted.com")
    check_sender_allowlist("bob@trusted.com", "@trusted.com")


def test_matching_is_case_insensitive():
    assert is_sender_allowed("ALICE@EXAMPLE.COM", "alice@example.com")
    assert is_sender_allowed("alice@example.com", "ALICE@EXAMPLE.COM")
    assert is_sender_allowed("Bob@Trusted.COM", "@TRUSTED.com")
    assert is_sender_allowed("BOB@TRUSTED.COM", "@trusted.COM")


def test_denies_when_allowlist_missing_or_empty():
    # missing / empty / whitespace-only / commas-only / bare-@ → 503 closed
    for raw in ["", "   ", " , , ", "@", "  @  ", "not-an-email", " , bogus , "]:
        assert not is_sender_allowed("alice@example.com", raw), f"raw={raw!r}"
        err = _err(check_sender_allowlist, "alice@example.com", raw)
        assert err.status == 503, f"raw={raw!r}"
        assert err.message == "intake sender allowlist not configured"
    # empty sender never opens, even with a valid allowlist
    assert not is_sender_allowed("", "alice@example.com")
    assert not is_sender_allowed("   ", "@example.com")


def test_whitespace_around_entries_is_ignored():
    assert is_sender_allowed(
        "  alice@example.com  ", "  alice@example.com ,  @example.org  "
    )
    assert is_sender_allowed(
        "bob@example.org", "alice@example.com,   @example.org   "
    )
    assert is_sender_allowed("alice@example.com", ",, alice@example.com ,,")
    assert not is_sender_allowed(
        "eve@example.com", "  alice@example.com , @example.org "
    )
