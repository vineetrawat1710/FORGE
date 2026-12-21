"""OpenAPI 3.x and Swagger 2.0 -> a Forge collection.

What a person gets after importing, without editing anything:
- one request per operation, in a folder per tag (as Postman does), named by its summary;
- URLs as {{baseUrl}}/pets/{{petId}}; baseUrl and every path parameter are collection variables,
  filled with the spec's example/default when it has one;
- query and header parameters as rows (required ones on, optional ones off), with their descriptions;
- a JSON / form body built from the example or the schema;
- auth from the security schemes: bearer, basic, API key (header or query); OAuth2 and OpenID become a
  bearer token in {{token}}. The spec-wide scheme sits on the collection; operations differ only when
  the spec says so;
- response examples (from examples or schemas) saved as request examples, so a mock server works at once.
"""
from __future__ import annotations

import copy
import json
import re
from typing import Any
from urllib.parse import urljoin

import yaml

from app.core.exceptions import ImportParseError, ImportValidationError
from app.utils.postman_parser import ParsedCollection, ParsedFolder, ParsedRequest

METHODS = ("get", "post", "put", "patch", "delete", "head", "options")
MAX_REF_DEPTH = 40
MAX_SAMPLE_DEPTH = 6
MAX_PROPERTIES = 40
MAX_EXAMPLES_PER_REQUEST = 4
REASONS = {200: "OK", 201: "Created", 202: "Accepted", 204: "No Content", 400: "Bad Request", 401: "Unauthorized",
           403: "Forbidden", 404: "Not Found", 405: "Method Not Allowed", 409: "Conflict", 422: "Unprocessable Entity",
           429: "Too Many Requests", 500: "Internal Server Error"}


class _TextDatesLoader(yaml.SafeLoader):
    """YAML without its date magic: `2024-01-01` stays the text it is in the spec (and stays JSON-friendly)."""


_TextDatesLoader.yaml_implicit_resolvers = {
    key: [(tag, regexp) for tag, regexp in resolvers if tag != "tag:yaml.org,2002:timestamp"]
    for key, resolvers in yaml.SafeLoader.yaml_implicit_resolvers.items()
}


def load_document(content: str) -> dict:
    try:
        doc = json.loads(content) if content.lstrip().startswith("{") else yaml.load(content, Loader=_TextDatesLoader)  # noqa: S506 (safe loader)
    except Exception as exc:
        raise ImportParseError("This is not valid JSON or YAML.") from exc
    if not isinstance(doc, dict):
        raise ImportValidationError("This is not an OpenAPI or Swagger document.")
    return doc


def is_openapi(doc: dict) -> bool:
    return isinstance(doc.get("paths"), dict) and (str(doc.get("openapi", "")).startswith("3") or str(doc.get("swagger", "")) == "2.0")


# ---------------------------------------------------------------- $ref

class _Refs:
    """Resolves local $refs (#/components/..., #/definitions/...). Cycles stop at a depth limit."""

    def __init__(self, doc: dict):
        self.doc = doc

    def get(self, ref: str) -> Any:
        if not isinstance(ref, str) or not ref.startswith("#/"):
            return {}
        node: Any = self.doc
        for part in ref[2:].split("/"):
            part = part.replace("~1", "/").replace("~0", "~")
            if not isinstance(node, dict) or part not in node:
                return {}
            node = node[part]
        return node

    def deref(self, node: Any, depth: int = 0) -> Any:
        """One level: follow $ref chains on this node only."""
        while isinstance(node, dict) and "$ref" in node and depth < MAX_REF_DEPTH:
            node = self.get(node["$ref"])
            depth += 1
        return node


# ---------------------------------------------------------------- sample values from schemas

def _string_sample(schema: dict, name: str = "") -> str:
    fmt = str(schema.get("format") or "").lower()
    samples = {"date-time": "2026-01-01T12:00:00Z", "date": "2026-01-01", "time": "12:00:00", "email": "user@example.com",
               "uuid": "3fa85f64-5717-4562-b3fc-2c963f66afa6", "uri": "https://example.com", "url": "https://example.com",
               "hostname": "example.com", "ipv4": "192.0.2.1", "ipv6": "2001:db8::1", "byte": "U3dhZ2dlcg==", "password": "secret"}
    if fmt in samples:
        return samples[fmt]
    lowered = name.lower()
    if "email" in lowered:
        return "user@example.com"
    if lowered in ("name", "username", "title"):
        return "example"
    return "string"


