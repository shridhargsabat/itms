import secrets
import time
import urllib.parse
import uuid
from contextlib import contextmanager

import httpx
import pytest

from itms.errors import AppError
from itms.routes import oauth as oauth_mod
from itms.routes.auth import demo_enabled_value
from itms.routes.oauth import (
    OAUTH_CODE_TTL_MINUTES,
    OAUTH_STATE_COOKIE_MAX_AGE_SECS,
    SSO_DEFAULT_ROLE,
    STATE_TTL_MINUTES,
    OAuthConfigRow,
    auto_provision_sso_user,
    generate_state,
    oauth_state_clear_cookie,
    oauth_state_set_cookie,
    oauth_status_payload,
    provision_sso_user,
    require_admin,
    sanitized_oauth_error,
    sso_failed_redirect,
)
from itms.security import hash_token

# ---- slice 49-192: cookies / sanitizer / JIT provisioning helpers ----


def test_state_cookie_is_httponly_lax_secure_with_ten_min_ttl():
    nonce = generate_state()
    v = oauth_state_set_cookie(nonce)
    assert v.startswith(f"itms_oauth_state={nonce};")
    for flag in ["Path=/", "HttpOnly", "SameSite=Lax", "Secure", "Max-Age=600"]:
        assert flag in v


def test_state_clear_cookie_empties_with_zero_max_age():
    v = oauth_state_clear_cookie()
    assert v.startswith("itms_oauth_state=;")
    assert "Max-Age=0" in v


def test_exchange_code_ttl_is_five_minutes():
    assert OAUTH_CODE_TTL_MINUTES == 5
    assert OAUTH_STATE_COOKIE_MAX_AGE_SECS == STATE_TTL_MINUTES * 60


def test_sso_failed_redirect_lands_on_login_with_generic_flash():
    resp = sso_failed_redirect("https://itms.ai-automation-hub.tech")
    assert resp.status_code == 307
    assert resp.headers["location"] == "https://itms.ai-automation-hub.tech/login?error=sso_failed"


def test_oauth_error_param_is_sanitized_before_reflection():
    assert sanitized_oauth_error("access_denied") == "access_denied"
    assert sanitized_oauth_error("server_error") == "server_error"
    for hostile in [
        "x&redirect=https://evil.example", "x#frag", "x\r\nSet-Cookie: ***", "x/y",
        "ACCESS_DENIED", "", "   ", "a b",
    ]:
        assert sanitized_oauth_error(hostile) == "failed", hostile
    assert sanitized_oauth_error("a" * 33) == "failed"


def test_sso_default_role_is_employee():
    assert SSO_DEFAULT_ROLE == "EMPLOYEE"


def test_provision_keeps_userinfo_name_and_lowercases_email():
    name, email, role, dept = provision_sso_user("  Priya Sharma  ", "  Priya.Sharma@SAPLIND.COM ")
    assert name == "Priya Sharma"
    assert email == "priya.sharma@saplind.com"
    assert role == "EMPLOYEE"
    assert dept == "IT"


def test_provision_falls_back_to_email_local_part():
    for missing in [None, "", "   "]:
        name, email, role, dept = provision_sso_user(missing, "New.Joiner@SAPLINd.com")
        assert name == "new.joiner", missing
        assert email == "new.joiner@saplind.com"
        assert role == "EMPLOYEE"
        assert dept == "IT"


def test_provision_role_is_fixed_regardless_of_userinfo():
    for nm, em in [
        ("Admin", "admin@saplind.com"),
        ("AGENT Smith", "agent@saplind.com"),
        (None, "root@saplind.com"),
    ]:
        assert provision_sso_user(nm, em)[2] == "EMPLOYEE"
        assert provision_sso_user(nm, em)[3] == "IT"


def test_provision_caps_name_at_255_chars():
    name = provision_sso_user("x" * 300, "a@saplind.com")[0]
    assert len(name) == 255


