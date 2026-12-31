import math
import uuid
from typing import Any

from itms.db import Sql, jsonb


def audit(q, actor: uuid.UUID | None, action: str, target_type: str, target_id: uuid.UUID, diff: Any) -> None:
    q.execute("INSERT INTO audit_logs (actor_id, action, target_type, target_id, diff) VALUES ($1, $2, $3, $4, $5)",
              actor, action, target_type, target_id, jsonb(diff))


def page_params(limit: int | None, offset: int | None) -> tuple[int | None, int]:
    return (None if limit is None else max(1, min(500, limit))), max(0, offset or 0)


def push_pagination(q: Sql, limit: int | None, offset: int) -> None:
    if limit is not None:
        q.push(" LIMIT ").bind(limit)
        if offset > 0:
            q.push(" OFFSET ").bind(offset)


def total_header(total: int) -> dict[str, str]:
    return {"x-total-count": str(total)}


def escape_like(raw: str) -> str:
    return "".join("\\" + c if c in "%_\\" else c for c in raw[:200])


def csv_safe(v: str) -> str:
    v = v.lstrip("\ufeff")
    return "'" + v if v.startswith(("=", "+", "-", "@", "\t", "\r")) else v


def rround(x: float) -> int:
    """Rust f64::round: half away from zero. Python round() is half-to-even."""
    a = abs(x)
    f = math.floor(a)
    n = f + (1 if a - f >= 0.5 else 0)
    return n if x >= 0 else -n


def content_disposition(filename: str) -> str:
    """Rust falls back to a bare 'attachment' when the name is not visible ASCII."""
    name = filename.replace('"', "_")
    ok = all(c == "\t" or " " <= c <= "~" for c in name)
    return f'attachment; filename="{name}"' if ok else "attachment"


def normalize_currency(code: str | None) -> str:
    return (code or "").strip().upper() or "INR"


def _group_in(d: str) -> str:
    if len(d) <= 3:
        return d
    head, groups = d[:-3], []
    while head:
        groups.insert(0, head[-2:])
        head = head[:-2]
    return ",".join(groups) + "," + d[-3:]


def format_amount(n: float, indian: bool) -> str:
    cents = rround(n * 100)
    whole, frac = divmod(abs(cents), 100)
    out = ("-" if cents < 0 else "") + (_group_in(str(whole)) if indian else f"{whole:,}")
    return out if frac == 0 else out + "." + f"{frac:02d}".rstrip("0")


def format_money(n: float, currency: str | None = None) -> str:
    code = normalize_currency(currency)
    sign = "-" if rround(n * 100) < 0 else ""
    return sign + {"INR": "₹", "USD": "$"}.get(code, code + " ") + format_amount(abs(n), code != "USD")
