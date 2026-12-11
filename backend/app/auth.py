import base64
import hashlib
import hmac
from datetime import UTC, datetime, timedelta
from secrets import token_bytes, token_urlsafe

from fastapi import HTTPException, Request, Response
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from .config import APP_SECRET, DEMO_ENABLED, PRODUCTION
from .models import AuthSession, User

SESSION_COOKIE = "__Host-tn_session" if PRODUCTION else "tn_session"
EXAMPLE_COOKIE = "tn_example"
DUMMY_HASH = base64.b64encode(token_bytes(48)).decode("ascii")


def hash_password(password: str) -> str:
    salt = token_bytes(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 100_000)
    return base64.b64encode(salt + dk).decode("ascii")


def verify_password(password: str, stored_hash: str) -> bool:
    try:
        raw = base64.b64decode(stored_hash or DUMMY_HASH, validate=True)
        if len(raw) != 48:
            return False
        salt, dk = raw[:16], raw[16:]
        check = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 100_000)
        return bool(stored_hash) and hmac.compare_digest(dk, check)
    except ValueError:
        return False


def session_digest(token: str) -> str:
    return hmac.digest(APP_SECRET.encode(), token.encode(), "sha256").hex()


def create_session(
    db: Session, user: User, request: Request, response: Response, *, example: bool = False,
) -> str | None:
    now = datetime.now(UTC).replace(tzinfo=None)
    token = token_urlsafe(32)
    browser = request.headers.get("X-TN-Browser") == "1"
    cookie = EXAMPLE_COOKIE if example else SESSION_COOKIE
    age = 7200 if example else 86400 if browser else 1800
    db.execute(delete(AuthSession).where(AuthSession.expires_at <= now))
    if browser and (old_token := request.cookies.get(cookie)):
        db.execute(delete(AuthSession).where(AuthSession.digest == session_digest(old_token)))
    db.add(AuthSession(digest=session_digest(token), user_id=user.id, role=user.role,
                       expires_at=now + timedelta(seconds=age)))
    response.headers["Cache-Control"] = "no-store"
    if not browser:
        return token
    response.set_cookie(cookie, token, max_age=age, httponly=True, secure=PRODUCTION, samesite="strict", path="/")
    if not example and DEMO_ENABLED:
        revoke_session(db, request, response, cookie=EXAMPLE_COOKIE)
    return None


class InvalidSession(HTTPException):
    def __init__(self, cookie=None):
        super().__init__(401, "Сессия истекла. Войдите снова.")
        self.cookie = cookie


def get_optional_user(db: Session, request: Request) -> User | None:
    authorization = request.headers.get("Authorization")
    cookie = None
    if authorization:
        scheme, _, token = authorization.partition(" ")
        if scheme.lower() != "bearer":
            raise InvalidSession()
    else:
        cookie = EXAMPLE_COOKIE if DEMO_ENABLED and EXAMPLE_COOKIE in request.cookies else SESSION_COOKIE
        token = request.cookies.get(cookie)
    if not token and not authorization:
        return None
    if token and len(token) == 43:
        statement = select(User).join(AuthSession, User.id == AuthSession.user_id).where(
            AuthSession.digest == session_digest(token),
            AuthSession.expires_at > datetime.now(UTC).replace(tzinfo=None),
            AuthSession.role == User.role,
        )
        user = db.scalar(statement)
        if user and (DEMO_ENABLED or not user.email.endswith("@example.invalid")):
            return user
    raise InvalidSession(cookie)


def revoke_session(db: Session, request: Request, response: Response, *, cookie: str | None = None):
    authorization = request.headers.get("Authorization", "")
    if cookie is None and authorization.lower().startswith("bearer "):
        token = authorization[7:]
    else:
        cookie = cookie or (EXAMPLE_COOKIE if DEMO_ENABLED and EXAMPLE_COOKIE in request.cookies else SESSION_COOKIE)
        token = request.cookies.get(cookie)
        response.delete_cookie(cookie, path="/", httponly=True, secure=PRODUCTION, samesite="strict")
    if token and len(token) == 43:
        db.execute(delete(AuthSession).where(AuthSession.digest == session_digest(token)))
    response.headers["Cache-Control"] = "no-store"
