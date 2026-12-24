// #53: Google SSO — admin-configurable OAuth 2.0 with account linking.
//
// The admin configures client_id / client_secret / allowed_domains from the
// Settings UI (PUT /admin/oauth). The flow is disabled until `enabled=true`.
//
//   /auth/oauth/status   (public)  → { enabled, client_id_set, demo_enabled }
//   /auth/oauth/start    (public)  → set state cookie + 302 to Google consent
//   /auth/oauth/callback (public)  → exchange → link → mint code → 302 SPA (?code=)
//   /auth/oauth/exchange (public)  → redeem code once → { token, user }
//   /admin/oauth         (admin)   → GET masked config / PUT update
//
// Security defaults: JIT auto-provisioning — a first-time sign-in whose
// verified email matches an explicit allowed_domains entry creates a
// low-privilege EMPLOYEE account (random unknown password, audit-logged);
// with an empty allowlist SSO only links to existing accounts. Domain
// allowlist (empty = any existing user, no provisioning),
// one-time 10-min state nonces (DB + HttpOnly cookie double-submit), single-use
// 5-min exchange codes (sha256 hash at rest), email_verified required. The
// session token NEVER appears in a URL — callback redirects carry only the
// one-time code, redeemed over POST from JS (which strips it from history).
//
// Test-only env overrides (never set in prod): GOOGLE_OAUTH_TOKEN_URL and
// GOOGLE_OAUTH_USERINFO_URL let local verification run a mock IdP.

