//! Role master tier cache: role code -> tier, loaded from the `roles` table
//! so `is_staff_role` / `require_admin` stay synchronous in handlers.
//! Refreshed at startup and after every role mutation (`refresh`).

use std::collections::HashMap;
use std::sync::{OnceLock, RwLock};

use sqlx::PgPool;

pub const TIER_ADMIN: &str = "admin";
pub const TIER_STAFF: &str = "staff";
pub const TIER_REQUESTER: &str = "requester";

fn cache() -> &'static RwLock<HashMap<String, String>> {
    static CACHE: OnceLock<RwLock<HashMap<String, String>>> = OnceLock::new();
    CACHE.get_or_init(|| RwLock::new(HashMap::new()))
}

/// Reload role code -> tier from the roles table. Call at startup and after
/// every role mutation.
pub async fn refresh(pool: &PgPool) -> Result<(), sqlx::Error> {
    let rows: Vec<(String, String)> = sqlx::query_as("SELECT code, tier FROM roles")
        .fetch_all(pool)
        .await?;
    let mut w = cache().write().unwrap();
    w.clear();
    w.extend(rows);
    Ok(())
}

/// Cached tier for a role code. Falls back to the built-in mapping when the
/// cache has not been loaded yet (unit tests, cold start).
pub fn tier_of(code: &str) -> Option<String> {
    if let Some(t) = cache().read().unwrap().get(code) {
        return Some(t.clone());
    }
    legacy_tier(code).map(|s| s.to_string())
}

/// Built-in tiers, used only when the roles table cache has no entry.
pub fn legacy_tier(code: &str) -> Option<&'static str> {
    match code {
        "ADMIN" => Some(TIER_ADMIN),
        "AGENT" => Some(TIER_STAFF),
        "EMPLOYEE" => Some(TIER_REQUESTER),
        _ => None,
    }
}

pub fn tier_allows_admin(tier: Option<&str>) -> bool {
    tier == Some(TIER_ADMIN)
}

pub fn tier_allows_staff(tier: Option<&str>) -> bool {
    matches!(tier, Some(TIER_ADMIN) | Some(TIER_STAFF))
}

/// Test-only cache write so auth unit tests can prove a cached custom role
/// drives the gates without a database.
#[cfg(test)]
pub fn set_tier_for_test(code: &str, tier: &str) {
    cache()
        .write()
        .unwrap()
        .insert(code.to_string(), tier.to_string());
}

/// Test-only cache eviction paired with `set_tier_for_test`.
#[cfg(test)]
pub fn clear_tier_for_test(code: &str) {
    cache().write().unwrap().remove(code);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_tier_covers_builtin_roles_only() {
        assert_eq!(legacy_tier("ADMIN"), Some(TIER_ADMIN));
        assert_eq!(legacy_tier("AGENT"), Some(TIER_STAFF));
        assert_eq!(legacy_tier("EMPLOYEE"), Some(TIER_REQUESTER));
        assert_eq!(legacy_tier("OPS"), None);
        assert_eq!(legacy_tier("admin"), None);
        assert_eq!(legacy_tier(""), None);
    }

    #[test]
    fn tier_allows_admin_staff_matrix() {
        assert!(tier_allows_admin(Some(TIER_ADMIN)));
        assert!(!tier_allows_admin(Some(TIER_STAFF)));
        assert!(!tier_allows_admin(Some(TIER_REQUESTER)));
        assert!(!tier_allows_admin(None));

        assert!(tier_allows_staff(Some(TIER_ADMIN)));
        assert!(tier_allows_staff(Some(TIER_STAFF)));
        assert!(!tier_allows_staff(Some(TIER_REQUESTER)));
        assert!(!tier_allows_staff(None));
    }

    #[test]
    fn cached_custom_role_overrides_legacy_fallback() {
        assert_eq!(tier_of("OPS"), None);
        set_tier_for_test("OPS", TIER_STAFF);
        assert_eq!(tier_of("OPS"), Some(TIER_STAFF.to_string()));
        clear_tier_for_test("OPS");
        assert_eq!(tier_of("OPS"), None);
    }
}
