"""App routes must equal routes.txt; each needs a 2xx step, plus a 401 step if protected."""
import json
import re
import sys
from pathlib import Path

from fastapi.routing import APIRoute

try:
    from itms.app import create_app
    from itms.auth_ctx import csrf_guard

    from itms.settings import Settings
except ModuleNotFoundError:
    if "--help" not in sys.argv:
        raise
    print(__doc__)
    sys.exit(0)

HERE = Path(__file__).resolve().parent
app = create_app(Settings(database_url="postgres://unused/unused"))
routes = [(m, r) for r in app.router.routes if isinstance(r, APIRoute) for m in r.methods - {"HEAD"}]
want = set((HERE / "routes.txt").read_text().split("\n")) - {""}
have = {f"{m} {r.path}" for m, r in routes}
seen = {}
for p in (HERE / "scenarios").glob("*.json"):
    for s in json.loads(p.read_text())["steps"]:
        path = re.sub(r"\{\{\w+\}\}", "x", s["path"].split("?")[0])
        for m, r in routes:  # routes are already in match order
            if m == s["method"] and r.path_regex.match(path):
                seen.setdefault(f"{m} {r.path}", set()).add(s.get("expect"))
                break
problems = [f"missing route {x}" for x in sorted(want - have)] + [f"extra route {x}" for x in sorted(have - want)]
for m, r in routes:
    key, codes = f"{m} {r.path}", seen.get(f"{m} {r.path}", set())
    if not any(c and 200 <= c < 400 for c in codes):
        problems.append(f"no success step: {key}")
    if any(d.dependency is csrf_guard for d in r.dependencies) and 401 not in codes:
        problems.append(f"no 401 step: {key}")
print(*problems, sep="\n")
print(f"{len(want & have)}/{len(want)} routes, {len(problems)} problems")
sys.exit(1 if problems else 0)
