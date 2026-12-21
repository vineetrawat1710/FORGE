from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.dependencies import get_current_user
from app.schemas.globals import GlobalsResponse, GlobalsUpdate
from app.schemas.user import UserResponse
from app.services.globals_service import GlobalsService

router = APIRouter(prefix="/api/v1/globals", tags=["globals"])


@router.get("", response_model=GlobalsResponse)
def get_globals(current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> GlobalsResponse:
    return GlobalsService(db).get(current_user.id)


@router.put("", response_model=GlobalsResponse)
def replace_globals(payload: GlobalsUpdate, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> GlobalsResponse:
    return GlobalsService(db).replace(current_user.id, payload)
