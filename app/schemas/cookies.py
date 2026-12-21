import re

from pydantic import BaseModel, ConfigDict, Field, field_validator

_NAME = re.compile(r"^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$")  # RFC 6265 token
_DOMAIN = re.compile(r"^(?=.{1,253}$)(?!-)[A-Za-z0-9.-]+$")


class StoredCookie(BaseModel):
    model_config = ConfigDict(extra="ignore")

    name: str = Field(..., min_length=1, max_length=256)
    value: str = Field(default="", max_length=4096)
    domain: str = Field(..., min_length=1, max_length=253)
    path: str = Field(default="/", max_length=1024)
    host_only: bool = True
    secure: bool = False
    http_only: bool = False
    expires: int | None = Field(default=None, ge=0)  # unix seconds; None = session cookie

    @field_validator("name")
    @classmethod
    def valid_name(cls, value: str) -> str:
        value = value.strip()
        if not _NAME.match(value):
            raise ValueError("Cookie names cannot contain spaces or any of ( ) < > @ , ; : \\ \" / [ ] ? = { }.")
        return value

    @field_validator("value")
    @classmethod
    def valid_value(cls, value: str) -> str:
        if any(ch in value for ch in ";\r\n"):
            raise ValueError("Cookie values cannot contain ; or line breaks.")
        return value

    @field_validator("domain")
    @classmethod
    def valid_domain(cls, value: str) -> str:
        value = value.strip().lower().lstrip(".")
        if not _DOMAIN.match(value):
            raise ValueError("Enter a domain like example.com.")
        return value

    @field_validator("path")
    @classmethod
    def valid_path(cls, value: str) -> str:
        value = value.strip() or "/"
        return value if value.startswith("/") else "/" + value


class CookieJarUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    cookies: list[StoredCookie] = Field(default_factory=list, max_length=300)


class CookieJarResponse(BaseModel):
    cookies: list[dict] = Field(default_factory=list)