def test_auto_provision_creates_employee_once_and_audits(db):
    marker = secrets.token_hex(16)
    email = f"jit-{marker}@saplind.com"
    uid, active, created = auto_provision_sso_user(db, "JIT Tester", email.upper())
    assert created and active
    row = db.fetch_one(
        "SELECT email, name, role, department, password_hash FROM users WHERE id = $1", uid)
    assert row["email"] == email
    assert row["name"] == "JIT Tester"
    assert row["role"] == "EMPLOYEE"
    assert row["department"] == "IT"
    assert row["password_hash"].startswith("$argon2id$")
    audit_row = db.fetch_one(
        "SELECT actor_id, action, diff FROM audit_logs WHERE target_type = 'user' AND target_id = $1",
        uid)
    assert audit_row["actor_id"] is None
    assert audit_row["action"] == "USER_CREATE"
    assert audit_row["diff"]["new"]["source"] == "google_sso"
    assert audit_row["diff"]["new"]["role"] == "EMPLOYEE"

    uid2, active2, created2 = auto_provision_sso_user(db, "Someone Else", email)
    assert uid2 == uid
    assert active2 and not created2
    assert db.scalar("SELECT count(*) FROM audit_logs WHERE target_id = $1", uid) == 1

    inactive_email = f"jit-off-{marker}@saplind.com"
    off_id = db.scalar(
        "INSERT INTO users (email, name, role, department, password_hash, active) "
        "VALUES ($1, 'Off Board', 'EMPLOYEE', 'IT', $2, FALSE) RETURNING id",
        inactive_email, f"hash-{marker}")
    off_seen, off_active, off_created = auto_provision_sso_user(db, None, inactive_email)
    assert off_seen == off_id
    assert not off_active and not off_created

    db.execute("DELETE FROM audit_logs WHERE target_id IN ($1, $2)", uid, off_id)
    db.execute("DELETE FROM users WHERE id IN ($1, $2)", uid, off_id)


# ---- slice 208-293: status / start ----

@contextmanager
def _config(db, *, enabled, client_id, client_secret, allowed_domains):
    orig = db.fetch_one("SELECT enabled, client_id, client_secret, allowed_domains FROM oauth_config WHERE id = true")
    db.execute("UPDATE oauth_config SET enabled=$1, client_id=$2, client_secret=$3, allowed_domains=$4 WHERE id=true",
               enabled, client_id, client_secret, allowed_domains)
    try:
        yield
    finally:
        db.execute("UPDATE oauth_config SET enabled=$1, client_id=$2, client_secret=$3, allowed_domains=$4 WHERE id=true",
                   orig["enabled"], orig["client_id"], orig["client_secret"], orig["allowed_domains"])


def test_oauth_status_serializes_demo_enabled_from_gate_predicate():
    for value, expected in [(None, False), ("", False), ("false", False)]:
        assert demo_enabled_value(value) is expected
    assert demo_enabled_value("true") is True
    for demo_enabled in [False, True]:
        cfg = OAuthConfigRow(enabled=True, client_id="cid", client_secret="", allowed_domains=[])
        v = oauth_status_payload(cfg, demo_enabled)
        assert v["demo_enabled"] is demo_enabled
        assert v["enabled"] is True
        assert v["client_id_set"] is True
        assert v["provider"] == "google"


def test_status_http_reflects_config_and_demo_flag(client, db):
    with _config(db, enabled=True, client_id=" cid ", client_secret="s", allowed_domains=[]):
        r = client.get("/api/v1/auth/oauth/status")
        assert r.status_code == 200, r.text
        assert r.json() == {"enabled": True, "provider": "google", "client_id_set": True,
                            "demo_enabled": True}


def test_start_disabled_is_409(client, db):
    with _config(db, enabled=False, client_id="", client_secret="", allowed_domains=[]):
        r = client.get("/api/v1/auth/oauth/start")
        assert r.status_code == 409
        assert r.json() == {"error": "Google SSO is not enabled — ask an administrator to configure it in Settings"}


def test_start_enabled_redirects_and_sets_state_cookie(client, db):
    with _config(db, enabled=True, client_id="cid", client_secret="s", allowed_domains=[]):
        r = client.get("/api/v1/auth/oauth/start", follow_redirects=False,
                       headers={"host": "itms.example.com", "x-forwarded-proto": "https"})
        assert r.status_code == 307, r.text
        loc = r.headers["location"]
        assert loc.startswith("https://accounts.google.com/o/oauth2/v2/auth?client_id=cid&")
        assert "redirect_uri=https%3A%2F%2Fitms.example.com%2Fapi%2Fv1%2Fauth%2Foauth%2Fcallback" in loc
        assert "response_type=code&scope=openid%20email%20profile&state=" in loc
        assert loc.endswith("&prompt=select_account")
        cookie = r.headers["set-cookie"]
        state = cookie.split(";")[0].split("=", 1)[1]
        assert len(state) == 48
        assert f"itms_oauth_state={state}" in cookie and "Max-Age=600" in cookie
        assert db.scalar("SELECT EXISTS(SELECT 1 FROM oauth_states WHERE state=$1)", state) is True
        db.execute("DELETE FROM oauth_states WHERE state=$1", state)


