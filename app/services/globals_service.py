from uuid import UUID

from sqlalchemy.orm import Session

from app.core.exceptions import InvalidTokenError
from app.models.user import User
from app.schemas.globals import GlobalsResponse, GlobalsUpdate


class GlobalsService:
    """Global variables: one list per user, the lowest {{...}} scope (Postman's Globals)."""

    def __init__(self, db: Session):
        self.db = db

    def _user(self, user_id: UUID) -> User:
        user = self.db.get(User, user_id)
        if user is None:
            raise InvalidTokenError("User not found.")  # the token points at a deleted account
        return user

    def get(self, user_id: UUID) -> GlobalsResponse:
        return GlobalsResponse(variables=self._user(user_id).global_variables or [])

    def replace(self, user_id: UUID, payload: GlobalsUpdate) -> GlobalsResponse:
        user = self._user(user_id)
        user.global_variables = [v.model_dump() for v in payload.variables] or None
        self.db.commit()
        return GlobalsResponse(variables=user.global_variables or [])
