"""Parity harness isolation: one crashed leg must not abort the module or the run.

These tests fake Service/psycopg/httpx -- no docker or Postgres involved.
"""
from typing import ClassVar

from parity import run


class _FakeConn:
    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False

    def execute(self, *_):
        return self


class _FakeService:
    """kind='rust' crashes on enter; the python leg plays normally."""

    played: ClassVar[list] = []

    def __init__(self, kind, db, port, module):
        self.kind, self.base = kind, f"http://127.0.0.1:{port}"

    def __enter__(self):
        if self.kind == "rust":
            raise RuntimeError("Server disconnected without sending a response.")
        return self

    def __exit__(self, *_):
        return False


def _fake_steps_result(base, steps):
    _FakeService.played.append(base)
    return {s["name"]: {"status": 200, "headers": {}, "body": None} for s in steps}


def _patch(monkeypatch):
    _FakeService.played = []
    admin_calls = []
    monkeypatch.setattr(run, "_admin", lambda *stmts: admin_calls.extend(stmts))
    monkeypatch.setattr(run.psycopg, "connect", lambda *a, **kw: _FakeConn())
    monkeypatch.setattr(run, "Service", _FakeService)
    monkeypatch.setattr(run, "play", _fake_steps_result)
    return admin_calls


def test_crashed_rust_leg_is_isolated_and_db_dropped(monkeypatch):
    admin_calls = _patch(monkeypatch)
    assert run.run_module("ai", "dual", 0, "tpl") == 1  # error counts, does not raise
    assert _FakeService.played, "python leg must still run after the rust leg crashes"
    drops = [s for s in admin_calls if s.startswith("DROP DATABASE IF EXISTS itms_p_rust_ai")]
    creates = [s for s in admin_calls if s.startswith("DROP DATABASE IF EXISTS itms_p_python_ai")]
    assert drops and creates  # cleanup DROP runs even for the crashed leg (finally)


def test_never_ready_leg_is_isolated(monkeypatch):
    admin_calls = _patch(monkeypatch)

    class _NeverReady(_FakeService):
        def __enter__(self):
            if self.kind == "rust":
                raise SystemExit("itms-parity-rust-ai never became ready")
            return self

    monkeypatch.setattr(run, "Service", _NeverReady)
    assert run.run_module("ai", "dual", 0, "tpl") == 1
    assert _FakeService.played  # python leg still attempted
    assert any(s.startswith("DROP DATABASE IF EXISTS itms_p_rust_ai") for s in admin_calls)


def test_play_disables_keepalive_reuse(monkeypatch):
    captured = {}

    class _Resp:
        status_code = 200
        headers: ClassVar[dict] = {"content-type": "application/json"}
        content = b'{"ok": true}'
        text = '{"ok": true}'

        def json(self):
            return {"ok": True}

    class _Client:
        def __init__(self, **kw):
            captured.update(kw)

        def __enter__(self):
            return self

        def __exit__(self, *_):
            return False

        def request(self, method, path, **kw):
            return _Resp()

    monkeypatch.setattr(run.httpx, "Client", _Client)
    out = run.play("http://127.0.0.1:18100", [{"name": "s1", "method": "GET", "path": "/x"}])
    assert out["s1"]["status"] == 200
    assert captured["limits"].max_keepalive_connections == 0
