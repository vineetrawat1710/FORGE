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
