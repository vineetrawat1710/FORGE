"""Request bodies: how each body type is stored (a string in requests.body), sent, shown and converted.

Stored formats
  json/text/xml   the text itself
  form            "a=1&b=2" (application/x-www-form-urlencoded)
  multipart       JSON list: [{"key", "value", "enabled", "type": "text"|"file", "file": {"name", "type", "size", "data"}}]
  graphql         JSON object: {"query": "...", "variables": "<JSON text>"}
  binary          JSON object: {"name", "type", "size", "data"}  (data = base64)
"""
from __future__ import annotations

import base64
import binascii
import json
from typing import Any, Callable
from urllib.parse import parse_qsl, urlencode

import httpx

MAX_FILE_BYTES = 5 * 1024 * 1024  # per file; the API request carrying it (base64) must stay under MAX_REQUEST_SIZE


class BodyError(ValueError):
    """A body that cannot be sent as stored (bad JSON, missing file...)."""


def _json(body: str | None, kind: str) -> Any:
    try:
        return json.loads(body or "")
    except ValueError as exc:
        raise BodyError(f"The {kind} body is damaged. Open the Body tab and set it again.") from exc


def parse_graphql(body: str | None) -> tuple[str, str]:
    if not body or not body.strip():
        return "", ""
    try:
        data = json.loads(body)
    except ValueError:
        return body, ""  # plain query text (imported or typed elsewhere)
    if not isinstance(data, dict):
        return body, ""
    variables = data.get("variables") or ""
    if not isinstance(variables, str):
        variables = json.dumps(variables, indent=2)
    return str(data.get("query") or ""), variables


def graphql_operation(body: str | None) -> str:
    """The operation to run when the query holds several (GraphQL's operationName), or ""."""
    try:
        data = json.loads(body or "")
    except ValueError:
        return ""
    return str(data.get("operationName") or "").strip() if isinstance(data, dict) else ""


def make_graphql(query: str, variables: str = "") -> str:
    return json.dumps({"query": query, "variables": variables})


def parse_file(value: Any) -> dict[str, Any] | None:
    if not isinstance(value, dict) or not value.get("name"):
        return None
    return {"name": str(value["name"]), "type": str(value.get("type") or ""), "size": int(value.get("size") or 0), "data": str(value.get("data") or "")}


def file_bytes(file: dict[str, Any]) -> bytes:
    if not file.get("data"):
        raise BodyError(f'The file "{file["name"]}" is not attached (imported requests and history keep only the name). Choose it again in the Body tab.')
    try:
        raw = base64.b64decode(file["data"], validate=True)
    except (binascii.Error, ValueError) as exc:
        raise BodyError(f'The file "{file["name"]}" is damaged. Choose it again in the Body tab.') from exc
    if len(raw) > MAX_FILE_BYTES:
        raise BodyError(f'The file "{file["name"]}" is larger than {MAX_FILE_BYTES // (1024 * 1024)} MB.')
    return raw


def parse_multipart(body: str | None) -> list[dict[str, Any]]:
    if not body or not body.strip():
        return []
    data = _json(body, "form data")
    if not isinstance(data, list):
        raise BodyError("The form data body is damaged. Open the Body tab and set it again.")
    rows = []
    for item in data:
        if isinstance(item, dict) and str(item.get("key") or "").strip():
            rows.append({"key": str(item["key"]).strip(), "value": str(item.get("value") or ""), "enabled": item.get("enabled") is not False,
                         "type": "file" if item.get("type") == "file" else "text", "file": parse_file(item.get("file")),
                         "description": item.get("description")})
    return rows


