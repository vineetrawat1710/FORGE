"""API Check: point Forge at an API's docs and it tests every endpoint at once.

1. Read: OpenAPI/Swagger is parsed exactly; anything else (a docs page, README, markdown, cURL examples) is read
   by the AI, chunk by chunk, into the same list of endpoints.
2. Plan: endpoints are ordered create -> list -> read -> update -> delete per resource, ids from create responses
   are saved into the check's environment for the calls after, each endpoint gets tests from its documented
   response, and destructive calls are left out unless the user includes them.
3. Run: a real collection + environment are created in the workspace and run with the normal runner.
4. Report: the saved run plus the AI's summary (failures grouped by cause, with fixes); "Fix with AI" changes the
   failing requests from their real responses and re-runs only those.
"""
from __future__ import annotations

import html
import json
import logging
import re
from typing import Any
from urllib.parse import urlparse
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.exceptions import ImportValidationError, WorkspaceNotFoundError, WorkspaceRuleError
from app.models.collection import Collection
from app.models.environment import Environment
from app.models.request import Request, RequestExecutionHistory
from app.models.run import ApiCheck, CollectionRun
from app.services import workspace_access as access

logger = logging.getLogger(__name__)

MAX_ENDPOINTS = 200
CHUNK_CHARS = 14_000
MAX_CHUNKS = 8
DESTRUCTIVE_WORDS = re.compile(r"(delete|remove|destroy|purge|wipe|reset|truncate|cancel|refund|charge|pay(ment)?s?\b|transfer|revoke|terminate)", re.I)
SECRET_NAME = re.compile(r"(token|secret|password|passwd|api[_-]?key|apikey|key$|auth)", re.I)
ID_KEYS = ("id", "_id", "uuid", "ID", "Id")


class ApiCheckNotFoundError(WorkspaceNotFoundError):
    pass


# ---------------------------------------------------------------- reading docs

def html_to_text(raw: str) -> str:
    """Readable text from a docs page: code blocks kept, scripts/styles/navigation dropped."""
    text = re.sub(r"(?is)<(script|style|noscript|svg|nav|footer|header)\b.*?</\1>", " ", raw)
    text = re.sub(r"(?is)<(pre|code)\b[^>]*>", "\n```\n", text)
    text = re.sub(r"(?is)</(pre|code)>", "\n```\n", text)
    text = re.sub(r"(?is)<(br|/p|/div|/li|/tr|/h[1-6]|/section|/table)\b[^>]*>", "\n", text)
    text = re.sub(r"(?is)<(h[1-6])\b[^>]*>", "\n## ", text)
    text = re.sub(r"(?s)<[^>]+>", " ", text)
    text = html.unescape(text)
    text = re.sub(r"[ \t\r\f\v]+", " ", text)
    text = re.sub(r"\n\s*\n+", "\n\n", text)
    return text.strip()


def _looks_html(text: str) -> bool:
    head = text[:2000].lower()
    return "<html" in head or "<!doctype html" in head or ("<body" in head and "</" in head)


def _var(name: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9_]", "_", name).strip("_") or "id"
    return cleaned[:60]


def _singular(word: str) -> str:
    if word.endswith("ies"):
        return word[:-3] + "y"
    if word.endswith("ses"):
        return word[:-2]
    return word[:-1] if word.endswith("s") and len(word) > 3 else word


def _expected_from_examples(examples: list[dict]) -> tuple[int | None, list[str]]:
    ok = [e for e in examples or [] if isinstance(e.get("code"), int) and 200 <= e["code"] < 300]
    if not ok:
        return None, []
    first = ok[0]
    fields: list[str] = []
    try:
        body = json.loads(first.get("body") or "")
        if isinstance(body, dict):
            fields = [k for k in body.keys()][:12]
    except (ValueError, TypeError):
        pass
    return first["code"], fields


