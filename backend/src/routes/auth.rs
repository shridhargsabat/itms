//! /auth/* routes + the Bearer-token guard used on every protected route.

use axum::extract::{ConnectInfo, Extension, Request, State};
use axum::http::{header, HeaderMap, Method, StatusCode};
use axum::middleware::Next;
use axum::response::Response;
use axum::Json;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use serde::{Deserialize, Serialize};
use serde_json::json;

/// #95: constant-time login — unknown emails burn an argon2 verify against
/// this fixed hash so response latency doesn't leak account existence.
const DUMMY_HASH: &str = "$argon2id$v=19$m=19456,t=2,p=1$WJTsXQIWAJyDithOWz2n3A$FV4ZObbnkcR6pwM5YvRD/GyFpbxWT92CqB7KOs97lxg";
use sqlx::PgPool;
use uuid::Uuid;

use crate::auth::{generate_token, hash_token, verify_password};
use crate::db::AppState;
use crate::routes::AppError;

pub const SESSION_TTL: &str = "7 days";

/// Wave-2a: transitional httpOnly session cookie. Login/demo/SSO-exchange set
/// it AND still return the Bearer token; the guard accepts either (cookie OR
/// Bearer) so API clients keep working while browsers migrate to the cookie.
pub const SESSION_COOKIE: &str = "itms_session";
/// 7 days in seconds — matches SESSION_TTL.
pub const SESSION_COOKIE_MAX_AGE_SECS: i64 = 7 * 24 * 3600;

/// `Set-Cookie` value carrying the session token. Always Secure (prod is
/// https-only; plain-http dev keeps working via the Bearer fallback).
pub fn session_set_cookie(token: &str) -> String {
    format!(
        "{SESSION_COOKIE}={token}; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age={SESSION_COOKIE_MAX_AGE_SECS}"
    )
}

/// `Set-Cookie` value that clears the session cookie (logout).
pub fn session_clear_cookie() -> String {
    format!("{SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=0")
}

/// Parse a named cookie out of the `Cookie` header(s). No new deps — the
/// `cookie` crate isn't worth it for one lookup.
pub(crate) fn cookie_value(headers: &HeaderMap, name: &str) -> Option<String> {
    let prefix = format!("{name}=");
    for value in headers.get_all(header::COOKIE) {
        let s = value.to_str().ok()?;
        for part in s.split(';') {
            if let Some(v) = part.trim().strip_prefix(&prefix) {
                if !v.is_empty() {
                    // cookies are token-safe here (hex); stop at any comma from
                    // a joined multi-header value.
                    let v = v.split(',').next().unwrap_or("").trim();
                    if !v.is_empty() {
                        return Some(v.to_string());
                    }
                }
            }
        }
    }
    None
}

/// Build a single-`Set-Cookie` HeaderMap for tuple responses.
pub(crate) fn set_cookie_headers(value: String) -> Result<HeaderMap, AppError> {
    let mut h = HeaderMap::new();
    h.insert(
        header::SET_COOKIE,
        axum::http::HeaderValue::from_str(&value).map_err(|_| {
            AppError::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                "failed to build session cookie",
            )
        })?,
    );
    Ok(h)
}

#[derive(Deserialize)]
pub struct LoginRequest {
    pub email: String,
    pub password: String,
}

#[derive(Serialize, sqlx::FromRow)]
pub struct AuthUser {
    pub id: Uuid,
    pub email: String,
    pub name: String,
    pub role: String,
    pub department: String,
    pub theme: String,
}

/// POST /auth/login — verify credentials, mint an opaque session token.
/// Wave-2a: also sets the httpOnly `itms_session` cookie (Bearer still
/// returned for transitional API clients).
pub async fn login(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(body): Json<LoginRequest>,
) -> Result<(HeaderMap, Json<serde_json::Value>), AppError> {
    let ip = client_ip(Some(peer), &headers);
    let email = body.email.trim().to_lowercase();
    let row = sqlx::query_as::<_, (Uuid, String, String, String, String, String, Option<String>, bool)>(
        "SELECT id, email, name, role, department, theme, password_hash, active FROM users WHERE email = $1",
    )
    .bind(&email)
    .fetch_optional(&state.pool)
    .await?;

    let (id, email, name, role, department, theme, password_hash, active) = match row {
        Some(r) => r,
        None => {
            // #95: burn a full argon2 verify so unknown/known emails are
            // indistinguishable by latency; also count toward the rate buckets
            rate_limited_public(&state, &ip)?;
            rate_limited_account(&state, &email)?;
            let _ = verify_password(&body.password, DUMMY_HASH);
            return Err(AppError::new(StatusCode::UNAUTHORIZED, "invalid email or password"));
        }
    };
    // R3-SEC-02 (#230): inactive accounts take the SAME path as active
    // ones — full argon verify first (dummy when no hash), then the
    // failed-attempt rate buckets, so disabled accounts are neither
    // enumerable by latency nor exempt from throttling. A wrong password
    // on an inactive account is indistinguishable from any other wrong
    // password (401); only correct credentials reveal the 403 below.
    let valid = match &password_hash {
        Some(h) => verify_password(&body.password, h),
        None => {
            let _ = verify_password(&body.password, DUMMY_HASH);
            false
        }
    };
    if !active {
        rate_limited_public(&state, &ip)?;
        rate_limited_account(&state, &email)?;
        if valid {
            return Err(AppError::new(
                StatusCode::FORBIDDEN,
                "account disabled — contact your administrator",
            ));
        }
        return Err(AppError::new(
            StatusCode::UNAUTHORIZED,
            "invalid email or password",
        ));
    }
    if !valid {
        // #86: count FAILED attempts per IP; 11th failure within 15 min → 429
        rate_limited_public(&state, &ip)?;
        // wave-1a: ...plus per-account throttle (6th failure → 429 + backoff)
        rate_limited_account(&state, &email)?;
        return Err(AppError::new(StatusCode::UNAUTHORIZED, "invalid email or password"));
    }

    // correct credentials always pass and reset both buckets
    clear_rate_public(&state, &ip);
    clear_rate_public(&state, &account_key(&email));

    let token = generate_token();
    let expires_at: chrono::DateTime<chrono::Utc> = sqlx::query_scalar(
        "INSERT INTO sessions (user_id, token_hash, expires_at)
         VALUES ($1, $2, NOW() + $3::interval)
         RETURNING expires_at",
    )
    .bind(id)
    .bind(hash_token(&token))
    .bind(SESSION_TTL)
    .fetch_one(&state.pool)
    .await?;

    Ok((
        set_cookie_headers(session_set_cookie(&token))?,
        Json(json!({
            "token": token,
            "expires_at": expires_at,
            "user": { "id": id, "email": email, "name": name, "role": role, "department": department, "theme": theme },
        })),
    ))
}

