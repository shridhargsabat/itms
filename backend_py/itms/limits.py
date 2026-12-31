import threading
import time

from itms.errors import AppError

WINDOW = 900


class Attempts:
    """AppState.login_attempts. Correct only with a single process."""

    def __init__(self) -> None:
        self._hits: dict[str, list[float]] = {}
        self._lock = threading.Lock()

    def hit(self, key: str, limit: int, window: float, now: float | None = None, extend: bool = False) -> bool:
        now = time.monotonic() if now is None else now
        with self._lock:
            q = [t for t in self._hits.get(key, ()) if now - t < window]
            ok = len(q) < limit
            if ok or extend:
                q.append(now)
            self._hits[key] = q
            return ok

    def clear(self, key: str) -> None:
        with self._lock:
            self._hits.pop(key, None)

    def public(self, key: str) -> None:
        if not self.hit(key, 10, WINDOW):
            raise AppError(429, "too many login attempts — try again in 15 minutes")

    def account(self, email: str) -> None:
        if not self.hit(f"acct:{email}", 5, WINDOW, extend=True):  # hammering extends the lockout
            raise AppError(429, "too many login attempts for this account — try again in 15 minutes")

    def token_gate(self, key: str) -> None:
        if not self.hit(key, 60, 60):
            raise AppError(429, "too many requests — try again shortly")
