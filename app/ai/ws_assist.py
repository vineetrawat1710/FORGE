"""AI for WebSocket requests: explain a conversation, or write the next message from what the server sent."""
from __future__ import annotations

import json
from typing import Any

from app.ai.agent.request_agent import _extract_json_object

EXPLAIN_PROMPT = """You explain WebSocket conversations for Forge, an API client.
You get the URL and the messages in order (↑ sent by the user, ↓ received from the server) plus connection events.
Reply with ONLY JSON: {"title": str, "points": [{"kind": "data"|"cause"|"fix"|"insight"|"next_step"|"warning", "text": str}]}
- title: one plain line with the main finding (max 90 chars).
- 2 to 6 points, each one short fact (max ~30 words): what protocol or message shapes you see (e.g. JSON-RPC, a subscribe/ack
  pattern, heartbeats), what the server answered, errors and why, and why it closed (explain the close code, e.g. 1008 policy
  violation usually means auth). Quote real field names in `backticks`. Never invent messages that are not shown.
- If the user asks something specific, answer that."""

WRITE_PROMPT = """You write the next WebSocket message for Forge, an API client.
You get the URL, the conversation so far (↑ sent, ↓ received) and what the user wants.
Reply with ONLY JSON: {"message": str, "format": "json"|"text", "explanation": str}
- Follow the message shapes the server and the user already used (field names, envelopes like {"type": ..., "payload": ...},
  JSON-RPC ids that increase). If nothing was exchanged yet, write a sensible first message for what the user asked.
- message: the exact text to send; for JSON, pretty-printed with 2 spaces.
- explanation: one short sentence."""

MAX_MESSAGES = 40
MAX_EACH = 1500


def _conversation(items: list[dict[str, Any]]) -> str:
    lines = []
    for m in items[-MAX_MESSAGES:]:
        arrow = {"sent": "↑", "received": "↓"}.get(str(m.get("dir")), "•")
        data = str(m.get("data") or "")
        if len(data) > MAX_EACH:
            data = data[:MAX_EACH] + " …(cut)"
        lines.append(f"{arrow} {data}")
    return "\n".join(lines) or "(nothing exchanged yet)"


async def explain(provider: Any, url: str, items: list[dict[str, Any]], question: str | None) -> dict[str, Any]:
    user = f"URL: {url}\nConversation:\n{_conversation(items)}" + (f"\n\nThe user asks: {question}" if question else "")
    message = await provider.complete([{"role": "system", "content": EXPLAIN_PROMPT}, {"role": "user", "content": user}],
                                      response_format={"type": "json_object"}, max_tokens=900)
    data = _extract_json_object(message.get("content") or "") or {}
    points = [p for p in (data.get("points") or []) if isinstance(p, dict) and str(p.get("text") or "").strip()][:6]
    return {"title": str(data.get("title") or "Here is what happened")[:120],
            "points": [{"kind": str(p.get("kind") or "data"), "text": str(p["text"])[:400]} for p in points]}


async def write(provider: Any, url: str, items: list[dict[str, Any]], want: str) -> dict[str, Any]:
    user = f"URL: {url}\nConversation:\n{_conversation(items)}\n\nWhat the user wants to send: {want}"
    message = await provider.complete([{"role": "system", "content": WRITE_PROMPT}, {"role": "user", "content": user}],
                                      response_format={"type": "json_object"}, max_tokens=900)
    data = _extract_json_object(message.get("content") or "") or {}
    text = data.get("message")
    if isinstance(text, (dict, list)):
        text = json.dumps(text, indent=2)
    text = str(text or "").strip()
    fmt = "text"
    try:  # JSON whatever the model called it: shown pretty, sent as JSON
        parsed = json.loads(text)
        if isinstance(parsed, (dict, list)):
            text, fmt = json.dumps(parsed, indent=2), "json"
    except ValueError:
        pass
    return {"message": text, "format": fmt, "explanation": str(data.get("explanation") or "")[:300]}