/// POST /auth/logout — revoke the presented session (cookie OR Bearer) and
/// clear the cookie.
pub async fn logout(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<(HeaderMap, Json<serde_json::Value>), AppError> {
    let token = session_token(&headers)?;
    sqlx::query("DELETE FROM sessions WHERE token_hash = $1")
        .bind(hash_token(&token))
        .execute(&state.pool)
        .await?;
    Ok((
        set_cookie_headers(session_clear_cookie())?,
        Json(json!({ "ok": true })),
    ))
}

/// GET /auth/me — current session user.
pub async fn me(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<AuthUser>, AppError> {
    Ok(Json(current_user(&state.pool, &headers).await?))
}

/// PUT /auth/theme — persist the caller's theme preference (theme manager).
/// Per-user: change it on one device, every device picks it up at next login
/// or /auth/me. Values validated server-side; no free-form strings.
#[derive(Deserialize)]
pub struct ThemeRequest {
    pub theme: String,
}

const VALID_THEMES: [&str; 17] = [
    "light", "dark", "ledgerly", "ledgerly-light", "system", "paper",
    "console", "bold", "shell", "terminal", "clarity", "clarity-dark",
    // Design-family modes (P0/P6/F1): calm-light = calm family, ops-console =
    // console family, neu-light = neu family, opus-light/opus-dark = opus
    // family. `console` above stays the glass-family skin mode.
    "calm-light", "ops-console", "neu-light", "opus-light", "opus-dark",
];

fn is_valid_theme(t: &str) -> bool {
    VALID_THEMES.contains(&t)
}

pub async fn set_theme(
    State(state): State<AppState>,
    Extension(uid): Extension<Uuid>,
    Json(body): Json<ThemeRequest>,
) -> Result<Json<serde_json::Value>, AppError> {
    let theme = body.theme.trim().to_lowercase();
    if !is_valid_theme(&theme) {
        return Err(AppError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "theme must be one of: light, dark, ledgerly, ledgerly-light, system, paper, console, bold, shell, terminal, clarity, clarity-dark, calm-light, ops-console, neu-light, opus-light, opus-dark",
        ));
    }
    sqlx::query("UPDATE users SET theme = $1 WHERE id = $2")
        .bind(&theme)
        .bind(uid)
        .execute(&state.pool)
        .await?;
    Ok(Json(json!({ "ok": true, "theme": theme })))
}

/// Axum middleware: 401 unless a valid Bearer session is presented.
/// Inserts the authenticated user's id + role into request extensions so
/// downstream handlers/middleware can enforce RBAC.
///
/// TBE-28 note: the role here is resolved LIVE per request (sessions JOIN
/// users in `current_user`), NOT snapshotted at login — a mid-session role
/// change or deactivation takes effect on the very next request with no
/// re-login needed for any server-side gate. (Clients cache their own copy
/// from /auth/me and should refetch it when they need fresh role UI.)
pub async fn require_auth(
    State(state): State<AppState>,
    mut req: Request,
    next: Next,
) -> Result<Response, AppError> {
    let user = current_user(&state.pool, req.headers()).await?;
    if let Some(src) = auth_source(req.headers()) {
        req.extensions_mut().insert(src);
    }
    req.extensions_mut().insert(user.id);
    req.extensions_mut().insert(user.role);
    Ok(next.run(req).await)
}

// ---- CSRF Origin check for cookie-authenticated mutations ----

/// How the session was presented, recorded by `require_auth` so downstream
/// middleware can tell CSRF-able (cookie) callers from API (Bearer) callers.
/// Classification mirrors `session_token`: a parseable Bearer wins, a
/// malformed/absent Bearer falls back to the session cookie.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum AuthSource {
    Bearer,
    Cookie,
}

pub(crate) fn auth_source(headers: &HeaderMap) -> Option<AuthSource> {
    if bearer_token(headers).is_ok() {
        Some(AuthSource::Bearer)
    } else if cookie_value(headers, SESSION_COOKIE).is_some() {
        Some(AuthSource::Cookie)
    } else {
        None
    }
}

fn is_safe_method(method: &Method) -> bool {
    matches!(method, &Method::GET | &Method::HEAD | &Method::OPTIONS)
}

/// Authority expected for this request: `Host` header (nginx sets it from
/// `$host`, the Vite dev proxy preserves it), else the request URI
/// authority, else the first `X-Forwarded-Host` entry. Lowercased.
fn expected_authority(headers: &HeaderMap, uri_authority: Option<&str>) -> Option<String> {
    let from_header = |name: &str| {
        headers
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(|s| s.split(',').next().unwrap_or("").trim().to_lowercase())
            .filter(|s| !s.is_empty())
    };
    from_header(header::HOST.as_str())
        .or_else(|| uri_authority.map(|a| a.trim().to_lowercase()).filter(|s| !s.is_empty()))
        .or_else(|| from_header("x-forwarded-host"))
}

/// Authority of an Origin/Referer value (`scheme://authority[/path]`),
/// lowercased, with the scheme's default port stripped so
/// `https://example.com:443` matches a port-less `Host: example.com`.
/// `"null"` (sandboxed/file origins) and unparseable values yield `None`.
fn origin_authority(value: &str) -> Option<String> {
    let v = value.trim();
    if v.is_empty() || v == "null" {
        return None;
    }
    let (scheme, rest) = v.split_once("://")?;
    let authority = rest.split('/').next()?;
    let authority = authority.rsplit('@').next()?.trim().to_lowercase();
    if authority.is_empty() {
        return None;
    }
    let default_port = match scheme.to_lowercase().as_str() {
        "http" => ":80",
        "https" => ":443",
        _ => "",
    };
    Some(
        authority
            .strip_suffix(default_port)
            .unwrap_or(&authority)
            .to_string(),
    )
}

/// Pure CSRF decision, unit-testable without a request:
///
/// - Safe methods (GET/HEAD/OPTIONS) always pass.
/// - Bearer-auth callers always pass: a cross-site page cannot attach an
///   `Authorization` header without a CORS preflight, so Bearer is not
///   CSRF-able — and non-browser clients legitimately omit `Origin`.
/// - Cookie-auth mutations must carry an `Origin` (falling back to
///   `Referer`) whose AUTHORITY equals this request's own authority.
///   Missing Origin+Referer is REJECTED (fail closed): browsers send
///   `Origin` on every same-origin fetch mutation, so only non-browser
///   cookie clients are affected — they must send `Origin` or use Bearer.
/// - Scheme is deliberately NOT compared: nginx overwrites
///   `X-Forwarded-Proto` with `$scheme` (plain http behind the Traefik TLS
///   terminator), so the backend cannot trust the forwarded scheme —
///   while a same-authority scheme difference is not a CSRF vector.
pub(crate) fn csrf_check(
    method: &Method,
    source: Option<AuthSource>,
    headers: &HeaderMap,
    uri_authority: Option<&str>,
) -> Result<(), AppError> {
    if is_safe_method(method) || source != Some(AuthSource::Cookie) {
        return Ok(());
    }
    let blocked = || AppError::new(StatusCode::FORBIDDEN, "cross-origin request blocked");
    let origin = headers
        .get(header::ORIGIN)
        .or_else(|| headers.get(header::REFERER))
        .and_then(|v| v.to_str().ok());
    let Some(origin) = origin else {
        return Err(blocked());
    };
    let (Some(actual), Some(expected)) = (
        origin_authority(origin),
        expected_authority(headers, uri_authority),
    ) else {
        return Err(blocked());
    };
    // Strip the expected authority's default port for the origin's scheme
    // too, so Host `example.com:443` matches Origin `https://example.com`.
    let scheme = origin.split_once("://").map(|(s, _)| s.to_lowercase());
    let default_port = match scheme.as_deref() {
        Some("http") => ":80",
        Some("https") => ":443",
        _ => "",
    };
    let expected = expected
        .strip_suffix(default_port)
        .unwrap_or(&expected)
        .to_string();
    if actual == expected {
        Ok(())
    } else {
        Err(blocked())
    }
}

