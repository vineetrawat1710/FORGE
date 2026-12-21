from enum import Enum
from uuid import UUID
from typing import Any

from app.models.user import User
from app.services.execution_service import ExecutionService
from app.schemas.request import ExecutionResponse

class ExecutionTarget(Enum):
    CLOUD = "cloud"
    LOCAL = "local"

class RequestExecutor:
    async def execute(self, user: User, request_id: UUID) -> dict[str, Any]:
        raise NotImplementedError

class CloudExecutor(RequestExecutor):
    def __init__(self, execution_service: ExecutionService):
        self.execution_service = execution_service

    async def execute(self, user: User, request_id: UUID) -> dict[str, Any]:
        execution_response = await self.execution_service.execute(user, request_id)
        return execution_response.model_dump()

class LocalExecutor(RequestExecutor):
    async def execute(self, user: User, request_id: UUID) -> dict[str, Any]:
        raise NotImplementedError("Local execution is not yet implemented in this phase.")

class ExecutionRouter:
    def __init__(self, execution_service: ExecutionService):
        self.cloud_executor = CloudExecutor(execution_service)
        self.local_executor = LocalExecutor()

    async def execute(self, user: User, request_id: UUID, target: ExecutionTarget = ExecutionTarget.CLOUD) -> dict[str, Any]:
        if target == ExecutionTarget.CLOUD:
            return await self.cloud_executor.execute(user, request_id)
        elif target == ExecutionTarget.LOCAL:
            return await self.local_executor.execute(user, request_id)
        raise ValueError("Invalid execution target")
