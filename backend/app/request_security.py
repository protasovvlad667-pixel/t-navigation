from threading import Lock
from time import monotonic

from fastapi import HTTPException, Request
from starlette.requests import ClientDisconnect
from starlette.responses import JSONResponse

from .auth import EXAMPLE_COOKIE, SESSION_COOKIE
from .config import PUBLIC_ORIGIN

MAX_REQUEST_BYTES = 64 * 1024
MAX_PDF_UPLOAD_BYTES = 5 * 1024 * 1024
PDF_UPLOAD_PATHS = {"/api/hitl/ingest-pdf"}
SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}


class RequestSecurity:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not scope["path"].startswith("/api/"):
            await self.app(scope, receive, send)
            return
        request = Request(scope, receive)
        if request.method not in SAFE_METHODS:
            origin = request.headers.get("origin")
            expected = PUBLIC_ORIGIN or f"{request.url.scheme}://{request.url.netloc}"
            cookie_auth = any(name in request.cookies for name in (SESSION_COOKIE, EXAMPLE_COOKIE))
            if ((origin and origin != expected) or request.headers.get("sec-fetch-site") == "cross-site"
                or (cookie_auth and request.headers.get("x-tn-browser") != "1" and not request.headers.get("authorization"))):
                await JSONResponse({"detail": "Запрос отклонён"}, status_code=403)(scope, receive, send)
                return
            max_bytes = MAX_PDF_UPLOAD_BYTES if scope["path"] in PDF_UPLOAD_PATHS else MAX_REQUEST_BYTES
            body = bytearray()
            try:
                async for chunk in request.stream():
                    if len(body) + len(chunk) > max_bytes:
                        await JSONResponse({"detail": "Слишком большой запрос"}, status_code=413)(scope, receive, send)
                        return
                    body.extend(chunk)
            except ClientDisconnect:
                return

            async def replay():
                nonlocal body
                if body is None:
                    return await receive()
                message = {"type": "http.request", "body": bytes(body), "more_body": False}
                body = None
                return message

            await self.app(scope, replay, send)
            return
        await self.app(scope, receive, send)


class RequestLimits:
    def __init__(self):
        self.entries = {}
        self.lock = Lock()
        self.next_cleanup = 0
        self.failures = {}

    def check(self, *limits):
        now = monotonic()
        with self.lock:
            if now >= self.next_cleanup:
                self.entries = {key: entry for key, entry in self.entries.items() if entry[1] > now}
                self.failures = {key: entry for key, entry in self.failures.items() if entry[2] > now}
                self.next_cleanup = now + 30
            for key, limit, seconds in limits:
                count, end = self.entries.get(key, (0, now + seconds))
                if end <= now:
                    count, end = 0, now + seconds
                if count >= limit or (key not in self.entries and len(self.entries) >= 20_000):
                    raise HTTPException(429, "Слишком много запросов. Попробуйте позже.",
                                        headers={"Retry-After": str(max(1, int(end - now) + 1))})
                self.entries[key] = (count + 1, end)


    def check_login_delay(self, account):
        with self.lock:
            _, until, _ = self.failures.get(account, (0, 0, 0))
            remaining = until - monotonic()
            if remaining > 0:
                raise HTTPException(429, "Слишком много попыток. Попробуйте позже.",
                                    headers={"Retry-After": str(int(remaining) + 1)})

    def login_failed(self, account):
        now = monotonic()
        with self.lock:
            count, _, expiry = self.failures.get(account, (0, 0, 0))
            count = count + 1 if expiry > now else 1
            delay = min(60, 2 ** (min(count, 7) - 2)) if count > 1 else 0
            self.failures[account] = (count, now + delay, now + 300)

    def login_succeeded(self, account):
        with self.lock:
            self.failures.pop(account, None)


limits = RequestLimits()


def client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"