def encode(body_type: str, body: str | None, resolve: Callable[[str], str]) -> tuple[bytes | None, str | None]:
    """The bytes to send and their default Content-Type. `resolve` fills {{variables}} (never inside file data)."""
    if body_type == "none" or body is None:
        return None, None
    if body_type == "binary":
        file = parse_file(_json(body, "binary"))
        if file is None:
            raise BodyError("Choose a file in the Body tab (Binary).")
        return file_bytes(file), file["type"] or "application/octet-stream"
    if body_type == "graphql":
        query, variables_text = parse_graphql(body)
        query = resolve(query)
        payload: dict[str, Any] = {"query": query}
        if graphql_operation(body):
            payload["operationName"] = graphql_operation(body)
        variables_text = resolve(variables_text).strip()
        if variables_text:
            try:
                variables = json.loads(variables_text)
            except ValueError as exc:
                raise BodyError(f"GraphQL variables are not valid JSON: {exc.msg} (line {exc.lineno}).") from exc
            if not isinstance(variables, dict):
                raise BodyError("GraphQL variables must be a JSON object, like {\"id\": 1}.")
            payload["variables"] = variables
        return json.dumps(payload).encode("utf-8"), "application/json"
    if body_type == "multipart":
        fields: list[tuple[str, Any]] = []
        for row in parse_multipart(body):
            if not row["enabled"]:
                continue
            key = resolve(row["key"])
            if row["type"] == "file":
                file = row["file"]
                if file is None:
                    raise BodyError(f'Form field "{key}": choose a file.')
                fields.append((key, (file["name"], file_bytes(file), file["type"] or "application/octet-stream")))
            else:
                fields.append((key, (None, resolve(row["value"]).encode("utf-8"))))
        if not fields:
            return b"", None
        built = httpx.Request("POST", "http://body.invalid/", files=fields)
        built.read()
        return built.content, built.headers["content-type"]  # includes the boundary
    if body_type == "form":
        pairs = parse_qsl(body, keep_blank_values=True)
        return urlencode([(resolve(k), resolve(v)) for k, v in pairs]).encode("utf-8"), "application/x-www-form-urlencoded"
    text = resolve(body).encode("utf-8")
    return text, {"json": "application/json", "text": "text/plain", "xml": "application/xml"}.get(body_type)


def without_file_data(body_type: str, body: str | None) -> str | None:
    """Same body with file contents removed (history, AI context): only names and sizes stay."""
    if not body or body_type not in ("binary", "multipart"):
        return body
    try:
        data = json.loads(body)
    except ValueError:
        return body
    if body_type == "binary" and isinstance(data, dict):
        return json.dumps({**data, "data": ""})
    if isinstance(data, list):
        return json.dumps([{**r, "file": {**r["file"], "data": ""}} if isinstance(r, dict) and isinstance(r.get("file"), dict) else r for r in data])
    return body


def describe(body_type: str, body: str | None) -> str | None:
    """Short human/AI-readable form (no file contents)."""
    if body_type == "binary":
        try:
            file = parse_file(json.loads(body or ""))
        except ValueError:
            file = None
        return f"[binary file {file['name']}, {file['size']} bytes, {file['type'] or 'unknown type'}]" if file else "[binary: no file chosen]"
    if body_type == "multipart":
        try:
            rows = parse_multipart(body)
        except BodyError:
            return body
        return json.dumps([{"key": r["key"], **({"file": r["file"]["name"] if r["file"] else None} if r["type"] == "file" else {"value": r["value"]})} for r in rows if r["enabled"]])
    return body


def curl_args(body_type: str, body: str) -> list[str]:
    """cURL flags for a body (files by name: curl reads them from disk)."""
    import shlex
    q = shlex.quote
    if body_type == "binary":
        try:
            file = parse_file(json.loads(body))
        except ValueError:
            file = None
        return ["-H", q(f"Content-Type: {file['type'] or 'application/octet-stream'}"), "--data-binary", q("@" + (file["name"] if file else "file"))]
    if body_type == "multipart":
        try:
            rows = parse_multipart(body)
        except BodyError:
            rows = []
        out: list[str] = []
        for r in rows:
            if r["enabled"]:
                out.extend(["-F", q(f"{r['key']}=@{r['file']['name'] if r['file'] else 'file'}" if r["type"] == "file" else f"{r['key']}={r['value']}")])
        return out
    if body_type == "graphql":
        query, variables = parse_graphql(body)
        payload: dict[str, Any] = {"query": query}
        if graphql_operation(body):
            payload["operationName"] = graphql_operation(body)
        if variables.strip():
            try:
                payload["variables"] = json.loads(variables)
            except ValueError:
                pass
        return ["-H", q("Content-Type: application/json"), "--data-raw", q(json.dumps(payload))]
    return ["--data-raw", q(body)]