use axum::extract::{ConnectInfo, Extension, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::PgPool;
use std::net::SocketAddr;
use uuid::Uuid;

use crate::auth::{generate_token, hash_token};
use super::auth::{cookie_value, demo_enabled_value, set_cookie_headers, SESSION_TTL};
use super::AppError;

const GOOGLE_AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_URL: &str = "https://www.googleapis.com/oauth2/v3/userinfo";
const STATE_TTL_MINUTES: i64 = 10;
/// Wave-2a: single-use SSO exchange codes live only 5 minutes.
const OAUTH_CODE_TTL_MINUTES: i64 = 5;
/// Wave-2a: HttpOnly cookie binding the OAuth state nonce to the browser that
/// started the flow (CSRF on the callback redirects nowhere without it).
pub const OAUTH_STATE_COOKIE: &str = "itms_oauth_state";
const OAUTH_STATE_COOKIE_MAX_AGE_SECS: i64 = STATE_TTL_MINUTES * 60;

fn oauth_state_set_cookie(nonce: &str) -> String {
    format!(
        "{OAUTH_STATE_COOKIE}={nonce}; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age={OAUTH_STATE_COOKIE_MAX_AGE_SECS}"
    )
}

fn oauth_state_clear_cookie() -> String {
    format!("{OAUTH_STATE_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=0")
}

/// JIT-provisioned SSO users always land as low-privilege EMPLOYEE — never
/// ADMIN/AGENT; an administrator promotes later in Masters → Users.
const SSO_DEFAULT_ROLE: &str = "EMPLOYEE";
/// `users.department` is NOT NULL (migrations/0001_init.sql) and `IT` is a
/// seeded lookup value (migrations/0003_masters.sql).
const SSO_DEFAULT_DEPARTMENT: &str = "IT";

fn cap_255(s: &str) -> String {
    s.chars().take(255).collect()
}

/// Pure row-building decision for a JIT-provisioned user: returns
/// `(name, email, role, department)`. Name = userinfo name (trimmed, capped
/// at the 255-char column) else the email local-part; email normalized
/// lowercase; role/department are fixed constants — nothing in the userinfo
/// payload can influence them.
fn provision_sso_user(
    userinfo_name: Option<&str>,
    email: &str,
) -> (String, String, &'static str, &'static str) {
    let email = email.trim().to_lowercase();
    let name = userinfo_name
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .map(cap_255)
        .unwrap_or_else(|| {
            let local = email.split('@').next().unwrap_or("");
            if local.is_empty() { cap_255(&email) } else { cap_255(local) }
        });
    (name, email, SSO_DEFAULT_ROLE, SSO_DEFAULT_DEPARTMENT)
}

/// Insert a JIT user for a verified, allowlisted Google email that has no
/// local row. Returns `(id, active, created)`. Race-safe: `ON CONFLICT
/// (email) DO NOTHING` + re-SELECT falls back to the existing row
/// (`created=false`, no audit — the racing insert already audited).
/// The local password is the argon2 hash of 32 random bytes nobody knows,
/// so password login is impossible for JIT users; SSO is their only door.
async fn auto_provision_sso_user(
    pool: &PgPool,
    userinfo_name: Option<&str>,
    email: &str,
) -> Result<(Uuid, bool, bool), String> {
    let (name, email, role, department) = provision_sso_user(userinfo_name, email);
    let password_hash = crate::auth::hash_password(&generate_token())
        .map_err(|_| "password hashing failed".to_string())?;
    let inserted = sqlx::query_as::<_, (Uuid, bool)>(
        "INSERT INTO users (email, name, role, department, password_hash, active)
         VALUES ($1, $2, $3, $4, $5, true)
         ON CONFLICT (email) DO NOTHING
         RETURNING id, active",
    )
    .bind(&email)
    .bind(&name)
    .bind(role)
    .bind(department)
    .bind(&password_hash)
    .fetch_optional(pool)
    .await
    .map_err(|_| "insert failed".to_string())?;
    match inserted {
        Some((id, active)) => {
            crate::audit::write(
                pool,
                None,
                "USER_CREATE",
                "user",
                id,
                json!({"old": {}, "new": {"email": email, "name": name, "role": role, "department": department, "source": "google_sso"}}),
            )
            .await
            .map_err(|_| "audit write failed".to_string())?;
            Ok((id, active, true))
        }
        None => {
            // Lost a concurrent-insert race: apply the normal existing-user
            // rules to whoever won.
            let existing = sqlx::query_as::<_, (Uuid, bool)>(
                "SELECT id, active FROM users WHERE email = $1",
            )
            .bind(&email)
            .fetch_optional(pool)
            .await
            .map_err(|_| "re-check failed".to_string())?;
            match existing {
                Some((id, active)) => Ok((id, active, false)),
                None => Err("insert vanished".to_string()),
            }
        }
    }
}

/// Browser-facing SSO failures must land back on the login page with the
/// generic flash message — never as raw JSON in the window.
fn sso_failed_redirect(base: &str) -> axum::response::Redirect {
    axum::response::Redirect::temporary(&format!("{base}/login?error=sso_failed"))
}

/// R3-SEC-08 (#291): the provider `error` query param is attacker-controlled
/// on this public endpoint — never reflect it raw into the Location header
/// (it could carry `&`/`#`/CRLF and smuggle extra params or split headers).
/// Only a short `[a-z0-9_]` token (Google's real errors look like
/// `access_denied`) survives; anything else collapses to `failed`. The SPA
/// only checks the `sso_` prefix, so behaviour is unchanged for legit errors.
fn sanitized_oauth_error(err: &str) -> String {
    let err = err.trim();
    if !err.is_empty()
        && err.len() <= 32
        && err
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
    {
        err.to_string()
    } else {
        "failed".to_string()
    }
}

#[derive(Debug, Serialize, sqlx::FromRow)]
struct OAuthConfigRow {
    enabled: bool,
    client_id: String,
    client_secret: String,
    allowed_domains: Vec<String>,
}

async fn load_config(pool: &PgPool) -> Result<OAuthConfigRow, AppError> {
    sqlx::query_as::<_, OAuthConfigRow>(
        "SELECT enabled, client_id, client_secret, allowed_domains FROM oauth_config WHERE id = true",
    )
    .fetch_one(pool)
    .await
    .map_err(AppError::from)
}

// ---------------------------------------------------------------------------
// Public flow
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize)]
pub struct OAuthStatus {
    pub enabled: bool,
    pub provider: &'static str,
    pub client_id_set: bool,
    /// B1: true only when the demo endpoint would serve (same
    /// `demo_enabled_value` predicate as `demo_login`).
    pub demo_enabled: bool,
}

/// GET /auth/oauth/status — the login page calls this to show the button.
pub async fn status(State(state): State<super::AppState>) -> Result<Json<OAuthStatus>, AppError> {
    let cfg = load_config(&state.pool).await?;
    Ok(Json(OAuthStatus {
        enabled: cfg.enabled,
        provider: "google",
        client_id_set: !cfg.client_id.trim().is_empty(),
        demo_enabled: demo_enabled_value(
            std::env::var("DEMO_LOGIN_ENABLED").ok().as_deref(),
        ),
    }))
}

fn base_url(headers: &axum::http::HeaderMap) -> String {
    // Traefik (prod) always sends x-forwarded-proto; absent → assume plain
    // http (local dev / direct backend access).
    let scheme = headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("http");
    let host = headers
        .get("host")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("localhost");
    format!("{scheme}://{host}")
}

