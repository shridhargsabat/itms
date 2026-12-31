"""Every Rust test must exist in tests/ as test_<same name>, or be waived with a reason."""
import json
import re
import sys
from pathlib import Path

if "--help" in sys.argv:
    print(__doc__)
    sys.exit(0)

HERE = Path(__file__).resolve().parent
SRC = HERE.parents[1] / "backend" / "src"
TEST = re.compile(r"#\[(?:tokio::)?test\]\s*(?:#\[[^\]]*\]\s*)*(?:async )?fn (\w+)")
have = set(re.findall(r"def test_(\w+)", "\n".join(p.read_text() for p in (HERE.parent / "tests").glob("*.py"))))
wf = HERE / "test_waivers.json"
waived = json.loads(wf.read_text()) if wf.exists() else {}
missing_total = 0
for f in sys.argv[1:] or [str(p.relative_to(SRC)) for p in sorted(SRC.rglob("*.rs"))]:
    names = TEST.findall((SRC / f).read_text())
    missing = [n for n in names if n not in have and n not in waived]
    missing_total += len(missing)
    if names:
        print(f"{f}: {len(names) - len(missing)}/{len(names)} ported", *missing)
sys.exit(1 if missing_total else 0)
