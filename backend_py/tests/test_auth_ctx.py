import pytest
from starlette.requests import Request

from itms import role_tiers
from itms.auth_ctx import (
    SESSION_COOKIE,
    auth_source,
    client_ip_from,
    cookie_value,
    csrf_ok,
    session_clear_cookie,
    session_set_cookie,
    session_token,
)
from itms.errors import AppError
from itms.limits import Attempts

T, H = "172.18.0.0/16", "itms.example"


@pytest.mark.parametrize("peer,xff,trusted,want", [
    ("172.18.0.5", "6.6.6.6, 9.9.9.9, 172.18.0.2", T, "9.9.9.9"),
    ("8.8.8.8", "1.1.1.1", T, "8.8.8.8"),
    ("172.18.0.5", "1.1.1.1", "", "172.18.0.5"),
    ("172.18.0.5", "junk,,", T, "172.18.0.5"),
    ("172.18.0.5", "172.18.0.9", T, "172.18.0.5"),
    ("172.18.0.5", "1.1.1.1", "172.18.0.0/33", "172.18.0.5"),
    (None, None, "", "unknown"),
])
def test_rightmost_untrusted_walk(peer, xff, trusted, want):
    assert client_ip_from(peer, xff, trusted) == want


@pytest.mark.parametrize("method,src,origin,referer,host,ok", [
    ("POST", "cookie", "https://itms.example", None, H, True),
    ("POST", "cookie", "https://itms.example:443", None, H, True),
    ("POST", "cookie", "https://itms.example", None, H + ":443", True),
    ("POST", "cookie", None, "https://itms.example/a/b", H, True),
    ("POST", "cookie", "null", None, H, False),
    ("POST", "cookie", None, None, H, False),
    ("DELETE", "cookie", "https://evil.example", None, H, False),
    ("POST", "cookie", "https://itms.example@evil.example", None, H, False),
    ("POST", "bearer", None, None, H, True),
    ("GET", "cookie", None, None, H, True),
])
def test_csrf_matrix(method, src, origin, referer, host, ok):
    assert csrf_ok(method, src, origin, referer, host) is ok


def test_ip_bucket_trips_on_11th_failure():
    a = Attempts()
    assert [a.hit("ip", 10, 900, now=0) for _ in range(11)] == [True] * 10 + [False]
    assert a.hit("ip", 10, 900, now=901)


def test_account_bucket_trips_on_6th_failure_and_backs_off():
    a = Attempts()
    assert [a.hit("e", 5, 900, now=t, extend=True) for t in range(6)] == [True] * 5 + [False]
    assert not a.hit("e", 5, 900, now=900.5, extend=True)


def test_refresh_failure_clears_cache_and_returns_error(monkeypatch):
    class Dead:
        def fetch_all(self, *_):
            raise RuntimeError

    monkeypatch.setattr(role_tiers, "_cache", {"OPS": "admin"})
    assert role_tiers.is_admin("OPS")
    with pytest.raises(RuntimeError):
        role_tiers.refresh(Dead())
    assert role_tiers.tier_of("OPS") is None and role_tiers.is_admin("ADMIN")
    assert not role_tiers.is_staff("admin") and not role_tiers.is_staff("")


def _request(headers=None):
    raw = [(k.lower().encode(), v.encode()) for k, v in (headers or [])]
    return Request({"type": "http", "method": "GET", "path": "/", "headers": raw})


def test_session_cookie_is_httponly_lax_secure_with_path_and_ttl():
    v = session_set_cookie("abc123")
    assert v.startswith("itms_session=abc123;")
    for flag in ["Path=/", "HttpOnly", "SameSite=Lax", "Secure", "Max-Age=604800"]:
        assert flag in v


def test_session_clear_cookie_empties_with_zero_max_age():
    v = session_clear_cookie()
    assert v.startswith("itms_session=;")
    assert "Max-Age=0" in v
    for flag in ["Path=/", "HttpOnly", "SameSite=Lax", "Secure"]:
        assert flag in v


def test_cookie_value_parses_single_and_multi_cookie_headers():
    assert cookie_value(_request([("cookie", "itms_session=tok1")]), SESSION_COOKIE) == "tok1"
    assert (
        cookie_value(_request([("cookie", "a=1; itms_session=tok2; b=3")]), SESSION_COOKIE)
        == "tok2"
    )
    # token in a later Cookie header of a multi-header request
    multi = _request([("cookie", "a=1"), ("cookie", "itms_session=tok3; b=2")])
    assert cookie_value(multi, SESSION_COOKIE) == "tok3"
    # missing / empty -> None (empty must not become a session lookup)
    assert cookie_value(_request([("cookie", "a=1; b=2")]), SESSION_COOKIE) is None
    assert cookie_value(_request([("cookie", "itms_session=")]), SESSION_COOKIE) is None
    assert cookie_value(_request(), SESSION_COOKIE) is None
    # prefix-sibling must not match (itms_session2 != itms_session)
    assert cookie_value(_request([("cookie", "itms_session2=x")]), SESSION_COOKIE) is None


def test_auth_source_classifies_bearer_first_then_cookie():
    both = _request([("authorization", "Bearer x"), ("cookie", "itms_session=y")])
    assert auth_source(both) == "bearer"
    assert auth_source(_request([("cookie", "itms_session=y")])) == "cookie"
    # malformed Bearer falls back to cookie (mirrors session_token)
    malformed = _request([("authorization", "Basic xyz"), ("cookie", "itms_session=y")])
    assert auth_source(malformed) == "cookie"
    assert auth_source(_request()) is None


def test_session_token_prefers_bearer_then_cookie_then_401():
    both = _request([("authorization", "Bearer bearer-tok"), ("cookie", "itms_session=cookie-tok")])
    assert session_token(both) == "bearer-tok"
    assert session_token(_request([("cookie", "itms_session=cookie-tok")])) == "cookie-tok"
    with pytest.raises(AppError) as exc:
        session_token(_request())
    assert exc.value.status == 401
    malformed = _request([("authorization", "Basic xyz"), ("cookie", "itms_session=cookie-tok")])
    assert session_token(malformed) == "cookie-tok"
