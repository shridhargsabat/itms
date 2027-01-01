"""Drive Rust and Python with the same requests and compare.

  dual    both services now (the gate)
  record  Rust only  -> parity/golden/<module>.json
  replay  Python only, against golden (fast inner loop; skips "live_only" steps)
"""
import argparse
import base64
import hashlib
import json
import os
import re
import subprocess
import sys
import threading
import time
import urllib.parse
from datetime import UTC, datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import httpx
import psycopg

HERE = Path(__file__).resolve().parent
MIGRATIONS = os.environ.get("MIGRATIONS_DIR", str(HERE.parent / "migrations"))
ADMIN_URL = os.environ.get("PARITY_PG_URL", "postgres://itms:itms@127.0.0.1:55432/postgres")
RUST_IMAGE = os.environ.get("PARITY_RUST_IMAGE", "ghcr.io/shridhargsabat/itms-backend:itms-3479a306")
TOKENS = {"admin": "a" * 64, "agent": "b" * 64, "emp": "c" * 64, "other": "d" * 64}
HEADERS = ("content-type", "x-total-count", "content-disposition", "location", "set-cookie")
SERVICE_ENV = {
    "INTAKE_TOKEN": "parity-intake", "INTAKE_SENDER_ALLOWLIST": "@parity.example",
    "DEMO_LOGIN_ENABLED": "true", "DEMO_LOGIN_EMAIL": "demo@itms.local", "OPENCODE_GO_API_KEY": "",
}

_UUID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", re.IGNORECASE)
_TS = re.compile(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3}|\.\d{6})?Z")
_HEX = re.compile(r"\b[0-9a-f]{64}\b")
_HEX48 = re.compile(r"\b[0-9a-f]{48}\b")  # oauth state nonces (24 random bytes)

# Mock IdP for the oauth module (never the real Google endpoints): the
# authorization code selects the identity, encoded in the bearer token
# "mock-<code>". code-bad* is rejected at the token endpoint.
_MOCK_IDENTITIES = {
    "code-emp": {"email": "emp@parity.example", "email_verified": True, "name": "Eve Employee"},
    "code-inactive": {"email": "inactive@parity.example", "email_verified": True, "name": "Ina Inactive"},
    "code-unverified": {"email": "emp@parity.example", "email_verified": False},
    "code-noemail": {},
    "code-foreign": {"email": "ext@other.example", "email_verified": True, "name": "Ext"},
    "code-unknown": {"email": "new@saplind.com", "email_verified": True, "name": "New Person"},
    "code-jit": {"email": "jit@parity.example", "email_verified": True, "name": "JIT Parity"},
    "code-jit2": {"email": "jit2@saplind.com", "email_verified": True, "name": "JIT Two"},
}
_mock_idp_port = None


class _MockIdP(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def _json(self, status, obj):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if self.path.split("?")[0].endswith("/token"):
            form = urllib.parse.parse_qs(self.rfile.read(int(self.headers.get("content-length", 0))).decode())
            code = form.get("code", [""])[0]
            if code.startswith("bad"):
                return self._json(400, {"error": "invalid_grant"})
            return self._json(200, {"access_token": f"mock-{code}", "token_type": "Bearer"})
        return self._json(404, {})

    def do_GET(self):
        if self.path.split("?")[0].endswith("/userinfo"):
            code = self.headers.get("Authorization", "").removeprefix("Bearer mock-")
            ident = _MOCK_IDENTITIES.get(code)
            if ident is None:
                return self._json(404, {"error": "not_found"})
            return self._json(200, ident)
        return self._json(404, {})


def mock_idp_port():
    global _mock_idp_port
    if _mock_idp_port is None:
        # Fixed port (not ephemeral): the recorded golden embeds the auth
        # redirect URL, so record/replay runs must see the same port.
        server = ThreadingHTTPServer(("127.0.0.1", 18765), _MockIdP)
        _mock_idp_port = server.server_address[1]
        threading.Thread(target=server.serve_forever, daemon=True).start()
    return _mock_idp_port


# Mock LLM provider for the ai module (never the real OpenCode endpoint): a
# chat-completions request whose messages carry the parity-llm-ok sentinel
# gets a fixed completion; anything else is rejected with a provider 400,
# which both stacks map to the same 502. The sentinel is selected by the
# scenario step text, so one service env serves both the 200 success shape
# and the provider-failure steps; the not-configured 503 path stays covered
# by the ported unit tests (tests/test_ai.py).
class _MockLlm(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def _json(self, status, obj):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get("content-length", 0)))
        if b"parity-llm-ok" in raw:
            return self._json(200, {"choices": [{"message": {"content": "Please fix INC-1001."}}]})
        return self._json(400, {"error": {"message": "mock provider rejects (parity harness)"}})


