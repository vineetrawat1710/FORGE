"""AI writes a GraphQL query from the API's real schema.

The editor sends the schema (as SDL, trimmed to the parts that matter) and what the user wants. The page checks the
answer against the full schema and, if it is not valid, sends it back once with the errors to be fixed.
"""
from __future__ import annotations

import json
from typing import Any

from app.ai.agent.request_agent import _extract_json_object

SYSTEM_PROMPT = """You write GraphQL operations for Forge, an API client.
You get the API's schema (SDL) and what the user wants. Reply with ONLY JSON:
{"query": str, "variables": object, "explanation": str}
- Use only types, fields and arguments that exist in the schema. Never invent a field.
- Name the operation (e.g. query GetUserOrders). Put every input value in a variable ($id: ID!) and give it
  a realistic value in "variables" (use values the user gave; otherwise a plausible example).
- Select the fields the user asked for; if they named none, pick a few useful scalar fields (id, name, ...). Never select
  a field of an object type without a sub-selection.
- Lists with pagination arguments (first, last, limit): pass the number the user asked for.
- Use a mutation only when the user asks to create, change or delete something.
- explanation: one short sentence on what it does.
- If a current query is given, change that query as asked instead of starting over.
- If errors are given, they came from checking your last answer against the schema: fix them."""

MAX_SCHEMA = 60_000


def build_messages(prompt: str, schema: str, query: str | None, errors: list[str] | None) -> list[dict[str, str]]:
    shown = schema if len(schema) <= MAX_SCHEMA else schema[:MAX_SCHEMA] + "\n# …(schema cut; the rest is not shown)"
    parts = [f"Schema:\n{shown}", f"\nWhat the user wants: {prompt}"]
    if query and query.strip():
        parts.append(f"\nCurrent query:\n{query[:8000]}")
    if errors:
        parts.append("\nErrors in your last answer:\n" + "\n".join(f"- {e}" for e in errors[:12]))
    return [{"role": "system", "content": SYSTEM_PROMPT}, {"role": "user", "content": "\n".join(parts)}]


async def write_query(provider: Any, prompt: str, schema: str, query: str | None = None, errors: list[str] | None = None) -> dict[str, Any]:
    message = await provider.complete(build_messages(prompt, schema, query, errors), response_format={"type": "json_object"}, max_tokens=1800)
    data = _extract_json_object(message.get("content") or "") or {}
    out_query = str(data.get("query") or "").strip() if isinstance(data, dict) else ""
    if not out_query:
        return {"query": "", "variables": "", "explanation": "The AI could not write a query for that. Try saying it differently."}
    variables = data.get("variables")
    if isinstance(variables, str):
        try:
            variables = json.loads(variables)
        except ValueError:
            variables = {}
    variables_text = json.dumps(variables, indent=2) if isinstance(variables, dict) and variables else ""
    return {"query": out_query, "variables": variables_text, "explanation": str(data.get("explanation") or "")[:300]}