/// Axum middleware: CSRF Origin check. Layered INSIDE `require_auth`
/// (see `routes::api_router`), so it only sees authenticated requests and
/// the `AuthSource` extension `require_auth` recorded.
pub async fn csrf_origin_check(req: Request, next: Next) -> Result<Response, AppError> {
    let source = req
        .extensions()
        .get::<AuthSource>()
        .copied()
        .or_else(|| auth_source(req.headers()));
    let uri_authority = req
        .uri()
        .authority()
        .map(|a| a.as_str().to_string());
    csrf_check(req.method(), source, req.headers(), uri_authority.as_deref())?;
    Ok(next.run(req).await)
}

/// RBAC: 403 unless the authenticated user is an ADMIN. Must run inside
/// `require_auth` (the role extension is populated there).
pub async fn require_admin(req: Request, next: Next) -> Result<Response, AppError> {
    let role = req
        .extensions()
        .get::<String>()
        .map(|r| r.as_str())
        .unwrap_or("");
    if !is_admin_role(role) {
        return Err(AppError::new(
            StatusCode::FORBIDDEN,
            "admin role required",
        ));
    }
    Ok(next.run(req).await)
}

/// Admin check shared by handler-level gates: any role whose tier is admin
/// (role master, `crate::roles`). Strict — any unexpected role value is denied.
pub fn is_admin_role(role: &str) -> bool {
    crate::roles::tier_allows_admin(crate::roles::tier_of(role).as_deref())
}

/// Staff check shared by handler-level gates (tickets, audit): any role whose
/// tier is admin or staff (role master, `crate::roles`). Strict — any
/// unexpected role value is denied.
pub fn is_staff_role(role: &str) -> bool {
    crate::roles::tier_allows_staff(crate::roles::tier_of(role).as_deref())
}

/// RBAC middleware: 403 unless the authenticated user is staff (ADMIN/AGENT).
/// Must run inside `require_auth` (the role extension is populated there).
pub async fn require_staff(req: Request, next: Next) -> Result<Response, AppError> {
    let role = req
        .extensions()
        .get::<String>()
        .map(|r| r.as_str())
        .unwrap_or("");
    if !is_staff_role(role) {
        return Err(AppError::new(
            StatusCode::FORBIDDEN,
            "staff role required",
        ));
    }
    Ok(next.run(req).await)
}

pub(crate) fn bearer_token(headers: &HeaderMap) -> Result<String, AppError> {    let value = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| AppError::new(StatusCode::UNAUTHORIZED, "authentication required"))?;
    let token = value
        .strip_prefix("Bearer ")
        .ok_or_else(|| AppError::new(StatusCode::UNAUTHORIZED, "authentication required"))?;
    if token.is_empty() {
        return Err(AppError::new(StatusCode::UNAUTHORIZED, "authentication required"));
    }
    Ok(token.to_string())
}

/// Wave-2a transitional session lookup: Bearer first, then the httpOnly
/// `itms_session` cookie. Keeps API clients working while browsers migrate.
pub(crate) fn session_token(headers: &HeaderMap) -> Result<String, AppError> {
    if let Ok(t) = bearer_token(headers) {
        return Ok(t);
    }
    cookie_value(headers, SESSION_COOKIE)
        .ok_or_else(|| AppError::new(StatusCode::UNAUTHORIZED, "authentication required"))
}

async fn current_user(pool: &PgPool, headers: &HeaderMap) -> Result<AuthUser, AppError> {
    let token = session_token(headers)?;
    sqlx::query_as::<_, AuthUser>(
        "SELECT u.id, u.email, u.name, u.role, u.department, u.theme
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = $1 AND s.expires_at > NOW() AND u.active = TRUE",
    )
    .bind(hash_token(&token))
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::new(StatusCode::UNAUTHORIZED, "session expired or invalid"))
}


// ---- #86: per-IP rate limiting on public auth endpoints ----

const AUTH_RATE_MAX: usize = 10;
const AUTH_RATE_WINDOW_SECS: u64 = 900;

pub fn client_ip_public(headers: &HeaderMap) -> String {
    headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(',').next())
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|| "unknown".into())
}

/// Wave-1a fix (hardened): trusted-proxy-aware rate-limit key source.
///
/// Behind TWO proxies (client -> traefik -> nginx(frontend) -> backend) the
/// TCP peer is ALWAYS nginx, and each proxy APPENDS to X-Forwarded-For, so a
/// leftmost pick is spoofable: an attacker-prepended entry stays leftmost
/// through appends. Blindly preferring peer is also wrong: it collapses every
/// client into one shared 10-fail/15min bucket (anonymous global login DoS).
/// `TRUSTED_PROXIES` (comma-separated IPv4 addresses and/or CIDRs, default
/// empty = trust none) lists the proxies allowed to vouch via X-Forwarded-For.
/// Chain = valid XFF IPs in order (invalid/empty dropped) + TCP peer as the
/// rightmost entry; walk from the RIGHT skipping trust-set members and return
/// the first UNTRUSTED address:
/// - untrusted peer, or empty trust set → peer immediately (XFF ignored);
/// - all-trusted chain, or no valid XFF → peer;
/// - no peer (unix sockets, unit tests) → existing XFF fallback.
pub fn client_ip(peer: Option<SocketAddr>, headers: &HeaderMap) -> String {
    let trusted_raw = std::env::var("TRUSTED_PROXIES").unwrap_or_default();
    client_ip_with_trust(peer, headers, &trusted_raw)
}

fn client_ip_with_trust(
    peer: Option<SocketAddr>,
    headers: &HeaderMap,
    trusted_raw: &str,
) -> String {
    match peer {
        None => client_ip_public(headers),
        Some(addr) => {
            let peer_ip = addr.ip();
            let mut chain = parse_valid_xff_ips(headers);
            chain.push(peer_ip);
            for ip in chain.iter().rev() {
                if !peer_is_trusted(ip, trusted_raw) {
                    return ip.to_string();
                }
            }
            peer_ip.to_string()
        }
    }
}

/// All valid X-Forwarded-For entries in header order, dropping invalid/empty
/// entries. Attacker garbage must neither become a rate-limit key nor shift
/// the rightmost-untrusted walk.
fn parse_valid_xff_ips(headers: &HeaderMap) -> Vec<IpAddr> {
    headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .map(|s| {
            s.split(',')
                .map(|e| e.trim())
                .filter(|e| !e.is_empty())
                .filter_map(|e| e.parse::<IpAddr>().ok())
                .collect()
        })
        .unwrap_or_default()
}

fn peer_is_trusted(peer_ip: &IpAddr, trusted_raw: &str) -> bool {
    let peer_v4 = match peer_ip {
        IpAddr::V4(v4) => *v4,
        _ => return false, // trust set is IPv4-only; v6 peers never trusted
    };
    trusted_raw
        .split(',')
        .map(|e| e.trim())
        .filter(|e| !e.is_empty())
        .any(|e| trust_entry_matches(peer_v4, e))
}

