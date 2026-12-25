from uuid import UUID

from sqlalchemy.orm import Session

from app.core.exceptions import ExampleLimitError, RequestNotFoundError
from app.models.request import Request, RequestExample
from app.schemas.example import ExampleCreate, ExampleResponse, ExampleSummary, ExampleUpdate
from app.utils import request_bodies

MAX_EXAMPLES_PER_REQUEST = 50


def request_snapshot(request: Request) -> dict:
    """What an example remembers about the request (file contents left out)."""
    return {
        "method": request.method,
        "url": request.url,
        "headers": [{"key": h.key, "value": h.value} for h in (request.headers or []) if h.enabled],
        "query_parameters": [{"key": q.key, "value": q.value} for q in (request.query_parameters or []) if q.enabled],
        "body_type": request.body_type,
        "body": request_bodies.without_file_data(request.body_type, request.body),
    }


def _clean_snapshot(snapshot: dict) -> dict:
    keep = {"method", "url", "headers", "query_parameters", "body_type", "body"}
    out = {k: v for k, v in snapshot.items() if k in keep}
    out["body"] = request_bodies.without_file_data(str(out.get("body_type") or "none"), out.get("body"))
    return out


class ExampleNotFoundError(RequestNotFoundError):
    """No such example (or not yours)."""


class ExampleService:
    def __init__(self, db: Session):
        self.db = db

    # an example belongs to its request: whoever can open the request can see it, editors can change it
    def _request(self, user, request_id: UUID, edit: bool = False) -> Request:
        from app.services import workspace_access as access
        check = access.check_edit if edit else access.check_read
        return check(self.db, user, self.db.get(Request, request_id), RequestNotFoundError("Request not found."))

    def _example(self, user, example_id: UUID, edit: bool = False) -> RequestExample:
        example = self.db.get(RequestExample, example_id)
        if example is None:
            raise ExampleNotFoundError("Example not found.")
        try:
            self._request(user, example.request_id, edit)
        except RequestNotFoundError:
            raise ExampleNotFoundError("Example not found.") from None
        return example

    def list_all(self, user) -> list[ExampleSummary]:
        from app.services import workspace_access as access
        rows = (self.db.query(RequestExample).join(Request, Request.id == RequestExample.request_id)
                .filter(access.in_current(self.db, user, Request)).order_by(RequestExample.created_at).all())
        return [ExampleSummary.model_validate(r) for r in rows]

    def list_for(self, user, request_id: UUID) -> list[ExampleResponse]:
        request = self._request(user, request_id)
        return [ExampleResponse.model_validate(e) for e in request.examples]

    def get(self, user, example_id: UUID) -> ExampleResponse:
        return ExampleResponse.model_validate(self._example(user, example_id))

    def create(self, user, request_id: UUID, payload: ExampleCreate) -> ExampleResponse:
        request = self._request(user, request_id, edit=True)
        if len(request.examples) >= MAX_EXAMPLES_PER_REQUEST:
            raise ExampleLimitError(f"A request can keep up to {MAX_EXAMPLES_PER_REQUEST} examples. Delete one first.")
        example = RequestExample(
            request_id=request.id, user_id=user.id, workspace_id=request.workspace_id, name=payload.name, status_code=payload.status_code,
            reason_phrase=payload.reason_phrase, response_headers=[h.model_dump() for h in payload.response_headers] or None,
            response_body=payload.response_body,
            request_snapshot=_clean_snapshot(payload.request_snapshot) if payload.request_snapshot else request_snapshot(request),
        )
        self.db.add(example)
        self.db.commit()
        self.db.refresh(example)
        return ExampleResponse.model_validate(example)

    def update(self, user, example_id: UUID, payload: ExampleUpdate) -> ExampleResponse:
        example = self._example(user, example_id, edit=True)
        data = payload.model_dump(exclude_unset=True)
        if "response_headers" in data:
            data["response_headers"] = data["response_headers"] or None
        for key, value in data.items():
            if key == "name" and not value:
                continue
            setattr(example, key, value)
        self.db.commit()
        self.db.refresh(example)
        return ExampleResponse.model_validate(example)

    def delete(self, user, example_id: UUID) -> None:
        self.db.delete(self._example(user, example_id, edit=True))
        self.db.commit()