/// GET /auth/oauth/start — build the Google consent URL and 302 to it.
/// Wave-2a: also sets an HttpOnly cookie carrying the state nonce; the
/// callback requires cookie == query state (double-submit binding).
pub async fn start(
    State(state): State<super::AppState>,
    headers: axum::http::HeaderMap,
) -> Result<(HeaderMap, axum::response::Redirect), AppError> {
    let cfg = load_config(&state.pool).await?;
    if !cfg.enabled || cfg.client_id.trim().is_empty() {
        return Err(AppError::new(
            StatusCode::CONFLICT,
            "Google SSO is not enabled — ask an administrator to configure it in Settings",
        ));
    }

    let state_nonce = generate_state();
    sqlx::query("INSERT INTO oauth_states (state) VALUES ($1)")
        .bind(&state_nonce)
        .execute(&state.pool)
        .await?;
    // housekeeping: drop expired nonces
    sqlx::query("DELETE FROM oauth_states WHERE created_at < NOW() - make_interval(mins => $1::int)")
        .bind(STATE_TTL_MINUTES)
        .execute(&state.pool)
        .await?;

    let redirect_uri = format!("{}/api/v1/auth/oauth/callback", base_url(&headers));
    let auth_url = std::env::var("GOOGLE_OAUTH_AUTH_URL").unwrap_or_else(|_| GOOGLE_AUTH_URL.to_string());
    let url = format!(
        "{auth_url}?client_id={}&redirect_uri={}&response_type=code&scope=openid%20email%20profile&state={}&prompt=select_account",
        urlencode(&cfg.client_id),
        urlencode(&redirect_uri),
        urlencode(&state_nonce),
    );
    Ok((
        set_cookie_headers(oauth_state_set_cookie(&state_nonce))?,
        axum::response::Redirect::temporary(&url),
    ))
}

fn generate_state() -> String {
    use rand::Rng;
    let mut b = [0u8; 24];
    rand::rng().fill_bytes(&mut b);
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn urlencode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

#[derive(Debug, Deserialize)]
pub struct CallbackParams {
    pub code: Option<String>,
    pub state: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Deserialize)]
struct TokenResponse {
    access_token: String,
}

#[derive(Debug, Deserialize)]
struct UserInfo {
    email: Option<String>,
    email_verified: Option<bool>,
    name: Option<String>,
}

