from uuid import UUID

from sqlalchemy.orm import Session

from app.core.exceptions import CollectionAccessDeniedError, CollectionNotFoundError
from app.models.collection import Collection, CollectionTag
from app.models.user import User
from app.repositories.collection_repository import CollectionRepository
from app.schemas.collection import CollectionCreate, CollectionResponse, CollectionUpdate


class CollectionService:
    def __init__(self, db: Session):
        self.db = db
        self.repository = CollectionRepository(db)

    def _ensure_owner(self, collection: Collection, user_id: UUID) -> None:
        if collection.user_id != user_id:
            raise CollectionAccessDeniedError("You do not own this collection.")

    def _to_response(self, collection: Collection) -> CollectionResponse:
        return CollectionResponse.model_validate(collection)

    def create(self, user: User, payload: CollectionCreate) -> CollectionResponse:
        collection = Collection(
            user_id=user.id, name=payload.name, description=payload.description, is_favorite=payload.is_favorite,
            auth=payload.auth.model_dump(mode="json") if payload.auth else None,
            variables=[v.model_dump() for v in payload.variables] or None,
        )
        created = self.repository.create(collection)
        self.repository.replace_tags(created.id, payload.tags)
        return self._to_response(self.repository.get_by_id(created.id) or created)

    def list(self, user: User) -> list[CollectionResponse]:
        return [self._to_response(item) for item in self.repository.list_by_user(user.id)]

    def get(self, user: User, collection_id: UUID) -> CollectionResponse:
        collection = self.repository.get_by_id(collection_id)
        if collection is None:
            raise CollectionNotFoundError("Collection not found.")
        self._ensure_owner(collection, user.id)
        return self._to_response(collection)

    def update(self, user: User, collection_id: UUID, payload: CollectionUpdate) -> CollectionResponse:
        collection = self.repository.get_by_id(collection_id)
        if collection is None:
            raise CollectionNotFoundError("Collection not found.")
        self._ensure_owner(collection, user.id)
        data = payload.model_dump(exclude_unset=True, mode="json")
        tags = data.pop("tags", None)
        if "variables" in data:
            data["variables"] = data["variables"] or None
        for field in ("pre_request_script", "test_script"):
            if field in data:
                data[field] = data[field] if data[field] and data[field].strip() else None
        for key, value in data.items():
            setattr(collection, key, value)
        self.db.commit()
        self.db.refresh(collection)
        if tags is not None:
            self.repository.replace_tags(collection.id, tags)
        return self._to_response(self.repository.get_by_id(collection_id) or collection)

    def set_favorite(self, user: User, collection_id: UUID, is_favorite: bool) -> CollectionResponse:
        collection = self.repository.get_by_id(collection_id)
        if collection is None:
            raise CollectionNotFoundError("Collection not found.")
        self._ensure_owner(collection, user.id)
        collection.is_favorite = is_favorite
        self.db.commit()
        self.db.refresh(collection)
        return self._to_response(collection)

    def delete(self, user: User, collection_id: UUID) -> None:
        collection = self.repository.get_by_id(collection_id)
        if collection is None:
            raise CollectionNotFoundError("Collection not found.")
        self._ensure_owner(collection, user.id)
        from app.models.folder import Folder
        from app.models.request import Request
        folder_ids = [f.id for f in self.db.query(Folder).filter(Folder.collection_id == collection.id).all()]
        if folder_ids:  # requests stay (as drafts, as before); their folders go with the collection
            self.db.query(Request).filter(Request.folder_id.in_(folder_ids)).update({Request.folder_id: None}, synchronize_session=False)
            self.db.query(Folder).filter(Folder.id.in_(folder_ids)).update({Folder.parent_id: None}, synchronize_session=False)
            self.db.query(Folder).filter(Folder.id.in_(folder_ids)).delete(synchronize_session=False)
        self.repository.delete(collection)
