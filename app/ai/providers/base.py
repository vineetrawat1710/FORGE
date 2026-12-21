from __future__ import annotations

from typing import Any, AsyncGenerator, Protocol


class AIProvider(Protocol):
    name: str

    async def generate(self, system_prompt: str, messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None = None) -> dict[str, Any]: ...

    async def stream(self, system_prompt: str, messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None = None) -> AsyncGenerator[dict[str, Any], None]: ...

