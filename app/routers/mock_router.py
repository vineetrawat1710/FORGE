from uuid import UUID

from fastapi import APIRouter, Depends, Request, Response, status
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.dependencies import get_current_user
from app.schemas.mock import MockCreate, MockDetail, MockResponse, MockUpdate
from app.schemas.user import UserResponse
from app.services.mock_service import MockService

router = APIRouter(prefix="/api/v1/mocks", tags=["mock servers"])
public_router = APIRouter(tags=["mock servers"], include_in_schema=False)

_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]


def _base(request: Request) -> str:
    return str(request.base_url)


@router.get("", response_model=list[MockResponse])
def list_mocks(request: Request, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)):
    return MockService(db).list_all(current_user, _base(request))


@router.post("", response_model=MockDetail, status_code=status.HTTP_201_CREATED)
def create_mock(payload: MockCreate, request: Request, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)):
    return MockService(db).create(current_user, payload, _base(request))


@router.get("/{mock_id}", response_model=MockDetail)
def get_mock(mock_id: UUID, request: Request, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)):
    return MockService(db).detail(current_user, mock_id, _base(request))


@router.patch("/{mock_id}", response_model=MockDetail)
def update_mock(mock_id: UUID, payload: MockUpdate, request: Request, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)):
    return MockService(db).update(current_user, mock_id, payload, _base(request))


@router.delete("/{mock_id}/calls", status_code=status.HTTP_204_NO_CONTENT)
def clear_calls(mock_id: UUID, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> None:
    MockService(db).clear_calls(current_user, mock_id)


@router.delete("/{mock_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_mock(mock_id: UUID, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> None:
    MockService(db).delete(current_user, mock_id)


@public_router.api_route("/mock/{slug}", methods=_METHODS)
@public_router.api_route("/mock/{slug}/{path:path}", methods=_METHODS)
def serve_mock(slug: str, request: Request, path: str = "", db: Session = Depends(get_db)) -> Response:
    """The mock itself: no login, answers with a saved example. See MockService.serve."""
    code, headers, body = MockService(db).serve(slug, request.method, path, list(request.query_params.multi_items()), request.headers)
    return Response(content=body, status_code=code, headers=headers)