def sample(schema: Any, refs: _Refs, depth: int = 0, name: str = "", seen: frozenset = frozenset()) -> Any:
    """A realistic value for a schema: its example, default or first enum value, else built from its type."""
    if isinstance(schema, dict) and "$ref" in schema:
        ref = schema["$ref"]
        if ref in seen or depth > MAX_SAMPLE_DEPTH:
            return {}
        return sample(refs.get(ref), refs, depth + 1, name, seen | {ref})
    if not isinstance(schema, dict):
        return None
    for key in ("example", "default", "const"):
        if key in schema:
            return copy.deepcopy(schema[key])
    if isinstance(schema.get("examples"), list) and schema["examples"]:
        return copy.deepcopy(schema["examples"][0])
    if isinstance(schema.get("enum"), list) and schema["enum"]:
        return schema["enum"][0]
    if isinstance(schema.get("allOf"), list):
        merged: dict = {}
        for part in schema["allOf"]:
            value = sample(part, refs, depth + 1, name, seen)
            if isinstance(value, dict):
                merged.update(value)
        return merged
    for key in ("oneOf", "anyOf"):
        if isinstance(schema.get(key), list) and schema[key]:
            return sample(schema[key][0], refs, depth + 1, name, seen)
    kind = schema.get("type")
    if isinstance(kind, list):
        kind = next((k for k in kind if k != "null"), None)
    if kind == "object" or (kind is None and isinstance(schema.get("properties"), dict)):
        if depth > MAX_SAMPLE_DEPTH:
            return {}
        props = schema.get("properties") if isinstance(schema.get("properties"), dict) else {}
        out = {}
        for prop_name, prop in list(props.items())[:MAX_PROPERTIES]:
            if isinstance(prop, dict) and prop.get("readOnly") and name == "__request__":
                continue  # an id the server assigns does not belong in a request body
            out[prop_name] = sample(prop, refs, depth + 1, prop_name, seen)
        return out
    if kind == "array":
        return [] if depth > MAX_SAMPLE_DEPTH else [sample(schema.get("items") or {}, refs, depth + 1, name, seen)]
    if kind == "integer":
        return int(schema.get("minimum") or 0) if isinstance(schema.get("minimum"), (int, float)) and schema.get("minimum") > 0 else 0
    if kind == "number":
        return 0
    if kind == "boolean":
        return True
    if kind == "string":
        return _string_sample(schema, name)
    return None


def _param_value(param: dict, refs: _Refs) -> str:
    """The value to put in a parameter row: the spec's example or default; empty when it has none."""
    if param.get("example") is not None:
        return _text(param["example"])
    examples = param.get("examples")
    if isinstance(examples, dict) and examples:
        first = refs.deref(next(iter(examples.values())))
        if isinstance(first, dict) and first.get("value") is not None:
            return _text(first["value"])
    schema = refs.deref(param.get("schema")) if param.get("schema") else {k: param[k] for k in ("type", "format", "enum", "default") if k in param}
    if not isinstance(schema, dict) or not schema:
        return ""
    explicit = any(k in schema for k in ("example", "default", "enum", "const", "examples"))
    value = sample(schema, refs, name=str(param.get("name") or ""))
    if explicit:
        return _text(value)
    if param.get("in") == "path" and schema.get("type") in ("integer", "number"):
        return "1"  # /users/1 rather than an empty segment
    if schema.get("format") in ("uuid", "date", "date-time", "email"):
        return _text(value)
    return ""


def _text(value: Any) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (dict, list)):
        return json.dumps(value)
    return "" if value is None else str(value)


def _var_name(name: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9_]", "_", name).strip("_")
    return cleaned or "param"


# ---------------------------------------------------------------- base URL

