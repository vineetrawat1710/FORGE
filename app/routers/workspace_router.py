from uuid import UUID

from fastapi import Request, APIRouter, Depends, status
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.dependencies import get_current_user
from app.schemas.user import UserResponse
from app.schemas.workspace import (
    ActivityOut, InviteAccept, InviteCreate, InviteCreated, InvitePreview, MemberOut, MemberUpdate, MoveToWorkspace, MyInvite,
    WorkspaceCreate, WorkspaceDetail, WorkspaceSummary, WorkspaceUpdate,
)
from app.services.workspace_service import WorkspaceService

router = APIRouter(prefix="/api/v1/workspaces", tags=["workspaces"])
User = UserResponse


@router.get("", response_model=list[WorkspaceSummary])
def list_workspaces(current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return WorkspaceService(db).list(current_user)


@router.post("", response_model=WorkspaceSummary, status_code=status.HTTP_201_CREATED)
def create_workspace(payload: WorkspaceCreate, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return WorkspaceService(db).create(current_user, payload)


# invites for the signed-in user (declared before /{workspace_id} so "invites" is not read as an id)
@router.get("/invites/mine", response_model=list[MyInvite])
def my_invites(current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return WorkspaceService(db).my_invites(current_user)


@router.post("/invites/preview", response_model=InvitePreview)
def preview_invite(payload: InviteAccept, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return WorkspaceService(db).preview(current_user, payload.token)


@router.post("/invites/accept", response_model=WorkspaceSummary)
def accept_invite_link(payload: InviteAccept, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return WorkspaceService(db).accept_token(current_user, payload.token)


@router.post("/invites/{invite_id}/accept", response_model=WorkspaceSummary)
def accept_invite(invite_id: UUID, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return WorkspaceService(db).accept_id(current_user, invite_id)


@router.post("/invites/{invite_id}/decline", status_code=status.HTTP_204_NO_CONTENT)
def decline_invite(invite_id: UUID, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    WorkspaceService(db).decline(current_user, invite_id)


# moving work between workspaces
@router.post("/move/collection/{collection_id}")
def move_collection(collection_id: UUID, payload: MoveToWorkspace, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    return WorkspaceService(db).move_collection(current_user, collection_id, payload.workspace_id, payload.mode)


@router.post("/move/environment/{environment_id}")
def move_environment(environment_id: UUID, payload: MoveToWorkspace, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    return WorkspaceService(db).move_environment(current_user, environment_id, payload.workspace_id, payload.mode)


@router.get("/{workspace_id}", response_model=WorkspaceDetail)
def workspace_detail(workspace_id: UUID, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return WorkspaceService(db).detail(current_user, workspace_id)


@router.patch("/{workspace_id}", response_model=WorkspaceSummary)
def update_workspace(workspace_id: UUID, payload: WorkspaceUpdate, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return WorkspaceService(db).update(current_user, workspace_id, payload)


@router.delete("/{workspace_id}")
def delete_workspace(workspace_id: UUID, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    return WorkspaceService(db).delete(current_user, workspace_id)


@router.post("/{workspace_id}/leave", status_code=status.HTTP_204_NO_CONTENT)
def leave_workspace(workspace_id: UUID, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    WorkspaceService(db).leave(current_user, workspace_id)


@router.patch("/{workspace_id}/members/{user_id}", response_model=MemberOut)
def set_member_role(workspace_id: UUID, user_id: UUID, payload: MemberUpdate, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return WorkspaceService(db).set_role(current_user, workspace_id, user_id, payload.role)


@router.delete("/{workspace_id}/members/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_member(workspace_id: UUID, user_id: UUID, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    WorkspaceService(db).remove_member(current_user, workspace_id, user_id)


@router.post("/{workspace_id}/invites", response_model=InviteCreated, status_code=status.HTTP_201_CREATED)
async def create_invite(workspace_id: UUID, payload: InviteCreate, request: Request, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Makes the invite link and, when email is set up, sends it to the person too."""
    created = WorkspaceService(db).invite(current_user, workspace_id, payload)
    from app.models.workspace import Workspace
    from app.services import email_service
    if email_service.enabled():
        ws = db.get(Workspace, workspace_id)
        link = str(request.base_url).rstrip("/") + f"/?invite={created.token}"
        created.emailed = await email_service.send_invite(created.email, getattr(current_user, "username", None) or "A teammate", ws.name if ws else "a workspace", created.role, link)
    return created


@router.delete("/{workspace_id}/invites/{invite_id}", status_code=status.HTTP_204_NO_CONTENT)
def revoke_invite(workspace_id: UUID, invite_id: UUID, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    WorkspaceService(db).revoke(current_user, workspace_id, invite_id)


@router.get("/{workspace_id}/activity", response_model=list[ActivityOut])
def workspace_activity(workspace_id: UUID, limit: int = 100, target_id: str | None = None,
                       current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return WorkspaceService(db).activity(current_user, workspace_id, limit, target_id)