# ---- slice 314-560: callback (mock IdP via MockTransport) ----

EMP_ID = "00000000-0000-0000-0000-0000000000a3"
HOST = {"host": "itms.example.com", "x-forwarded-proto": "https"}
FAILED_LOC = "https://itms.example.com/login?error=sso_failed"


def _mock_handler(identities, token_status=200):
    def handler(request):
        if request.url.path.endswith("/token"):
            if token_status != 200:
                return httpx.Response(token_status, json={"error": "invalid_grant"})
            form = urllib.parse.parse_qs(request.content.decode())
            code = form.get("code", [""])[0]
            return httpx.Response(200, json={"access_token": f"mock-{code}"})
        if request.url.path.endswith("/userinfo"):
            code = request.headers["Authorization"].removeprefix("Bearer mock-")
            ident = identities.get(code)
            if ident is None:
                return httpx.Response(404, json={"error": "not_found"})
            return httpx.Response(200, json=ident)
        return httpx.Response(404, json={})
    return handler


@pytest.fixture
def mock_idp(monkeypatch):
    def install(identities, token_status=200):
        mock_transport = httpx.MockTransport(_mock_handler(identities, token_status))
        monkeypatch.setattr(oauth_mod, "_http_client",
                            lambda transport=None, _t=mock_transport: httpx.Client(
                                timeout=15.0, follow_redirects=False, transport=_t))
        return mock_transport
    return install


def _callback(client, db, code, state, cookie_state="__same__", extra=""):
    headers = dict(HOST)
    if cookie_state == "__same__":
        headers["cookie"] = f"itms_oauth_state={state}"
    elif cookie_state is not None:
        headers["cookie"] = f"itms_oauth_state={cookie_state}"
    return client.get(f"/api/v1/auth/oauth/callback?code={code}&state={state}{extra}",
                      follow_redirects=False, headers=headers)


def _insert_state(db, state):
    db.execute("INSERT INTO oauth_states (state) VALUES ($1)", state)


def _delete_state(db, state):
    db.execute("DELETE FROM oauth_states WHERE state=$1", state)


def _assert_failed(r):
    assert r.status_code == 307, r.text
    assert r.headers["location"] == FAILED_LOC
    assert r.headers["set-cookie"].startswith("itms_oauth_state=;")
    assert "Max-Age=0" in r.headers["set-cookie"]


# --- D5: overall wall-clock deadline for token/userinfo calls ---


class _TrickleStream(httpx.SyncByteStream):
    def __iter__(self):
        for _ in range(20):
            time.sleep(0.05)
            yield b"x"


def test_request_with_deadline_returns_body_on_normal_path():
    def handler(request):
        return httpx.Response(200, json={"access_token": "tok"}, request=request)

    client = httpx.Client(transport=httpx.MockTransport(handler))
    resp = oauth_mod._request_with_deadline(
        client, "POST", "https://idp.test/token", timeout=5.0, data={"a": "b"})
    assert resp.is_success
    assert resp.json() == {"access_token": "tok"}


def test_request_with_deadline_bounds_trickling_idp():
    def handler(request):
        return httpx.Response(200, stream=_TrickleStream(), request=request)

    client = httpx.Client(transport=httpx.MockTransport(handler))
    started = time.monotonic()
    with pytest.raises(httpx.ReadTimeout):
        oauth_mod._request_with_deadline(
            client, "POST", "https://idp.test/token", timeout=0.22, data={"a": "b"})
    elapsed = time.monotonic() - started
    assert elapsed < 2.0, f"trickle not bounded by deadline: {elapsed:.2f}s"


def test_callback_trickling_token_endpoint_fails_fast(client, db, monkeypatch):
    assert oauth_mod.OAUTH_OVERALL_TIMEOUT == 15.0

    def handler(request):
        return httpx.Response(200, stream=_TrickleStream(), request=request)

    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(oauth_mod, "_http_client",
                        lambda transport=None, _t=transport: httpx.Client(
                            timeout=15.0, follow_redirects=False, transport=_t))
    monkeypatch.setattr(oauth_mod, "OAUTH_OVERALL_TIMEOUT", 0.22)
    _insert_state(db, "state-trickle")
    try:
        with _config(db, enabled=True, client_id="cid", client_secret="sec",
                     allowed_domains=[]):
            started = time.monotonic()
            r = _callback(client, db, "code-emp", "state-trickle")
            elapsed = time.monotonic() - started
        _assert_failed(r)
        assert elapsed < 5.0, f"callback not bounded: {elapsed:.2f}s"
    finally:
        _delete_state(db, "state-trickle")