def _base_url(doc: dict, source_url: str | None) -> str:
    if str(doc.get("swagger", "")) == "2.0":
        host = doc.get("host")
        schemes = doc.get("schemes") or ["https"]
        base_path = doc.get("basePath") or ""
        if host:
            return f"{schemes[0]}://{host}{base_path}".rstrip("/")
        return urljoin(source_url, base_path or "/").rstrip("/") if source_url else (base_path.rstrip("/") or "https://api.example.com")
    servers = doc.get("servers") if isinstance(doc.get("servers"), list) else []
    first = servers[0] if servers and isinstance(servers[0], dict) else {}
    url = str(first.get("url") or "")
    for key, var in (first.get("variables") or {}).items():
        if isinstance(var, dict):
            url = url.replace("{" + key + "}", str(var.get("default", "")))
    if url.startswith(("http://", "https://")):
        return url.rstrip("/")
    if source_url:  # a relative server ("/api/v3") is relative to where the spec was loaded from
        return urljoin(source_url, url or "/").rstrip("/")
    return url.rstrip("/") or "https://api.example.com"


# ---------------------------------------------------------------- auth

def _schemes(doc: dict) -> dict:
    found = (doc.get("components") or {}).get("securitySchemes") if "openapi" in doc else doc.get("securityDefinitions")
    return found if isinstance(found, dict) else {}


def _auth_for(requirement: Any, schemes: dict, refs: _Refs, variables: dict) -> dict | None:
    """A security requirement list -> Postman-format auth (first scheme we can express). [] -> noauth."""
    if requirement is None:
        return None
    if isinstance(requirement, list) and not requirement:
        return {"type": "noauth"}
    for option in requirement if isinstance(requirement, list) else []:
        if not isinstance(option, dict):
            continue
        if not option:
            return {"type": "noauth"}  # {} means "no auth is also fine"
        for name in option:
            scheme = refs.deref(schemes.get(name))
            if not isinstance(scheme, dict):
                continue
            kind = str(scheme.get("type") or "").lower()
            http = str(scheme.get("scheme") or "").lower()
            if (kind == "http" and http == "bearer") or kind in ("oauth2", "openidconnect"):
                variables.setdefault("token", {"value": "", "enabled": True})
                return {"type": "bearer", "bearer": [{"key": "token", "value": "{{token}}"}]}
            if (kind == "http" and http == "basic") or kind == "basic":
                variables.setdefault("username", {"value": "", "enabled": True})
                variables.setdefault("password", {"value": "", "enabled": True})
                return {"type": "basic", "basic": [{"key": "username", "value": "{{username}}"}, {"key": "password", "value": "{{password}}"}]}
            if kind == "apikey" and scheme.get("in") in ("header", "query") and scheme.get("name"):
                variables.setdefault("apiKey", {"value": "", "enabled": True})
                return {"type": "apikey", "apikey": [{"key": "key", "value": str(scheme["name"])}, {"key": "value", "value": "{{apiKey}}"}, {"key": "in", "value": scheme["in"]}]}
    return None


# ---------------------------------------------------------------- bodies and examples

def _pick_media(content: dict) -> tuple[str, dict] | None:
    if not isinstance(content, dict) or not content:
        return None
    for preferred in ("application/json", "application/x-www-form-urlencoded", "multipart/form-data"):
        for media, spec in content.items():
            if media.split(";")[0].strip().lower() == preferred:
                return media, spec if isinstance(spec, dict) else {}
    for media, spec in content.items():
        if "json" in media.lower():
            return media, spec if isinstance(spec, dict) else {}
    media, spec = next(iter(content.items()))
    return media, spec if isinstance(spec, dict) else {}


def _media_value(spec: dict, refs: _Refs, for_request: bool) -> Any:
    if "example" in spec:
        return spec["example"]
    examples = spec.get("examples")
    if isinstance(examples, dict) and examples:
        first = refs.deref(next(iter(examples.values())))
        if isinstance(first, dict) and "value" in first:
            return first["value"]
    return sample(spec.get("schema") or {}, refs, name="__request__" if for_request else "")