def _openapi_plan(content: str, source_url: str | None) -> dict[str, Any]:
    from app.utils.openapi_parser import parse_openapi_document
    parsed = parse_openapi_document(content, source_url)
    endpoints = []
    for i, r in enumerate(parsed.requests[:MAX_ENDPOINTS]):
        status, fields = _expected_from_examples(r.examples)
        url = r.url.replace("{{baseUrl}}", "{{baseUrl}}")
        endpoints.append({
            "key": f"e{i + 1}", "name": r.name, "method": r.method, "url": url, "folder": r.folder,
            "headers": [h for h in r.headers if h.get("key")], "query": [q for q in r.query_parameters if q.get("key")],
            "body": r.body, "description": (r.description or "")[:500] or None,
            "auth": r.authorization, "expected_status": status, "expected_fields": fields,
        })
    auth = parsed.auth
    variables = {k: str((v or {}).get("value") or "") for k, v in (parsed.variables or {}).items()}
    notes = []
    if len(parsed.requests) > MAX_ENDPOINTS:
        notes.append(f"The docs list {len(parsed.requests)} endpoints; the first {MAX_ENDPOINTS} are checked.")
    return {"kind": "openapi", "title": parsed.name, "description": parsed.description, "auth": auth,
            "variables": variables, "endpoints": endpoints, "notes": notes}


EXTRACT_PROMPT = """You read API documentation and list every HTTP endpoint it documents. Reply with ONLY a JSON object:
{"title": str, "base_url": str|null, "auth": {"type": "bearer"|"apikey"|"basic"|"none", "name": str|null, "in": "header"|"query"|null}|null,
 "endpoints": [{"name": str, "method": "GET|POST|PUT|PATCH|DELETE", "path": str, "description": str,
   "query": [{"name": str, "example": str, "required": bool}], "headers": [{"name": str, "example": str}],
   "body": str|null, "expected_status": int|null, "response_fields": [str]}]}
Rules:
- path is relative to the base URL and keeps path parameters as {name}, e.g. /users/{id}. If the docs show full URLs, put the common part in base_url.
- body is a realistic JSON example for POST/PUT/PATCH (as a string), from the docs' examples or schema; null when there is none.
- response_fields: top-level field names of the documented success response (max 12).
- auth: how requests authenticate (e.g. bearer token, an API key header and its name). Do not invent credentials.
- Only endpoints actually documented in this text. Never invent endpoints. If this part of the docs has none, return "endpoints": []."""


