from uuid import UUID

from fastapi import APIRouter, Depends, status
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.dependencies import get_current_user
from app.schemas.folder import FolderCreate, FolderResponse, FolderUpdate, PlaceFolder, PlaceRequest
from app.schemas.user import UserResponse
from app.services.folder_service import FolderService

router = APIRouter(prefix="/api/v1/folders", tags=["folders"])


@router.get("", response_model=list[FolderResponse])
def list_folders(collection_id: UUID | None = None, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)):
    return FolderService(db).list(current_user, collection_id)


@router.post("", response_model=FolderResponse, status_code=status.HTTP_201_CREATED)
def create_folder(payload: FolderCreate, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)):
    return FolderService(db).create(current_user, payload)


@router.patch("/{folder_id}", response_model=FolderResponse)
def update_folder(folder_id: UUID, payload: FolderUpdate, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)):
    return FolderService(db).update(current_user, folder_id, payload)


@router.post("/{folder_id}/place", response_model=FolderResponse)
def place_folder(folder_id: UUID, payload: PlaceFolder, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)):
    return FolderService(db).place(current_user, folder_id, payload.collection_id, payload.parent_id, payload.before_id)


@router.post("/requests/{request_id}/place")
def place_request(request_id: UUID, payload: PlaceRequest, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    FolderService(db).place_request(current_user, request_id, payload.collection_id, payload.folder_id, payload.before_id)
    return {"placed": True}


@router.post("/{folder_id}/duplicate", status_code=status.HTTP_201_CREATED)
def duplicate_folder(folder_id: UUID, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    """Copies the folder with everything inside it, placed right after the original."""
    from app.services.collection_tools import CollectionTools
    return CollectionTools(db).duplicate_folder(current_user, folder_id)


@router.delete("/{folder_id}")
def delete_folder(folder_id: UUID, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    return {"requests_deleted": FolderService(db).delete(current_user, folder_id)}