def test_callback_error_param_redirects_sanitized(client):
    r = client.get("/api/v1/auth/oauth/callback?error=access_denied",
                   follow_redirects=False, headers=HOST)
    assert r.status_code == 307
    assert r.headers["location"] == "https://itms.example.com/login?error=sso_access_denied"
    r = client.get("/api/v1/auth/oauth/callback?error=x%26evil", follow_redirects=False, headers=HOST)
    assert r.headers["location"] == FAILED_LOC


def test_callback_missing_code_or_state_fails(client):
    _assert_failed(client.get("/api/v1/auth/oauth/callback", follow_redirects=False, headers=HOST))
    _assert_failed(client.get("/api/v1/auth/oauth/callback?code=abc",
                              follow_redirects=False, headers=HOST))


def test_callback_cookie_mismatch_does_not_consume_state(client, db):
    _insert_state(db, "state-mismatch")
    try:
        _assert_failed(_callback(client, db, "code-emp", "state-mismatch", cookie_state="other"))
        assert db.scalar("SELECT EXISTS(SELECT 1 FROM oauth_states WHERE state=$1)",
                         "state-mismatch") is True
        _assert_failed(_callback(client, db, "code-emp", "state-mismatch", cookie_state=None))
    finally:
        _delete_state(db, "state-mismatch")


def test_callback_bad_state_fails(client, db):
    _assert_failed(_callback(client, db, "code-emp", "no-such-state"))


def test_callback_success_existing_user_mints_code(client, db, mock_idp):
    mock_idp({"code-emp": {"email": "emp@parity.example", "email_verified": True,
                           "name": "Eve Employee"}})
    _insert_state(db, "state-emp")
    try:
        with _config(db, enabled=True, client_id="cid", client_secret="sec",
                     allowed_domains=["parity.example"]):
            r = _callback(client, db, "code-emp", "state-emp")
        assert r.status_code == 307, r.text
        loc = r.headers["location"]
        assert loc.startswith("https://itms.example.com/oauth/callback?code=")
        code = loc.split("?code=", 1)[1]
        assert len(code) == 64
        assert db.scalar("SELECT EXISTS(SELECT 1 FROM oauth_states WHERE state='state-emp')") is False
        from itms.security import hash_token
        row = db.fetch_one("SELECT user_id, expires_at > NOW() AS live FROM oauth_codes WHERE code_hash=$1",
                           hash_token(code))
        assert str(row["user_id"]) == EMP_ID and row["live"] is True
        db.execute("DELETE FROM oauth_codes WHERE code_hash=$1", hash_token(code))
    finally:
        _delete_state(db, "state-emp")


def test_callback_jit_provisions_employee(client, db, mock_idp):
    marker = secrets.token_hex(8)
    email = f"jitcb-{marker}@saplind.com"
    mock_idp({"code-jit": {"email": email.upper(), "email_verified": True, "name": "  JIT CB  "}})
    _insert_state(db, "state-jit")
    uid = None
    try:
        with _config(db, enabled=True, client_id="cid", client_secret="sec",
                     allowed_domains=["saplind.com"]):
            r = _callback(client, db, "code-jit", "state-jit")
        assert r.status_code == 307, r.text
        assert "/oauth/callback?code=" in r.headers["location"]
        row = db.fetch_one("SELECT id, name, role, department, active FROM users WHERE email=$1", email)
        uid = row["id"]
        assert row["name"] == "JIT CB" and row["role"] == "EMPLOYEE"
        assert row["department"] == "IT" and row["active"] is True
    finally:
        _delete_state(db, "state-jit")
        if uid is not None:
            db.execute("DELETE FROM oauth_codes WHERE user_id=$1", uid)
            db.execute("DELETE FROM audit_logs WHERE target_id=$1", uid)
            db.execute("DELETE FROM users WHERE id=$1", uid)


