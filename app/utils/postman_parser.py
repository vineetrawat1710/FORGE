from __future__ import annotations

import json
from dataclasses import dataclass, field

import yaml

from app.core.exceptions import ImportParseError, ImportValidationError


@dataclass
class ParsedRequest:
    name: str
    method: str
    url: str
    headers: list[dict[str, str | bool]] = field(default_factory=list)
    query_parameters: list[dict[str, str | bool]] = field(default_factory=list)
    body: dict[str, str] | None = None
    authorization: dict[str, str] | None = None
    description: str | None = None
    pre_request_script: str | None = None
    test_script: str | None = None
    examples: list = field(default_factory=list)  # Postman item.response[] as written
    folder: str | None = None  # key of the ParsedFolder it is in (None = top of the collection)


@dataclass
class ParsedFolder:
    key: str
    parent: str | None
    name: str
    description: str | None = None
    auth: dict | None = None  # Postman format; None = inherit
    pre_request_script: str | None = None
    test_script: str | None = None


MAX_FOLDER_DEPTH = 5


def _event_scripts(node: dict) -> dict[str, str]:
    """Postman stores scripts as event: [{listen: prerequest|test, script: {exec: [lines] | str}}]."""
    found: dict[str, str] = {}
    for event in node.get("event") or []:
        if not isinstance(event, dict):
            continue
        listen = event.get("listen")
        script = event.get("script") or {}
        source = script.get("exec") if isinstance(script, dict) else None
        text = "\n".join(str(line) for line in source) if isinstance(source, list) else str(source or "")
        if listen in ("prerequest", "test") and text.strip():
            found[listen] = text
    return found


def _join_scripts(*parts: tuple[str, str | None]) -> str | None:
    """Collection and folder scripts run before the request's own, as in Postman."""
    chunks = [f"// {label}\n{text.strip()}" if label else text.strip() for label, text in parts if text and text.strip()]
    if not chunks:
        return None
    if len(chunks) == 1 and not parts[-1][0]:
        return chunks[0]
    return "\n\n".join(chunks)


@dataclass
class ParsedCollection:
    name: str
    description: str | None
    base_url: str | None
    variables: dict[str, dict[str, object]]
    requests: list[ParsedRequest]
    folders_count: int = 0
    auth: dict | None = None  # collection-level auth, Postman format
    folders: list[ParsedFolder] = field(default_factory=list)  # parents before children
    pre_request_script: str | None = None  # collection-level scripts
    test_script: str | None = None


def _load_document(content: str) -> dict:
    try:
        if content.lstrip().startswith("{"):
            return json.loads(content)
        return yaml.safe_load(content)
    except Exception as exc:
        raise ImportParseError("Invalid Postman collection document.") from exc


def parse_postman_collection(content: str) -> ParsedCollection:
    doc = _load_document(content)
    info = doc.get("info") or {}
    if not isinstance(info, dict) or "name" not in info:
        raise ImportValidationError("Invalid Postman collection: missing info.name.")
    variables: dict[str, dict[str, object]] = {}
    for item in doc.get("variable", []) or []:
        if not isinstance(item, dict) or "key" not in item:
            continue
        variables[str(item["key"])] = {"value": item.get("value"), "secret": False, "enabled": item.get("disabled") is not True}

    requests: list[ParsedRequest] = []
    folders: list[ParsedFolder] = []
    folders_count = 0

    def own_auth_of(node) -> dict | None:
        auth = node.get("auth")
        return auth if isinstance(auth, dict) and auth.get("type") not in (None, "inherit") else None

    def walk_items(items, inherited: list[tuple[str, dict[str, str]]], folder_auth: dict | None = None, parent: str | None = None, depth: int = 0):
        """Folders are kept, with their auth and scripts, up to MAX_FOLDER_DEPTH. Deeper ones are folded into their
        level-5 parent: their auth is copied onto the requests that inherit it and their scripts are prepended."""
        nonlocal folders_count
        for item in items or []:
            if not isinstance(item, dict):
                continue
            if "item" in item:
                folders_count += 1
                if depth < MAX_FOLDER_DEPTH:
                    scripts = _event_scripts(item)
                    key = str(len(folders))
                    description = item.get("description") if isinstance(item.get("description"), str) else None
                    folders.append(ParsedFolder(key=key, parent=parent, name=str(item.get("name") or "Folder"), description=description,
                                                auth=own_auth_of(item), pre_request_script=scripts.get("prerequest"), test_script=scripts.get("test")))
                    walk_items(item.get("item"), inherited, None, key, depth + 1)
                else:
                    walk_items(item.get("item"), inherited + [(f"From folder \"{item.get('name', '')}\"", _event_scripts(item))],
                               own_auth_of(item) or folder_auth, parent, depth + 1)
                continue
            own = _event_scripts(item)
            request = item.get("request") or {}
            url = request.get("url") or {}
            raw_url = url if isinstance(url, str) else url.get("raw")
            if not raw_url:
                continue
            headers = [{"key": h.get("key", ""), "value": h.get("value", ""), "enabled": h.get("disabled") is not True} for h in request.get("header", []) if isinstance(h, dict)]
            query_parameters = []
            if isinstance(url, dict):
                for qp in url.get("query", []) or []:
                    if isinstance(qp, dict) and qp.get("key"):
                        query_parameters.append({"key": qp["key"], "value": qp.get("value", ""), "enabled": qp.get("disabled") is not True})
            # kept as Postman wrote it; request_bodies.from_postman converts every mode
            body = request["body"] if isinstance(request.get("body"), dict) and request["body"].get("mode") else None
            # Postman: no "auth" on a request means "inherit from parent".
            auth = request.get("auth") if isinstance(request.get("auth"), dict) and request["auth"].get("type") != "inherit" else None
            if auth is None:
                auth = dict(folder_auth) if folder_auth else {"type": "inherit"}
            requests.append(
                ParsedRequest(
                    name=item.get("name") or "Imported Request",
                    method=str(request.get("method") or "GET").upper(),
                    url=raw_url,
                    headers=headers,
                    query_parameters=query_parameters,
                    body=body,
                    authorization=auth,
                    description=request.get("description") if isinstance(request.get("description"), str) else None,
                    pre_request_script=_join_scripts(*[(label, s.get("prerequest")) for label, s in inherited], ("", own.get("prerequest"))),
                    test_script=_join_scripts(*[(label, s.get("test")) for label, s in inherited], ("", own.get("test"))),
                    examples=[r for r in (item.get("response") or []) if isinstance(r, dict)][:50],
                    folder=parent,
                )
            )

    walk_items(doc.get("item", []), [])  # collection scripts stay on the collection (see ParsedCollection)
    collection_scripts = _event_scripts(doc)
    return ParsedCollection(
        name=info["name"], 
        description=info.get("description"), 
        base_url=None, 
        variables=variables, 
        requests=requests,
        folders_count=folders_count,
        auth=doc.get("auth") if isinstance(doc.get("auth"), dict) else None,
        folders=folders,
        pre_request_script=collection_scripts.get("prerequest"),
        test_script=collection_scripts.get("test"),
    )
