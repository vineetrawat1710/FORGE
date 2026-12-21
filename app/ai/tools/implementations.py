from __future__ import annotations

from uuid import UUID
from typing import Any

from app.ai.context.context_builder import AIContext
from app.ai.tools.base import AITool
from app.models.request import Request
from app.models.user import User
from app.services.collection_service import CollectionService
from app.services.environment_service import EnvironmentService
from app.services.execution_service import ExecutionService
from app.services.request_service import RequestService

class GetCurrentRequestTool:
    name = "get_current_request"
    description = "Retrieves the currently open API request."
    input_schema = {"type": "object", "properties": {}}
    output_schema = {"type": "object"}
    required_permission = "read_request"

    def run(self, context: AIContext, arguments: dict[str, Any]) -> dict[str, Any]:
        return {"request": context.request}

class GetCurrentResponseTool:
    name = "get_current_response"
    description = "Retrieves the execution response for the currently open request, if any."
    input_schema = {"type": "object", "properties": {}}
    output_schema = {"type": "object"}
    required_permission = "read_response"

    def run(self, context: AIContext, arguments: dict[str, Any]) -> dict[str, Any]:
        return {"response": context.execution_result}

from app.ai.execution.router import ExecutionRouter, ExecutionTarget
import asyncio

class ExecuteCurrentRequestTool:
    name = "execute_current_request"
    description = "Executes the currently open API request."
    input_schema = {"type": "object", "properties": {}}
    output_schema = {"type": "object"}
    required_permission = "execute_request"

    def __init__(self, execution_service: ExecutionService):
        self.router = ExecutionRouter(execution_service)

    def run(self, context: AIContext, arguments: dict[str, Any]) -> dict[str, Any]:
        if not context.request:
            return {"error": "No current request found in context"}
        request_id = UUID(str(context.request["id"]))
        user_id = UUID(str(context.user["id"]))
        user = User(id=user_id, username=str(context.user.get("username", "ai")), email=f"{user_id.hex}@local", password_hash="ai-tool")
        
        # In a synchronous run method, use asyncio.run to call the async router.
        # Ensure we are not already in a loop.
        try:
            loop = asyncio.get_running_loop()
            # If in an active event loop, this is tricky. We'll assume the framework supports running async tasks 
            # or we are calling it in a separate thread, but typically run() is executed in a thread pool.
        except RuntimeError:
            pass
        return asyncio.run(self.router.execute(user, request_id, ExecutionTarget.CLOUD))


class SearchRequestsTool:
    name = "search_requests"
    description = "Searches for requests by name or URL."
    input_schema = {"type": "object", "properties": {"query": {"type": "string"}}, "required": ["query"]}
    output_schema = {"type": "object", "properties": {"requests": {"type": "array", "items": {"type": "string"}}}}
    required_permission = "list_collection_requests"

    def __init__(self, request_service: RequestService):
        self.request_service = request_service

    def run(self, context: Any, arguments: dict[str, Any]) -> dict[str, Any]:
        query = str(arguments.get("query", "")).lower()
        user_id = UUID(str(context.user["id"]))
        return {"requests": [r.name for r in self.request_service.repository.list_by_user(user_id) if query in r.name.lower() or query in r.url.lower()]}


class SearchCollectionsTool:
    name = "search_collections"
    description = "Searches for collections by name."
    input_schema = {"type": "object", "properties": {"query": {"type": "string"}}, "required": ["query"]}
    output_schema = {"type": "object", "properties": {"collections": {"type": "array", "items": {"type": "string"}}}}
    required_permission = "list_collections"

    def __init__(self, collection_service: CollectionService):
        self.collection_service = collection_service

    def run(self, context: Any, arguments: dict[str, Any]) -> dict[str, Any]:
        query = str(arguments.get("query", "")).lower()
        user_id = UUID(str(context.user["id"]))
        return {"collections": [c.name for c in self.collection_service.repository.list_by_user(user_id) if query in c.name.lower()]}


class GenerateDocumentationTool:
    name = "generate_documentation"
    description = "Generates documentation for a request."
    input_schema = {"type": "object", "properties": {}}
    output_schema = {"type": "object", "properties": {"markdown": {"type": "string"}}}
    required_permission = "generate_documentation"

    def run(self, context: Any, arguments: dict[str, Any]) -> dict[str, Any]:
        return {"markdown": f"## {context.request['name'] if context.request else 'Request'}"}


class GenerateCodeTool:
    name = "generate_code"
    description = "Generates code snippet for a request."
    input_schema = {"type": "object", "properties": {"language": {"type": "string"}}}
    output_schema = {"type": "object", "properties": {"language": {"type": "string"}, "code": {"type": "string"}}}
    required_permission = "generate_documentation"

    def run(self, context: Any, arguments: dict[str, Any]) -> dict[str, Any]:
        language = str(arguments.get("language", "curl"))
        return {"language": language, "code": f"curl -X {context.request['method']} '{context.request['url']}'" if context.request else ""}


class ExplainResponseTool:
    name = "explain_response"
    description = "Explains an HTTP response."
    input_schema = {"type": "object", "properties": {"status_code": {"type": "integer"}, "headers": {"type": "object"}, "body": {"type": "string"}}, "required": ["status_code"]}
    output_schema = {"type": "object", "properties": {"explanation": {"type": "string"}}}
    required_permission = "analyze_history"

    def run(self, context: Any, arguments: dict[str, Any]) -> dict[str, Any]:
        status_code = int(arguments.get("status_code", 0))
        headers = arguments.get("headers") or {}
        body = str(arguments.get("body") or "")
        if status_code == 401:
            if any("www-authenticate" in str(key).lower() for key in headers):
                explanation = "The request was unauthorized and the server returned an authentication challenge."
            else:
                explanation = "The request was unauthorized, likely because credentials or tokens are invalid."
        elif status_code >= 400:
            explanation = "The request failed with a client or server error."
        else:
            explanation = "The response was successful."
        if body and status_code >= 400:
            explanation = f"{explanation} The response body suggests an error was returned."
        return {"explanation": explanation}


class EnvironmentLookupTool:
    name = "environment_lookup"
    description = "Looks up an environment variable value."
    input_schema = {"type": "object", "properties": {"key": {"type": "string"}}, "required": ["key"]}
    output_schema = {"type": "object", "properties": {"key": {"type": "string"}, "value": {"type": "string"}}}
    required_permission = "get_active_environment_metadata"

    def __init__(self, environment_service: EnvironmentService):
        self.environment_service = environment_service

    def run(self, context: Any, arguments: dict[str, Any]) -> dict[str, Any]:
        key = str(arguments["key"])
        user_id = UUID(str(context.user["id"]))
        environment = self.environment_service.get_active_environment(user_id)
        value = (environment.variables or {}).get(key, {})
        return {"key": key, "value": value.get("value") if isinstance(value, dict) else value}
