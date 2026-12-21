from __future__ import annotations

from dataclasses import dataclass, field
from uuid import UUID

from sqlalchemy.orm import Session

from app.models.request import Request
from app.models.user import User
from app.services.collection_service import CollectionService
from app.services.environment_service import EnvironmentService
from app.services.request_service import RequestService


@dataclass
class AIContext:
    user: dict[str, object]
    request: dict[str, object] | None = None
    collection: dict[str, object] | None = None
    environment: dict[str, object] | None = None
    execution_result: dict[str, object] | None = None
    conversation: list[dict[str, str]] = field(default_factory=list)


class AIContextBuilder:
    def __init__(self, db: Session):
        self.request_service = RequestService(db)
        self.collection_service = CollectionService(db)
        self.environment_service = EnvironmentService(db)

    def build(
        self,
        user: User,
        request_id: UUID | None = None,
        collection_id: UUID | None = None,
        environment_id: UUID | None = None,
        execution_result: dict | None = None,
        conversation: list | None = None,
    ) -> AIContext:
        ctx = AIContext(user={"id": str(user.id), "username": user.username})
        
        environment = None
        if environment_id is not None:
            environment = self.environment_service.get(user, environment_id)
            ctx.environment = {"id": str(environment.id), "name": environment.name, "variables": list((environment.variables or {}).keys())}

        if request_id is not None:
            request = self.request_service.get(user, request_id)
            ctx.request = self.build_request_snapshot(request, environment)
            ctx.request["id"] = str(request.id)
            ctx.request["name"] = request.name
        
        if collection_id is not None:
            collection = self.collection_service.get(user, collection_id)
            ctx.collection = {"id": str(collection.id), "name": collection.name}
            
        if execution_result:
            ctx.execution_result = self.build_response_snapshot(execution_result)
            
        ctx.conversation = (conversation or [])[-10:]
        return ctx

    def build_response_snapshot(self, execution_result: dict) -> dict:
        result = dict(execution_result)
        # Enforce size limits (e.g. 100KB)
        body = result.get("body")
        if isinstance(body, str) and len(body) > 102400:
            result["body"] = body[:102400] + f"... (Truncated. Received {len(body)} bytes, analyzed 100KB)"
        
        # Sanitize sensitive headers and cookies
        if "headers" in result and isinstance(result["headers"], dict):
            headers = dict(result["headers"])
            for key in list(headers.keys()):
                if key.lower() in ["set-cookie", "authorization", "x-api-key", "token"]:
                    headers[key] = "***REDACTED***"
            result["headers"] = headers
            
        if "cookies" in result and isinstance(result["cookies"], list):
            result["cookies"] = [{"name": c.get("name"), "value": "***REDACTED***"} for c in result["cookies"]]
            
        return result

    def build_request_snapshot(self, request: Request, environment=None) -> dict[str, object]:
        # Secret sanitization logic
        headers = []
        for h in request.headers:
            if not h.enabled: continue
            # Mask common secret headers
            val = h.value
            if h.key.lower() in ["authorization", "x-api-key", "cookie", "set-cookie", "token"]:
                val = "***REDACTED***"
            headers.append({"name": h.key, "value": val})

        auth = {"type": "none", "configured": False, "secret": False}
        if request.authorization and request.authorization.type != "none":
            auth = {
                "type": request.authorization.type,
                "configured": True,
                "secret": True
            }

        query = [{"name": q.key, "value": q.value} for q in request.query_parameters if q.enabled]

        return {
            "method": request.method,
            "url": request.url,
            "query": query,
            "headers": headers,
            "authorization": auth,
            "body": request.body if request.body_type != "none" else None,
            "body_type": request.body_type,
            "environment": environment.name if environment else None
        }

