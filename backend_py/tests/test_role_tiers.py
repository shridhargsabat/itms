"""Ported from the Rust unit tests in backend/src/roles.rs:111-158."""
import pytest

from itms import role_tiers


@pytest.fixture
def empty_cache(monkeypatch):
    monkeypatch.setattr(role_tiers, "_cache", {})
    return role_tiers._cache


def test_legacy_tier_covers_builtin_roles_only():
    assert role_tiers.legacy_tier("ADMIN") == "admin"
    assert role_tiers.legacy_tier("AGENT") == "staff"
    assert role_tiers.legacy_tier("EMPLOYEE") == "requester"
    assert role_tiers.legacy_tier("OPS") is None
    assert role_tiers.legacy_tier("admin") is None
    assert role_tiers.legacy_tier("") is None


def test_tier_allows_admin_staff_matrix():
    assert role_tiers.tier_allows_admin("admin")
    assert not role_tiers.tier_allows_admin("staff")
    assert not role_tiers.tier_allows_admin("requester")
    assert not role_tiers.tier_allows_admin(None)

    assert role_tiers.tier_allows_staff("admin")
    assert role_tiers.tier_allows_staff("staff")
    assert not role_tiers.tier_allows_staff("requester")
    assert not role_tiers.tier_allows_staff(None)


def test_cached_custom_role_overrides_legacy_fallback(empty_cache):
    assert role_tiers.tier_of("OPS") is None
    empty_cache["OPS"] = "staff"  # Rust set_tier_for_test("OPS", TIER_STAFF)
    assert role_tiers.tier_of("OPS") == "staff"
    del empty_cache["OPS"]  # Rust clear_tier_for_test("OPS")
    assert role_tiers.tier_of("OPS") is None


def test_clearing_cache_falls_back_to_legacy_only(empty_cache):
    empty_cache["OPSCLR"] = "admin"  # Rust set_tier_for_test("OPSCLR", TIER_ADMIN)
    assert role_tiers.tier_of("OPSCLR") == "admin"
    empty_cache.clear()  # Rust clear_cache()
    assert role_tiers.tier_of("OPSCLR") is None, "custom role must fail closed after clear"
    assert role_tiers.tier_of("ADMIN") == "admin"
    assert role_tiers.tier_of("AGENT") == "staff"
    assert role_tiers.tier_of("EMPLOYEE") == "requester"