/// GET /auth/oauth/callback — verify state binding, exchange code, link to an
/// existing account, mint a single-use exchange code, then 302 to the SPA
/// with ONLY `?code=` (no token/user in the URL — wave-2a).
pub async fn callback(
    State(state): State<super::AppState>,
    headers: axum::http::HeaderMap,
    Query(params): Query<CallbackParams>,
) -> Result<(HeaderMap, axum::response::Redirect), AppError> {
    let base = base_url(&headers);
    if let Some(err) = &params.error {
        // R3-SEC-08 (#291): sanitize before reflecting into Location.
        let reason = sanitized_oauth_error(err);
        return Ok((
            set_cookie_headers(oauth_state_clear_cookie())?,
            axum::response::Redirect::temporary(&format!("{base}/login?error=sso_{reason}")),
        ));
    }
    let (code, state_nonce) = match (params.code, params.state) {
        (Some(c), Some(s)) => (c, s),
        _ => {
            tracing::warn!("oauth callback rejected: missing code or state");
            return Ok((
                set_cookie_headers(oauth_state_clear_cookie())?,
                sso_failed_redirect(&base),
            ));
        }
    };

    // double-submit binding: the HttpOnly cookie set by /start must match the
    // query state — a CSRF'd callback from another browser has no cookie.
    // Checked BEFORE consuming the DB nonce so failures don't burn the state.
    if cookie_value(&headers, OAUTH_STATE_COOKIE).as_deref() != Some(state_nonce.as_str()) {
        tracing::warn!("oauth callback rejected: state mismatch");
        return Ok((
            set_cookie_headers(oauth_state_clear_cookie())?,
            sso_failed_redirect(&base),
        ));
    }

    // one-time state nonce, TTL-enforced in the predicate (not just by the
    // /start housekeeping sweep, which may not have run recently).
    let consumed = sqlx::query(
        "DELETE FROM oauth_states WHERE state = $1 AND created_at > NOW() - make_interval(mins => $2::int)",
    )
    .bind(&state_nonce)
    .bind(STATE_TTL_MINUTES)
    .execute(&state.pool)
    .await?
    .rows_affected();
    if consumed == 0 {
        tracing::warn!("oauth callback rejected: invalid or expired state");
        return Ok((
            set_cookie_headers(oauth_state_clear_cookie())?,
            sso_failed_redirect(&base),
        ));
    }

    let cfg = load_config(&state.pool).await?;
    if !cfg.enabled || cfg.client_id.trim().is_empty() {
        tracing::warn!("oauth callback rejected: SSO not enabled");
        return Ok((
            set_cookie_headers(oauth_state_clear_cookie())?,
            sso_failed_redirect(&base),
        ));
    }

    let redirect_uri = format!("{base}/api/v1/auth/oauth/callback");
    let token_url = std::env::var("GOOGLE_OAUTH_TOKEN_URL").unwrap_or_else(|_| GOOGLE_TOKEN_URL.to_string());
    let userinfo_url =
        std::env::var("GOOGLE_OAUTH_USERINFO_URL").unwrap_or_else(|_| GOOGLE_USERINFO_URL.to_string());

    // exchange the authorization code
    let client = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            tracing::warn!("oauth callback rejected: http client: {e}");
            return Ok((
                set_cookie_headers(oauth_state_clear_cookie())?,
                sso_failed_redirect(&base),
            ));
        }
    };
    let token_result: Result<TokenResponse, String> = async {
        let resp = client
            .post(&token_url)
            .form(&[
                ("code", code.as_str()),
                ("client_id", cfg.client_id.as_str()),
                ("client_secret", cfg.client_secret.as_str()),
                ("redirect_uri", redirect_uri.as_str()),
                ("grant_type", "authorization_code"),
            ])
            .send()
            .await
            .map_err(|e| format!("token exchange failed: {e}"))?;
        let resp = resp
            .error_for_status()
            .map_err(|e| format!("token exchange rejected: {e}"))?;
        resp.json()
            .await
            .map_err(|e| format!("token response parse: {e}"))
    }
    .await;
    let token_resp = match token_result {
        Ok(v) => v,
        Err(e) => {
            tracing::warn!("oauth callback rejected: {e}");
            return Ok((
                set_cookie_headers(oauth_state_clear_cookie())?,
                sso_failed_redirect(&base),
            ));
        }
    };

    // fetch the verified profile
    let info_result: Result<UserInfo, String> = async {
        let resp = client
            .get(&userinfo_url)
            .bearer_auth(&token_resp.access_token)
            .send()
            .await
            .map_err(|e| format!("userinfo failed: {e}"))?;
        let resp = resp
            .error_for_status()
            .map_err(|e| format!("userinfo rejected: {e}"))?;
        resp.json()
            .await
            .map_err(|e| format!("userinfo parse: {e}"))
    }
    .await;
    let info = match info_result {
        Ok(v) => v,
        Err(e) => {
            tracing::warn!("oauth callback rejected: {e}");
            return Ok((
                set_cookie_headers(oauth_state_clear_cookie())?,
                sso_failed_redirect(&base),
            ));
        }
    };

    let email = match info.email {
        Some(e) => e,
        None => {
            tracing::warn!("oauth callback rejected: no email from Google");
            return Ok((
                set_cookie_headers(oauth_state_clear_cookie())?,
                sso_failed_redirect(&base),
            ));
        }
    };
    if info.email_verified != Some(true) {
        tracing::warn!("oauth callback rejected: email not verified");
        return Ok((
            set_cookie_headers(oauth_state_clear_cookie())?,
            sso_failed_redirect(&base),
        ));
    }
    let email = email.trim().to_lowercase();

    // domain allowlist (default-DENY posture: if configured, must match)
    if !cfg.allowed_domains.is_empty() {
        let domain = email.rsplit('@').next().unwrap_or("");
        if !cfg.allowed_domains.iter().any(|d| d.eq_ignore_ascii_case(domain)) {
            tracing::warn!("oauth callback rejected: domain not allowed");
            return Ok((
                set_cookie_headers(oauth_state_clear_cookie())?,
                sso_failed_redirect(&base),
            ));
        }
    }

    // Account linking: existing active users link as before. A first-time
    // user from an explicitly allowlisted domain (the check above only
    // passes non-emptily when a domain matched) is JIT-provisioned as
    // EMPLOYEE — with an empty allowlist there is no domain gate at all, so
    // absent users keep the legacy reject instead of open-provisioning to
    // any Google account.
    let row = sqlx::query_as::<_, (Uuid, String, String, String, String, String, bool)>(
        "SELECT id, email, name, role, department, theme, active FROM users WHERE email = $1",
    )
    .bind(&email)
    .fetch_optional(&state.pool)
    .await?;
    let (id, active) = match row {
        Some(r) => (r.0, r.6),
        None if !cfg.allowed_domains.is_empty() => {
            match auto_provision_sso_user(&state.pool, info.name.as_deref(), &email).await {
                Ok((new_id, new_active, created)) => {
                    if created {
                        // id only — never email/name/token in logs.
                        tracing::info!("sso auto-provisioned user {new_id}");
                    }
                    (new_id, new_active)
                }
                Err(_) => {
                    tracing::warn!("oauth callback rejected: auto-provision failed");
                    return Ok((
                        set_cookie_headers(oauth_state_clear_cookie())?,
                        sso_failed_redirect(&base),
                    ));
                }
            }
        }
        None => {
            tracing::warn!("oauth callback rejected: no linked account");
            return Ok((
                set_cookie_headers(oauth_state_clear_cookie())?,
                sso_failed_redirect(&base),
            ));
        }
    };
    if !active {
        tracing::warn!("oauth callback rejected: account disabled");
        return Ok((
            set_cookie_headers(oauth_state_clear_cookie())?,
            sso_failed_redirect(&base),
        ));
    }

    // Mint a single-use exchange code (hash at rest, 5-min TTL). The session
    // itself is created at redeem time in /exchange — never in this redirect.
    let code = generate_token();
    sqlx::query(
        "INSERT INTO oauth_codes (code_hash, user_id, expires_at)
         VALUES ($1, $2, NOW() + make_interval(mins => $3::int))",
    )
    .bind(hash_token(&code))
    .bind(id)
    .bind(OAUTH_CODE_TTL_MINUTES)
    .execute(&state.pool)
    .await?;
    // housekeeping: drop expired codes
    sqlx::query("DELETE FROM oauth_codes WHERE expires_at <= NOW()")
        .execute(&state.pool)
        .await?;

    // SPA route POSTs the code to /exchange, strips it from history, goes home.
    // The state cookie is single-flow: clear it now that the flow completed.
    Ok((
        set_cookie_headers(oauth_state_clear_cookie())?,
        axum::response::Redirect::temporary(&format!("{base}/oauth/callback?code={code}")),
    ))
}