def _body(media: str, value: Any) -> dict | None:
    kind = media.split(";")[0].strip().lower()
    if kind in ("application/x-www-form-urlencoded", "multipart/form-data"):
        rows = [{"key": str(k), "value": _text(v), "type": "text"} for k, v in (value.items() if isinstance(value, dict) else [])]
        return {"mode": "urlencoded", "urlencoded": rows} if kind.endswith("urlencoded") else {"mode": "formdata", "formdata": rows}
    if value is None:
        return None
    raw = value if isinstance(value, str) and "json" not in kind else json.dumps(value, indent=2)
    options = {"raw": {"language": "json"}} if "json" in kind else {"raw": {"language": "xml" if "xml" in kind else "text"}}
    return {"mode": "raw", "raw": raw, "options": options}


def _response_examples(responses: dict, refs: _Refs, swagger2: bool, produces: list, original: dict) -> list[dict]:
    out = []
    for code, response in (responses or {}).items():
        response = refs.deref(response)
        if not isinstance(response, dict) or not str(code).isdigit():
            continue
        status = int(code)
        if swagger2:
            examples = response.get("examples") if isinstance(response.get("examples"), dict) else {}
            media = next(iter(examples), None) or next((p for p in produces if "json" in p), None) or (produces[0] if produces else "application/json")
            value = examples[media] if media in examples else (sample(response["schema"], refs) if response.get("schema") else None)
        else:
            picked = _pick_media(response.get("content") or {})
            if picked is None:
                media, value = None, None
            else:
                media, value = picked[0], _media_value(picked[1], refs, for_request=False)
        body = None if value is None else (value if isinstance(value, str) else json.dumps(value, indent=2))
        out.append({
            "name": f"{status} {REASONS.get(status, '')}".strip() + (f" · {response['description']}" if response.get("description") and len(str(response["description"])) < 60 else ""),
            "code": status, "status": REASONS.get(status, ""),
            "header": [{"key": "Content-Type", "value": media}] if media and body is not None else [],
            "body": body, "originalRequest": original,
        })
        if len(out) >= MAX_EXAMPLES_PER_REQUEST:
            break
    return out


# ---------------------------------------------------------------- the document

