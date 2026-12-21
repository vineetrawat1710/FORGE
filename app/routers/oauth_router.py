from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.dependencies import get_current_user
import base64
import binascii

from app.core.exceptions import RequestExecutionError
from app.schemas.oauth import OAuth2AuthorizeRequest, OAuth2HelperAnswer, OAuth2TokenRequest, OAuth2TokenResponse
from app.schemas.user import UserResponse
from app.services.oauth_service import OAuthService, parse_token_answer

router = APIRouter(prefix="/api/v1/oauth2", tags=["oauth2"])


@router.get("/builtin")
def builtin_providers(current_user: UserResponse = Depends(get_current_user)) -> dict:
    """Providers Forge has its own app for (sign in with nothing to set up)."""
    from app.utils import builtin_oauth
    return {"providers": builtin_oauth.available()}


@router.post("/authorize-url")
def get_authorize_url(payload: OAuth2AuthorizeRequest, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    """The provider's sign-in link for the popup (variables filled in, PKCE challenge and state added)."""
    return {"url": OAuthService(db).authorize_url(current_user, payload)}


@router.post("/token", response_model=OAuth2TokenResponse)
async def get_oauth2_token(payload: OAuth2TokenRequest, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> OAuth2TokenResponse:
    return await OAuthService(db).fetch_token(current_user, payload)



@router.post("/token/local")
async def prepare_local_token_request(payload: OAuth2TokenRequest, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    """A token server on the user's own computer: the request, ready for the page to send through the local helper."""
    return await OAuthService(db).prepare_local(current_user, payload)


@router.post("/token/read", response_model=OAuth2TokenResponse)
def read_token_answer(payload: OAuth2HelperAnswer, current_user: UserResponse = Depends(get_current_user)) -> OAuth2TokenResponse:
    """Reads the token server's answer the helper brought back, the same way as when this server asks."""
    try:
        raw = base64.b64decode(payload.body or "", validate=True)
    except (binascii.Error, ValueError) as exc:
        raise RequestExecutionError("The helper's answer could not be read.") from exc
    return parse_token_answer(payload.status, raw)
