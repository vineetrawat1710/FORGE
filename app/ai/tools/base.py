from __future__ import annotations

from typing import Any, Protocol


class AITool(Protocol):
    name: str
    description: str
    input_schema: dict[str, Any]
    output_schema: dict[str, Any]
    required_permission: str | None

    def run(self, context: Any, arguments: dict[str, Any]) -> dict[str, Any]: ...



