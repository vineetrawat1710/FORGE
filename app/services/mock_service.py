import asyncio
import hmac
import time
from datetime import datetime, timezone
from uuid import UUID

import httpx
from sqlalchemy.orm import Session, selectinload

from app.core.config import get_settings

from app.core.exceptions import MockLimitError, MockNotFoundError
from app.models.collection import Collection
from app.models.mock import MockServer, new_mock_key
from app.models.request import Request
from app.schemas.mock import MockCreate, MockDetail, MockEndpoint, MockExampleRef, MockResponse, MockUpdate
from app.services.collection_service import CollectionService
from app.utils.mock_matching import Candidate, choose, split_url

MAX_MOCKS_PER_USER = 20
MAX_CALLS_KEPT = 50
# never copied from an example onto the mock response
_SKIP_HEADERS = {"content-length", "content-encoding", "transfer-encoding", "connection", "keep-alive", "date", "server",
                 "content-security-policy", "strict-transport-security", "x-frame-options", "access-control-allow-origin",
                 "access-control-allow-credentials"}


def _path_of(url: str | None) -> str:
    segments, _ = split_url(url)
    return "/" + "/".join(segments)


def _requests_with_examples(db: Session, collection_id: UUID) -> list[Request]:
    return (db.query(Request).options(selectinload(Request.examples))
            .filter(Request.collection_id == collection_id).order_by(Request.created_at).all())


def candidates_for(requests: list[Request]) -> list[Candidate]:
    out: list[Candidate] = []
    for request in requests:
        own_segments, _ = split_url(request.url)
        for example in request.examples or []:
            snap = example.request_snapshot or {}
            snap_segments, snap_query = split_url(snap.get("url"))
            query = list(snap_query) + [(str(q.get("key")), str(q.get("value", ""))) for q in snap.get("query_parameters") or [] if q.get("key")]
            paths = [p for p in (snap_segments if snap.get("url") else None, own_segments) if p is not None]
            out.append(Candidate(example=example, request=request, method=str(snap.get("method") or request.method).upper(),
                                 paths=paths or [own_segments], query=list(dict.fromkeys(query))))
    return out


class MockService:
    def __init__(self, db: Session):
        self.db = db

    # ---------------------------------------------------------------- owner side

    def _mock(self, user, mock_id: UUID, edit: bool = False) -> MockServer:
        from app.services import workspace_access as access
        check = access.check_edit if edit else access.check_read
        return check(self.db, user, self.db.get(MockServer, mock_id), MockNotFoundError("Mock server not found."))

    def _summary(self, mock: MockServer, base_url: str, requests: list[Request] | None = None) -> dict:
        collection = self.db.get(Collection, mock.collection_id)
        requests = requests if requests is not None else _requests_with_examples(self.db, mock.collection_id)
        return dict(
            id=mock.id, collection_id=mock.collection_id, collection_name=collection.name if collection else "",
            name=mock.name, slug=mock.slug, url=f"{base_url.rstrip('/')}/mock/{mock.slug}",
            is_active=mock.is_active, delay_ms=mock.delay_ms, is_private=mock.is_private,
            mock_key=mock.mock_key if mock.is_private else None,
            endpoint_count=sum(1 for r in requests if r.examples), example_count=sum(len(r.examples or []) for r in requests),
            created_at=mock.created_at,
        )

    def list_all(self, user, base_url: str) -> list[MockResponse]:
        from app.services import workspace_access as access
        mocks = self.db.query(MockServer).filter(access.in_current(self.db, user, MockServer)).order_by(MockServer.created_at).all()
        return [MockResponse(**self._summary(m, base_url)) for m in mocks]

    def detail(self, user, mock_id: UUID, base_url: str) -> MockDetail:
        mock = self._mock(user, mock_id)
        requests = _requests_with_examples(self.db, mock.collection_id)
        endpoints = []
        for request in requests:
            if not request.examples:
                continue
            own = _path_of(request.url)
            endpoints.append(MockEndpoint(
                request_id=request.id, request_name=request.name, method=request.method, path=own,
                examples=[MockExampleRef(id=e.id, name=e.name, status_code=e.status_code,
                                         path=_path_of((e.request_snapshot or {}).get("url") or request.url)) for e in request.examples],
            ))
        return MockDetail(**self._summary(mock, base_url, requests), endpoints=endpoints,
                          requests_without_examples=sum(1 for r in requests if not r.examples), calls=mock.call_log or [])

    def create(self, user, payload: MockCreate, base_url: str) -> MockDetail:
        from app.core.exceptions import CollectionNotFoundError
        from app.services import workspace_access as access
        collection = access.check_edit(self.db, user, self.db.get(Collection, payload.collection_id), CollectionNotFoundError("Collection not found."))
        workspace_id = collection.workspace_id or access.current_workspace_id(self.db, user)
        if self.db.query(MockServer).filter(MockServer.workspace_id == workspace_id).count() >= MAX_MOCKS_PER_USER:
            raise MockLimitError(f"A workspace can have up to {MAX_MOCKS_PER_USER} mock servers. Delete one first.")
        mock = MockServer(user_id=user.id, workspace_id=workspace_id, collection_id=collection.id, name=payload.name or f"{collection.name} mock",
                          delay_ms=payload.delay_ms, is_private=payload.is_private,
                          mock_key=new_mock_key() if payload.is_private else None)
        self.db.add(mock)
        self.db.commit()
        access.log(self.db, user, workspace_id, "created", "mock", mock.name, mock.id)
        return self.detail(user, mock.id, base_url)

    def update(self, user, mock_id: UUID, payload: MockUpdate, base_url: str) -> MockDetail:
        mock = self._mock(user, mock_id, edit=True)
        data = payload.model_dump(exclude_unset=True)
        for key in ("name", "delay_ms", "is_active", "is_private"):
            if data.get(key) is not None:
                setattr(mock, key, data[key])
        if mock.is_private and (not mock.mock_key or payload.regenerate_key):
            mock.mock_key = new_mock_key()
        self.db.commit()
        return self.detail(user, mock.id, base_url)

    def clear_calls(self, user, mock_id: UUID) -> None:
        mock = self._mock(user, mock_id, edit=True)
        mock.call_log = []
        self.db.commit()

    def delete(self, user, mock_id: UUID) -> None:
        from app.services import workspace_access as access
        mock = self._mock(user, mock_id, edit=True)
        ws, name, mid = mock.workspace_id, mock.name, mock.id
        self.db.delete(mock)
        self.db.commit()
        access.log(self.db, user, ws, "deleted", "mock", name, mid)

    # ---------------------------------------------------------------- public side

    def serve(self, slug: str, method: str, path: str, query: list[tuple[str, str]], headers) -> tuple[int, dict[str, str], bytes]:
        started = time.monotonic()
        mock = self.db.query(MockServer).filter(MockServer.slug == slug).first()
        if mock is None or not mock.is_active:
            return _error(404, "mockNotFound", "There is no running mock server at this address.")
        if mock.is_private:
            given = headers.get("x-mock-key") or ""
            if not mock.mock_key or not hmac.compare_digest(given.encode(), mock.mock_key.encode()):
                return _error(401, "mockKeyRequired", "This mock server is private. Send its key in the x-mock-key header.")
        if mock.delay_ms:
            time.sleep(mock.delay_ms / 1000)

        picked = choose(candidates_for(_requests_with_examples(self.db, mock.collection_id)), method, path, query,
                        headers.get("x-mock-response-name"), headers.get("x-mock-response-code"))
        shown_path = "/" + path.strip("/") + (("?" + "&".join(f"{k}={v}" for k, v in query)) if query else "")
        if picked is None:
            status, out_headers, body = _error(
                404, "mockRequestNotFound", f"No saved example matches {method.upper()} {shown_path}.",
                "Save an example on a request in this collection with the same method and path. Path parts like :id or {{id}} match any value.")
            example = None
        else:
            example = picked.example
            status = example.status_code or 200
            out_headers = {}
            for h in example.response_headers or []:
                key = str(h.get("key", "")).strip()
                if key and key.lower() not in _SKIP_HEADERS:
                    out_headers[key] = str(h.get("value", "")).encode("latin-1", "replace").decode("latin-1")
            out_headers["x-mock-example"] = (example.name or "").encode("ascii", "replace").decode("ascii")
            body = b"" if method.upper() == "HEAD" or status in (204, 304) or status < 200 else (example.response_body or "").encode()
            if body and not any(k.lower() == "content-type" for k in out_headers):
                out_headers["Content-Type"] = "text/plain; charset=utf-8"

        entry = {"at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "method": method.upper(), "path": shown_path[:300],
                 "status": status, "example": example.name if example else None, "example_id": str(example.id) if example else None,
                 "ms": int((time.monotonic() - started) * 1000)}
        mock.call_log = [entry, *(mock.call_log or [])][:MAX_CALLS_KEPT]
        self.db.commit()
        return status, out_headers, body


