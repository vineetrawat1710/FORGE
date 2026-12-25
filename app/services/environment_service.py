import re
from uuid import UUID

from sqlalchemy.orm import Session

from app.core.exceptions import ActiveEnvironmentNotFoundError, EnvironmentAccessDeniedError, EnvironmentNotFoundError
from app.models.environment import Environment
from app.models.user import User
from app.repositories.environment_repository import EnvironmentRepository
from app.schemas.environment import EnvironmentCreate, EnvironmentListItem, EnvironmentResponse, EnvironmentUpdate
from app.services import workspace_access as access


VARIABLE_PATTERN = re.compile(r"\{\{([A-Z0-9_]+)\}\}")


class EnvironmentService:
    def __init__(self, db: Session):
        self.db = db
        self.repository = EnvironmentRepository(db)

    def _ensure_ownership(self, environment: Environment, user_id: UUID) -> None:
        if environment.user_id != user_id:
            raise EnvironmentAccessDeniedError("You do not own this environment.")

    def _mask_variables(self, variables: dict[str, dict[str, object]]) -> dict[str, dict[str, object]]:
        masked: dict[str, dict[str, object]] = {}
        for key, value in variables.items():
            if isinstance(value, dict):
                masked_value = dict(value)
                if masked_value.get("secret") is True and "value" in masked_value:
                    masked_value["value"] = "****"
                masked[key] = masked_value
        return masked

    def _is_active(self, user, environment: Environment) -> bool:
        if user is None:
            return bool(environment.is_active)
        active = self.repository.get_active_by_user(user)
        return active is not None and active.id == environment.id

    def _to_response(self, environment: Environment, user=None) -> EnvironmentResponse:
        return EnvironmentResponse(
            id=environment.id,
            user_id=environment.user_id,
            workspace_id=environment.workspace_id,
            name=environment.name,
            description=environment.description,
            variables=self._mask_variables(environment.variables or {}),
            is_active=self._is_active(user, environment),
            created_at=environment.created_at,
            updated_at=environment.updated_at,
        )

    def _to_list_item(self, environment: Environment, active_id=None) -> EnvironmentListItem:
        return EnvironmentListItem(
            id=environment.id, name=environment.name, description=environment.description,
            is_active=active_id is not None and environment.id == active_id,
            created_at=environment.created_at, updated_at=environment.updated_at,
        )

    def _owned(self, user: User, environment_id: UUID, edit: bool) -> Environment:
        environment = self.repository.get_by_id(environment_id)
        not_found = EnvironmentNotFoundError("Environment not found.")
        if edit:
            return access.check_edit(self.db, user, environment, not_found)
        return access.check_read(self.db, user, environment, not_found)

    def create(self, user: User, payload: EnvironmentCreate) -> EnvironmentResponse:
        workspace_id = access.check_can_create(self.db, user)
        environment = Environment(
            user_id=user.id,
            workspace_id=workspace_id,
            name=payload.name,
            description=payload.description,
            variables=payload.variables,
            is_active=False,
        )
        created = self.repository.create(environment)
        if payload.is_active:
            self.repository.set_active(user, created)
        access.log(self.db, user, workspace_id, "created", "environment", created.name, created.id)
        return self._to_response(created, user)

    def list(self, user: User) -> list[EnvironmentListItem]:
        active = self.repository.get_active_by_user(user)
        active_id = active.id if active is not None else None
        return [self._to_list_item(environment, active_id) for environment in self.repository.list_by_user(user)]

    def get(self, user: User, environment_id: UUID) -> EnvironmentResponse:
        return self._to_response(self._owned(user, environment_id, edit=False), user)

    def update(self, user: User, environment_id: UUID, payload: EnvironmentUpdate) -> EnvironmentResponse:
        environment = self._owned(user, environment_id, edit=True)
        data = payload.model_dump(exclude_unset=True)
        data.pop("is_active", None)  # activating is per member: use activate()
        updated = self.repository.update(environment, data)
        access.log(self.db, user, updated.workspace_id, "updated", "environment", updated.name, updated.id, ", ".join(data) or None)
        return self._to_response(updated, user)

    def delete(self, user: User, environment_id: UUID) -> None:
        environment = self._owned(user, environment_id, edit=True)
        ws, name, eid = environment.workspace_id, environment.name, environment.id
        self.repository.delete(environment)
        access.log(self.db, user, ws, "deleted", "environment", name, eid)

    def activate(self, user: User, environment_id: UUID) -> EnvironmentResponse:
        """Any member (viewers too) picks which environment they use; it changes nothing for others."""
        environment = self._owned(user, environment_id, edit=False)
        if environment.workspace_id is not None and environment.workspace_id != access.current_workspace_id(self.db, user):
            raise EnvironmentNotFoundError("Environment not found.")  # only one of the open workspace's environments
        self.repository.set_active(user, environment)
        return self._to_response(environment, user)

    def deactivate(self, user: User) -> None:
        self.repository.set_active(user, None)

    def get_active_environment(self, user_id) -> Environment:
        environment = self.repository.get_active_by_user(user_id)
        if environment is None:
            raise ActiveEnvironmentNotFoundError("No active environment found.")
        return environment

    def resolve_variables(self, text: str, user_id: UUID) -> str:
        environment = self.get_active_environment(user_id)
        variables = environment.variables or {}

        def replace(match: re.Match[str]) -> str:
            key = match.group(1)
            raw = variables.get(key, {})
            if isinstance(raw, dict):
                value = raw.get("value")
                if value is not None:
                    return str(value)
            return match.group(0)

        return VARIABLE_PATTERN.sub(replace, text)
