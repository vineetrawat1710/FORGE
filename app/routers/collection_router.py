from uuid import UUID

import json

from fastapi import APIRouter, Depends, status
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.dependencies import get_current_user
from app.schemas.collection import CollectionCreate, CollectionResponse, CollectionUpdate
from app.schemas.user import UserResponse
from app.schemas.runner import CollectionRunRequest
from app.services.collection_service import CollectionService
from app.services.runner_service import CollectionRunner

router = APIRouter(prefix="/api/v1/collections", tags=["collections"])


@router.get("", response_model=list[CollectionResponse])
def list_collections(current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> list[CollectionResponse]:
    return CollectionService(db).list(current_user)


@router.post("", response_model=CollectionResponse, status_code=status.HTTP_201_CREATED)
def create_collection(payload: CollectionCreate, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> CollectionResponse:
    return CollectionService(db).create(current_user, payload)


@router.get("/{collection_id}", response_model=CollectionResponse)
def get_collection(collection_id: UUID, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> CollectionResponse:
    return CollectionService(db).get(current_user, collection_id)


@router.patch("/{collection_id}", response_model=CollectionResponse)
def update_collection(
    collection_id: UUID,
    payload: CollectionUpdate,
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> CollectionResponse:
    return CollectionService(db).update(current_user, collection_id, payload)


@router.delete("/{collection_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_collection(collection_id: UUID, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> None:
    CollectionService(db).delete(current_user, collection_id)


@router.post("/{collection_id}/favorite", response_model=CollectionResponse)
def favorite_collection(collection_id: UUID, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> CollectionResponse:
    return CollectionService(db).set_favorite(current_user, collection_id, True)


@router.delete("/{collection_id}/favorite", response_model=CollectionResponse)
def unfavorite_collection(collection_id: UUID, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> CollectionResponse:
    return CollectionService(db).set_favorite(current_user, collection_id, False)


@router.post("/{collection_id}/run", summary="Run a collection (streams NDJSON events: start, result..., done)")
async def run_collection(
    collection_id: UUID,
    payload: CollectionRunRequest,
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> StreamingResponse:
    runner = CollectionRunner(db)
    planned = runner.plan(current_user, collection_id, payload)  # bad input fails here as a normal HTTP error

    async def stream():
        try:
            async for event in runner.events(current_user, collection_id, payload, planned=planned):
                yield json.dumps(event, default=str) + "\n"
        except Exception:  # the status line is already sent: report the failure as a final event
            yield json.dumps({"type": "error", "message": "The run failed unexpectedly."}) + "\n"

    return StreamingResponse(stream(), media_type="application/x-ndjson", headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})