async def _ai_plan(text: str, source_url: str | None, provider: Any) -> dict[str, Any]:
    from app.ai.agent.request_agent import _extract_json_object
    if provider is None:
        try:
            from app.ai.providers.groq_provider import GroqProvider
            from app.core.config import get_settings
            provider = GroqProvider(model=get_settings().ai_chat_model)
        except Exception as exc:
            raise WorkspaceRuleError("The AI is not configured, so only OpenAPI/Swagger documents can be read.") from exc
    chunks = [text[i:i + CHUNK_CHARS] for i in range(0, len(text), CHUNK_CHARS)]
    notes = []
    if len(chunks) > MAX_CHUNKS:
        notes.append(f"The docs are long: the first {MAX_CHUNKS * CHUNK_CHARS // 1000}k characters were read.")
        chunks = chunks[:MAX_CHUNKS]
    title, base_url, auth = None, None, None
    seen: dict[tuple[str, str], dict] = {}
    for index, chunk in enumerate(chunks):
        try:
            message = await provider.complete([
                {"role": "system", "content": EXTRACT_PROMPT},
                {"role": "user", "content": (f"Docs URL: {source_url}\n" if source_url else "") + f"Part {index + 1} of {len(chunks)}:\n\n{chunk}"},
            ], max_tokens=4000)
        except Exception as exc:
            logger.warning("Docs extraction failed on part %s", index + 1, exc_info=True)
            notes.append(f"Part {index + 1} of the docs could not be read by the AI ({str(exc)[:80]}).")
            continue
        data = _extract_json_object(message.get("content") or "") or {}
        if not isinstance(data, dict):
            continue
        title = title or (str(data.get("title")).strip() if data.get("title") else None)
        base_url = base_url or (str(data.get("base_url")).strip() if data.get("base_url") else None)
        if not auth and isinstance(data.get("auth"), dict) and data["auth"].get("type") not in (None, "none"):
            auth = data["auth"]
        for e in data.get("endpoints") or []:
            if not isinstance(e, dict) or not e.get("path"):
                continue
            method = str(e.get("method") or "GET").upper()
            if method not in ("GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"):
                continue
            path = "/" + str(e["path"]).strip().lstrip("/")
            if path.lower().startswith(("/http:", "/https:")):
                full = urlparse(path[1:])
                base_url = base_url or f"{full.scheme}://{full.netloc}"
                path = full.path or "/"
            path = re.sub(r":([A-Za-z_][A-Za-z0-9_]*)", r"{\1}", path)  # /users/:id -> /users/{id}
            key = (method, re.sub(r"\{[^}]+\}", "{}", path))
            if key not in seen:
                seen[key] = {**e, "method": method, "path": path}
    if not seen:
        raise ImportValidationError("No endpoints were found in these docs. Paste the page that lists the endpoints, or an OpenAPI/Swagger link.")
    endpoints, variables = [], {"baseUrl": base_url or ""}
    for i, e in enumerate(list(seen.values())[:MAX_ENDPOINTS]):
        url = "{{baseUrl}}" + re.sub(r"\{([^}/]+)\}", lambda m: "{{" + _var(m.group(1)) + "}}", e["path"])
        for name in re.findall(r"\{\{([^}]+)\}\}", url):
            if name != "baseUrl":
                variables.setdefault(name, "1")
        body = e.get("body")
        if isinstance(body, (dict, list)):
            body = json.dumps(body, indent=2)
        headers = [{"key": str(h.get("name")), "value": str(h.get("example") or ""), "enabled": True}
                   for h in e.get("headers") or [] if isinstance(h, dict) and h.get("name") and str(h.get("name")).lower() not in ("authorization", "content-type")]
        if body:
            headers.append({"key": "Content-Type", "value": "application/json", "enabled": True})
        endpoints.append({
            "key": f"e{i + 1}", "name": (str(e.get("name") or f"{e['method']} {e['path']}").strip())[:120],
            "method": e["method"], "url": url, "folder": None, "headers": headers,
            "query": [{"key": str(q.get("name")), "value": str(q.get("example") or ""), "enabled": bool(q.get("required"))}
                      for q in e.get("query") or [] if isinstance(q, dict) and q.get("name")],
            "body": {"mode": "raw", "raw": str(body), "options": {"raw": {"language": "json"}}} if body else None,
            "description": (str(e.get("description") or "")[:500]) or None, "auth": {"type": "inherit"} if auth else None,
            "expected_status": e.get("expected_status") if isinstance(e.get("expected_status"), int) else None,
            "expected_fields": [str(f) for f in (e.get("response_fields") or []) if isinstance(f, (str, int))][:12],
        })
    postman_auth = None
    if auth:
        kind = str(auth.get("type"))
        if kind == "bearer":
            postman_auth = {"type": "bearer", "bearer": [{"key": "token", "value": "{{token}}"}]}
            variables["token"] = ""
        elif kind == "apikey":
            name = str(auth.get("name") or "X-API-Key")
            postman_auth = {"type": "apikey", "apikey": [{"key": "key", "value": name}, {"key": "value", "value": "{{apiKey}}"},
                                                         {"key": "in", "value": "query" if auth.get("in") == "query" else "header"}]}
            variables["apiKey"] = ""
        elif kind == "basic":
            postman_auth = {"type": "basic", "basic": [{"key": "username", "value": "{{username}}"}, {"key": "password", "value": "{{password}}"}]}
            variables["username"], variables["password"] = "", ""
    return {"kind": "ai", "title": title or (urlparse(source_url).netloc if source_url else "API"), "description": None,
            "auth": postman_auth, "variables": variables, "endpoints": endpoints, "notes": notes}


# ---------------------------------------------------------------- planning

def _resource(url: str) -> tuple[str, bool]:
    """('/pets', False) for {{baseUrl}}/pets and ('/pets', True) for {{baseUrl}}/pets/{{petId}}."""
    path = url.replace("{{baseUrl}}", "")
    path = path.split("?")[0].rstrip("/") or "/"
    parts = path.split("/")
    if parts and re.fullmatch(r"\{\{[^}]+\}\}", parts[-1] or ""):
        return "/".join(parts[:-1]) or "/", True
    return path, False


