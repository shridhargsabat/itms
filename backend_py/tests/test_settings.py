import pytest
from itms.settings import Settings


@pytest.mark.parametrize("raw,on", [("true", True), ("TRUE", False), ("1", False), ("", False), (None, False)])
def test_demo_gate_is_default_deny_exact_true_only(monkeypatch, raw, on):
    monkeypatch.setenv("DATABASE_URL", "postgres://u:***@h/d")
    monkeypatch.delenv("DEMO_LOGIN_ENABLED", raising=False)
    if raw is not None:
        monkeypatch.setenv("DEMO_LOGIN_ENABLED", raw)
    s = Settings.from_env()
    assert s.demo_login_enabled is on
    assert "sekret" not in repr(s)