def parse_openapi_document(content: str, source_url: str | None = None) -> ParsedCollection:
    doc = load_document(content)
    if not is_openapi(doc):
        raise ImportValidationError("This is not an OpenAPI 3 or Swagger 2.0 document (no openapi/swagger version or no paths).")
    refs = _Refs(doc)
    swagger2 = str(doc.get("swagger", "")) == "2.0"
    info = doc.get("info") if isinstance(doc.get("info"), dict) else {}
    variables: dict[str, dict[str, object]] = {"baseUrl": {"value": _base_url(doc, source_url), "enabled": True}}
    schemes = _schemes(doc)
    collection_auth = _auth_for(doc.get("security"), schemes, refs, variables)
    if collection_auth and collection_auth.get("type") == "noauth":
        collection_auth = None
    tag_order = [t.get("name") for t in doc.get("tags") or [] if isinstance(t, dict)]

    found: list[tuple[int, int, ParsedRequest]] = []
    for path, path_item in doc["paths"].items():
        path_item = refs.deref(path_item)
        if not isinstance(path_item, dict):
            continue
        shared = [refs.deref(p) for p in path_item.get("parameters") or []]
        for method in METHODS:
            op = path_item.get(method)
            if not isinstance(op, dict):
                continue
            params: dict[tuple[str, str], dict] = {}
            for p in shared + [refs.deref(p) for p in op.get("parameters") or []]:
                if isinstance(p, dict) and p.get("name") and p.get("in"):
                    params[(str(p["in"]), str(p["name"]))] = p  # operation-level wins

            url = "{{baseUrl}}" + re.sub(r"\{([^}/]+)\}", lambda m: "{{" + _var_name(m.group(1)) + "}}", path)
            headers, query, form = [], [], []
            for (where, name), p in params.items():
                if len(name) > 255:
                    continue
                description = (str(p.get("description") or "").strip() or None)
                description = description[:250] if description else None
                value = _param_value(p, refs)[:2048]
                if where == "path":
                    var = _var_name(name)
                    if not variables.get(var, {}).get("value"):
                        variables[var] = {"value": value, "enabled": True}
                elif where == "query":
                    query.append({"key": name, "value": value, "enabled": bool(p.get("required")), "description": description})
                elif where == "header" and name.lower() not in ("authorization", "content-type", "accept"):
                    headers.append({"key": name, "value": value or f"<{name}>", "enabled": bool(p.get("required")) and bool(value), "description": description})
                elif where == "formData":
                    form.append((name, value))

            body = None
            consumes = op.get("consumes") or doc.get("consumes") or []
            if swagger2:
                body_param = next((p for (w, _), p in params.items() if w == "body"), None)
                if body_param is not None:
                    body = _body("application/json", sample(body_param.get("schema") or {}, refs, name="__request__"))
                    headers.append({"key": "Content-Type", "value": "application/json", "enabled": True, "description": None})
                elif form:
                    media = "multipart/form-data" if "multipart/form-data" in consumes else "application/x-www-form-urlencoded"
                    body = _body(media, dict(form))
            else:
                request_body = refs.deref(op.get("requestBody"))
                picked = _pick_media(request_body.get("content") or {}) if isinstance(request_body, dict) else None
                if picked:
                    media, spec = picked
                    body = _body(media, _media_value(spec, refs, for_request=True))
                    if body and body["mode"] == "raw":
                        headers.append({"key": "Content-Type", "value": media.split(";")[0], "enabled": True, "description": None})

            produces = op.get("produces") or doc.get("produces") or []
            original = {"method": method.upper(), "url": url, "header": [{"key": h["key"], "value": h["value"]} for h in headers if h["enabled"]], "body": body}
            examples = _response_examples(op.get("responses") or {}, refs, swagger2, produces, original)

            own = _auth_for(op.get("security"), schemes, refs, variables) if "security" in op else None
            if "security" not in op or own == collection_auth:
                auth = {"type": "inherit"} if collection_auth else None
            else:
                auth = own or ({"type": "inherit"} if collection_auth else None)

            tags = op.get("tags") if isinstance(op.get("tags"), list) else []
            tag = str(tags[0]) if tags else ""
            name = str(op.get("summary") or op.get("operationId") or f"{method.upper()} {path}").strip()
            suffix = " (deprecated)" if op.get("deprecated") else ""
            if len(name) + len(suffix) > 120:  # the database keeps 120 characters
                name = name[: 119 - len(suffix)].rstrip() + "…"
            name += suffix
            description_parts = [str(op["description"]).strip()] if op.get("description") else []
            found.append((
                tag_order.index(tag) if tag in tag_order else len(tag_order) + (0 if tag else 1),
                len(found),
                ParsedRequest(
                    name=name, method=method.upper(), url=url,
                    headers=[{k: v for k, v in h.items() if v is not None} for h in headers],
                    query_parameters=[{k: v for k, v in q.items() if v is not None} for q in query],
                    body=body, authorization=auth,
                    description="\n\n".join(description_parts)[:5000] or None,
                    examples=examples,
                    folder=tag or None,
                ),
            ))
    if not found:
        raise ImportValidationError("The document has no operations under paths.")
    found.sort(key=lambda item: (item[0], item[1]))
    # one folder per tag, in the spec's tag order (then first use); untagged operations stay at the top
    tag_text = {str(t.get("name")): t.get("description") for t in doc.get("tags") or [] if isinstance(t, dict)}
    folders: list[ParsedFolder] = []
    for _, _, request in found:
        if request.folder and all(f.key != request.folder for f in folders):
            text = tag_text.get(request.folder)
            folders.append(ParsedFolder(key=request.folder, parent=None, name=request.folder[:120],
                                        description=str(text).strip()[:255] if isinstance(text, str) and text.strip() else None))
    return ParsedCollection(
        name=str(info.get("title") or "Imported API")[:120],
        description=(str(info.get("description")).strip()[:5000] if info.get("description") else None),
        base_url=variables["baseUrl"]["value"],
        variables=variables,
        requests=[item[2] for item in found],
        auth=collection_auth,
        folders=folders,
        folders_count=len(folders),
    )
