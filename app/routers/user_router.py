from fastapi import APIRouter, Depends, status
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.dependencies import get_current_user
from app.schemas.user import AccountDelete, PasswordChange, Token, UserCreate, UserLogin, UserResponse, UserUpdate
from app.services.user_service import UserService

router = APIRouter(prefix="/api/v1/auth", tags=["auth"])


class RefreshTokenRequest(BaseModel):
    refresh_token: str


@router.post("/register", response_model=UserResponse, status_code=status.HTTP_201_CREATED)
def register_user(payload: UserCreate, db: Session = Depends(get_db)) -> UserResponse:
    service = UserService(db)
    return service.register(payload)


@router.post("/login", response_model=Token, status_code=status.HTTP_200_OK)
def login_user(payload: UserLogin, db: Session = Depends(get_db)) -> Token:
    service = UserService(db)
    return service.login(payload)


@router.post("/refresh", response_model=Token, status_code=status.HTTP_200_OK)
def refresh_token(payload: RefreshTokenRequest, db: Session = Depends(get_db)) -> Token:
    service = UserService(db)
    return service.refresh(payload.refresh_token)


@router.get("/me", response_model=UserResponse)
def get_current_user_profile(current_user: UserResponse = Depends(get_current_user)) -> UserResponse:
    return current_user


@router.patch("/me", response_model=UserResponse)
def update_current_user(payload: UserUpdate, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> UserResponse:
    return UserService(db).update_profile(current_user.id, payload)


@router.post("/change-password", status_code=status.HTTP_200_OK)
def change_password(payload: PasswordChange, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    UserService(db).change_password(current_user.id, payload)
    return {"changed": True}


@router.post("/delete-account", status_code=status.HTTP_200_OK)
def delete_account(payload: AccountDelete, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    UserService(db).delete_account(current_user.id, payload)
    return {"deleted": True}


# ---------------------------------------------------------------- Continue with GitHub / Google

from urllib.parse import quote as _quote  # noqa: E402

from fastapi import Request as _HTTPRequest  # noqa: E402
from fastapi.responses import RedirectResponse  # noqa: E402

from app.services import social_login  # noqa: E402

class LoginTicket(BaseModel):
    ticket: str


def _callback_url(request: _HTTPRequest, provider: str) -> str:
    return str(request.base_url).rstrip("/") + f"/api/v1/auth/oauth/{provider}/callback"


def _back_to_site(request: _HTTPRequest, fragment: str) -> RedirectResponse:
    response = RedirectResponse(str(request.base_url).rstrip("/") + "/#" + fragment, status_code=302)
    response.delete_cookie(social_login.STATE_COOKIE, path="/api/v1/auth/oauth")
    response.headers["Cache-Control"] = "no-store"
    response.headers["Referrer-Policy"] = "no-referrer"
    return response


@router.get("/oauth/providers")
def login_providers() -> dict:
    """Which "Continue with ..." buttons the login page shows."""
    return {"providers": social_login.providers()}


@router.get("/oauth/{provider}/start", include_in_schema=False)
def login_start(provider: str, request: _HTTPRequest):
    if provider not in ("github", "google"):
        return _back_to_site(request, "login_error=" + _quote("Unknown sign-in option."))
    try:
        url, cookie = social_login.start(provider, _callback_url(request, provider))
    except social_login.LoginError as exc:
        return _back_to_site(request, "login_error=" + _quote(str(exc)))
    response = RedirectResponse(url, status_code=302)
    response.set_cookie(social_login.STATE_COOKIE, cookie, max_age=social_login.STATE_TTL, path="/api/v1/auth/oauth",
                        httponly=True, samesite="lax", secure=request.url.scheme == "https")
    response.headers["Cache-Control"] = "no-store"
    return response


@router.get("/oauth/{provider}/callback", include_in_schema=False)
async def login_callback(provider: str, request: _HTTPRequest, db: Session = Depends(get_db)):
    params = request.query_params
    try:
        if provider not in ("github", "google"):
            raise social_login.LoginError("Unknown sign-in option.")
        if params.get("error"):
            raise social_login.LoginError("Sign-in was cancelled." if params.get("error") == "access_denied" else "The sign-in did not finish. Try again.")
        verifier = social_login.read_state(request.cookies.get(social_login.STATE_COOKIE), provider, params.get("state"))
        if not params.get("code"):
            raise social_login.LoginError("The sign-in did not finish. Try again.")
        profile = await social_login.fetch_profile(provider, params["code"], verifier, _callback_url(request, provider))
        user = social_login.find_or_create_user(db, provider, profile)
    except social_login.LoginError as exc:
        return _back_to_site(request, "login_error=" + _quote(str(exc)))
    return _back_to_site(request, "login_ticket=" + _quote(social_login.make_ticket(user)))


@router.post("/oauth/exchange", response_model=Token)
def login_exchange(payload: LoginTicket, db: Session = Depends(get_db)) -> Token:
    from app.core.exceptions import AuthenticationError
    try:
        return social_login.redeem_ticket(db, payload.ticket)
    except social_login.LoginError as exc:
        raise AuthenticationError(str(exc)) from exc
