"""In-memory rate limits (per process). Enough for a single-instance deployment; with several workers or
machines each keeps its own counters, so put a shared limiter (e.g. Redis or the reverse proxy) in front."""
from __future__ import annotations

import hashlib
import threading
import time
from collections import deque


class SlidingWindow:
    def __init__(self) -> None:
        self._hits: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    def hit(self, key: str, limit: int, window_seconds: float, *, record: bool = True) -> float:
        """Count one hit. Returns 0 if allowed, else seconds until the next hit would be allowed."""
        now = time.monotonic()
        with self._lock:
            hits = self._hits.setdefault(key, deque())
            while hits and hits[0] <= now - window_seconds:
                hits.popleft()
            if len(hits) >= limit:
                return max(0.1, hits[0] + window_seconds - now)
            if record:
                hits.append(now)
            if len(self._hits) > 50_000:  # bound memory: drop idle keys
                for k in [k for k, v in self._hits.items() if not v][:10_000]:
                    self._hits.pop(k, None)
            return 0.0

    def count(self, key: str, window_seconds: float) -> int:
        now = time.monotonic()
        with self._lock:
            hits = self._hits.get(key)
            return sum(1 for t in hits if t > now - window_seconds) if hits else 0

    def reset(self, key: str | None = None) -> None:
        with self._lock:
            if key is None:
                self._hits.clear()
            else:
                self._hits.pop(key, None)


limiter = SlidingWindow()

# bucket -> (limit, window seconds, keyed by "ip" or "user")
LIMITS: dict[str, tuple[int, int, str]] = {
    "login": (20, 60, "ip"),
    "register": (10, 3600, "ip"),
    "refresh": (30, 60, "ip"),
    "ai": (20, 60, "user"),  # each AI turn can make several LLM calls
    "execute": (120, 60, "user"),  # outbound requests (send, replay)
    "run": (10, 60, "user"),  # collection runs (each up to 1000 requests)
    "import": (20, 60, "user"),
    "mock": (300, 60, "ip"),  # public mock server calls
}


def bucket_for(method: str, path: str) -> str | None:
    if path.startswith("/mock/"):
        return "mock"
    if method != "POST":
        return None
    if path in {"/api/v1/auth/login", "/api/v1/auth/change-password", "/api/v1/auth/delete-account"}:
        return "login"  # every endpoint that checks a password shares the sign-in limit
    if path == "/api/v1/auth/register":
        return "register"
    if path == "/api/v1/auth/refresh":
        return "refresh"
    if path.startswith("/api/v1/ai/"):
        return "ai"
    if path.endswith("/execute") or path.endswith("/replay"):
        return "execute"
    if path.startswith("/api/v1/collections/") and path.endswith("/run"):
        return "run"
    if path.startswith("/api/v1/import"):
        return "import"
    return None


FAILED_LOGIN_LIMIT = 5
FAILED_LOGIN_WINDOW = 15 * 60


def email_key(email: str) -> str:
    return "failed-login:" + hashlib.sha256(email.strip().lower().encode()).hexdigest()