_mock_llm_port = None


def mock_llm_port():
    global _mock_llm_port
    if _mock_llm_port is None:
        # Fixed port (not ephemeral): deterministic across record/replay runs.
        server = ThreadingHTTPServer(("127.0.0.1", 18766), _MockLlm)
        _mock_llm_port = server.server_address[1]
        threading.Thread(target=server.serve_forever, daemon=True).start()
    return _mock_llm_port


class Norm:
    """Volatile values -> placeholders. UUIDs are numbered by first sight, so a wrong link still differs."""

    def __init__(self):
        self.ids = {}

    def __call__(self, v):
        if isinstance(v, str):
            v = _HEX.sub("<hex64>", v)
            v = _HEX48.sub("<hex48>", v)
            v = _UUID.sub(lambda m: f"<uuid:{self.ids.setdefault(m[0].lower(), len(self.ids) + 1)}>", v)
            return _TS.sub("<ts>", v)
        if isinstance(v, list):
            return [self(x) for x in v]
        if isinstance(v, dict):
            return {self(k): self(v[k]) for k in sorted(v)}
        return v


def diff(a, b, p="$"):
    if type(a) is not type(b):
        return [f"{p}: rust={a!r} python={b!r}"]
    if isinstance(a, dict):
        out = [f"{p}.{k}: only in {'rust' if k in a else 'python'}" for k in sorted(a.keys() ^ b.keys())]
        return out + [d for k in sorted(a.keys() & b.keys()) for d in diff(a[k], b[k], f"{p}.{k}")]
    if isinstance(a, list):
        if len(a) != len(b):
            return [f"{p}: length rust={len(a)} python={len(b)}"]
        return [d for i, (x, y) in enumerate(zip(a, b)) for d in diff(x, y, f"{p}[{i}]")]
    return [] if a == b else [f"{p}: rust={a!r} python={b!r}"]


def expect_diffs(steps, got, want):
    """Replay-mode `expect` check. One line per step whose golden or Python
    status departs from the scenario's declared expectation, so a stale
    golden (recorded 401 where the scenario expects 200) fails even when
    Python faithfully reproduces the golden. Steps absent from `want`
    (live_only) and steps without `expect` are skipped."""
    out = []
    for s in steps:
        name, exp = s["name"], s.get("expect")
        if exp is None or name not in want:
            continue
        g, p = want[name]["status"], got[name]["status"]
        if g != exp or p != exp:
            out.append(f"{name}: expect={exp} golden={g} python={p}")
    return out


def _db_url(name):
    return ADMIN_URL.rsplit("/", 1)[0] + "/" + name


def _admin(*stmts):
    with psycopg.connect(ADMIN_URL, autocommit=True) as c:
        for s in stmts:
            c.execute(s)


def _hostile_tz():
    """A zone whose date differs from UTC right now, to expose any session that isn't pinned to UTC."""
    return "Pacific/Kiritimati" if datetime.now(UTC).hour >= 10 else "Etc/GMT+12"