// ---------------------------------------------------------------------------
// Wave-2a: single-use code redemption
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct ExchangeRequest {
    pub code: String,
}

/// POST /auth/oauth/exchange — redeem the callback's one-time code for a real
/// session. The DELETE...RETURNING both enforces single-use and the TTL
/// atomically: concurrent double-redeems yield exactly one session.
pub async fn exchange(
    State(state): State<super::AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(body): Json<ExchangeRequest>,
) -> Result<(HeaderMap, Json<serde_json::Value>), AppError> {
    // brute-force brake on code guessing (legit clients redeem exactly once)
    let ip = super::auth::client_ip(Some(peer), &headers);
    super::auth::rate_limited_public(&state, &format!("ssox:{ip}"))?;

    let code = body.code.trim();
    if code.is_empty() {
        return Err(AppError::new(
            StatusCode::BAD_REQUEST,
            "invalid or expired SSO code — please try signing in again",
        ));
    }
    let user_id: Option<Uuid> = sqlx::query_scalar(
        "DELETE FROM oauth_codes WHERE code_hash = $1 AND expires_at > NOW() RETURNING user_id",
    )
    .bind(hash_token(code))
    .fetch_optional(&state.pool)
    .await?;
    let user_id = match user_id {
        Some(u) => u,
        None => {
            return Err(AppError::new(
                StatusCode::BAD_REQUEST,
                "invalid or expired SSO code — please try signing in again",
            ))
        }
    };
    // housekeeping: drop other expired codes
    sqlx::query("DELETE FROM oauth_codes WHERE expires_at <= NOW()")
        .execute(&state.pool)
        .await?;

    // re-check the account at redeem time (may have been disabled/deleted
    // between callback and exchange).
    let row = sqlx::query_as::<_, (Uuid, String, String, String, String, String, bool)>(
        "SELECT id, email, name, role, department, theme, active FROM users WHERE id = $1",
    )
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?;
    let (id, email, name, role, department, theme, active) = match row {
        Some(r) => r,
        None => {
            return Err(AppError::new(
                StatusCode::FORBIDDEN,
                "no ITMS account linked to this Google email — ask an administrator to create one",
            ))
        }
    };
    if !active {
        return Err(AppError::new(
            StatusCode::FORBIDDEN,
            "account disabled — contact your administrator",
        ));
    }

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
        set_cookie_headers(super::auth::session_set_cookie(&token))?,
        Json(json!({
            "token": token,
            "expires_at": expires_at,
            "user": { "id": id, "email": email, "name": name, "role": role, "department": department, "theme": theme },
        })),
    ))
}

// ---------------------------------------------------------------------------
// Admin configuration
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize)]
pub struct OAuthConfigView {
    pub provider: &'static str,
    pub enabled: bool,
    pub client_id: String,
    pub has_secret: bool,
    pub allowed_domains: Vec<String>,
}

/// GET /admin/oauth — masked view (secret never leaves the server).
/// Wave-1a: admin-only, mirroring admin_put (was: any authenticated user).
pub async fn admin_get(
    State(state): State<super::AppState>,
    Extension(role): Extension<String>,
) -> Result<Json<OAuthConfigView>, AppError> {
    if !super::auth::is_admin_role(&role) {
        return Err(AppError::new(StatusCode::FORBIDDEN, "admin only"));
    }
    let cfg = load_config(&state.pool).await?;
    Ok(Json(OAuthConfigView {
        provider: "google",
        enabled: cfg.enabled,
        client_id: cfg.client_id,
        has_secret: !cfg.client_secret.trim().is_empty(),
        allowed_domains: cfg.allowed_domains,
    }))
}