fn trust_entry_matches(peer: Ipv4Addr, entry: &str) -> bool {
    if let Some((net_s, prefix_s)) = entry.split_once('/') {
        let (Ok(net), Ok(prefix)) = (
            net_s.trim().parse::<Ipv4Addr>(),
            prefix_s.trim().parse::<u8>(),
        ) else {
            return false; // malformed CIDR entry never matches (fail closed)
        };
        if prefix > 32 {
            return false;
        }
        return cidr_contains(net, prefix, peer);
    }
    entry.parse::<Ipv4Addr>().is_ok_and(|a| a == peer)
}

/// Minimal IPv4 CIDR contains — no new dependencies.
fn cidr_contains(network: Ipv4Addr, prefix: u8, ip: Ipv4Addr) -> bool {
    if prefix == 0 {
        return true;
    }
    let mask: u32 = u32::MAX << (32 - prefix);
    (u32::from(network) & mask) == (u32::from(ip) & mask)
}

pub fn rate_limited_public(state: &AppState, key: &str) -> Result<(), AppError> {
    let mut m = state.login_attempts.lock().unwrap();
    let now = std::time::Instant::now();
    let v = m.entry(key.to_string()).or_default();
    v.retain(|t| now.duration_since(*t).as_secs() < AUTH_RATE_WINDOW_SECS);
    if v.len() >= AUTH_RATE_MAX {
        return Err(AppError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "too many login attempts — try again in 15 minutes",
        ));
    }
    v.push(now);
    Ok(())
}

pub fn clear_rate_public(state: &AppState, key: &str) {
    if let Ok(mut m) = state.login_attempts.lock() {
        m.remove(key);
    }
}

// ---- wave-1a: per-account email throttle with backoff ----

const AUTH_ACCT_MAX: usize = 5;

fn account_key(email: &str) -> String {
    format!("acct:{email}")
}

/// Count a FAILED login toward the per-account bucket: the 6th failure
/// within 15 min → 429. Attempts past the limit keep pushing timestamps,
/// extending the sliding window (backoff). Cleared on successful login.
/// (Record-on-failure only, like the IP bucket — no pre-check, so the #95
/// unknown/known indistinguishability posture is preserved.)
pub fn rate_limited_account(state: &AppState, email: &str) -> Result<(), AppError> {
    let mut m = state.login_attempts.lock().unwrap();
    let now = std::time::Instant::now();
    let v = m.entry(account_key(email)).or_default();
    v.retain(|t| now.duration_since(*t).as_secs() < AUTH_RATE_WINDOW_SECS);
    if v.len() >= AUTH_ACCT_MAX {
        v.push(now); // hammering while locked extends the lockout (backoff)
        return Err(AppError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "too many login attempts for this account — try again in 15 minutes",
        ));
    }
    v.push(now);
    Ok(())
}

async fn issue_session(
    pool: &PgPool,
    user_id: Uuid,
) -> Result<(String, chrono::DateTime<chrono::Utc>), sqlx::Error> {
    let token = generate_token();
    let expires_at = sqlx::query_scalar(
        "INSERT INTO sessions (user_id, token_hash, expires_at)
         VALUES ($1, $2, NOW() + $3::interval)
         RETURNING expires_at",
    )
    .bind(user_id)
    .bind(hash_token(&token))
    .bind("7 days")
    .fetch_one(pool)
    .await?;
    Ok((token, expires_at))
}

// ---- #87: server-side demo login (no credentials in the JS bundle) ----

/// Wave-1a: pure predicate behind the demo gate — exactly "true" enables.
/// `pub(crate)` so `oauth::status` reports the same predicate for the
/// login page's `demo_enabled` flag (B1).
pub(crate) fn demo_enabled_value(v: Option<&str>) -> bool {
    matches!(v, Some("true"))
}

pub async fn demo_login(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Result<(HeaderMap, Json<serde_json::Value>), AppError> {
    let ip = client_ip(Some(peer), &headers);
    rate_limited_public(&state, &format!("demo:{ip}"))?;
    // wave-1a: default-DENY — enabled ONLY when the env var is exactly "true".
    let enabled = demo_enabled_value(std::env::var("DEMO_LOGIN_ENABLED").ok().as_deref());
    if !enabled {
        return Err(AppError::new(StatusCode::NOT_FOUND, "demo login disabled"));
    }
    let email = std::env::var("DEMO_LOGIN_EMAIL")
        .unwrap_or_else(|_| "demo@itms.local".into())
        .to_lowercase();
    let row = sqlx::query_as::<_, (Uuid, String, String, String, String, String, bool)>(
        "SELECT id, email, name, role, department, theme, active FROM users WHERE email = $1",
    )
    .bind(&email)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::new(StatusCode::NOT_FOUND, "demo login disabled"))?;
    let (id, email, name, role, department, theme, active) = row;
    if !active {
        return Err(AppError::new(StatusCode::NOT_FOUND, "demo login disabled"));
    }
    let (token, expires_at) = issue_session(&state.pool, id).await?;
    Ok((
        set_cookie_headers(session_set_cookie(&token))?,
        Json(serde_json::json!({
            "token": token,
            "expires_at": expires_at,
            "user": { "id": id, "email": email, "name": name, "role": role, "department": department, "theme": theme }
        })),
    ))
}

#[cfg(test)]
mod theme_tests {
    use super::{is_admin_role, is_staff_role, is_valid_theme};
    #[test]
    fn allowlist_covers_all_seventeen_modes() {
        for t in ["light","dark","ledgerly","ledgerly-light","system","paper","console","bold","shell","terminal","clarity","clarity-dark","calm-light","ops-console","neu-light","opus-light","opus-dark"] {
            assert!(is_valid_theme(t), "missing {t}");
        }
        assert!(!is_valid_theme("paper "));
        assert!(!is_valid_theme("DARK"));
        assert!(!is_valid_theme(""));
    }

    #[test]
    fn default_theme_migration_is_opus_light() {
        // 0037 flipped the column default to Opus Light for NEW users;
        // existing rows are untouched (no backfill in the migration).
        let sql = include_str!("../../migrations/0037_theme_default_opus.sql");
        assert!(
            sql.contains("ALTER TABLE users ALTER COLUMN theme SET DEFAULT 'opus-light'"),
            "0037 must set the users.theme default to opus-light: {sql}"
        );
        assert!(!sql.contains("'calm-light'"), "0037 must not re-default to calm-light: {sql}");
        assert!(is_valid_theme("opus-light"));
    }

    #[test]
    fn staff_gate_allows_admin_and_agent_only() {
        assert!(is_staff_role("ADMIN"));
        assert!(is_staff_role("AGENT"));
        assert!(!is_staff_role("EMPLOYEE"));
        assert!(!is_staff_role(""));
        assert!(!is_staff_role("admin")); // case-sensitive: exact role strings only
        assert!(!is_staff_role("SUPERADMIN"));
    }

    /// Role master: a cached custom role's tier drives the staff gate —
    /// staff tier passes, requester tier does not. Entry cleaned up after.
    #[test]
    fn staff_gate_honours_cached_custom_role_tier() {
        let _g = crate::roles::cache_test_lock().blocking_lock();
        crate::roles::set_tier_for_test("OPSGATE", "staff");
        let staff = is_staff_role("OPSGATE");
        crate::roles::set_tier_for_test("OPSGATE", "requester");
        let requester = is_staff_role("OPSGATE");
        crate::roles::clear_tier_for_test("OPSGATE");
        assert!(staff, "cached staff-tier role must pass the staff gate");
        assert!(!requester, "cached requester-tier role must fail the staff gate");
        assert!(!is_staff_role("OPSGATE"), "cache entry must be cleaned up");
    }