class Service:
    def __init__(self, kind, db, port, module):
        self.kind, self.port, self.name = kind, port, f"itms-parity-{kind}-{module}"
        idp = f"http://127.0.0.1:{mock_idp_port()}"
        env = {**SERVICE_ENV, "DATABASE_URL": _db_url(db), "PORT": str(port),
               "GOOGLE_OAUTH_AUTH_URL": f"{idp}/auth", "GOOGLE_OAUTH_TOKEN_URL": f"{idp}/token",
               "GOOGLE_OAUTH_USERINFO_URL": f"{idp}/userinfo"}
        if module == "ai":  # mock LLM provider; other modules keep the unset-key 503 gate
            env["OPENCODE_GO_API_KEY"] = "parity-mock-key"
            env["LLM_ENDPOINT"] = f"http://127.0.0.1:{mock_llm_port()}/v1/chat/completions"
        if kind == "rust":
            subprocess.run(["docker", "rm", "-f", self.name], check=False, capture_output=True)
            args = [x for k, v in env.items() for x in ("-e", f"{k}={v}")]
            subprocess.run(["docker", "run", "-d", "--name", self.name, "--network", "host", *args, RUST_IMAGE],
                           check=True, capture_output=True)
        else:
            updir = f"/tmp/{self.name}"
            os.makedirs(updir, exist_ok=True)
            self.log = open(f"/tmp/{self.name}.log", "w")  # noqa: SIM115 -- fd stays open for the child
            self.proc = subprocess.Popen([sys.executable, "-m", "itms"], cwd=HERE.parent, stdout=self.log,
                                         stderr=subprocess.STDOUT,
                                         env={**os.environ, **env, "UPLOAD_DIR": updir, "MIGRATIONS_DIR": MIGRATIONS})
        self.base = f"http://127.0.0.1:{port}"

    def _dump_logs(self, tail=80):
        """Last log lines for a failed leg, captured before the evidence is deleted."""
        try:
            if self.kind == "rust":
                r = subprocess.run(["docker", "logs", "--tail", str(tail), self.name],
                                   capture_output=True, text=True, timeout=30, check=False)
                text = (r.stderr or "") + (r.stdout or "")
            else:
                self.log.flush()
                text = Path(self.log.name).read_text(errors="replace")
                text = "\n".join(text.splitlines()[-tail:])
        except Exception as e:  # noqa: BLE001 - diagnostics must never mask the real failure
            print(f"  {self.name}: could not capture logs ({e!r})", file=sys.stderr)
            return
        if text.strip():
            print(f"--- {self.name} log (tail) ---\n{text}--- end {self.name} log ---", file=sys.stderr)

    def __enter__(self):
        for _ in range(120):
            try:
                if httpx.get(self.base + "/api/v1/readyz").status_code == 200:
                    return self
            except httpx.TransportError:
                pass
            time.sleep(0.25)
        self._dump_logs()
        self.__exit__()
        raise SystemExit(f"{self.name} never became ready")

    def __exit__(self, exc_type=None, *_):
        if exc_type is not None:
            self._dump_logs()
        if self.kind == "rust":
            subprocess.run(["docker", "rm", "-f", self.name], check=False, capture_output=True)
        else:
            self.proc.terminate()
            try:
                self.proc.wait(15)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(15)
            self.log.close()


def template(boot):
    """Seeded template, migrated by `boot`. With boot='rust', Python must accept sqlx's own rows."""
    digest = hashlib.sha256()
    for f in [*sorted(Path(MIGRATIONS).glob("*.sql")), HERE / "seed.sql"]:
        digest.update(f.read_bytes())
    name = f"itms_tpl_{boot}_{digest.hexdigest()[:12]}"
    with psycopg.connect(ADMIN_URL, autocommit=True) as c:
        if c.execute("SELECT 1 FROM pg_database WHERE datname = %s", (name,)).fetchone():
            return name
    tmp = name + "_tmp"
    _admin(f"DROP DATABASE IF EXISTS {tmp} WITH (FORCE)", f"CREATE DATABASE {tmp}")
    with Service(boot, tmp, 18099, "template"):
        pass
    with psycopg.connect(_db_url(tmp), autocommit=True, options="-c TimeZone=UTC") as c:
        c.execute((HERE / "seed.sql").read_text())
    _admin(f"ALTER DATABASE {tmp} RENAME TO {name}")
    return name


def _sub(v, vars_):
    if isinstance(v, str):
        whole = re.fullmatch(r"\{\{(\w+)\}\}", v)
        return vars_[whole[1]] if whole else re.sub(r"\{\{(\w+)\}\}", lambda m: str(vars_[m[1]]), v)
    if isinstance(v, list):
        return [_sub(x, vars_) for x in v]
    if isinstance(v, dict):
        return {k: _sub(x, vars_) for k, x in v.items()}
    return v


def _dig(v, path):
    for p in path.split("."):
        v = v[int(p)] if isinstance(v, list) else v[p]
    return v