def test_callback_rejections(client, db, mock_idp):
    cases = [
        ("unverified", {"email": "emp@parity.example", "email_verified": False}, ["parity.example"]),
        ("noemail", {}, ["parity.example"]),
        ("foreign", {"email": "ext@other.example", "email_verified": True}, ["parity.example"]),
        ("unknown-empty", {"email": "new@saplind.com", "email_verified": True, "name": "New"}, []),
        ("inactive", {"email": "inactive@parity.example", "email_verified": True}, ["parity.example"]),
    ]
    for label, ident, domains in cases:
        mock_idp({f"code-{label}": ident})
        state = f"state-{label}"
        _insert_state(db, state)
        try:
            with _config(db, enabled=True, client_id="cid", client_secret="sec", allowed_domains=domains):
                _assert_failed(_callback(client, db, f"code-{label}", state))
        finally:
            _delete_state(db, state)
    # token endpoint rejection
    mock_idp({}, token_status=400)
    _insert_state(db, "state-badtoken")
    try:
        with _config(db, enabled=True, client_id="cid", client_secret="sec",
                     allowed_domains=["parity.example"]):
            _assert_failed(_callback(client, db, "code-bad", "state-badtoken"))
    finally:
        _delete_state(db, "state-badtoken")
    # SSO disabled after state consumption
    _insert_state(db, "state-disabled")
    try:
        with _config(db, enabled=False, client_id="cid", client_secret="sec", allowed_domains=[]):
            _assert_failed(_callback(client, db, "code-emp", "state-disabled"))
    finally:
        _delete_state(db, "state-disabled")


# ---- slice 571-687: exchange + admin_get ----


def test_admin_get_forbids_non_admin_without_touching_db():
    for role in ["EMPLOYEE", "AGENT", "", "admin"]:
        with pytest.raises(AppError) as exc:
            require_admin(role)
        assert exc.value.status == 403, role
        assert exc.value.message == "admin only"
    require_admin("ADMIN")  # no raise, no DB touched


def test_admin_get_http_gates_and_masked_view(client, db, as_):
    with _config(db, enabled=True, client_id="cid", client_secret="very-secret",
                 allowed_domains=["parity.example"]):
        assert client.get("/api/v1/admin/oauth").status_code == 401
        r = client.get("/api/v1/admin/oauth", headers=as_("emp"))
        assert r.status_code == 403 and r.json() == {"error": "admin only"}
        r = client.get("/api/v1/admin/oauth", headers=as_("agent"))
        assert r.status_code == 403
        r = client.get("/api/v1/admin/oauth", headers=as_("admin"))
        assert r.status_code == 200, r.text
        assert r.json() == {"provider": "google", "enabled": True, "client_id": "cid",
                            "has_secret": True, "allowed_domains": ["parity.example"]}
        assert "very-secret" not in r.text


def _insert_code(db, code, user_id, live=True):
    db.execute(
        "INSERT INTO oauth_codes (code_hash, user_id, expires_at) VALUES ($1, $2, "
        "NOW() + ($3::interval))",
        hash_token(code), uuid.UUID(user_id), "1 day" if live else "-1 minute")


def _delete_code(db, code):
    db.execute("DELETE FROM oauth_codes WHERE code_hash=$1", hash_token(code))


def test_exchange_success_single_use_and_session(client, db):
    _insert_code(db, "known-code-1", EMP_ID)
    try:
        r = client.post("/api/v1/auth/oauth/exchange", json={"code": "known-code-1"})
        assert r.status_code == 200, r.text
        body = r.json()
        assert len(body["token"]) == 64
        assert body["user"]["email"] == "emp@parity.example"
        assert r.headers["set-cookie"].startswith(f"itms_session={body['token']};")
        # second redeem of the same code fails (DELETE...RETURNING single-use)
        r2 = client.post("/api/v1/auth/oauth/exchange", json={"code": "known-code-1"})
        assert r2.status_code == 400
        assert r2.json() == {"error": "invalid or expired SSO code — please try signing in again"}
        db.execute("DELETE FROM sessions WHERE token_hash=$1", hash_token(body["token"]))
    finally:
        _delete_code(db, "known-code-1")


