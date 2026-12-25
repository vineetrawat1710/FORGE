from uuid import UUID

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.models.environment import Environment


class EnvironmentRepository:
    def __init__(self, db: Session):
        self.db = db

    def create(self, environment: Environment) -> Environment:
        self.db.add(environment)
        self.db.commit()
        self.db.refresh(environment)
        return environment

    def get_by_id(self, environment_id: UUID) -> Environment | None:
        return self.db.get(Environment, environment_id)

    def list_by_user(self, user) -> list[Environment]:
        """Environments of the current workspace (`user` may be a bare id: their personal workspace)."""
        from app.services import workspace_access as access
        user = access.as_user(user)
        return list(self.db.execute(select(Environment).where(access.in_current(self.db, user, Environment)).order_by(Environment.created_at.desc())).scalars())

    def get_active_by_user(self, user) -> Environment | None:
        """This member's active environment in the current workspace (each member picks their own)."""
        from app.services import workspace_access as access
        user = access.as_user(user)
        ws = access.current_workspace_id(self.db, user)
        row = access.member(self.db, user.id, ws)
        if row is not None and row.active_environment_id:
            env = self.db.get(Environment, row.active_environment_id)
            if env is not None and access.can_read(self.db, user, env):
                return env
            return None
        if access.is_personal(self.db, ws):  # rows from before workspaces kept the flag on the environment
            stmt = select(Environment).where(Environment.user_id == user.id, Environment.is_active.is_(True), access.in_current(self.db, user, Environment))
            return self.db.execute(stmt).scalars().first()
        return None

    def set_active(self, user, environment: Environment | None) -> None:
        """Make `environment` this member's active one in the current workspace (None = no environment)."""
        from app.services import workspace_access as access
        user = access.as_user(user)
        ws = access.current_workspace_id(self.db, user)
        row = access.member(self.db, user.id, ws)
        if row is not None:
            row.active_environment_id = environment.id if environment is not None else None
        if access.is_personal(self.db, ws):  # keep the old flag in step in the personal workspace
            stmt = update(Environment).where(Environment.user_id == user.id, Environment.is_active.is_(True)).values(is_active=False)
            self.db.execute(stmt)
            if environment is not None:
                environment.is_active = True
        self.db.commit()

    def unset_active_for_user(self, user) -> None:
        self.set_active(user, None)

    def update(self, environment: Environment, data: dict) -> Environment:
        for key, value in data.items():
            if hasattr(environment, key):
                setattr(environment, key, value)
        self.db.commit()
        self.db.refresh(environment)
        return environment

    def delete(self, environment: Environment) -> None:
        self.db.delete(environment)
        self.db.commit()
