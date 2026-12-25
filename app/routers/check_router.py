from uuid import UUID

from fastapi import APIRouter, Body, Depends, status
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.dependencies import get_current_user
from app.schemas.user import UserResponse
from app.services.api_check_service import ApiCheckService

router = APIRouter(prefix="/api/v1/checks", tags=["api checks"])


@router.get("")
def list_checks(current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> list[dict]:
    return ApiCheckService(db).list(current_user)


@router.post("/read", status_code=status.HTTP_201_CREATED)
async def read_docs(
    url: str | None = Body(default=None, max_length=2000),
    content: str | None = Body(default=None, max_length=5_000_000),
    filename: str | None = Body(default=None, max_length=255),
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """Read API docs (OpenAPI parsed exactly; any other docs read by the AI) into a run plan. Nothing is sent yet."""
    from app.routers.ai_router import check_rate_limit
    check_rate_limit(str(current_user.id))
    return await ApiCheckService(db).read(current_user, url=url, content=content, filename=filename)


@router.get("/{check_id}")
def get_check(check_id: UUID, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    return ApiCheckService(db).get(current_user, check_id)


@router.delete("/{check_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_check(check_id: UUID, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> None:
    ApiCheckService(db).delete(current_user, check_id)


@router.post("/{check_id}/run", summary="Run the check (streams NDJSON: start, result..., done, report)")
async def run_check(
    check_id: UUID,
    values: dict = Body(default={}),
    include_destructive: bool = Body(default=False),
    only: list[str] | None = Body(default=None),
    helper: bool = False,
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    from app.routers.streaming import with_relay
    from app.schemas.runner import CollectionRunRequest
    from app.services.execution_service import ExecutionService
    from app.services.runner_service import CollectionRunner
    service = ApiCheckService(db)
    clean = {str(k): str(v) for k, v in (values or {}).items() if v is not None}
    check, environment_id, request_ids = service.prepare(current_user, check_id, clean, include_destructive, only)
    options = CollectionRunRequest(request_ids=request_ids, environment_id=environment_id)
    collection_id = check.collection_id

    async def events(relay):
        runner = CollectionRunner(db, ExecutionService(db, relay=relay)) if relay else CollectionRunner(db)
        run_id = None
        async for event in runner.events(current_user, collection_id, options, source="check"):
            if event.get("type") == "done":
                run_id = event["summary"].get("run_id")
            yield event
        yield {"type": "status", "message": "Writing the report…"}
        yield {"type": "report", "check": await service.finish(current_user, check_id, run_id)}

    return with_relay(current_user.id, events, helper)


@router.post("/{check_id}/fix")
async def fix_check(check_id: UUID, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    """The AI changes the failing requests from their real responses; the page then re-runs just those."""
    from app.routers.ai_router import check_rate_limit
    check_rate_limit(str(current_user.id))
    return await ApiCheckService(db).fix(current_user, check_id)
