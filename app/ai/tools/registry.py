from __future__ import annotations

from typing import Any

from app.ai.tools.base import AITool


class ToolRegistry:
    def __init__(self):
        self._tools: dict[str, AITool] = {}

    def register(self, tool: AITool) -> None:
        self._tools[tool.name] = tool

    def get(self, name: str) -> AITool:
        if name not in self._tools:
            raise KeyError(name)
        return self._tools[name]

    def list(self) -> list[str]:
        return sorted(self._tools)

    def list_allowed(self, capabilities: list[str]) -> list[AITool]:
        return [
            tool for tool in self._tools.values()
            if tool.required_permission is None or tool.required_permission in capabilities
        ]

    def execute(self, name: str, context: Any, arguments: dict[str, Any]) -> dict[str, Any]:
        tool = self.get(name)
        # Validation of permissions should happen before calling execute, but we could do it here too
        return tool.run(context, arguments)


