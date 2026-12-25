from uuid import UUID

from fastapi import APIRouter, Body, Depends, status
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.dependencies import get_current_user
from app.schemas.user import UserResponse
from app.services.docs_service import DocsService

router = APIRouter(prefix="/api/v1/collections", tags=["documentation"])
public_router = APIRouter(prefix="/api/v1/public/docs", tags=["documentation"])


@router.get("/{collection_id}/docs")
def get_docs(collection_id: UUID, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    return DocsService(db).get(current_user, collection_id)


@router.put("/{collection_id}/docs")
def save_docs(collection_id: UUID, overview: str | None = Body(default=None, max_length=20000), descriptions: dict[str, str] = Body(default={}),
              current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    """The overview (Markdown) and endpoint descriptions; leave overview out to keep it."""
    return DocsService(db).save(current_user, collection_id, overview, descriptions)


@router.post("/{collection_id}/docs/draft")
async def draft_docs(collection_id: UUID, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    """AI drafts for the missing overview and descriptions, to review before saving."""
    from app.routers.ai_router import check_rate_limit
    check_rate_limit(str(current_user.id))
    return await DocsService(db).draft(current_user, collection_id)


@router.post("/{collection_id}/docs/publish")
def publish_docs(collection_id: UUID, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    return DocsService(db).publish(current_user, collection_id)


@router.delete("/{collection_id}/docs/publish", status_code=status.HTTP_204_NO_CONTENT)
def unpublish_docs(collection_id: UUID, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> None:
    DocsService(db).unpublish(current_user, collection_id)


@public_router.get("/{public_id}")
def public_docs(public_id: str, db: Session = Depends(get_db)) -> dict:
    """Published docs: no sign-in, secrets hidden."""
    return DocsService(db).get_public(public_id[:32])
