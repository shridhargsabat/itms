"""Parity harness isolation: one crashed leg must not abort the module or the run.

These tests fake Service/psycopg/httpx -- no docker or Postgres involved.
"""
import copy
import json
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


def _res(status):
    return {"status": status, "headers": {}, "body": None}


def test_expect_diffs_flags_stale_golden_even_when_python_matches():
    steps = [{"name": "list emp", "expect": 200}]
    assert run.expect_diffs(steps, {"list emp": _res(401)}, {"list emp": _res(401)}) == [
        "list emp: expect=200 golden=401 python=401"]


def test_expect_diffs_flags_python_drift_and_passes_clean():
    steps = [{"name": "a", "expect": 200}, {"name": "b", "expect": 400}]
    want = {"a": _res(200), "b": _res(400)}
    assert run.expect_diffs(steps, want, want) == []
    assert run.expect_diffs(steps, {"a": _res(500), "b": _res(400)}, want) == [
        "a: expect=200 golden=200 python=500"]


def test_expect_diffs_skips_live_only_and_unexpected_steps():
    steps = [{"name": "live", "expect": 200}, {"name": "plain"}]
    want = {"plain": _res(999)}  # live absent from golden; plain has no expect
    assert run.expect_diffs(steps, {"live": _res(500), "plain": _res(999)}, want) == []


def _golden_ai():
    return json.loads((run.HERE / "golden" / "ai.json").read_text())


def test_replay_run_counts_expect_mismatch_on_top_of_diff(monkeypatch):
    _patch(monkeypatch)
    golden = _golden_ai()
    scenario = json.loads((run.HERE / "scenarios" / "ai.json").read_text())
    step = next(s for s in scenario["steps"] if "expect" in s and s["name"] in golden)

    def play(_base, _steps):
        out = copy.deepcopy(golden)
        out[step["name"]]["status"] = 999
        return out

    monkeypatch.setattr(run, "play", play)
    # 1 body/status diff (golden vs python) + 1 expect mismatch.
    assert run.run_module("ai", "replay", 0, "tpl") == 2


def test_replay_run_clean_when_python_reproduces_golden(monkeypatch):
    _patch(monkeypatch)
    monkeypatch.setattr(run, "play", lambda _b, _s: copy.deepcopy(_golden_ai()))
    assert run.run_module("ai", "replay", 0, "tpl") == 0
