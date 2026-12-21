"""Postman item.response[] (saved examples) <-> our RequestExample fields."""
from __future__ import annotations

import json
from typing import Any

from app.schemas.example import MAX_EXAMPLE_BODY
from app.utils import request_bodies


def _raw_url(url: Any) -> str:
    if isinstance(url, dict):
        return str(url.get("raw") or "")
    return str(url or "")


def from_postman(raw: Any) -> dict | None:
    """One Postman response -> kwargs for RequestExample (without ids)."""
    if not isinstance(raw, dict):
        return None
    original = raw.get("originalRequest") if isinstance(raw.get("originalRequest"), dict) else {}
    body_type, body = request_bodies.from_postman(original.get("body"))
    code = raw.get("code")
    headers = [{"key": str(h.get("key")), "value": str(h.get("value") or "")} for h in (raw.get("header") or []) if isinstance(h, dict) and h.get("key")]
    text = raw.get("body")
    return {
        "name": (str(raw.get("name") or "Example").strip() or "Example")[:120],
        "status_code": int(code) if isinstance(code, int) and 100 <= code <= 599 else None,
        "reason_phrase": str(raw["status"])[:120] if raw.get("status") else None,
        "response_headers": headers[:200] or None,
        "response_body": str(text)[:MAX_EXAMPLE_BODY] if text is not None else None,
        "request_snapshot": {
            "method": str(original.get("method") or "GET").upper(),
            "url": _raw_url(original.get("url")),
            "headers": [{"key": str(h.get("key")), "value": str(h.get("value") or "")} for h in (original.get("header") or []) if isinstance(h, dict) and h.get("key") and not h.get("disabled")],
            "query_parameters": [],
            "body_type": body_type,
            "body": request_bodies.without_file_data(body_type, body),
        },
    }


def to_postman(example) -> dict:
    snap = example.request_snapshot or {}
    headers = example.response_headers or []
    content_type = next((h.get("value", "") for h in headers if str(h.get("key", "")).lower() == "content-type"), "")
    original: dict[str, Any] = {
        "method": snap.get("method") or "GET",
        "header": [{"key": h.get("key"), "value": h.get("value", "")} for h in snap.get("headers") or []],
        "url": {"raw": snap.get("url") or ""},
    }
    body = request_bodies.to_postman(str(snap.get("body_type") or "none"), snap.get("body"))
    if body:
        original["body"] = body
    out = {
        "name": example.name,
        "originalRequest": original,
        "status": example.reason_phrase or "",
        "code": example.status_code,
        "header": [{"key": h.get("key"), "value": h.get("value", "")} for h in headers],
        "body": example.response_body or "",
    }
    preview = "json" if "json" in content_type else "html" if "html" in content_type else "xml" if "xml" in content_type else None
    if preview is None and example.response_body:
        try:
            json.loads(example.response_body)
            preview = "json"
        except ValueError:
            preview = "text"
    out["_postman_previewlanguage"] = preview or "text"
    return out