#[derive(Debug, Deserialize)]
pub struct OAuthConfigUpdate {
    pub enabled: Option<bool>,
    pub client_id: Option<String>,
    /// Empty/absent = keep the existing secret. Set a new one to rotate.
    pub client_secret: Option<String>,
    pub allowed_domains: Option<Vec<String>>,
}

/// PUT /admin/oauth — admin-only, in-handler role check (route pattern).
pub async fn admin_put(
    State(state): State<super::AppState>,
    Extension(role): Extension<String>,
    Json(body): Json<OAuthConfigUpdate>,
) -> Result<Json<OAuthConfigView>, AppError> {
    if !super::auth::is_admin_role(&role) {
        return Err(AppError::new(StatusCode::FORBIDDEN, "admin only"));
    }
    let mut q = String::from("UPDATE oauth_config SET ");
    let mut binds: Vec<String> = Vec::new();
    macro_rules! set {
        ($col:expr, $v:expr, $cast:expr) => {{
            let v = $v;
            if v.is_some() {
                if !binds.is_empty() {
                    q.push_str(", ");
                }
                q.push_str(&format!("{} = ${}{}", $col, binds.len() + 1, $cast));
                binds.push(v.unwrap());
            }
        }};
    }
    if let Some(v) = body.enabled {
        set!("enabled", Some(v.to_string()), "::boolean");
    }
    if let Some(v) = body.client_id {
        set!("client_id", Some(v.trim().to_string()), "");
    }
    if let Some(v) = body.client_secret {
        let t = v.trim().to_string();
        if !t.is_empty() {
            set!("client_secret", Some(t), "");
        }
    }
    let domains: Option<Vec<String>> = body.allowed_domains.map(|v| {
        v.iter()
            .map(|d| d.trim().trim_start_matches('@').to_lowercase())
            .filter(|d| !d.is_empty())
            .collect()
    });
    if let Some(_) = domains {
        if !binds.is_empty() {
            q.push_str(", ");
        }
        q.push_str(&format!("allowed_domains = ${}", binds.len() + 1));
        binds.push(String::from("__DOMAINS__"));
    }
    if binds.is_empty() {
        // role already verified above — forward an ADMIN identity.
        return admin_get(State(state), Extension("ADMIN".to_string())).await;
    }
    q.push_str(", updated_at = NOW() WHERE id = true");
    let mut qb = sqlx::query(&q);
    for b in binds {
        if b == "__DOMAINS__" {
            qb = qb.bind(domains.clone().unwrap_or_default());
        } else {
            qb = qb.bind(b);
        }
    }
    qb.execute(&state.pool).await?;
    admin_get(State(state), Extension("ADMIN".to_string())).await
}

#[cfg(test)]
mod wave1a_tests {
    use super::*;

    /// Lazy pool: parses the URL, opens NO connection. The 403 path returns
    /// before any DB touch, so this test is DB-free.
    fn test_state() -> super::super::AppState {
        let pool = sqlx::postgres::PgPoolOptions::new()
            .max_connections(1)
            .connect_lazy("postgres://localhost/itms_unit_test")
            .expect("lazy pool");
        super::super::AppState {
            pool,
            login_attempts: Default::default(),
            opencode_api_key: None,
        }
    }

    #[tokio::test]
    async fn admin_get_forbids_non_admin_without_touching_db() {
        for role in ["EMPLOYEE", "AGENT", "", "admin"] {
            let err = admin_get(State(test_state()), Extension(role.to_string()))
                .await
                .unwrap_err();
            assert_eq!(err.status, StatusCode::FORBIDDEN, "role={role}");
        }
    }
}

#[cfg(test)]
mod wave2a_tests {
    use super::*;

    #[test]
    fn state_cookie_is_httponly_lax_secure_with_ten_min_ttl() {
        // Random nonce via the prod generator: no hard-coded crypto value
        // (CodeQL rust/hard-coded-cryptographic-value), and the literal can
        // never be copy-pasted into production code.
        let nonce = generate_state();
        let v = oauth_state_set_cookie(&nonce);
        assert!(
            v.starts_with(&format!("itms_oauth_state={nonce};")),
            "carries nonce"
        );
        for flag in ["Path=/", "HttpOnly", "SameSite=Lax", "Secure", "Max-Age=600"] {
            // Static message: cookie values never hit assert output
            // (CodeQL rust/cleartext-logging treats assert! as a log sink).
            assert!(v.contains(flag), "missing cookie flag");
        }
    }

