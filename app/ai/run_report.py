"""AI summary of a whole collection run: what failed, grouped by cause, with fixes. Used by the runner's
"Explain failures", monitors and API checks. Without the AI it still returns a plain grouped summary."""
from __future__ import annotations

import json
import logging
from collections import Counter, defaultdict
from typing import Any

logger = logging.getLogger(__name__)

PROMPT = """You are Forge AI. You get the results of running a whole API collection (every request with its status,
error and failed tests). Explain the run to a developer.
Reply with ONLY a JSON object: {"title": str, "points": [{"kind": "cause|fix|data|insight|warning|next_step", "text": str, "requests": [str]}]}
- title: one line with the main finding, e.g. "38 of 42 requests pass; 3 fail with 401 (missing token)".
- Group failures that share a cause into ONE point (list their request names in "requests"), then give a concrete fix for each group.
- Mention slow requests (over 2 s) and responses that don't match what tests expect.
- 2 to 8 points, each one short sentence. Never invent requests or numbers. If everything passed, say so in the title and add 1-2 useful insights."""


def _failed(r: dict[str, Any]) -> bool:
    return bool(r.get("error")) or (r.get("status_code") or 0) >= 400 or (r.get("failed") or 0) > 0 or bool(r.get("script_error"))


def _compact(results: list[dict[str, Any]]) -> list[dict[str, Any]]:
    rows = []
    for r in results[:150]:
        row = {"name": r.get("name"), "method": r.get("method"), "url": (r.get("url") or "")[:160], "status": r.get("status_code"),
               "ms": round(r.get("duration_ms") or 0)}
        if r.get("error"):
            row["error"] = str(r["error"])[:200]
        if r.get("script_error"):
            row["script_error"] = str(r["script_error"])[:200]
        bad = [t for t in r.get("tests") or [] if not t.get("passed") and not t.get("skipped")]
        if bad:
            row["failed_tests"] = [f"{t.get('name')}: {str(t.get('error') or '')[:120]}" for t in bad[:4]]
        rows.append(row)
    return rows


def plain_summary(summary: dict[str, Any], results: list[dict[str, Any]]) -> dict[str, Any]:
    """Grouped facts without the AI."""
    total = len(results)
    failed = [r for r in results if _failed(r)]
    if not failed:
        title = f"All {total} request{'s' if total != 1 else ''} passed"
        return {"title": title, "points": [{"kind": "data", "text": f"{summary.get('tests_passed', 0)} tests passed in {round((summary.get('duration_ms') or 0) / 1000, 1)} s.", "requests": []}], "by_ai": False}
    groups: dict[str, list[str]] = defaultdict(list)
    for r in failed:
        key = (f"HTTP {r['status_code']}" if (r.get("status_code") or 0) >= 400 else "error: " + str(r.get("error"))[:80] if r.get("error")
               else "script error" if r.get("script_error") else "failed tests")
        groups[key].append(str(r.get("name")))
    points = [{"kind": "cause", "text": f"{len(names)} failed with {key}.", "requests": names[:20]} for key, names in sorted(groups.items(), key=lambda kv: -len(kv[1]))]
    return {"title": f"{total - len(failed)} of {total} requests passed", "points": points[:8], "by_ai": False}


async def explain_run(summary: dict[str, Any], results: list[dict[str, Any]], provider: Any = None, docs_note: str | None = None) -> dict[str, Any]:
    fallback = plain_summary(summary, results)
    if provider is None:
        try:
            from app.ai.providers.groq_provider import GroqProvider
            from app.core.config import get_settings
            provider = GroqProvider(model=get_settings().ai_chat_model)
        except Exception:  # AI not configured
            return fallback
    statuses = Counter(str(r.get("status_code")) for r in results)
    context = {"collection": summary.get("collection_name"), "environment": summary.get("environment"),
               "requests": len(results), "failed_requests": summary.get("failed_requests"), "tests_passed": summary.get("tests_passed"),
               "tests_failed": summary.get("tests_failed"), "status_codes": dict(statuses), "results": _compact(results)}
    if docs_note:
        context["docs"] = docs_note[:3000]
    try:
        message = await provider.complete([{"role": "system", "content": PROMPT}, {"role": "user", "content": json.dumps(context, ensure_ascii=False)}], max_tokens=1500)
        from app.ai.agent.request_agent import _extract_json_object
        data = _extract_json_object(message.get("content") or "")
    except Exception:
        logger.warning("Run summary by AI failed", exc_info=True)
        return fallback
    if not isinstance(data, dict) or not data.get("points"):
        return fallback
    kinds = {"cause", "fix", "data", "insight", "warning", "next_step"}
    points = []
    for p in data.get("points") or []:
        if isinstance(p, dict) and str(p.get("text", "")).strip():
            names = [str(n) for n in (p.get("requests") or []) if isinstance(n, (str, int))][:20]
            points.append({"kind": p.get("kind") if p.get("kind") in kinds else "insight", "text": str(p["text"]).strip()[:400], "requests": names})
    return {"title": str(data.get("title") or fallback["title"]).strip()[:200], "points": points[:8], "by_ai": True}