    /// Converted handler gates (locations/kb/vendors/templates/oauth/
    /// comments/requests) delegate to these helpers: a cached custom role
    /// at admin tier passes the admin gate, at staff tier passes the staff
    /// gate but not admin. Entry cleaned up after.
    #[test]
    fn converted_gates_honour_cached_custom_role_tiers() {
        let _g = crate::roles::cache_test_lock().blocking_lock();
        assert!(is_admin_role("ADMIN"));
        assert!(!is_admin_role("AGENT"));
        assert!(!is_admin_role("EMPLOYEE"));
        assert!(!is_admin_role(""));

        crate::roles::set_tier_for_test("OPSGATE2", "admin");
        let admin_tier_is_admin = is_admin_role("OPSGATE2");
        let admin_tier_is_staff = is_staff_role("OPSGATE2");
        crate::roles::set_tier_for_test("OPSGATE2", "staff");
        let staff_tier_is_staff = is_staff_role("OPSGATE2");
        let staff_tier_is_admin = is_admin_role("OPSGATE2");
        crate::roles::clear_tier_for_test("OPSGATE2");

        assert!(admin_tier_is_admin, "cached admin-tier role must pass admin gate");
        assert!(admin_tier_is_staff, "cached admin-tier role must pass staff gate");
        assert!(staff_tier_is_staff, "cached staff-tier role must pass staff gate");
        assert!(!staff_tier_is_admin, "cached staff-tier role must fail admin gate");
        assert!(!is_admin_role("OPSGATE2"), "cache entry must be cleaned up");
        assert!(!is_staff_role("OPSGATE2"), "cache entry must be cleaned up");
    }
}

#[cfg(test)]
mod wave1a_tests {
    use super::*;
    use crate::db::AppState;

    /// Lazy pool: parses the URL, opens NO connection — DB-free tests.
    fn test_state() -> AppState {
        let pool = sqlx::postgres::PgPoolOptions::new()
            .max_connections(1)
            .connect_lazy("postgres://localhost/itms_unit_test")
            .expect("lazy pool");
        AppState {
            pool,
            login_attempts: Default::default(),
            opencode_api_key: None,
        }
    }

    fn headers_with_xff(xff: &str) -> HeaderMap {
        let mut h = HeaderMap::new();
        h.insert("x-forwarded-for", xff.parse().unwrap());
        h
    }

    #[test]
    fn client_ip_prefers_peer_over_spoofable_xff() {
        // Deterministic: empty trust set must ignore XFF even via the
        // env-reading entry point (clear any leaked TRUSTED_PROXIES first —
        // no other test touches process env, so this cannot race).
        std::env::remove_var("TRUSTED_PROXIES");
        let h = headers_with_xff("9.9.9.9");
        let peer: SocketAddr = "198.51.100.7:4321".parse().unwrap();
        assert_eq!(client_ip(Some(peer), &h), "198.51.100.7");
        assert_eq!(client_ip_with_trust(Some(peer), &h, ""), "198.51.100.7");
    }

    #[test]
    fn client_ip_falls_back_to_xff_without_peer() {
        let h = headers_with_xff("203.0.113.9, 10.0.0.1");
        assert_eq!(client_ip(None, &h), "203.0.113.9");
        assert_eq!(client_ip(None, &HeaderMap::new()), "unknown");
    }

    #[tokio::test]
    async fn ip_bucket_trips_on_11th_failure() {
        let s = test_state();
        for _ in 0..10 {
            assert!(rate_limited_public(&s, "203.0.113.9").is_ok());
        }
        let err = rate_limited_public(&s, "203.0.113.9").unwrap_err();
        assert_eq!(err.status, StatusCode::TOO_MANY_REQUESTS);
        clear_rate_public(&s, "203.0.113.9");
        assert!(rate_limited_public(&s, "203.0.113.9").is_ok());
    }

    #[tokio::test]
    async fn account_bucket_trips_on_6th_failure_and_backs_off() {
        let s = test_state();
        for _ in 0..5 {
            assert!(rate_limited_account(&s, "victim@example.com").is_ok());
        }
        let err = rate_limited_account(&s, "victim@example.com").unwrap_err();
        assert_eq!(err.status, StatusCode::TOO_MANY_REQUESTS);
        // hammering while locked extends the bucket instead of sliding off
        let len_before = s.login_attempts.lock().unwrap().len();
        let _ = rate_limited_account(&s, "victim@example.com");
        let bucket = s.login_attempts.lock().unwrap();
        assert!(bucket["acct:victim@example.com"].len() > 5);
        assert_eq!(len_before, 1);
        // other accounts unaffected
        drop(bucket);
        assert!(rate_limited_account(&s, "other@example.com").is_ok());
        // success-path clear resets
        clear_rate_public(&s, "acct:victim@example.com");
        assert!(rate_limited_account(&s, "victim@example.com").is_ok());
    }

    #[test]
    fn demo_gate_is_default_deny_exact_true_only() {
        assert!(!demo_enabled_value(None));
        assert!(!demo_enabled_value(Some("")));
        assert!(!demo_enabled_value(Some("false")));
        assert!(!demo_enabled_value(Some("0")));
        assert!(!demo_enabled_value(Some("True")));
        assert!(!demo_enabled_value(Some("TRUE")));
        assert!(!demo_enabled_value(Some("1")));
        assert!(demo_enabled_value(Some("true")));
    }

    #[test]
    fn trusted_peer_xff_yields_xff_ip() {
        let peer: SocketAddr = "10.0.0.1:4321".parse().unwrap();
        // exact-IP trust entry
        let h = headers_with_xff("203.0.113.9");
        assert_eq!(
            client_ip_with_trust(Some(peer), &h, "10.0.0.1"),
            "203.0.113.9"
        );
        // rightmost-untrusted of a chain wins
        let h = headers_with_xff("203.0.113.9, 10.0.0.1");
        assert_eq!(
            client_ip_with_trust(Some(peer), &h, "10.0.0.2, 10.0.0.1"),
            "203.0.113.9"
        );
        // CIDR trust entry
        assert_eq!(
            client_ip_with_trust(Some(peer), &h, "10.0.0.0/8"),
            "203.0.113.9"
        );
    }

    #[test]
    fn untrusted_peer_spoofed_xff_yields_peer() {
        let h = headers_with_xff("9.9.9.9");
        let peer: SocketAddr = "198.51.100.7:4321".parse().unwrap();
        assert_eq!(
            client_ip_with_trust(Some(peer), &h, "10.0.0.1"),
            "198.51.100.7"
        );
        assert_eq!(
            client_ip_with_trust(Some(peer), &h, "10.0.0.0/8"),
            "198.51.100.7"
        );
    }

    #[test]
    fn invalid_xff_yields_peer_even_when_trusted() {
        let peer: SocketAddr = "10.0.0.1:4321".parse().unwrap();
        for bad in ["not-an-ip", "999.999.999.999", "", "   ", "203.0.113.9x"] {
            let h = headers_with_xff(bad);
            assert_eq!(
                client_ip_with_trust(Some(peer), &h, "10.0.0.1"),
                "10.0.0.1",
                "bad XFF {bad:?} must fall back to peer"
            );
        }
        // missing header entirely
        assert_eq!(
            client_ip_with_trust(Some(peer), &HeaderMap::new(), "10.0.0.1"),
            "10.0.0.1"
        );
    }

