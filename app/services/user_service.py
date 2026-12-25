from uuid import UUID

from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.exceptions import (
    AuthenticationError,
    InactiveUserError,
    InvalidCredentialsError,
    TooManyAttemptsError,
    UserAlreadyExistsError,
    UsernameAlreadyExistsError,
)
from app.core.security import (
    create_access_token,
    create_refresh_token,
    decode_token,
    hash_password,
    verify_password,
)
from app.core.rate_limit import FAILED_LOGIN_LIMIT, FAILED_LOGIN_WINDOW, email_key, limiter
from app.models.user import User
from app.repositories.user_repository import UserRepository
from app.schemas.user import AccountDelete, PasswordChange, Token, UserCreate, UserLogin, UserResponse, UserUpdate

settings = get_settings()
_DUMMY_HASH = hash_password("timing-equaliser-not-a-real-password")


class UserService:
    def __init__(self, db: Session):
        self.db = db
        self.repository = UserRepository(db)

    def register(self, payload: UserCreate) -> UserResponse:
        existing_user = self.repository.get_by_email(str(payload.email))
        if existing_user is not None:
            raise UserAlreadyExistsError("User with this email already exists.")

        existing_username = self.repository.get_by_username(payload.username)
        if existing_username is not None:
            raise UsernameAlreadyExistsError("This username is already taken.")

        user = User(
            email=str(payload.email),
            username=payload.username,
            password_hash=hash_password(payload.password),
        )
        created_user = self.repository.create(user)
        return UserResponse.model_validate(created_user)

    def login(self, payload: UserLogin) -> Token:
        key = email_key(str(payload.email))
        if get_settings().rate_limit_enabled and limiter.count(key, FAILED_LOGIN_WINDOW) >= FAILED_LOGIN_LIMIT:
            raise TooManyAttemptsError("Too many failed sign-in attempts. Try again in 15 minutes.", retry_after=FAILED_LOGIN_WINDOW)
        user = self.repository.get_by_email(str(payload.email))
        # Always run one bcrypt check so unknown and known emails take the same time (no account probing).
        valid = verify_password(payload.password, user.password_hash if user else _DUMMY_HASH)
        if user is None or not valid:
            limiter.hit(key, 10_000, FAILED_LOGIN_WINDOW)
            raise InvalidCredentialsError("Invalid email or password.")
        limiter.reset(key)

        if not user.is_active:
            raise InactiveUserError("User account is inactive.")

        return Token(
            access_token=create_access_token(str(user.id)),
            refresh_token=create_refresh_token(str(user.id)),
            token_type="bearer",
        )

    def refresh(self, refresh_token: str) -> Token:
        payload = decode_token(refresh_token, settings.refresh_secret_key, "refresh")
        user_id = UUID(payload["sub"])
        user = self.repository.get_by_id(user_id)
        if user is None:
            raise AuthenticationError("User not found.")
        if not user.is_active:
            raise InactiveUserError("User account is inactive.")

        return Token(
            access_token=create_access_token(str(user.id)),
            refresh_token=create_refresh_token(str(user.id)),
            token_type="bearer",
        )

    def get_profile(self, user_id: UUID) -> UserResponse:
        user = self.repository.get_by_id(user_id)
        if user is None:
            raise AuthenticationError("User not found.")
        return UserResponse.model_validate(user)

    def get_user_by_id(self, user_id: UUID) -> User | None:
        return self.repository.get_by_id(user_id)

    # ---------------------------------------------------------------- account settings

    def _check_password(self, user: User, password: str) -> None:
        """Same lockout as sign-in, so these endpoints cannot be used to guess a password."""
        key = email_key(user.email)
        if get_settings().rate_limit_enabled and limiter.count(key, FAILED_LOGIN_WINDOW) >= FAILED_LOGIN_LIMIT:
            raise TooManyAttemptsError("Too many wrong passwords. Try again in 15 minutes.", retry_after=FAILED_LOGIN_WINDOW)
        if not verify_password(password.strip(), user.password_hash):
            limiter.hit(key, 10_000, FAILED_LOGIN_WINDOW)
            raise InvalidCredentialsError("Your current password is not correct.")
        limiter.reset(key)

    def _load(self, user_id: UUID) -> User:
        user = self.repository.get_by_id(user_id)
        if user is None:
            raise AuthenticationError("User not found.")
        return user

    def update_profile(self, user_id: UUID, payload: UserUpdate) -> UserResponse:
        user = self._load(user_id)
        if payload.username != user.username:
            other = self.repository.get_by_username(payload.username)
            if other is not None and other.id != user.id:
                raise UsernameAlreadyExistsError("This username is already taken.")
            user = self.repository.update(user.id, {"username": payload.username})
        return UserResponse.model_validate(user)

    def change_password(self, user_id: UUID, payload: PasswordChange) -> None:
        user = self._load(user_id)
        if not user.has_password:  # signed up with GitHub / Google: setting a first password
            self.repository.update(user.id, {"password_hash": hash_password(payload.new_password)})
            return
        self._check_password(user, payload.current_password)
        if verify_password(payload.new_password, user.password_hash):
            raise AuthenticationError("The new password must be different from the current one.")
        self.repository.update(user.id, {"password_hash": hash_password(payload.new_password)})

    def delete_account(self, user_id: UUID, payload: AccountDelete) -> None:
        """Delete the user and everything they own. Rows are removed explicitly rather than relying
        on database cascades, so nothing is left behind on databases without FK enforcement."""
        from app.models.collection import Collection
        from app.models.environment import Environment
        from app.models.request import Request, RequestExecutionHistory

        from app.models.user_identity import UserIdentity

        user = self._load(user_id)
        if user.has_password:
            self._check_password(user, payload.password)
        elif payload.password.strip().lower() != user.email.lower():  # no password: typing the email confirms
            raise InvalidCredentialsError("Type your email address to confirm.")
        from app.services.workspace_service import hand_over_before_account_delete
        hand_over_before_account_delete(self.db, user.id)  # team work stays with the team
        self.db.query(UserIdentity).filter(UserIdentity.user_id == user.id).delete(synchronize_session=False)
        self.db.query(RequestExecutionHistory).filter(RequestExecutionHistory.user_id == user.id).delete(synchronize_session=False)
        for request in self.db.query(Request).filter(Request.user_id == user.id).all():
            self.db.delete(request)  # ORM cascade removes headers, params and auth
        self.db.flush()
        from app.models.folder import Folder
        self.db.query(Folder).filter(Folder.user_id == user.id).update({Folder.parent_id: None}, synchronize_session=False)
        self.db.query(Folder).filter(Folder.user_id == user.id).delete(synchronize_session=False)
        self.db.query(Collection).filter(Collection.user_id == user.id).delete(synchronize_session=False)
        self.db.query(Environment).filter(Environment.user_id == user.id).delete(synchronize_session=False)
        self.db.delete(user)  # cascades to AI conversations and messages
        self.db.commit()
