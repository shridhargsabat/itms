//! Role master tier cache: role code -> tier, loaded from the `roles` table
//! so `is_staff_role` / `require_admin` stay synchronous in handlers.
//! Refreshed at startup and after every role mutation (`refresh`).

use std::collections::HashMap;
use std::sync::{OnceLock, RwLock, RwLockReadGuard, RwLockWriteGuard};

use sqlx::PgPool;

pub const TIER_ADMIN: &str = "admin";
pub const TIER_STAFF: &str = "staff";
pub const TIER_REQUESTER: &str = "requester";

fn cache() -> &'static RwLock<HashMap<String, String>> {
    static CACHE: OnceLock<RwLock<HashMap<String, String>>> = OnceLock::new();
    CACHE.get_or_init(|| RwLock::new(HashMap::new()))
}

/// Poison-tolerant lock: a panic elsewhere while holding the cache lock
/// must not break every later gated request — recover the inner value
/// instead of propagating the poison.
fn read_cache() -> RwLockReadGuard<'static, HashMap<String, String>> {
    cache().read().unwrap_or_else(|e| e.into_inner())
}

fn write_cache() -> RwLockWriteGuard<'static, HashMap<String, String>> {
    cache().write().unwrap_or_else(|e| e.into_inner())
}

fn install(rows: Vec<(String, String)>) {
    let mut w = write_cache();
    w.clear();
    w.extend(rows);
}

/// Empty the cache so gates fall back to the legacy built-in tiers only
/// (ADMIN/AGENT/EMPLOYEE) — fail closed for custom roles.
fn clear_cache() {
    write_cache().clear();
}

/// Reload role code -> tier from the roles table. Call at startup and after
/// every role mutation. Only active roles are cached. On load failure the
/// cache is cleared before returning the error, so a demoted/deactivated
/// custom role cannot keep its stale tier until a later successful refresh.
pub async fn refresh(pool: &PgPool) -> Result<(), sqlx::Error> {
    let rows = sqlx::query_as("SELECT code, tier FROM roles WHERE active")
        .fetch_all(pool)
        .await;
    match rows {
        Ok(rows) => {
            install(rows);
            Ok(())
        }
        Err(e) => {
            clear_cache();
            Err(e)
        }
    }
}

/// Cached tier for a role code. Falls back to the built-in mapping when the
/// cache has not been loaded yet (unit tests, cold start).
pub fn tier_of(code: &str) -> Option<String> {
    if let Some(t) = read_cache().get(code) {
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
    write_cache().insert(code.to_string(), tier.to_string());
}

/// Test-only cache eviction paired with `set_tier_for_test`.
#[cfg(test)]
pub fn clear_tier_for_test(code: &str) {
    write_cache().remove(code);
}

/// Serializes tests that mutate the shared tier cache (prod refresh and
/// unit tests run in the same process); acquire before any cache write so
/// a whole-cache clear in one test cannot race another test's entry.
#[cfg(test)]
pub fn cache_test_lock() -> &'static tokio::sync::Mutex<()> {
    static LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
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
        let _g = cache_test_lock().blocking_lock();
        assert_eq!(tier_of("OPS"), None);
        set_tier_for_test("OPS", TIER_STAFF);
        assert_eq!(tier_of("OPS"), Some(TIER_STAFF.to_string()));
        clear_tier_for_test("OPS");
        assert_eq!(tier_of("OPS"), None);
    }

    #[test]
    fn clearing_cache_falls_back_to_legacy_only() {
        let _g = cache_test_lock().blocking_lock();
        set_tier_for_test("OPSCLR", TIER_ADMIN);
        assert_eq!(tier_of("OPSCLR"), Some(TIER_ADMIN.to_string()));
        clear_cache();
        assert_eq!(tier_of("OPSCLR"), None, "custom role must fail closed after clear");
        assert_eq!(tier_of("ADMIN"), Some(TIER_ADMIN.to_string()));
        assert_eq!(tier_of("AGENT"), Some(TIER_STAFF.to_string()));
        assert_eq!(tier_of("EMPLOYEE"), Some(TIER_REQUESTER.to_string()));
    }

    /// Refresh failure path: loading from an unreachable DB must clear the
    /// cache (stale custom tiers fail closed to legacy) and return the error.
    #[tokio::test]
    async fn refresh_failure_clears_cache_and_returns_error() {
        let _g = cache_test_lock().lock().await;
        set_tier_for_test("OPSFAIL", TIER_ADMIN);
        assert_eq!(tier_of("OPSFAIL"), Some(TIER_ADMIN.to_string()));
        let pool = sqlx::postgres::PgPoolOptions::new()
            .max_connections(1)
            .acquire_timeout(std::time::Duration::from_secs(2))
            .connect_lazy("postgres://itms@127.0.0.1:1/itms_test")
            .expect("lazy pool");
        let err = refresh(&pool).await;
        assert!(err.is_err(), "refresh against a dead DB must error");
        assert_eq!(
            tier_of("OPSFAIL"),
            None,
            "failed refresh must clear stale custom tiers"
        );
        assert_eq!(tier_of("ADMIN"), Some(TIER_ADMIN.to_string()));
    }
}
