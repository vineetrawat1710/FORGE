from uuid import UUID

from fastapi import APIRouter, Depends, status
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.dependencies import get_current_user
from app.schemas.user import UserResponse
from app.services.run_history import RunHistoryService

router = APIRouter(prefix="/api/v1/runs", tags=["runs"])


@router.get("")
def list_runs(collection_id: UUID | None = None, monitor_id: UUID | None = None, limit: int = 30,
              current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> list[dict]:
    """Saved runs of the current workspace, newest first (everyone's: manual, AI, monitors, API checks)."""
    return RunHistoryService(db).list(current_user, collection_id=collection_id, monitor_id=monitor_id, limit=limit)


@router.get("/{run_id}")
def get_run(run_id: UUID, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    return RunHistoryService(db).get(current_user, run_id)


@router.post("/{run_id}/explain")
async def explain_run(run_id: UUID, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    """AI summary of the run: failures grouped by cause, with fixes. Saved on the run for everyone."""
    from app.ai.run_report import explain_run as explain
    from app.routers.ai_router import check_rate_limit
    service = RunHistoryService(db)
    run = service.get_row(current_user, run_id)
    if run.ai_summary and run.ai_summary.get("by_ai"):
        return run.ai_summary
    check_rate_limit(str(current_user.id))
    summary = service.get(current_user, run_id)
    report = await explain(summary, run.results or [])
    run.ai_summary = report
    db.commit()
    return report


@router.delete("/{run_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_run(run_id: UUID, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> None:
    RunHistoryService(db).delete(current_user, run_id)
