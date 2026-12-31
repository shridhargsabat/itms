import pytest
from starlette.requests import Request

from itms.errors import AppError
from itms.routes.auth import (
    SESSION_COOKIE,
    cookie_value,
    session_clear_cookie,
    session_set_cookie,
    session_token,
)


def _request(headers=None):
    raw = [(k.lower().encode(), v.encode()) for k, v in (headers or [])]
    return Request({"type": "http", "method": "GET", "path": "/", "headers": raw})


# ---- slice 31-79: session cookies (wave2a_tests) ----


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
        cookie_value(_request([("cookie", "a=1; itms_session=tok2; b=3")]), SESSION_COOKIE) == "tok2"
    )
    multi = _request([("cookie", "a=1"), ("cookie", "itms_session=tok3; b=2")])
    assert cookie_value(multi, SESSION_COOKIE) == "tok3"
    assert cookie_value(_request([("cookie", "a=1; b=2")]), SESSION_COOKIE) is None
    assert cookie_value(_request([("cookie", "itms_session=")]), SESSION_COOKIE) is None
    assert cookie_value(_request(), SESSION_COOKIE) is None
    assert cookie_value(_request([("cookie", "itms_session2=x")]), SESSION_COOKIE) is None


def test_session_token_prefers_bearer_then_cookie_then_401():
    both = _request([("authorization", "Bearer bearer-tok"), ("cookie", "itms_session=cookie-tok")])
    assert session_token(both) == "bearer-tok"
    assert session_token(_request([("cookie", "itms_session=cookie-tok")])) == "cookie-tok"
    with pytest.raises(AppError) as exc:
        session_token(_request())
    assert exc.value.status == 401
    malformed = _request([("authorization", "Basic xyz"), ("cookie", "itms_session=cookie-tok")])
    assert session_token(malformed) == "cookie-tok"