    #[test]
    fn empty_trust_set_yields_peer() {
        let h = headers_with_xff("203.0.113.9");
        let peer: SocketAddr = "172.18.0.2:4321".parse().unwrap(); // e.g. Traefik
        for trust in ["", "   ", " , , "] {
            assert_eq!(
                client_ip_with_trust(Some(peer), &h, trust),
                "172.18.0.2",
                "empty trust {trust:?} must ignore XFF"
            );
        }
        // malformed trust entries fail closed → peer
        assert_eq!(
            client_ip_with_trust(Some(peer), &h, "bogus, 10.0.0.0/99, 1.2.3.4/abc"),
            "172.18.0.2"
        );
    }

    #[test]
    fn cidr_boundary_matches_inside_only() {
        // 172.20.0.5 ∈ 172.20.0.0/16, 172.21.0.5 ∉
        let net: Ipv4Addr = "172.20.0.0".parse().unwrap();
        assert!(cidr_contains(net, 16, "172.20.0.5".parse().unwrap()));
        assert!(cidr_contains(net, 16, "172.20.255.255".parse().unwrap()));
        assert!(!cidr_contains(net, 16, "172.21.0.5".parse().unwrap()));
        assert!(!cidr_contains(net, 16, "172.19.255.255".parse().unwrap()));
        // /32 = exact host, /0 = everything
        assert!(cidr_contains(
            "10.1.2.3".parse().unwrap(),
            32,
            "10.1.2.3".parse().unwrap()
        ));
        assert!(!cidr_contains(
            "10.1.2.3".parse().unwrap(),
            32,
            "10.1.2.4".parse().unwrap()
        ));
        assert!(cidr_contains(
            "0.0.0.0".parse().unwrap(),
            0,
            "192.0.2.1".parse().unwrap()
        ));
        // end-to-end through client_ip: inside CIDR → XFF, outside → peer
        let h = headers_with_xff("203.0.113.9");
        let inside: SocketAddr = "172.20.0.5:80".parse().unwrap();
        let outside: SocketAddr = "172.21.0.5:80".parse().unwrap();
        assert_eq!(
            client_ip_with_trust(Some(inside), &h, "172.20.0.0/16"),
            "203.0.113.9"
        );
        assert_eq!(
            client_ip_with_trust(Some(outside), &h, "172.20.0.0/16"),
            "172.21.0.5"
        );
    }

    #[test]
    fn two_proxy_chain_with_spoof_yields_real() {
        // client -> traefik (172.18.0.2) -> nginx peer (10.0.0.1) -> backend.
        // Attacker prepends spoof; proxies append real client + traefik.
        // XFF [spoof, real, traefik] + peer nginx; trust covers traefik+nginx.
        // Leftmost would yield the spoof; rightmost-untrusted must yield real.
        let peer: SocketAddr = "10.0.0.1:4321".parse().unwrap();
        let trust = "10.0.0.1, 172.18.0.2";
        let h = headers_with_xff("198.51.100.99, 203.0.113.9, 172.18.0.2");
        assert_eq!(
            client_ip_with_trust(Some(peer), &h, trust),
            "203.0.113.9"
        );
        // CIDR trust entries behave the same
        assert_eq!(
            client_ip_with_trust(Some(peer), &h, "10.0.0.0/8, 172.18.0.0/16"),
            "203.0.113.9"
        );
        // invalid/empty entries are dropped, walk is unaffected
        let h = headers_with_xff("garbage, 198.51.100.99, 203.0.113.9, 172.18.0.2, , ");
        assert_eq!(
            client_ip_with_trust(Some(peer), &h, trust),
            "203.0.113.9"
        );
    }

    #[test]
    fn two_proxy_chain_without_spoof_yields_real() {
        let peer: SocketAddr = "10.0.0.1:4321".parse().unwrap();
        let trust = "10.0.0.1, 172.18.0.2";
        let h = headers_with_xff("203.0.113.9, 172.18.0.2");
        assert_eq!(
            client_ip_with_trust(Some(peer), &h, trust),
            "203.0.113.9"
        );
    }

    #[test]
    fn all_trusted_chain_yields_peer() {
        // Every address in chain + peer is trusted → fall back to peer.
        let peer: SocketAddr = "10.0.0.1:4321".parse().unwrap();
        let h = headers_with_xff("10.0.0.2, 172.18.0.2");
        assert_eq!(
            client_ip_with_trust(Some(peer), &h, "10.0.0.0/8, 172.18.0.0/16"),
            "10.0.0.1"
        );
        // exact-IP trust entries, same outcome
        assert_eq!(
            client_ip_with_trust(Some(peer), &h, "10.0.0.1, 10.0.0.2, 172.18.0.2"),
            "10.0.0.1"
        );
    }

    #[test]
    fn untrusted_peer_ignores_xff_chain_entirely() {
        // Direct-hit attacker: peer not in trust set → peer wins even though
        // XFF carries a plausible real client + trusted proxy entries.
        let peer: SocketAddr = "198.51.100.7:4321".parse().unwrap();
        let h = headers_with_xff("203.0.113.9, 172.18.0.2");
        assert_eq!(
            client_ip_with_trust(Some(peer), &h, "10.0.0.1, 172.18.0.2"),
            "198.51.100.7"
        );
        // spoofed variant: still peer, never the spoof or the real client
        let h = headers_with_xff("198.51.100.99, 203.0.113.9, 172.18.0.2");
        assert_eq!(
            client_ip_with_trust(Some(peer), &h, "10.0.0.1, 172.18.0.2"),
            "198.51.100.7"
        );
    }

    #[test]
    fn empty_trust_set_ignores_two_proxy_chain() {
        let peer: SocketAddr = "10.0.0.1:4321".parse().unwrap();
        let h = headers_with_xff("198.51.100.99, 203.0.113.9, 172.18.0.2");
        for trust in ["", "   ", " , , "] {
            assert_eq!(
                client_ip_with_trust(Some(peer), &h, trust),
                "10.0.0.1",
                "empty trust {trust:?} must ignore full chain"
            );
        }
    }

    #[test]
    fn single_proxy_chain_still_correct() {
        // Regression: one proxy in front, XFF [real] + trusted peer → real.
        let peer: SocketAddr = "10.0.0.1:4321".parse().unwrap();
        let h = headers_with_xff("203.0.113.9");
        assert_eq!(
            client_ip_with_trust(Some(peer), &h, "10.0.0.1"),
            "203.0.113.9"
        );
        assert_eq!(
            client_ip_with_trust(Some(peer), &h, "10.0.0.0/8"),
            "203.0.113.9"
        );
    }
}

#[cfg(test)]
mod wave2a_tests {
    use super::*;

    fn headers_with_cookie(cookie: &str) -> HeaderMap {
        let mut h = HeaderMap::new();
        h.insert(header::COOKIE, cookie.parse().unwrap());
        h
    }

    fn headers_with_bearer(token: &str) -> HeaderMap {
        let mut h = HeaderMap::new();
        h.insert(
            header::AUTHORIZATION,
            format!("Bearer {token}").parse().unwrap(),
        );
        h
    }

    #[test]
    fn session_cookie_is_httponly_lax_secure_with_path_and_ttl() {
        let v = session_set_cookie("abc123");
        assert!(v.starts_with("itms_session=abc123;"), "carries token: {v}");
        for flag in ["Path=/", "HttpOnly", "SameSite=Lax", "Secure", "Max-Age=604800"] {
            assert!(v.contains(flag), "missing {flag}: {v}");
        }
    }

