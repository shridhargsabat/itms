_LEGACY = {"ADMIN": "admin", "AGENT": "staff", "EMPLOYEE": "requester"}
_cache: dict[str, str] = {}


def refresh(db) -> None:
    """Call at boot and after every role mutation. On failure, drop custom tiers (fail closed) and re-raise."""
    global _cache
    try:
        _cache = {r["code"]: r["tier"] for r in db.fetch_all("SELECT code, tier FROM roles WHERE active")}
    except Exception:
        _cache = {}
        raise


def tier_of(code: str) -> str | None:
    return _cache.get(code) or _LEGACY.get(code)


def is_admin(role: str) -> bool:
    return tier_of(role) == "admin"


def is_staff(role: str) -> bool:
    return tier_of(role) in ("admin", "staff")
