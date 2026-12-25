from uuid import UUID

import json

from fastapi import APIRouter, Depends, Body, status
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.dependencies import get_current_user
from app.schemas.import_export import ExportResponse, ImportSummary, PostmanPreviewResponse
from app.schemas.user import UserResponse
from app.core.exceptions import ImportValidationError
from app.services.import_export_service import ImportExportService, export_postman_environment, import_postman_environment
from app.utils.spec_fetch import fetch_spec

router = APIRouter(prefix="/api/v1", tags=["import-export"])

@router.post("/import/postman/preview", response_model=PostmanPreviewResponse)
def import_postman_preview(
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
    content: str = Body(...),
) -> PostmanPreviewResponse:
    return ImportExportService(db).import_postman_preview(current_user, content)


@router.post("/import/postman", response_model=ImportSummary, status_code=status.HTTP_201_CREATED)
def import_postman(
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
    content: str = Body(...),
    collection_name: str | None = Body(default=None),
    collection_id: UUID | None = Body(default=None),
) -> ImportSummary:
    return ImportExportService(db).import_postman(
        current_user, 
        content, 
        collection_name=collection_name, 
        collection_id=collection_id
    )


@router.post("/import/openapi/preview")
async def import_openapi_preview(
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
    content: str | None = Body(default=None, max_length=5_000_000),
    url: str | None = Body(default=None, max_length=2000),
) -> dict:
    """What an OpenAPI/Swagger import would create. Give the document's text, or a link to fetch it from;
    the fetched text comes back so the import itself does not download it again."""
    if not content and not url:
        raise ImportValidationError("Paste a document or a link.")
    if url and not content:
        content = await fetch_spec(url)
        if _looks_like_postman(content):  # one box for every kind of link: say what it is, the page imports it as Postman
            return {"kind": "postman", "content": content, "source_url": url}
    preview = ImportExportService(db).import_openapi_preview(current_user, content, source_url=url or None)
    return {"kind": "openapi", **preview, "content": content if url else None, "source_url": url or None}


def _looks_like_postman(content: str) -> bool:
    try:
        doc = json.loads(content)
    except ValueError:
        return False
    info = doc.get("info") if isinstance(doc, dict) else None
    return isinstance(info, dict) and ("postman" in str(info.get("schema", "")).lower() or "_postman_id" in info)


@router.post("/import/openapi", response_model=ImportSummary, status_code=status.HTTP_201_CREATED)
def import_openapi(
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
    content: str = Body(..., max_length=5_000_000),
    collection_name: str | None = Body(default=None, max_length=120),
    collection_id: UUID | None = Body(default=None),
    source_url: str | None = Body(default=None, max_length=2000),
) -> ImportSummary:
    return ImportExportService(db).import_openapi(current_user, content, collection_name=collection_name, collection_id=collection_id, source_url=source_url)


@router.post("/import/curl/parse")
def parse_curl(
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
    content: str = Body(..., embed=True, max_length=100_000),
) -> dict:
    return ImportExportService(db).parse_curl(current_user, content)


@router.post("/import/curl", response_model=ImportSummary, status_code=status.HTTP_201_CREATED)
def import_curl(
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
    content: str = Body(...),
    collection_id: UUID | None = Body(default=None),
) -> ImportSummary:
    return ImportExportService(db).import_curl(current_user, content, collection_id=collection_id)


@router.post("/import/environment", response_model=ImportSummary, status_code=status.HTTP_201_CREATED)
def import_environment(
    payload: dict = Body(...),
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ImportSummary:
    content = payload.get("content") if isinstance(payload, dict) else None
    if not isinstance(content, str) or not content.strip():
        raise ImportValidationError("Paste or choose a Postman environment file.")
    if len(content) > 2_000_000:
        raise ImportValidationError("That file is too big (2 MB at most).")
    return import_postman_environment(db, current_user, content)


@router.get("/export/environment/{environment_id}", response_model=ExportResponse)
def export_environment(
    environment_id: UUID,
    include_secrets: bool = False,
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ExportResponse:
    name, payload = export_postman_environment(db, current_user, environment_id, include_secrets)
    safe = "".join(ch if ch.isalnum() or ch in "-_ " else "_" for ch in name).strip() or "environment"
    return ExportResponse(format="postman_environment", filename=f"{safe}.postman_environment.json", content=json.dumps(payload, indent=2))


@router.get("/export/postman/{collection_id}", response_model=ExportResponse)
def export_postman(
    collection_id: UUID,
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ExportResponse:
    payload = ImportExportService(db).export_postman(current_user, collection_id)
    return ExportResponse(format="postman", filename=f"{collection_id}.postman.json", content=json.dumps(payload, indent=2))


@router.get("/export/openapi/{collection_id}", response_model=ExportResponse)
def export_openapi(
    collection_id: UUID,
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ExportResponse:
    payload = ImportExportService(db).export_openapi(current_user, collection_id)
    return ExportResponse(format="openapi", filename=f"{collection_id}.openapi.json", content=json.dumps(payload, indent=2))


@router.get("/export/curl/{request_id}", response_model=ExportResponse)
def export_curl(
    request_id: UUID,
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ExportResponse:
    content = ImportExportService(db).export_curl(current_user, request_id)
    return ExportResponse(format="curl", filename=f"{request_id}.sh", content=content)