def _error(status: int, name: str, message: str, hint: str | None = None) -> tuple[int, dict[str, str], bytes]:
    import json
    payload = {"error": {"name": name, "message": message, **({"hint": hint} if hint else {})}}
    return status, {"Content-Type": "application/json"}, json.dumps(payload).encode()


_LOOPBACK = {"localhost", "127.0.0.1", "::1"}


def _own_mock_slug(host: str | None, path: str) -> str | None:
    """The slug when host+path point at one of this server's mock URLs, else None (no database check)."""
    if not path.startswith("/mock/"):
        return None
    host = (host or "").lower().strip("[]")
    own = _LOOPBACK | {h.lower() for h in get_settings().trusted_host_list() if "*" not in h}
    if host not in own:
        return None
    return path[len("/mock/"):].partition("/")[0] or None


def is_local_mock_url(url: str) -> bool:
    """True when the URL is one of our existing mock servers (served in-process, so the private-address rule does not apply)."""
    from urllib.parse import urlsplit
    parts = urlsplit(url)
    slug = _own_mock_slug(parts.hostname, parts.path)
    if not slug:
        return False
    from app.core.database import SessionLocal
    db = SessionLocal()
    try:
        return db.query(MockServer.id).filter(MockServer.slug == slug).first() is not None
    finally:
        db.close()


async def answer_locally(request: httpx.Request) -> httpx.Response | None:
    """Requests from Forge to Forge's own mock servers are answered here, without a network call.
    Locally the mock URL is 127.0.0.1, which the request sender otherwise blocks (as it should)."""
    path = request.url.path
    slug = _own_mock_slug(request.url.host, path)
    if not slug:
        return None
    rest = path[len("/mock/"):].partition("/")[2]

    def run():
        from app.core.database import SessionLocal  # late: tests swap the database module
        db = SessionLocal()
        try:
            if db.query(MockServer.id).filter(MockServer.slug == slug).first() is None:
                return None  # not one of ours: normal rules apply (and localhost stays blocked)
            return MockService(db).serve(slug, request.method, rest, list(request.url.params.multi_items()), request.headers)
        finally:
            db.close()

    result = await asyncio.to_thread(run)
    if result is None:
        return None
    status, headers, body = result
    return httpx.Response(status, headers={**headers, "x-forge-mock": "served inside Forge"}, content=body, request=request)