def play(base, steps):
    norm, vars_, out = Norm(), {}, {}
    # No keep-alive reuse: hyper closes the pooled connection after responses whose
    # request body was never consumed (auth/malformed rejections), and reusing that
    # half-closed connection races the server's FIN -> RemoteProtocolError mid-scenario.
    # A fresh connection per step is deterministic and changes nothing on the wire
    # that the diff compares (status/selected headers/body only).
    limits = httpx.Limits(max_keepalive_connections=0)
    with httpx.Client(base_url=base, timeout=60, follow_redirects=False, limits=limits) as c:
        for s in steps:
            headers = {k: str(_sub(v, vars_)) for k, v in s.get("headers", {}).items()}
            if "as" in s:
                headers["authorization"] = f"Bearer {TOKENS[s['as']]}"
            if "cookie_as" in s:
                headers["cookie"] = f"itms_session={TOKENS[s['cookie_as']]}"
            kw = {}
            if "json" in s:
                kw["json"] = _sub(s["json"], vars_)
            if "raw" in s:
                kw["content"] = _sub(s["raw"], vars_).encode()
            if "file" in s:
                f = s["file"]
                data = base64.b64decode(f["base64"]) if "base64" in f else f["text"].encode()
                kw["files"] = {f.get("field", "file"): (f["name"], data, f["type"])}
            path = _sub(s["path"], vars_)
            try:
                r = c.request(s["method"], path, headers=headers, **kw)
            except httpx.TransportError as e:
                raise RuntimeError(
                    f"step {s['name']!r} ({s['method']} {path}) failed against {base}: {e!r}") from e
            ct = r.headers.get("content-type", "")
            if ct.startswith("application/json"):
                body = r.json()
                for var, path in s.get("save", {}).items():
                    vars_[var] = _dig(body, path)
                if "sort_by" in s:
                    body = sorted(body, key=lambda x: str(x[s["sort_by"]]))
            elif ct.startswith("text/plain") and r.status_code in (400, 413, 415, 422):
                body = "<axum rejection>"
            elif ct.startswith("text/"):
                body = r.text
            else:
                body = f"sha256:{hashlib.sha256(r.content).hexdigest()}" if r.content else None
            body = norm(body)
            for ig in s.get("ignore", []):  # {"path": "a.b", "why": "..."}
                *parents, last = ig["path"].split(".")
                assert ig["why"]
                (_dig(body, ".".join(parents)) if parents else body)[last] = "<ignored>"
            out[s["name"]] = {"status": r.status_code,
                              "headers": {h: norm(r.headers[h]) for h in HEADERS if h in r.headers}, "body": body}
    return out


def run_module(module, mode, index, tpl):
    sc = json.loads((HERE / "scenarios" / f"{module}.json").read_text())
    names = [s["name"] for s in sc["steps"]]
    assert len(names) == len(set(names)), "step names must be unique"
    golden = HERE / "golden" / f"{module}.json"
    results, errors = {}, {}
    for off, kind in enumerate({"dual": ("rust", "python"), "record": ("rust",), "replay": ("python",)}[mode]):
        db = f"itms_p_{kind}_{module}"
        try:
            _admin(f"DROP DATABASE IF EXISTS {db} WITH (FORCE)", f"CREATE DATABASE {db} TEMPLATE {tpl}",
                   f"ALTER DATABASE {db} SET timezone TO '{_hostile_tz()}'")
            with psycopg.connect(_db_url(db), autocommit=True, options="-c TimeZone=UTC") as c:
                for stmt in sc.get("setup_sql", []):
                    c.execute(stmt)
            with Service(kind, db, 18100 + index * 2 + off, module) as svc:
                results[kind] = play(svc.base, sc["steps"])
        except (Exception, SystemExit) as e:  # noqa: BLE001 - isolate this leg; the other leg/modules still run
            errors[kind] = f"{type(e).__name__}: {e}"
            print(f"  {module}/{kind} ERROR {errors[kind]}", file=sys.stderr)
        finally:
            try:
                _admin(f"DROP DATABASE IF EXISTS {db} WITH (FORCE)")
            except Exception as e:  # noqa: BLE001 - cleanup failure is reported, never fatal
                print(f"  {module}/{kind} cleanup DROP DATABASE failed: {e!r}", file=sys.stderr)
    if errors:
        print(f"{module}: ERROR ({', '.join(f'{k} leg: {v}' for k, v in errors.items())})", flush=True)
        return 1
    if mode == "record":
        live = {s["name"] for s in sc["steps"] if s.get("live_only")}
        golden.parent.mkdir(exist_ok=True)
        kept = {k: v for k, v in results["rust"].items() if k not in live}
        golden.write_text(json.dumps(kept, indent=1, ensure_ascii=False, sort_keys=True) + "\n")
        print(f"{module}: recorded {len(kept)} steps")
        return 0
    want = results["rust"] if mode == "dual" else json.loads(golden.read_text())
    bad = 0
    for name, w in want.items():
        for d in diff(w, results["python"][name]):
            bad += 1
            print(f"  {module}/{name} {d}")
    if mode == "replay":
        for d in expect_diffs(sc["steps"], results["python"], want):
            bad += 1
            print(f"  {module}/{d}")
    print(f"{module}: {len(want)} steps, {bad} diffs", flush=True)
    return bad


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["dual", "record", "replay"])
    ap.add_argument("modules", nargs="*")
    a = ap.parse_args()
    every = sorted(p.stem for p in (HERE / "scenarios").glob("*.json"))
    tpl = template("python" if a.mode == "replay" else "rust")
    bad = 0
    for m in a.modules or every:
        try:
            bad += run_module(m, a.mode, every.index(m), tpl)
        except Exception as e:  # noqa: BLE001 - one bad module must not abort the rest of the set
            bad += 1
            print(f"{m}: ERROR {type(e).__name__}: {e}", file=sys.stderr)
    sys.exit(1 if bad else 0)
