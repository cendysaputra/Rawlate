"""API guard middleware."""

from __future__ import annotations

import json
import logging
import re
import secrets
import threading
import time
from collections import deque
from typing import Any, Literal

from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.config import Settings

logger = logging.getLogger(__name__)

KeyStatus = Literal["ok", "unset", "invalid"]
OPEN_PATHS = frozenset({"/health"})
DOCS_PATHS = frozenset({"/docs", "/redoc", "/openapi.json", "/docs/oauth2-redirect"})
FAILURE_WINDOW_SECONDS = 300.0
MAX_TRACKED_CLIENTS = 10_000
# Multipart overhead
BODY_OVERHEAD_BYTES = 1024 * 1024
SMALL_BODY_BYTES = 1024 * 1024
# New job, or more pages for one
UPLOAD_PATH_RE = re.compile(r"/jobs(/[^/]+/pages)?")


def key_status(settings: Settings, provided: str | None) -> KeyStatus:
    if not settings.api_key_usable:
        return "unset"
    # Compare bytes
    if not provided or not secrets.compare_digest(provided.encode("utf-8"), settings.api_key.encode("utf-8")):
        return "invalid"
    return "ok"


class FailureLimiter:
    """Wrong-key limiter."""

    def __init__(self, max_failures: int, window: float = FAILURE_WINDOW_SECONDS) -> None:
        self.max_failures = max_failures
        self.window = window
        self._failures: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    def _recent(self, client: str, now: float) -> deque[float]:
        hits = self._failures.get(client)
        if hits is None:
            return deque()
        while hits and now - hits[0] > self.window:
            hits.popleft()
        if not hits:
            del self._failures[client]
        return hits

    def retry_after(self, client: str) -> int:
        """Seconds blocked."""
        now = time.monotonic()
        with self._lock:
            hits = self._recent(client, now)
            if len(hits) < self.max_failures:
                return 0
            return max(1, int(self.window - (now - hits[0])) + 1)

    def record(self, client: str) -> None:
        now = time.monotonic()
        with self._lock:
            if client not in self._failures and len(self._failures) >= MAX_TRACKED_CLIENTS:
                for other in list(self._failures):
                    self._recent(other, now)
                if len(self._failures) >= MAX_TRACKED_CLIENTS:
                    self._failures.clear()
            self._failures.setdefault(client, deque()).append(now)


class ApiGuard:
    def __init__(self, app: ASGIApp, *, settings: Settings) -> None:
        self.app = app
        self.settings = settings
        self.limiter = FailureLimiter(settings.auth_max_failures)
        self.open_paths = OPEN_PATHS | (DOCS_PATHS if settings.enable_docs else frozenset())

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        responded = False
        started = False

        async def guarded_send(message: Message) -> None:
            nonlocal started
            if responded:  # already answered
                return
            if message["type"] == "http.response.start":
                started = True
                headers = list(message.get("headers", []))
                headers.append((b"x-content-type-options", b"nosniff"))
                message = {**message, "headers": headers}
            await send(message)

        async def reject(status: int, detail: str, extra: dict[str, str] | None = None) -> None:
            nonlocal responded
            if started:  # too late
                responded = True
                return
            body = json.dumps({"detail": detail}).encode()
            headers = {"content-type": "application/json", "content-length": str(len(body)), **(extra or {})}
            await guarded_send(
                {
                    "type": "http.response.start",
                    "status": status,
                    "headers": [(k.encode(), v.encode()) for k, v in headers.items()],
                }
            )
            await guarded_send({"type": "http.response.body", "body": body})
            responded = True

        method = scope["method"]
        headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope.get("headers", [])}
        client = (scope.get("client") or ("unknown", 0))[0]
        if scope["path"] in self.open_paths and "x-api-key" in headers:
            # No guessing oracle: wrong keys here count too
            if key_status(self.settings, headers["x-api-key"]) == "invalid":
                if not self.limiter.retry_after(client):
                    self.limiter.record(client)
                scope = {**scope, "headers": [h for h in scope["headers"] if h[0].lower() != b"x-api-key"]}
        elif method != "OPTIONS" and scope["path"] not in self.open_paths:
            # Key first: the right key is never locked out (clients may share a proxy IP)
            status = key_status(self.settings, headers.get("x-api-key"))
            if status == "unset":
                await reject(503, "API_KEY is not set in backend/.env (or is still the example value)")
                return
            if status == "invalid":
                wait = self.limiter.retry_after(client)
                if wait:
                    await reject(429, "Too many wrong API keys, try again later", {"retry-after": str(wait)})
                    return
                self.limiter.record(client)
                logger.warning("Rejected request with a missing or wrong API key from %s", client)
                await reject(401, "Missing or invalid X-API-Key")
                return

        uploads = method == "POST" and UPLOAD_PATH_RE.fullmatch(scope["path"].rstrip("/")) is not None
        limit = self.settings.max_upload_mb * 1024 * 1024 + BODY_OVERHEAD_BYTES if uploads else SMALL_BODY_BYTES
        too_large = f"Request body exceeds the limit ({limit // (1024 * 1024)} MB)"
        declared = headers.get("content-length", "")
        if declared.isdigit() and int(declared) > limit:
            await reject(413, too_large)
            return

        received = 0

        async def counted_receive() -> dict[str, Any]:
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > limit:  # chunked body
                    await reject(413, too_large)
                    raise BodyTooLargeError
            return message

        try:
            await self.app(scope, counted_receive, guarded_send)
        except BodyTooLargeError:
            pass


class BodyTooLargeError(Exception):
    """Body too large."""