    #[test]
    fn state_clear_cookie_empties_with_zero_max_age() {
        let v = oauth_state_clear_cookie();
        assert!(v.starts_with("itms_oauth_state=;"), "empties value");
        assert!(v.contains("Max-Age=0"), "zero max-age");
    }

    #[test]
    fn exchange_code_ttl_is_five_minutes() {
        assert_eq!(OAUTH_CODE_TTL_MINUTES, 5);
        assert_eq!(OAUTH_STATE_COOKIE_MAX_AGE_SECS, STATE_TTL_MINUTES * 60);
    }

    #[test]
    fn oauth_status_serializes_demo_enabled_from_gate_predicate() {
        // B1: payload must carry demo_enabled alongside the oauth fields,
        // and status() computes it with the very predicate demo_login()
        // gates on — test the pure predicate here (no global env mutation,
        // no DB). demo_enabled_value itself is pinned in auth::wave1a_tests.
        for (value, expected) in [(None, false), (Some(""), false), (Some("false"), false)] {
            assert_eq!(
                demo_enabled_value(value),
                expected,
                "input: {value:?}"
            );
        }
        assert!(demo_enabled_value(Some("true")), "input: Some(\"true\")");

        for demo_enabled in [false, true] {
            let s = OAuthStatus {
                enabled: true,
                provider: "google",
                client_id_set: true,
                demo_enabled,
            };
            let v = serde_json::to_value(&s).expect("status serializes");
            assert_eq!(v["demo_enabled"], json!(demo_enabled));
            assert_eq!(v["enabled"], json!(true));
            assert_eq!(v["client_id_set"], json!(true));
            assert_eq!(v["provider"], json!("google"));
        }
    }
}

#[cfg(test)]
mod sso_redirect_tests {
    use super::*;
    use axum::http::header;
    use axum::response::IntoResponse;

    #[test]
    fn sso_failed_redirect_lands_on_login_with_generic_flash() {
        let resp = sso_failed_redirect("https://itms.ai-automation-hub.tech").into_response();
        assert_eq!(resp.status(), StatusCode::TEMPORARY_REDIRECT);
        assert_eq!(
            resp.headers().get(header::LOCATION).unwrap(),
            "https://itms.ai-automation-hub.tech/login?error=sso_failed"
        );
    }

    /// R3-SEC-08 (#291): legit provider errors survive; anything that could
    /// smuggle params/fragments/headers into the Location collapses.
    #[test]
    fn oauth_error_param_is_sanitized_before_reflection() {
        assert_eq!(sanitized_oauth_error("access_denied"), "access_denied");
        assert_eq!(sanitized_oauth_error("server_error"), "server_error");
        for hostile in [
            "x&redirect=https://evil.example",
            "x#frag",
            "x\r\nSet-Cookie: a=b",
            "x/y",
            "ACCESS_DENIED",
            "",
            "   ",
            "a b",
        ] {
            assert_eq!(
                sanitized_oauth_error(hostile),
                "failed",
                "hostile error must collapse: {hostile:?}"
            );
        }
        let long = "a".repeat(33);
        assert_eq!(sanitized_oauth_error(&long), "failed");
    }
}

#[cfg(test)]
mod sso_jit_tests {
    use super::*;

    #[test]
    fn sso_default_role_is_employee() {
        assert_eq!(SSO_DEFAULT_ROLE, "EMPLOYEE");
        assert_ne!(SSO_DEFAULT_ROLE, "ADMIN");
        assert_ne!(SSO_DEFAULT_ROLE, "AGENT");
    }

    #[test]
    fn provision_keeps_userinfo_name_and_lowercases_email() {
        let (name, email, role, dept) =
            provision_sso_user(Some("  Priya Sharma  "), "  Priya.Sharma@SAPLIND.COM ");
        assert_eq!(name, "Priya Sharma");
        assert_eq!(email, "priya.sharma@saplind.com");
        assert_eq!(role, "EMPLOYEE");
        assert_eq!(dept, "IT");
    }

    #[test]
    fn provision_falls_back_to_email_local_part() {
        for missing in [None, Some(""), Some("   ")] {
            let (name, email, role, dept) = provision_sso_user(missing, "New.Joiner@SAPLINd.com");
            assert_eq!(name, "new.joiner", "userinfo name: {missing:?}");
            assert_eq!(email, "new.joiner@saplind.com");
            assert_eq!(role, "EMPLOYEE");
            assert_eq!(dept, "IT");
        }
    }

    #[test]
    fn provision_role_is_fixed_regardless_of_userinfo() {
        // Admin-ish names/emails in the payload must never escalate the JIT
        // account — role is a constant, not derived from userinfo.
        for (name, email) in [
            (Some("Admin"), "admin@saplind.com"),
            (Some("AGENT Smith"), "agent@saplind.com"),
            (None, "root@saplind.com"),
        ] {
            assert_eq!(provision_sso_user(name, email).2, "EMPLOYEE");
            assert_eq!(provision_sso_user(name, email).3, "IT");
        }
    }

