_LEGACY = {"ADMIN": "admin", "AGENT": "staff", "EMPLOYEE": "requester"}
_cache: dict[str, str] = {}


def legacy_tier(code: str) -> str | None:
    """Built-in tiers, used only when the cache has no entry (Rust roles.rs legacy_tier)."""
    return _LEGACY.get(code)


def tier_allows_admin(tier: str | None) -> bool:
    return tier == "admin"


def tier_allows_staff(tier: str | None) -> bool:
    return tier in ("admin", "staff")


def refresh(db) -> None:
    """Call at boot and after every role mutation. On failure, drop custom tiers (fail closed) and re-raise."""
    global _cache
    try:
        _cache = {r["code"]: r["tier"] for r in db.fetch_all("SELECT code, tier FROM roles WHERE active")}
    except Exception:
        _cache = {}
        raise


def tier_of(code: str) -> str | None:
    return _cache.get(code) or legacy_tier(code)


def is_admin(role: str) -> bool:
    return tier_allows_admin(tier_of(role))


def is_staff(role: str) -> bool:
    return tier_allows_staff(tier_of(role))