def order_and_chain(endpoints: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """create -> list -> read -> update -> delete per resource (resources in the docs' order); a create stores the
    new id in the variable the item endpoints use, so later calls work on what the run created."""
    rank = {("POST", False): 0, ("GET", False): 1, ("GET", True): 2, ("PUT", True): 3, ("PATCH", True): 3, ("POST", True): 3, ("DELETE", True): 5,
            ("PUT", False): 4, ("PATCH", False): 4, ("DELETE", False): 6}
    first_seen: dict[str, int] = {}
    for i, e in enumerate(endpoints):
        first_seen.setdefault(_resource(e["url"])[0], i)
    item_var: dict[str, str] = {}
    for e in endpoints:
        res, is_item = _resource(e["url"])
        if is_item:
            item_var.setdefault(res, re.findall(r"\{\{([^}]+)\}\}", e["url"].split("?")[0])[-1])
    for e in endpoints:
        res, is_item = _resource(e["url"])
        e["sets"] = item_var.get(res) if (e["method"] == "POST" and not is_item) else None
        e["destructive"] = e["method"] == "DELETE" or bool(DESTRUCTIVE_WORDS.search(e["name"] + " " + e["url"].split("{{baseUrl}}")[-1]) and e["method"] != "GET")
    return sorted(endpoints, key=lambda e: (first_seen[_resource(e["url"])[0]], rank.get((e["method"], _resource(e["url"])[1]), 4)))


def test_script(e: dict[str, Any]) -> str:
    lines = []
    status = e.get("expected_status")
    if status:
        lines.append(f'pm.test("Status is {status} as documented", () => pm.response.to.have.status({status}));')
    else:
        lines.append('pm.test("Status is 2xx", () => pm.expect(pm.response.code).to.be.within(200, 299));')
    lines.append("let body; try { body = pm.response.json(); } catch (e) { body = undefined; }")
    fields = [f for f in e.get("expected_fields") or [] if re.fullmatch(r"[A-Za-z0-9_$\-]{1,60}", str(f))]
    if fields:
        lines.append(f'pm.test("Response has the documented fields", () => {{ pm.expect(body).to.be.an("object"); {json.dumps(fields)}.forEach(f => pm.expect(body).to.have.property(f)); }});')
    if e.get("sets"):
        var = e["sets"]
        lines.append("if (body && typeof body === 'object') {")
        lines.append("  const src = body.data && typeof body.data === 'object' && !Array.isArray(body.data) ? body.data : body;")
        if re.search(r"(^|_|[a-z])(id|Id|ID|uuid)$", var):  # petId, pet_id, id: the new row's id
            picks = [f"src[{json.dumps(var)}]"] + [f"src[{json.dumps(k)}]" for k in ID_KEYS]
        else:  # username, slug, code: the field of that name
            snake = re.sub(r"([a-z])([A-Z])", r"\1_\2", var).lower()
            picks = [f"src[{json.dumps(var)}]"] + ([f"src[{json.dumps(snake)}]"] if snake != var else [])
        lines.append(f"  const id = {' ?? '.join(picks)};")
        lines.append(f"  if (id !== undefined && id !== null) pm.environment.set({json.dumps(var)}, String(id));")
        lines.append("}")
    return "\n".join(lines)


def build_inputs(plan: dict[str, Any]) -> list[dict[str, Any]]:
    """What the user fills in once: base URL, credentials, ids that no create call provides."""
    set_by_run = {e["sets"] for e in plan["endpoints"] if e.get("sets")}
    used: set[str] = set()
    for e in plan["endpoints"]:
        text = json.dumps([e["url"], e.get("headers"), e.get("query"), e.get("body"), e.get("auth")])
        used.update(re.findall(r"\{\{([A-Za-z0-9_\-.]+)\}\}", text))
    auth_text = json.dumps(plan.get("auth") or {})
    used.update(re.findall(r"\{\{([A-Za-z0-9_\-.]+)\}\}", auth_text))
    inputs = []
    variables = plan.get("variables") or {}
    order = ["baseUrl"] + sorted(v for v in used if v != "baseUrl")
    for name in order:
        if name not in used and name != "baseUrl":
            continue
        secret = bool(SECRET_NAME.search(name)) and name != "baseUrl"
        hint = ("The API's base URL, e.g. https://api.example.com/v1" if name == "baseUrl"
                else "Saved as a secret in the check's environment" if secret
                else "Filled in by the create call during the run; used before that" if name in set_by_run
                else "A value the endpoints need (an existing id, a name, …)")
        inputs.append({"key": name, "label": "Base URL" if name == "baseUrl" else name, "value": "" if secret else str(variables.get(name) or ""),
                       "secret": secret, "required": name == "baseUrl", "hint": hint, "set_by_run": name in set_by_run})
    return inputs


# ---------------------------------------------------------------- service

class ApiCheckService:
    def __init__(self, db: Session):
        self.db = db

    def _get(self, user, check_id: UUID) -> ApiCheck:
        check = self.db.get(ApiCheck, check_id)
        if check is None or access.role_in(self.db, user, check.workspace_id) is None:
            raise ApiCheckNotFoundError("API check not found.")
        return check

    def _out(self, check: ApiCheck, with_run: bool = True) -> dict[str, Any]:
        plan = check.plan or {}
        out = {
            "id": str(check.id), "title": check.title, "source": check.source, "status": check.status, "kind": plan.get("kind"),
            "endpoints": [{k: e.get(k) for k in ("key", "name", "method", "url", "description", "expected_status", "expected_fields", "sets", "destructive", "folder")}
                          for e in plan.get("endpoints") or []],
            "inputs": plan.get("inputs") or [], "notes": plan.get("notes") or [],
            "collection_id": str(check.collection_id) if check.collection_id else None,
            "environment_id": str(check.environment_id) if check.environment_id else None,
            "run_id": str(check.run_id) if check.run_id else None,
            "request_ids": plan.get("request_ids") or {},
            "created_at": check.created_at.isoformat() if check.created_at else None,
        }
        if with_run and check.run_id:
            run = self.db.get(CollectionRun, check.run_id)
            if run is not None:
                from app.services.run_history import to_summary
                out["run"] = {**to_summary(self.db, run), "results": run.results or [], "ai_summary": run.ai_summary}
        return out

    def list(self, user) -> list[dict[str, Any]]:
        ws = access.current_workspace_id(self.db, user)
        rows = self.db.execute(select(ApiCheck).where(ApiCheck.workspace_id == ws).order_by(ApiCheck.created_at.desc()).limit(50)).scalars().all()
        out = []
        for c in rows:
            run = self.db.get(CollectionRun, c.run_id) if c.run_id else None
            out.append({"id": str(c.id), "title": c.title, "source": c.source, "status": c.status, "endpoints": len((c.plan or {}).get("endpoints") or []),
                        "created_at": c.created_at.isoformat(), "last_run": {"passed": run.failed_requests == 0 and run.tests_failed == 0, "total": run.total_requests,
                        "failed": run.failed_requests, "tests_failed": run.tests_failed, "at": run.created_at.isoformat()} if run else None})
        return out

    def get(self, user, check_id: UUID) -> dict[str, Any]:
        return self._out(self._get(user, check_id))

    def delete(self, user, check_id: UUID) -> None:
        check = self._get(user, check_id)
        if access.role_in(self.db, user, check.workspace_id) == "viewer":
            from app.core.exceptions import WorkspacePermissionError
            raise WorkspacePermissionError(access.VIEWER_MESSAGE)
        self.db.delete(check)
        self.db.commit()

    async def read(self, user, *, url: str | None = None, content: str | None = None, filename: str | None = None, provider: Any = None) -> dict[str, Any]:
        workspace_id = access.check_can_create(self.db, user)  # a check creates a collection: viewers can't
        url = (url or "").strip() or None
        if not url and not (content or "").strip():
            raise ImportValidationError("Paste the docs, upload a file, or give a link.")
        if url and not content:
            from app.utils.spec_fetch import fetch_spec
            content = await fetch_spec(url)
        text = content or ""
        from app.utils.openapi_parser import is_openapi, load_document
        doc = None
        if not _looks_html(text):
            try:
                doc = load_document(text)
            except Exception:
                doc = None
        if isinstance(doc, dict) and is_openapi(doc):
            plan = _openapi_plan(text, url)
        else:
            if _looks_html(text):
                text = html_to_text(text)
            if len(text.strip()) < 40:
                raise ImportValidationError("There is almost no text there. If the docs page builds itself with JavaScript, copy the page's text and paste it, or use its OpenAPI/Swagger link.")
            plan = await _ai_plan(text, url, provider)
        plan["endpoints"] = order_and_chain(plan["endpoints"])
        plan["inputs"] = build_inputs(plan)
        title = (plan.get("title") or (filename or "API")).strip()[:150]
        check = ApiCheck(workspace_id=workspace_id, user_id=user.id, title=title, source=url, status="planned", plan=plan)
        self.db.add(check)
        self.db.commit()
        return self._out(check)

    # ------------------------------------------------------------------ making the collection
    def _free_name(self, model, workspace_id, name: str, limit: int) -> str:
        existing = {n for (n,) in self.db.query(model.name).filter(model.workspace_id == workspace_id).all()}
        if name not in existing:
            return name
        for i in range(2, 200):
            candidate = f"{name[: limit - 6]} ({i})"
            if candidate not in existing:
                return candidate
        return name[: limit - 9] + " (check)"

    def _materialize(self, user, check: ApiCheck) -> None:
        """The check's collection (every endpoint, in run order, with tests) and its environment, created once."""
        plan = dict(check.plan or {})
        collection = self.db.get(Collection, check.collection_id) if check.collection_id else None
        if collection is not None and plan.get("request_ids"):
            alive = {str(i) for (i,) in self.db.query(Request.id).filter(Request.collection_id == collection.id).all()}
            if all(rid in alive for rid in plan["request_ids"].values()):
                return
        from app.services.import_export_service import ImportExportService
        from app.utils.postman_parser import ParsedCollection, ParsedRequest
        requests = [ParsedRequest(name=e["name"][:120], method=e["method"], url=e["url"], headers=e.get("headers") or [],
                                  query_parameters=e.get("query") or [], body=e.get("body"), authorization=e.get("auth"),
                                  description=e.get("description"), test_script=test_script(e)) for e in plan["endpoints"]]
        parsed = ParsedCollection(name=check.title[:120], description=plan.get("description"), base_url=None, variables={},
                                  requests=requests, auth=plan.get("auth"))
        importer = ImportExportService(self.db)
        importer.quiet = True
        payloads = [importer._build_request(user, None, r) for r in requests]
        name = self._free_name(Collection, check.workspace_id, f"{check.title[:100]} · API check", 120)
        collection_id = importer._persist_collection_and_requests(user, name, plan.get("description"), payloads, None, folders=[])
        importer._apply_collection_settings(user, collection_id, parsed)
        # requests in run order: positions follow the plan, so the sidebar shows the same order the check runs in
        rows = self.db.execute(select(Request).where(Request.collection_id == collection_id).order_by(Request.created_at)).scalars().all()
        by_name: dict[str, list[Request]] = {}
        for r in rows:
            by_name.setdefault(r.name, []).append(r)
        ids = {}
        for index, e in enumerate(plan["endpoints"]):
            bucket = by_name.get(e["name"][:120]) or []
            match = next((r for r in bucket if r.method == e["method"]), bucket[0] if bucket else None)
            if match is None:
                continue
            bucket.remove(match)
            match.position = float(index + 1)
            ids[e["key"]] = str(match.id)
        plan["request_ids"] = ids
        check.collection_id = collection_id
        check.plan = plan
        self.db.commit()
        access.log(self.db, user, check.workspace_id, "created", "collection", name, collection_id, f"API check, {len(ids)} endpoints")

    def _environment(self, user, check: ApiCheck, values: dict[str, str]) -> UUID:
        plan = check.plan or {}
        variables: dict[str, dict[str, object]] = {}
        for item in plan.get("inputs") or []:
            key = item["key"]
            value = values.get(key)
            if value is None:
                value = item.get("value") or ""
            variables[key] = {"value": str(value), "enabled": True, "secret": bool(item.get("secret"))}
        env = self.db.get(Environment, check.environment_id) if check.environment_id else None
        if env is None:
            from app.schemas.environment import EnvironmentCreate
            from app.services.environment_service import EnvironmentService
            name = self._free_name(Environment, check.workspace_id, f"{check.title[:80]} check", 100)
            created = EnvironmentService(self.db).create(user, EnvironmentCreate(name=name, variables=variables))
            check.environment_id = created.id
        else:
            current = dict(env.variables or {})
            for key, meta in variables.items():
                old = current.get(key) or {}
                # a blank secret keeps the saved one (secrets are never sent back to the page)
                if meta["secret"] and not values.get(key) and old.get("value"):
                    meta = {**meta, "value": old.get("value")}
                current[key] = meta
            env.variables = current
        self.db.commit()
        return check.environment_id

    def prepare(self, user, check_id: UUID, values: dict[str, str], include_destructive: bool, only: list[str] | None) -> tuple[ApiCheck, Any, list[UUID]]:
        check = self._get(user, check_id)
        role = access.role_in(self.db, user, check.workspace_id)
        if role == "viewer":
            from app.core.exceptions import WorkspacePermissionError
            raise WorkspacePermissionError(access.VIEWER_MESSAGE)
        base = (values.get("baseUrl") or next((i.get("value") for i in (check.plan or {}).get("inputs") or [] if i["key"] == "baseUrl"), "") or "").strip()
        if not base.startswith(("http://", "https://")):
            raise WorkspaceRuleError("Enter the API's base URL (starting with https://) before running the check.")
        values = {**values, "baseUrl": base.rstrip("/")}
        self._materialize(user, check)
        self._environment(user, check, values)
        plan = check.plan or {}
        keys = [e["key"] for e in plan["endpoints"] if (include_destructive or not e.get("destructive"))]
        if only:
            keys = [k for k in keys if k in set(only)] or [k for k in only if k in plan["request_ids"]]
        request_ids = [UUID(plan["request_ids"][k]) for k in keys if k in plan["request_ids"]]
        if not request_ids:
            raise WorkspaceRuleError("Nothing to run: every endpoint left is destructive. Tick \"Include destructive calls\" to run them.")
        # remember the values (not secrets) so the form is filled next time
        plan = dict(plan)
        plan["inputs"] = [{**i, "value": (i.get("value") if i.get("secret") else values.get(i["key"], i.get("value")))} for i in plan.get("inputs") or []]
        plan["include_destructive"] = include_destructive
        check.plan = plan
        self.db.commit()
        return check, check.environment_id, request_ids

    async def finish(self, user, check_id: UUID, run_id: str | None) -> dict[str, Any]:
        check = self._get(user, check_id)
        if run_id:
            check.run_id = UUID(run_id)
            check.status = "ran"
            self.db.commit()
            run = self.db.get(CollectionRun, check.run_id)
            if run is not None:
                from app.ai.run_report import explain_run
                from app.services.run_history import to_summary
                endpoints = (check.plan or {}).get("endpoints") or []
                docs = "\n".join(f"{e['method']} {e['url']} -> expects {e.get('expected_status') or '2xx'}" for e in endpoints[:80])
                run.ai_summary = await explain_run(to_summary(self.db, run), run.results or [], docs_note=f"Documented endpoints:\n{docs}")
                self.db.commit()
        return self._out(check)

    # ------------------------------------------------------------------ fixing failures
    async def fix(self, user, check_id: UUID, provider: Any = None) -> dict[str, Any]:
        """The AI changes each failing request (max 10) from its real response and the docs, then the page re-runs them."""
        check = self._get(user, check_id)
        if access.role_in(self.db, user, check.workspace_id) == "viewer":
            from app.core.exceptions import WorkspacePermissionError
            raise WorkspacePermissionError(access.VIEWER_MESSAGE)
        run = self.db.get(CollectionRun, check.run_id) if check.run_id else None
        if run is None:
            raise WorkspaceRuleError("Run the check first.")
        failing = [r for r in run.results or [] if r.get("error") or (r.get("status_code") or 0) >= 400 or (r.get("failed") or 0) > 0]
        if not failing:
            return {"changes": [], "keys": [], "message": "Nothing is failing."}
        if provider is None:
            from app.ai.providers.groq_provider import GroqProvider
            from app.core.config import get_settings
            provider = GroqProvider(model=get_settings().ai_chat_model)
        from app.ai.agent.request_agent import _extract_json_object
        plan = check.plan or {}
        key_of = {v: k for k, v in (plan.get("request_ids") or {}).items()}
        endpoint_of = {e["key"]: e for e in plan.get("endpoints") or []}
        changes, keys = [], []
        for result in failing[:10]:
            rid = str(result.get("request_id"))
            request = self.db.get(Request, UUID(rid)) if rid in key_of else None
            if request is None:
                continue
            last = (self.db.query(RequestExecutionHistory).filter(RequestExecutionHistory.request_id == request.id,
                                                                  RequestExecutionHistory.user_id == user.id)
                    .order_by(RequestExecutionHistory.executed_at.desc()).first())
            response = {}
            if last is not None:
                try:
                    snap = json.loads(last.response_snapshot or "{}")
                    response = {"status": last.status_code, "body": str(snap.get("body") or snap.get("response_body") or "")[:2500], "error": last.error}
                except ValueError:
                    response = {"status": last.status_code, "error": last.error}
            endpoint = endpoint_of.get(key_of[rid], {})
            context = {
                "request": {"method": request.method, "url": request.url, "body": (request.body or "")[:3000],
                            "query": [{"key": q.key, "value": q.value} for q in request.query_parameters],
                            "headers": [{"key": h.key, "value": h.value} for h in request.headers if h.key.lower() != "authorization"]},
                "documented": {"description": endpoint.get("description"), "expected_status": endpoint.get("expected_status")},
                "result": {"status": result.get("status_code"), "error": result.get("error"),
                           "failed_tests": [t.get("name") + ": " + str(t.get("error") or "") for t in result.get("tests") or [] if not t.get("passed")][:4]},
                "response": response,
            }
            try:
                message = await provider.complete([{"role": "system", "content": FIX_PROMPT}, {"role": "user", "content": json.dumps(context, ensure_ascii=False)}], max_tokens=1500)
                data = _extract_json_object(message.get("content") or "") or {}
            except Exception:
                logger.warning("AI fix failed for %s", request.id, exc_info=True)
                continue
            if not isinstance(data, dict) or not data.get("change"):
                changes.append({"request": request.name, "changed": False, "why": str(data.get("why") or "No safe change found.")[:300] if isinstance(data, dict) else "No answer."})
                continue
            applied = self._apply_fix(request, data)
            changes.append({"request": request.name, "changed": bool(applied), "why": str(data.get("why") or "")[:300], "what": applied})
            if applied:
                keys.append(key_of[rid])
        self.db.commit()
        return {"changes": changes, "keys": keys}

    def _apply_fix(self, request: Request, data: dict[str, Any]) -> list[str]:
        from app.models.request import RequestHeader, RequestQueryParameter
        applied = []
        if isinstance(data.get("body"), (str, dict, list)) and request.method in ("POST", "PUT", "PATCH"):
            body = data["body"] if isinstance(data["body"], str) else json.dumps(data["body"], indent=2)
            if body != request.body:
                request.body = body[:100_000]
                request.body_type = request.body_type if request.body_type != "none" else "json"
                applied.append("body")
        if isinstance(data.get("query"), list):
            for q in list(request.query_parameters):
                self.db.delete(q)
            for q in data["query"][:30]:
                if isinstance(q, dict) and q.get("key"):
                    self.db.add(RequestQueryParameter(request_id=request.id, key=str(q["key"])[:255], value=str(q.get("value") or "")[:2048], enabled=True))
            applied.append("query parameters")
        if isinstance(data.get("headers"), list):
            keep = {h.key.lower() for h in request.headers}
            for h in data["headers"][:20]:
                if isinstance(h, dict) and h.get("key") and str(h["key"]).lower() not in ("authorization",) and str(h["key"]).lower() not in keep:
                    self.db.add(RequestHeader(request_id=request.id, key=str(h["key"])[:255], value=str(h.get("value") or "")[:2048], enabled=True))
                    applied.append(f"header {h['key']}")
        if isinstance(data.get("path"), str) and data["path"].startswith("/"):
            new_url = "{{baseUrl}}" + data["path"]
            if new_url != request.url and "{{baseUrl}}" in request.url:
                request.url = new_url[:2048]
                applied.append("URL path")
        return applied


FIX_PROMPT = """A request in an API check failed. You get the request, what the docs say, the result and the real response.
Propose the smallest change to the REQUEST that should make it succeed (a missing required field in the body, a wrong
field type, a missing query parameter, a wrong path). Never change authentication or credentials: if the cause is a
missing or wrong token/key (401/403) or the server is down (5xx, connection errors), do NOT change anything.
Reply with ONLY JSON: {"change": bool, "why": str, "body": str|null, "query": [{"key","value"}]|null, "headers": [{"key","value"}]|null, "path": str|null}
- why: one short sentence for the developer (what was wrong, or why nothing can be fixed from the request).
- Use the response's error message when it names the problem. Keep {{variables}} as they are."""