# ---------- Postman

def from_postman(raw: dict | None) -> tuple[str, str | None]:
    """Postman request.body -> (body_type, body)."""
    if not isinstance(raw, dict):
        return "none", None
    mode = raw.get("mode")
    if mode == "raw":
        language = ((raw.get("options") or {}).get("raw") or {}).get("language") if isinstance(raw.get("options"), dict) else None
        text = raw.get("raw") or ""
        kind = {"json": "json", "xml": "xml"}.get(str(language or "").lower())
        if kind is None:
            stripped = text.lstrip()
            kind = "json" if stripped[:1] in "{[" and _is_json(text) else "text"
        return kind, text
    if mode == "urlencoded":
        rows = raw.get("urlencoded") if isinstance(raw.get("urlencoded"), list) else []
        pairs = [(str(r.get("key") or ""), str(r.get("value") or "")) for r in rows if isinstance(r, dict) and r.get("key") and not r.get("disabled")]
        return "form", urlencode(pairs)
    if mode == "formdata":
        rows = raw.get("formdata") if isinstance(raw.get("formdata"), list) else []
        out = []
        for r in rows:
            if not isinstance(r, dict) or not r.get("key"):
                continue
            row = {"key": str(r["key"]), "value": "", "enabled": not r.get("disabled"), "type": "text"}
            if r.get("type") == "file":
                src = r.get("src")
                name = (src[0] if isinstance(src, list) and src else src) or "file"
                row.update(type="file", file={"name": str(name).replace("\\", "/").split("/")[-1], "type": "", "size": 0, "data": ""})
            else:
                row["value"] = str(r.get("value") or "")
            out.append(row)
        return "multipart", json.dumps(out)
    if mode == "graphql":
        gql = raw.get("graphql") if isinstance(raw.get("graphql"), dict) else {}
        variables = gql.get("variables") or ""
        return "graphql", make_graphql(str(gql.get("query") or ""), variables if isinstance(variables, str) else json.dumps(variables, indent=2))
    if mode == "file":
        src = (raw.get("file") or {}).get("src") if isinstance(raw.get("file"), dict) else None
        name = str(src or "file").replace("\\", "/").split("/")[-1]
        return "binary", json.dumps({"name": name, "type": "", "size": 0, "data": ""})
    return "none", None


def to_postman(body_type: str, body: str | None) -> dict | None:
    if body_type == "none" or body is None:
        return None
    if body_type in ("json", "text", "xml"):
        out: dict[str, Any] = {"mode": "raw", "raw": body}
        if body_type in ("json", "xml"):
            out["options"] = {"raw": {"language": body_type}}
        return out
    if body_type == "form":
        return {"mode": "urlencoded", "urlencoded": [{"key": k, "value": v, "type": "text"} for k, v in parse_qsl(body, keep_blank_values=True)]}
    if body_type == "graphql":
        query, variables = parse_graphql(body)
        return {"mode": "graphql", "graphql": {"query": query, "variables": variables}}
    if body_type == "binary":
        try:
            file = parse_file(json.loads(body))
        except ValueError:
            file = None
        return {"mode": "file", "file": {"src": file["name"] if file else ""}}
    if body_type == "multipart":
        try:
            rows = parse_multipart(body)
        except BodyError:
            rows = []
        return {"mode": "formdata", "formdata": [
            {"key": r["key"], "type": "file", "src": r["file"]["name"] if r["file"] else "", **({} if r["enabled"] else {"disabled": True})} if r["type"] == "file"
            else {"key": r["key"], "value": r["value"], "type": "text", **({} if r["enabled"] else {"disabled": True})}
            for r in rows]}
    return {"mode": "raw", "raw": body}


def _is_json(text: str) -> bool:
    try:
        json.loads(text)
        return True
    except ValueError:
        return False
