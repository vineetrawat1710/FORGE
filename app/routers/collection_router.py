from uuid import UUID

import json

from fastapi import APIRouter, Body, Depends, status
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


@router.get("/pins", summary="The collections you pinned to the top of your sidebar")
def list_pins(current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> list[str]:
    from app.services.collection_tools import CollectionTools
    return CollectionTools(db).pins(current_user)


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


@router.post("/{collection_id}/duplicate", status_code=status.HTTP_201_CREATED)
def duplicate_collection(collection_id: UUID, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    """A full copy in the same workspace: folders, requests, examples, auth, variables, scripts, overview."""
    from app.services.collection_tools import CollectionTools
    return CollectionTools(db).duplicate_collection(current_user, collection_id)


@router.post("/{collection_id}/pin")
def pin_collection(collection_id: UUID, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> list[str]:
    from app.services.collection_tools import CollectionTools
    return CollectionTools(db).pin(current_user, collection_id, True)


@router.delete("/{collection_id}/pin")
def unpin_collection(collection_id: UUID, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> list[str]:
    from app.services.collection_tools import CollectionTools
    return CollectionTools(db).pin(current_user, collection_id, False)


@router.get("/{collection_id}/overview")
def collection_overview(collection_id: UUID, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    """Counts, the last runs, monitors and who changed it: the collection's overview tab."""
    from app.services.collection_tools import CollectionTools
    return CollectionTools(db).overview(current_user, collection_id)


@router.post("/{collection_id}/fork", status_code=status.HTTP_201_CREATED)
def fork_collection(collection_id: UUID, workspace_id: UUID | None = Body(default=None, embed=True), name: str | None = Body(default=None, embed=True, max_length=120),
                    current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    """A copy that remembers its original (your personal workspace unless another is given), to compare, merge and pull."""
    from app.services.fork_service import ForkService
    return ForkService(db).fork(current_user, collection_id, workspace_id, name)


@router.get("/{collection_id}/forks")
def list_forks(collection_id: UUID, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> list[dict]:
    from app.services.fork_service import ForkService
    return ForkService(db).forks_of(current_user, collection_id)


@router.get("/{collection_id}/compare", summary="A fork against its original: your changes, theirs, and conflicts")
def compare_fork(collection_id: UUID, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    from app.services.fork_service import ForkService
    return ForkService(db).compare(current_user, collection_id)


@router.post("/{collection_id}/merge", summary="Send the fork's changes to the original (all non-conflicting ones unless keys are given)")
def merge_fork(collection_id: UUID, keys: list[str] | None = Body(default=None, embed=True), current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    from app.services.fork_service import ForkService
    return ForkService(db).merge(current_user, collection_id, keys)


@router.post("/{collection_id}/pull", summary="Bring the original's changes into the fork (all non-conflicting ones unless keys are given)")
def pull_fork(collection_id: UUID, keys: list[str] | None = Body(default=None, embed=True), current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    from app.services.fork_service import ForkService
    return ForkService(db).pull(current_user, collection_id, keys)


@router.post("/{collection_id}/run", summary="Run a collection (streams NDJSON events: start, result..., done)")
async def run_collection(
    collection_id: UUID,
    payload: CollectionRunRequest,
    helper: bool = False,
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> StreamingResponse:
    """With ?helper=true, requests to localhost go through the browser's Forge local helper (`relay` events)."""
    from app.routers.streaming import with_relay
    from app.services.execution_service import ExecutionService
    CollectionRunner(db).plan(current_user, collection_id, payload)  # bad input fails here as a normal HTTP error

    def events(relay):
        runner = CollectionRunner(db, ExecutionService(db, relay=relay)) if relay else CollectionRunner(db)
        return runner.events(current_user, collection_id, payload)

    return with_relay(current_user.id, events, helper)
