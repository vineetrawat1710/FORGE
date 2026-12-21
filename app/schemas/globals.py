from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas.collection import CollectionVariable, _unique_variables


class GlobalsUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    variables: list[CollectionVariable] = Field(default_factory=list, max_length=500)

    @field_validator("variables")
    @classmethod
    def unique_variables(cls, value):
        return _unique_variables(value)


class GlobalsResponse(BaseModel):
    variables: list[dict] = Field(default_factory=list)
