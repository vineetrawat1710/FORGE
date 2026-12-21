from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.dependencies import get_current_user
from app.schemas.cookies import CookieJarResponse, CookieJarUpdate
from app.schemas.user import UserResponse
from app.services.cookie_service import CookieService

router = APIRouter(prefix="/api/v1/cookies", tags=["cookies"])


@router.get("", response_model=CookieJarResponse)
def get_cookies(current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> CookieJarResponse:
    return CookieService(db).get(current_user.id)


@router.put("", response_model=CookieJarResponse)
def replace_cookies(payload: CookieJarUpdate, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> CookieJarResponse:
    return CookieService(db).replace(current_user.id, payload)
