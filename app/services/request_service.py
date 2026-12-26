from uuid import UUID

from sqlalchemy.orm import Session

from app.core.exceptions import EnvironmentAccessDeniedError, EnvironmentNotFoundError, InvalidAuthorizationError, RequestNotFoundError
from app.utils.auth_fields import AWS_OPTIONS, OAUTH2_OPTIONS, auth_values
from app.models.environment import Environment
from app.models.request import AuthorizationType, BodyType, Request, RequestAuthorization, RequestExample, RequestHeader, RequestQueryParameter
from app.models.user import User
from app.repositories.request_repository import RequestRepository
from app.schemas.request import (
    RequestAuthorizationBase,
    RequestAuthorizationResponse,
    RequestCreate,
    RequestHeaderBase,
    RequestHeaderResponse,
    RequestQueryParameterBase,
    RequestQueryParameterResponse,
    RequestResponse,
    RequestUpdate,
)
from app.services.environment_service import EnvironmentService
from app.services import workspace_access as access


class RequestService:
    def __init__(self, db: Session):
        self.db = db
        self.repository = RequestRepository(db)
        self.environment_service = EnvironmentService(db)

    def _ensure_request_owner(self, request: Request, user, edit: bool = True) -> None:
        """Members of the request's workspace may open it; admins and editors may change it."""
        not_found = RequestNotFoundError("Request not found.")
        (access.check_edit if edit else access.check_read)(self.db, user, request, not_found)

    def _ensure_environment_owner(self, environment_id: UUID | None, user) -> None:
        if environment_id is None:
            return
        access.check_read(self.db, user, self.db.get(Environment, environment_id), EnvironmentNotFoundError("Environment not found."))

    def _workspace_for(self, user, collection_id: UUID | None) -> UUID:
        """Where a request lives: its collection's workspace (you must be able to edit it), else the current one."""
        if collection_id is None:
            return access.check_can_create(self.db, user)
        from app.core.exceptions import CollectionNotFoundError
        from app.models.collection import Collection
        collection = access.check_edit(self.db, user, self.db.get(Collection, collection_id), CollectionNotFoundError("Collection not found."))
        return collection.workspace_id or access.current_workspace_id(self.db, user)

    def _build_headers(self, headers: list[RequestHeaderBase]) -> list[RequestHeader]:
        return [RequestHeader(key=item.key, value=item.value, description=item.description, enabled=item.enabled) for item in headers]

    def _build_query_parameters(self, params: list[RequestQueryParameterBase]) -> list[RequestQueryParameter]:
        return [RequestQueryParameter(key=item.key, value=item.value, description=item.description, enabled=item.enabled) for item in params]

    def _build_authorization(self, authorization: RequestAuthorizationBase) -> RequestAuthorization | None:
        if authorization.type == AuthorizationType.NONE:
            return None
        if authorization.type == AuthorizationType.BEARER:
            if not authorization.token:
                raise InvalidAuthorizationError("Bearer token is required.")
            return RequestAuthorization(type=authorization.type.value, token=authorization.token)
        if authorization.type == AuthorizationType.BASIC:
            if not authorization.username or not authorization.password:
                raise InvalidAuthorizationError("Basic authentication requires username and password.")
            return RequestAuthorization(type=authorization.type.value, username=authorization.username, password=authorization.password)
        if authorization.type == AuthorizationType.API_KEY:
            if not authorization.api_key_name or not authorization.api_key_value or not authorization.api_key_in:
                raise InvalidAuthorizationError("API key authentication requires name, value, and location.")
            return RequestAuthorization(
                type=authorization.type.value,
                api_key_name=authorization.api_key_name,
                api_key_value=authorization.api_key_value,
                api_key_in=authorization.api_key_in,
            )
        if authorization.type == AuthorizationType.INHERIT:
            return RequestAuthorization(type=authorization.type.value)
        options = authorization.options or {}
        if authorization.type == AuthorizationType.DIGEST:
            if not authorization.username or not authorization.password:
                raise InvalidAuthorizationError("Digest authentication requires username and password.")
            return RequestAuthorization(type=authorization.type.value, username=authorization.username, password=authorization.password)
        if authorization.type == AuthorizationType.OAUTH2:
            # the token can come later ("Get new access token"), so saving without one is fine
            kept = {k: v for k, v in options.items() if k in OAUTH2_OPTIONS}
            return RequestAuthorization(type=authorization.type.value, token=authorization.token, options=kept or None)
        if authorization.type == AuthorizationType.AWS_V4:
            kept = {k: v for k, v in options.items() if k in AWS_OPTIONS}
            if not kept.get("access_key") or not kept.get("secret_key"):
                raise InvalidAuthorizationError("AWS Signature requires an access key and a secret key.")
            return RequestAuthorization(type=authorization.type.value, options=kept)
        raise InvalidAuthorizationError("Unsupported authorization type.")

    def _to_response(self, request: Request) -> RequestResponse:
        headers = [RequestHeaderResponse.model_validate(header) for header in request.headers]
        query_parameters = [RequestQueryParameterResponse.model_validate(item) for item in request.query_parameters]
        authorization = (
            RequestAuthorizationResponse.model_validate(request.authorization)
            if request.authorization is not None
            else None
        )
        return RequestResponse(
            id=request.id,
            user_id=request.user_id,
            workspace_id=request.workspace_id,
            updated_by=request.updated_by,
            collection_id=request.collection_id,
            folder_id=request.folder_id,
            position=request.position,
            environment_id=request.environment_id,
            name=request.name,
            description=request.description,
            method=request.method,
            url=request.url,
            body=request.body,
            body_type=request.body_type,
            timeout=request.timeout,
            follow_redirects=request.follow_redirects,
            verify_ssl=request.verify_ssl,
            is_favorite=request.is_favorite,
            pre_request_script=request.pre_request_script,
            test_script=request.test_script,
            kind=request.kind or "http",
            ws_config=request.ws_config,
            created_at=request.created_at,
            updated_at=request.updated_at,
            headers=headers,
            query_parameters=query_parameters,
            authorization=authorization,
        )

    def create(self, user: User, payload: RequestCreate) -> RequestResponse:
        self._ensure_environment_owner(payload.environment_id, user)
        workspace_id = self._workspace_for(user, payload.collection_id)
        from app.services.folder_service import FolderService
        FolderService(self.db).check_target(user, payload.collection_id, payload.folder_id)
        request = Request(
            user_id=user.id,
            workspace_id=workspace_id,
            updated_by=user.id,
            collection_id=payload.collection_id,
            folder_id=payload.folder_id,
            environment_id=payload.environment_id,
            name=payload.name,
            description=payload.description,
            method=payload.method.value,
            url=str(payload.url),
            body=payload.body,
            body_type=payload.body_type.value,
            timeout=payload.timeout,
            follow_redirects=payload.follow_redirects,
            verify_ssl=payload.verify_ssl,
            is_favorite=payload.is_favorite,
            pre_request_script=payload.pre_request_script,
            test_script=payload.test_script,
            kind=payload.kind,
            ws_config=payload.ws_config.model_dump() if payload.ws_config else None,
        )
        created = self.repository.create(request)
        self.repository.add_headers(created.id, self._build_headers(payload.headers))
        self.repository.add_query_parameters(created.id, self._build_query_parameters(payload.query_parameters))
        self.repository.set_authorization(created.id, self._build_authorization(payload.authorization))
        access.log(self.db, user, workspace_id, "created", "request", payload.name, created.id)
        return self._to_response(self.repository.get_by_id(created.id) or created)

    def list(self, user: User) -> list[RequestResponse]:
        return [self._to_response(item) for item in self.repository.list_by_user(user)]

    def get(self, user: User, request_id: UUID) -> RequestResponse:
        request = self.repository.get_by_id(request_id)
        if request is None:
            raise RequestNotFoundError("Request not found.")
        self._ensure_request_owner(request, user, edit=False)
        return self._to_response(request)

    def update(self, user: User, request_id: UUID, payload: RequestUpdate) -> RequestResponse:
        request = self.repository.get_by_id(request_id)
        if request is None:
            raise RequestNotFoundError("Request not found.")
        self._ensure_request_owner(request, user)

        data = payload.model_dump(exclude_unset=True, exclude={"headers", "query_parameters", "authorization"})
        if "environment_id" in data:
            self._ensure_environment_owner(data["environment_id"], user)
        if "method" in data:
            data["method"] = data["method"].value
        if "url" in data and data["url"] is not None:
            data["url"] = str(data["url"])
        if "body_type" in data and data["body_type"] is not None:
            data["body_type"] = data["body_type"].value
        if "kind" in data and data["kind"] is None:
            del data["kind"]
        if "collection_id" in data or "folder_id" in data:
            from app.models.folder import Folder
            from app.services.folder_service import FolderService
            collection_id = data.get("collection_id", request.collection_id)
            folder_id = data.get("folder_id", request.folder_id)
            if "folder_id" not in data and folder_id is not None:  # moved to another collection: leave a folder that is not in it
                current = self.db.get(Folder, folder_id)
                if current is None or current.collection_id != collection_id:
                    data["folder_id"] = folder_id = None
            FolderService(self.db).check_target(user, collection_id, folder_id)
            if collection_id != request.collection_id:
                data["workspace_id"] = self._workspace_for(user, collection_id) if collection_id else request.workspace_id
        for key, value in data.items():
            setattr(request, key, value)
        access.touched(user, request)
        if payload.headers is not None:
            self.repository.replace_headers(request.id, self._build_headers(payload.headers))
        if payload.query_parameters is not None:
            self.repository.replace_query_parameters(request.id, self._build_query_parameters(payload.query_parameters))
        if payload.authorization is not None:
            self.repository.replace_authorization(request.id, self._build_authorization(payload.authorization))
        self.db.commit()
        access.log(self.db, user, request.workspace_id, "updated", "request", request.name, request.id)
        return self._to_response(self.repository.get_by_id(request.id) or request)

    def delete(self, user: User, request_id: UUID) -> None:
        request = self.repository.get_by_id(request_id)
        if request is None:
            raise RequestNotFoundError("Request not found.")
        self._ensure_request_owner(request, user)
        ws, name, rid = request.workspace_id, request.name, request.id
        self.repository.delete(request)
        access.log(self.db, user, ws, "deleted", "request", name, rid)

    def duplicate(self, user: User, request_id: UUID, overrides: RequestUpdate | None = None) -> RequestResponse:
        request = self.repository.get_by_id(request_id)
        if request is None:
            raise RequestNotFoundError("Request not found.")
        self._ensure_request_owner(request, user, edit=False)

        # Base properties from original
        new_data = {
            "name": request.name,
            "description": request.description,
            "method": request.method,
            "url": request.url,
            "body": request.body,
            "body_type": request.body_type,
            "timeout": request.timeout,
            "follow_redirects": request.follow_redirects,
            "verify_ssl": request.verify_ssl,
            "is_favorite": request.is_favorite,
            "pre_request_script": request.pre_request_script,
            "test_script": request.test_script,
            "kind": request.kind or "http",
            "ws_config": request.ws_config,
            "collection_id": request.collection_id,
            "folder_id": request.folder_id,
            "environment_id": request.environment_id,
        }

        # Apply overrides if present (e.g. duplicating a dirty draft)
        if overrides:
            override_data = overrides.model_dump(exclude_unset=True, exclude={"headers", "query_parameters", "authorization"})
            if "environment_id" in override_data:
                self._ensure_environment_owner(override_data["environment_id"], user)
            if "method" in override_data:
                override_data["method"] = override_data["method"].value
            if "url" in override_data and override_data["url"] is not None:
                override_data["url"] = str(override_data["url"])
            if "body_type" in override_data and override_data["body_type"] is not None:
                override_data["body_type"] = override_data["body_type"].value
            
            new_data.update(override_data)

        # Generate unique name
        base_name = new_data["name"]
        if not base_name.endswith(" Copy") and " Copy " not in base_name:
            base_name = f"{base_name} Copy"
        
        siblings = self.repository.list_by_user(user)
        if new_data["collection_id"]:
            siblings = [s for s in siblings if s.collection_id == new_data["collection_id"]]
        else:
            siblings = [s for s in siblings if s.collection_id is None]
            
        existing_names = {s.name for s in siblings}
        
        final_name = base_name
        counter = 2
        while final_name in existing_names:
            final_name = f"{base_name} {counter}"
            counter += 1
            
        new_data["name"] = final_name

        from app.services.folder_service import FolderService
        if new_data.get("folder_id") is not None:
            FolderService(self.db).check_target(user, new_data.get("collection_id"), new_data["folder_id"])

        # Create new Request
        new_request = Request(user_id=user.id, updated_by=user.id, workspace_id=self._workspace_for(user, new_data.get("collection_id")), **new_data)
        created = self.repository.create(new_request)

        # Duplicate headers
        headers_to_add = []
        if overrides and overrides.headers is not None:
            headers_to_add = self._build_headers(overrides.headers)
        else:
            headers_to_add = [
                RequestHeader(key=h.key, value=h.value, description=h.description, enabled=h.enabled)
                for h in request.headers
            ]
        self.repository.add_headers(created.id, headers_to_add)

        # Duplicate query parameters
        params_to_add = []
        if overrides and overrides.query_parameters is not None:
            params_to_add = self._build_query_parameters(overrides.query_parameters)
        else:
            params_to_add = [
                RequestQueryParameter(key=p.key, value=p.value, description=p.description, enabled=p.enabled)
                for p in request.query_parameters
            ]
        self.repository.add_query_parameters(created.id, params_to_add)

        # Duplicate authorization
        auth_to_add = None
        if overrides and overrides.authorization is not None:
            auth_to_add = self._build_authorization(overrides.authorization)
        elif request.authorization:
            auth_to_add = RequestAuthorization(**auth_values(request.authorization))
        self.repository.set_authorization(created.id, auth_to_add)

        # Duplicate saved examples, like Postman
        for example in request.examples or []:
            self.db.add(RequestExample(request_id=created.id, user_id=example.user_id, workspace_id=created.workspace_id, name=example.name, status_code=example.status_code,
                                       reason_phrase=example.reason_phrase, response_headers=example.response_headers,
                                       response_body=example.response_body, request_snapshot=example.request_snapshot))
        self.db.commit()

        return self._to_response(self.repository.get_by_id(created.id) or created)