def test_exchange_rejections(client, db):
    r = client.post("/api/v1/auth/oauth/exchange", json={"code": "   "})
    assert r.status_code == 400
    r = client.post("/api/v1/auth/oauth/exchange", json={"code": "nope"})
    assert r.status_code == 400
    _insert_code(db, "expired-code-1", EMP_ID, live=False)
    try:
        r = client.post("/api/v1/auth/oauth/exchange", json={"code": "expired-code-1"})
        assert r.status_code == 400
    finally:
        _delete_code(db, "expired-code-1")
    _insert_code(db, "inactive-code-1", "00000000-0000-0000-0000-0000000000a5")
    try:
        r = client.post("/api/v1/auth/oauth/exchange", json={"code": "inactive-code-1"})
        assert r.status_code == 403
        assert r.json() == {"error": "account disabled — contact your administrator"}
    finally:
        _delete_code(db, "inactive-code-1")


def test_callback_then_exchange_roundtrip(client, db, mock_idp):
    mock_idp({"code-emp": {"email": "emp@parity.example", "email_verified": True}})
    _insert_state(db, "state-roundtrip")
    token = None
    code = None
    try:
        with _config(db, enabled=True, client_id="cid", client_secret="sec",
                     allowed_domains=["parity.example"]):
            r = _callback(client, db, "code-emp", "state-roundtrip")
        code = r.headers["location"].split("?code=", 1)[1]
        r = client.post("/api/v1/auth/oauth/exchange", json={"code": f"  {code}  "})
        assert r.status_code == 200, r.text
        token = r.json()["token"]
        me = client.get("/api/v1/auth/me", headers={"authorization": f"Bearer {token}"})
        assert me.status_code == 200 and me.json()["email"] == "emp@parity.example"
    finally:
        _delete_state(db, "state-roundtrip")
        if code:
            _delete_code(db, code)
        if token:
            db.execute("DELETE FROM sessions WHERE token_hash=$1", hash_token(token))


# ---- slice 698-761: admin_put ----


def test_admin_put_updates_config_trims_and_masks_secret(client, db, as_):
    with _config(db, enabled=False, client_id="", client_secret="", allowed_domains=[]):
        r = client.put("/api/v1/admin/oauth", headers=as_("admin"), json={
            "enabled": True,
            "client_id": "  parity-client  ",
            "client_secret": "  top-secret  ",
            "allowed_domains": [" @Parity.Example ", "@@SAPLIND.COM", "", " @ "],
        })
        assert r.status_code == 200, r.text
        assert r.json() == {"provider": "google", "enabled": True, "client_id": "parity-client",
                            "has_secret": True, "allowed_domains": ["parity.example", "saplind.com"]}
        assert "top-secret" not in r.text
        row = db.fetch_one("SELECT client_secret FROM oauth_config WHERE id = true")
        assert row["client_secret"] == "top-secret"


def test_admin_put_blank_secret_keeps_existing_and_empty_body_is_noop(client, db, as_):
    with _config(db, enabled=True, client_id="cid", client_secret="keep-me", allowed_domains=[]):
        before = db.fetch_one("SELECT updated_at FROM oauth_config WHERE id = true")["updated_at"]
        r = client.put("/api/v1/admin/oauth", headers=as_("admin"), json={"client_secret": "   "})
        assert r.status_code == 200 and r.json()["has_secret"] is True
        r = client.put("/api/v1/admin/oauth", headers=as_("admin"), json={})
        assert r.status_code == 200 and r.json()["client_id"] == "cid"
        row = db.fetch_one(
            "SELECT client_secret, updated_at FROM oauth_config WHERE id = true")
        assert row["client_secret"] == "keep-me"
        assert row["updated_at"] == before


def test_admin_put_gates(client, db, as_):
    assert client.put("/api/v1/admin/oauth", json={}).status_code == 401
    r = client.put("/api/v1/admin/oauth", headers=as_("emp"), json={"enabled": True})
    assert r.status_code == 403 and r.json() == {"error": "admin only"}
    r = client.put("/api/v1/admin/oauth", headers=as_("agent"), json={"enabled": True})
    assert r.status_code == 403
    # cookie-auth admin PUT without Origin is CSRF-blocked before the handler
    r = client.put("/api/v1/admin/oauth", headers={"cookie": "itms_session=" + "a" * 64}, json={})
    assert r.status_code == 403 and r.json() == {"error": "cross-origin request blocked"}


def test_admin_put_clear_domains_and_disable(client, db, as_):
    with _config(db, enabled=True, client_id="cid", client_secret="s",
                 allowed_domains=["parity.example"]):
        r = client.put("/api/v1/admin/oauth", headers=as_("admin"),
                       json={"allowed_domains": [], "enabled": False})
        assert r.status_code == 200, r.text
        assert r.json()["allowed_domains"] == [] and r.json()["enabled"] is False
