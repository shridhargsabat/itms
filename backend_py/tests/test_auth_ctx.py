import pytest

from itms import role_tiers
from itms.auth_ctx import client_ip_from, csrf_ok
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