    #[test]
    fn provision_caps_name_at_255_chars() {
        let long = "x".repeat(300);
        let (name, ..) = provision_sso_user(Some(&long), "a@saplind.com");
        assert_eq!(name.chars().count(), 255);
    }

    /// Same DB-or-skip pattern as the other route tests (locations.rs):
    /// migrate + run when TEST_DATABASE_URL is set, skip cleanly otherwise.
    async fn test_pool() -> Option<sqlx::PgPool> {
        match std::env::var("TEST_DATABASE_URL") {
            Ok(url) => match sqlx::postgres::PgPoolOptions::new()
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
                    eprintln!("skipping DB-backed SSO JIT test ({e})");
                    None
                }
            },
            Err(_) => {
                eprintln!("skipping DB-backed SSO JIT test (TEST_DATABASE_URL unset)");
                None
            }
        }
    }

    #[tokio::test]
    async fn auto_provision_creates_employee_once_and_audits() {
        let Some(pool) = test_pool().await else { return };
        // Unique-per-run markers: the scratch DB persists across runs.
        let marker = Uuid::new_v4().simple().to_string();
        let email = format!("jit-{marker}@saplind.com");

        // Uppercase input proves the SQL path normalizes before insert.
        let (id, active, created) =
            auto_provision_sso_user(&pool, Some("JIT Tester"), &email.to_uppercase())
                .await
                .expect("first provision");
        assert!(created && active, "first sign-in creates an active user");

        let (db_email, db_name, role, dept, hash): (String, String, String, String, String) =
            sqlx::query_as(
                "SELECT email, name, role, department, password_hash FROM users WHERE id = $1",
            )
            .bind(id)
            .fetch_one(&pool)
            .await
            .expect("provisioned row");
        assert_eq!(db_email, email);
        assert_eq!(db_name, "JIT Tester");
        assert_eq!(role, "EMPLOYEE");
        assert_eq!(dept, "IT");
        assert!(hash.starts_with("$argon2id$"), "real argon2 hash stored");

        // System-attributed audit row with the google_sso source marker.
        let (actor, action, diff): (Option<Uuid>, String, serde_json::Value) =
            sqlx::query_as(
                "SELECT actor_id, action, diff FROM audit_logs WHERE target_type = 'user' AND target_id = $1",
            )
            .bind(id)
            .fetch_one(&pool)
            .await
            .expect("audit row");
        assert_eq!(actor, None, "None actor = system");
        assert_eq!(action, "USER_CREATE");
        assert_eq!(diff["new"]["source"], json!("google_sso"));
        assert_eq!(diff["new"]["role"], json!("EMPLOYEE"));

        // Second sign-in for the same email: existing-user path, no dup row,
        // no rename, no second audit row.
        let (id2, active2, created2) =
            auto_provision_sso_user(&pool, Some("Someone Else"), &email)
                .await
                .expect("second provision");
        assert_eq!(id2, id);
        assert!(active2 && !created2, "race/existing path reuses the row");
        let audits: i64 =
            sqlx::query_scalar("SELECT count(*) FROM audit_logs WHERE target_id = $1")
                .bind(id)
                .fetch_one(&pool)
                .await
                .expect("audit count");
        assert_eq!(audits, 1);

        // Pre-existing INACTIVE row (the lost-race shape): returned as-is so
        // the caller applies the normal reject-inactive rule.
        let inactive_email = format!("jit-off-{marker}@saplind.com");
        let off_id: Uuid = sqlx::query_scalar(
            "INSERT INTO users (email, name, role, department, password_hash, active)
             VALUES ($1, 'Off Board', 'EMPLOYEE', 'IT', $2, FALSE) RETURNING id",
        )
        .bind(&inactive_email)
        .bind(format!("hash-{marker}"))
        .fetch_one(&pool)
        .await
        .expect("seed inactive user");
        let (off_seen, off_active, off_created) =
            auto_provision_sso_user(&pool, None, &inactive_email)
                .await
                .expect("provision against inactive row");
        assert_eq!(off_seen, off_id);
        assert!(!off_active && !off_created, "inactive existing user stays rejected");

        sqlx::query("DELETE FROM audit_logs WHERE target_id IN ($1, $2)")
            .bind(id)
            .bind(off_id)
            .execute(&pool)
            .await
            .expect("cleanup audits");
        sqlx::query("DELETE FROM users WHERE id IN ($1, $2)")
            .bind(id)
            .bind(off_id)
            .execute(&pool)
            .await
            .expect("cleanup users");
    }
}
