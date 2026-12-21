import time
from uuid import UUID

from sqlalchemy.orm import Session

from app.core.exceptions import InvalidTokenError
from app.models.user import User
from app.schemas.cookies import CookieJarResponse, CookieJarUpdate
from app.utils.cookie_jar import jar_from_rows, rows_from_jar


class CookieService:
    """The account's cookie jar (Postman's Cookies window)."""

    def __init__(self, db: Session):
        self.db = db

    def _user(self, user_id: UUID) -> User:
        user = self.db.get(User, user_id)
        if user is None:
            raise InvalidTokenError("User not found.")
        return user

    def get(self, user_id: UUID) -> CookieJarResponse:
        # round-trip through the jar so expired cookies disappear
        return CookieJarResponse(cookies=rows_from_jar(jar_from_rows(self._user(user_id).cookie_jar)))

    def replace(self, user_id: UUID, payload: CookieJarUpdate) -> CookieJarResponse:
        user = self._user(user_id)
        now = time.time()
        rows = [c.model_dump() for c in payload.cookies if c.expires is None or c.expires > now]
        user.cookie_jar = rows_from_jar(jar_from_rows(rows)) or None
        self.db.commit()
        return CookieJarResponse(cookies=user.cookie_jar or [])
