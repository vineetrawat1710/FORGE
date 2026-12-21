from uuid import UUID

from fastapi import APIRouter, Depends, status
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.dependencies import get_current_user
from app.schemas.example import ExampleCreate, ExampleResponse, ExampleSummary, ExampleUpdate
from app.schemas.user import UserResponse
from app.services.example_service import ExampleService

router = APIRouter(prefix="/api/v1", tags=["examples"])


@router.get("/examples", response_model=list[ExampleSummary])
def list_examples(current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> list[ExampleSummary]:
    """All your examples (names and status), to list them under their requests."""
    return ExampleService(db).list_all(current_user)


@router.get("/requests/{request_id}/examples", response_model=list[ExampleResponse])
def list_request_examples(request_id: UUID, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> list[ExampleResponse]:
    return ExampleService(db).list_for(current_user, request_id)


@router.post("/requests/{request_id}/examples", response_model=ExampleResponse, status_code=status.HTTP_201_CREATED)
def create_example(request_id: UUID, payload: ExampleCreate, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> ExampleResponse:
    return ExampleService(db).create(current_user, request_id, payload)


@router.get("/examples/{example_id}", response_model=ExampleResponse)
def get_example(example_id: UUID, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> ExampleResponse:
    return ExampleService(db).get(current_user, example_id)


@router.patch("/examples/{example_id}", response_model=ExampleResponse)
def update_example(example_id: UUID, payload: ExampleUpdate, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> ExampleResponse:
    return ExampleService(db).update(current_user, example_id, payload)


@router.delete("/examples/{example_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_example(example_id: UUID, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> None:
    ExampleService(db).delete(current_user, example_id)
