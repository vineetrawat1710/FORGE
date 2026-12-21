from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.dependencies import get_current_user
from app.schemas.oauth import OAuth2TokenRequest, OAuth2TokenResponse
from app.schemas.user import UserResponse
from app.services.oauth_service import OAuthService

router = APIRouter(prefix="/api/v1/oauth2", tags=["oauth2"])


@router.post("/token", response_model=OAuth2TokenResponse)
async def get_oauth2_token(payload: OAuth2TokenRequest, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> OAuth2TokenResponse:
    return await OAuthService(db).fetch_token(current_user, payload)