    #[test]
    fn session_clear_cookie_empties_with_zero_max_age() {
        let v = session_clear_cookie();
        assert!(v.starts_with("itms_session=;"), "empties value: {v}");
        assert!(v.contains("Max-Age=0"), "zero max-age: {v}");
        for flag in ["Path=/", "HttpOnly", "SameSite=Lax", "Secure"] {
            assert!(v.contains(flag), "missing {flag}: {v}");
        }
    }

    #[test]
    fn cookie_value_parses_single_and_multi_cookie_headers() {
        assert_eq!(
            cookie_value(&headers_with_cookie("itms_session=tok1"), SESSION_COOKIE),
            Some("tok1".to_string())
        );
        // surrounded by other cookies + whitespace
        assert_eq!(
            cookie_value(
                &headers_with_cookie("a=1; itms_session=tok2; b=3"),
                SESSION_COOKIE
            ),
            Some("tok2".to_string())
        );
        // missing / empty → None (empty must not become a session lookup)
        assert_eq!(cookie_value(&headers_with_cookie("a=1; b=2"), SESSION_COOKIE), None);
        assert_eq!(cookie_value(&headers_with_cookie("itms_session="), SESSION_COOKIE), None);
        assert_eq!(cookie_value(&HeaderMap::new(), SESSION_COOKIE), None);
        // prefix-sibling must not match (itms_session2 ≠ itms_session)
        assert_eq!(
            cookie_value(&headers_with_cookie("itms_session2=x"), SESSION_COOKIE),
            None
        );
    }

    #[test]
    fn session_token_prefers_bearer_then_cookie_then_401() {
        // bearer wins when both present
        let mut h = headers_with_bearer("bearer-tok");
        h.insert(header::COOKIE, "itms_session=cookie-tok".parse().unwrap());
        assert_eq!(session_token(&h).ok().unwrap(), "bearer-tok");
        // cookie fallback
        assert_eq!(
            session_token(&headers_with_cookie("itms_session=cookie-tok")).ok().unwrap(),
            "cookie-tok"
        );
        // neither → 401
        let err = session_token(&HeaderMap::new()).unwrap_err();
        assert_eq!(err.status, StatusCode::UNAUTHORIZED);
        // malformed Authorization still falls back to a valid cookie
        let mut h = HeaderMap::new();
        h.insert(header::AUTHORIZATION, "Basic xyz".parse().unwrap());
        h.insert(header::COOKIE, "itms_session=cookie-tok".parse().unwrap());
        assert_eq!(session_token(&h).ok().unwrap(), "cookie-tok");
    }
}

#[cfg(test)]
mod csrf_tests {
    use super::*;

    fn headers(pairs: &[(&'static str, &'static str)]) -> HeaderMap {
        let mut h = HeaderMap::new();
        for (k, v) in pairs {
            h.insert(*k, v.parse().unwrap());
        }
        h
    }

    fn cookie_headers(extra: &[(&'static str, &'static str)]) -> HeaderMap {
        let mut pairs = vec![("host", "itms.example.com"), ("cookie", "itms_session=tok")];
        pairs.extend_from_slice(extra);
        headers(&pairs)
    }

    #[test]
    fn auth_source_classifies_bearer_first_then_cookie() {
        assert_eq!(
            auth_source(&headers(&[("authorization", "Bearer x"), ("cookie", "itms_session=y")])),
            Some(AuthSource::Bearer)
        );
        assert_eq!(
            auth_source(&headers(&[("cookie", "itms_session=y")])),
            Some(AuthSource::Cookie)
        );
        // malformed Bearer falls back to cookie (mirrors session_token)
        assert_eq!(
            auth_source(&headers(&[("authorization", "Basic xyz"), ("cookie", "itms_session=y")])),
            Some(AuthSource::Cookie)
        );
        assert_eq!(auth_source(&HeaderMap::new()), None);
    }

    #[test]
    fn cookie_mutation_with_matching_origin_passes() {
        let h = cookie_headers(&[("origin", "https://itms.example.com")]);
        assert!(csrf_check(&Method::POST, Some(AuthSource::Cookie), &h, None).is_ok());
        // case-insensitive host + explicit default port normalise away
        let h = cookie_headers(&[("origin", "https://ITMS.example.com:443")]);
        assert!(csrf_check(&Method::PUT, Some(AuthSource::Cookie), &h, None).is_ok());
        // dev-style authority with port
        let h = headers(&[
            ("host", "localhost:5173"),
            ("cookie", "itms_session=tok"),
            ("origin", "http://localhost:5173"),
        ]);
        assert!(csrf_check(&Method::PATCH, Some(AuthSource::Cookie), &h, None).is_ok());
        // Referer fallback when Origin absent
        let h = cookie_headers(&[("referer", "https://itms.example.com/tickets?page=2")]);
        assert!(csrf_check(&Method::DELETE, Some(AuthSource::Cookie), &h, None).is_ok());
    }

    #[test]
    fn cookie_mutation_with_foreign_or_missing_origin_is_403() {
        for extra in [
            vec![("origin", "https://evil.example.com")],
            vec![("origin", "null")],
            vec![("origin", "https://itms.example.com.evil.com")],
            vec![("origin", "https://itms.example.com:8443")],
            vec![("referer", "https://evil.example.com/attack")],
            vec![], // strict rule: no Origin and no Referer on cookie mutation
        ] {
            let h = cookie_headers(&extra);
            let err = csrf_check(&Method::POST, Some(AuthSource::Cookie), &h, None).unwrap_err();
            assert_eq!(err.status, StatusCode::FORBIDDEN, "extra: {extra:?}");
            assert_eq!(err.message, "cross-origin request blocked");
        }
    }

    #[test]
    fn bearer_and_safe_methods_are_never_blocked() {
        for (method, source, extra) in [
            (Method::POST, Some(AuthSource::Bearer), vec![("origin", "https://evil.example.com")]),
            (Method::POST, Some(AuthSource::Bearer), vec![]),
            (Method::DELETE, Some(AuthSource::Bearer), vec![]),
            (Method::GET, Some(AuthSource::Cookie), vec![("origin", "https://evil.example.com")]),
            (Method::HEAD, Some(AuthSource::Cookie), vec![]),
            (Method::OPTIONS, Some(AuthSource::Cookie), vec![("origin", "https://evil.example.com")]),
            (Method::POST, None, vec![]),
        ] {
            let h = cookie_headers(&extra);
            assert!(
                csrf_check(&method, source, &h, None).is_ok(),
                "{method:?} {source:?} {extra:?} must pass"
            );
        }
    }
}

/// DB-backed CSRF proof through the real router stack (require_auth +
/// csrf_origin_check): cookie mutations are Origin-gated, Bearer is not.
/// Skips when TEST_DATABASE_URL is unset (CI has no DB), like password.rs.
#[cfg(test)]
mod csrf_db_tests {
    use super::*;
    use sqlx::postgres::PgPoolOptions;

    async fn test_pool() -> Option<sqlx::PgPool> {
        let url = std::env::var("TEST_DATABASE_URL").ok()?;
        match PgPoolOptions::new().max_connections(3).connect(&url).await {
            Ok(pool) => {
                sqlx::migrate!("./migrations")
                    .run(&pool)
                    .await
                    .expect("test DB migrations must apply");
                Some(pool)
            }
            Err(e) => {
                eprintln!("csrf_db_tests: skipping — no test DB ({e})");
                None
            }
        }
    }

    #[tokio::test]
    async fn cookie_mutations_require_same_authority_origin_bearer_does_not() {
        let Some(pool) = test_pool().await else { return };
        let uniq = Uuid::new_v4().simple().to_string();
        let uid: Uuid = sqlx::query_scalar(
            "INSERT INTO users (name, email, role, department, password_hash, active, theme) \
             VALUES ($1, $2, 'EMPLOYEE', 'IT', $3, TRUE, 'light') RETURNING id",
        )
        .bind(format!("csrf tester {uniq}"))
        .bind(format!("csrf-{uniq}@itms.local"))
        .bind(format!("test-hash-{uniq}"))
        .fetch_one(&pool)
        .await
        .unwrap();
        let token = format!("csrf-{uniq}-{}", Uuid::new_v4().simple());
        sqlx::query(
            "INSERT INTO sessions (user_id, token_hash, expires_at) \
             VALUES ($1, $2, NOW() + INTERVAL '1 hour')",
        )
        .bind(uid)
        .bind(hash_token(&token))
        .execute(&pool)
        .await
        .unwrap();

        let state = AppState {
            pool: pool.clone(),
            login_attempts: Default::default(),
            opencode_api_key: None,
        };
        let app = crate::routes::api_router(state.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            axum::serve(listener, app.with_state(state).into_make_service())
                .await
                .unwrap();
        });

        async fn theme_of(pool: &sqlx::PgPool, uid: Uuid) -> String {
            sqlx::query_scalar::<_, String>("SELECT theme FROM users WHERE id = $1")
                .bind(uid)
                .fetch_one(pool)
                .await
                .unwrap()
        }
        let client = reqwest::Client::new();
        let put_theme = |theme: &str| {
            client
                .put(format!("{base}/auth/theme"))
                .header("cookie", format!("itms_session={token}"))
                .json(&serde_json::json!({ "theme": theme }))
        };

        // (b) foreign Origin + cookie → 403, no DB change
        let res = put_theme("dark")
            .header("origin", "https://evil.example.com")
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::FORBIDDEN);
        assert!(res.text().await.unwrap().contains("cross-origin request blocked"));
        assert_eq!(theme_of(&pool, uid).await, "light", "blocked request must not mutate");

        // missing Origin + cookie → 403 (strict rule), no DB change
        let res = put_theme("dark").send().await.unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::FORBIDDEN);
        assert_eq!(theme_of(&pool, uid).await, "light");

        // (a) matching Origin + cookie → allowed, mutation lands
        let res = put_theme("dark")
            .header("origin", &base)
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::OK);
        assert_eq!(theme_of(&pool, uid).await, "dark");

        // (c) Bearer + foreign/missing Origin → allowed
        let res = client
            .put(format!("{base}/auth/theme"))
            .bearer_auth(&token)
            .header("origin", "https://evil.example.com")
            .json(&serde_json::json!({ "theme": "paper" }))
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::OK);
        assert_eq!(theme_of(&pool, uid).await, "paper");

        // (d) GET + cookie + foreign Origin → unaffected
        let res = client
            .get(format!("{base}/auth/me"))
            .header("cookie", format!("itms_session={token}"))
            .header("origin", "https://evil.example.com")
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::OK);

        server.abort();
        sqlx::query("DELETE FROM sessions WHERE user_id = $1")
            .bind(uid)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("DELETE FROM users WHERE id = $1")
            .bind(uid)
            .execute(&pool)
            .await
            .unwrap();
    }
}

// ── R3-SEC-02 (#230): inactive login is argon-checked + rate-limited ──────
#[cfg(test)]
mod r3_sec02_inactive_login_tests {
    use super::*;

    async fn test_pool() -> Option<sqlx::PgPool> {
        let url = std::env::var("TEST_DATABASE_URL")
            .unwrap_or_else(|_| "postgres://itms:***@localhost:5432/itms_test".to_string());
        match sqlx::postgres::PgPoolOptions::new()
            .max_connections(5)
            .connect(&url)
            .await
        {
            Ok(pool) => {
                sqlx::migrate!("./migrations")
                    .run(&pool)
                    .await
                    .expect("test DB migrations must apply");
                Some(pool)
            }
            Err(e) => {
                eprintln!("r3_sec02: skipping — no test DB ({e})");
                None
            }
        }
    }

    #[tokio::test]
    async fn inactive_login_verifies_then_rate_limits() {
        let Some(pool) = test_pool().await else {
            return;
        };
        let marker = Uuid::new_v4().simple().to_string();
        let email = format!("sec02-{marker}@example.com");
        let password = format!("sec02-correct-pw-{marker}");
        let hash = crate::auth::hash_password(&password).expect("hash test password");
        let uid: Uuid = sqlx::query_scalar(
            "INSERT INTO users (name, email, role, department, password_hash, active, theme) \
             VALUES ('Sec02 Tester', $1, 'EMPLOYEE', 'IT', $2, FALSE, 'light') RETURNING id",
        )
        .bind(&email)
        .bind(&hash)
        .fetch_one(&pool)
        .await
        .unwrap();
        let state = AppState {
            pool: pool.clone(),
            login_attempts: Default::default(),
            opencode_api_key: None,
        };
        let peer: SocketAddr = "127.0.0.1:41002".parse().unwrap();
        let attempt = |state: AppState, email: String, pw: String, peer: SocketAddr| async move {
            login(
                State(state),
                ConnectInfo(peer),
                HeaderMap::new(),
                Json(LoginRequest {
                    email,
                    password: pw,
                }),
            )
            .await
        };

        // Correct password on an inactive account: argon runs (valid=true),
        // then 403 — and the attempt counts into the rate buckets.
        let err = attempt(state.clone(), email.clone(), password.clone(), peer)
            .await
            .unwrap_err();
        assert_eq!(err.status, StatusCode::FORBIDDEN);
        assert_eq!(err.message, "account disabled — contact your administrator");

        // Wrong password on the same inactive account is indistinguishable
        // from any other wrong password.
        let err = attempt(
            state.clone(),
            email.clone(),
            format!("wrong-pw-{marker}"),
            peer,
        )
        .await
        .unwrap_err();
        assert_eq!(err.status, StatusCode::UNAUTHORIZED);
        assert_eq!(err.message, "invalid email or password");

        // Inactive attempts are NOT exempt from the per-account throttle:
        // attempts 3–5 still 403, the 6th is 429.
        let mut statuses = Vec::new();
        for _ in 0..4 {
            match attempt(state.clone(), email.clone(), password.clone(), peer).await {
                Ok(_) => statuses.push(StatusCode::OK),
                Err(e) => statuses.push(e.status),
            }
        }
        assert_eq!(
            statuses,
            vec![
                StatusCode::FORBIDDEN,
                StatusCode::FORBIDDEN,
                StatusCode::FORBIDDEN,
                StatusCode::TOO_MANY_REQUESTS
            ],
            "inactive login must become rate-limited like any failed login"
        );

        sqlx::query("DELETE FROM users WHERE id = $1")
            .bind(uid)
            .execute(&pool)
            .await
            .unwrap();
    }
}
