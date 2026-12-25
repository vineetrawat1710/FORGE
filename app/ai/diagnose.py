"""Why did this fail? Forge's own checks first (instant, always right), then the AI for the rest.

The answer is a cause, the evidence it rests on (real values from this send), and fixes: exact changes to the
request's method, URL, params, headers, body type or auth that the page can apply. Fixes are checked here before
they are returned: they may only use variables that exist and never carry a secret value, and a fix that would
change nothing is dropped. Nothing is applied by the server.
"""
from __future__ import annotations

import difflib
import json
import re
from datetime import datetime, timezone
from typing import Any
from urllib.parse import parse_qsl, urlsplit

VAR = re.compile(r"\{\{([A-Za-z0-9_]+)\}\}")
SECRET_WORDS = re.compile(r"(pass|secret|token|key|auth|session|cookie|sig|credential|bearer)", re.I)
METHODS = ("GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS")
BODY_TYPES = ("none", "json", "text", "form", "multipart", "xml", "graphql", "binary")
AUTH_TYPES = ("none", "bearer", "basic", "api_key", "inherit", "oauth2")
TARGETS = ("method", "url", "header", "query", "body_type", "auth_type", "auth_token", "replace", "verify_ssl", "timeout")
MAX_BODY_FOR_AI = 4000


class Finding:
    """What the checks or the AI concluded. `decisive` findings need no AI."""

    def __init__(self, side: str, cause: str, evidence: list[str] | None = None, fixes: list[dict] | None = None, decisive: bool = True):
        self.side, self.cause, self.evidence, self.fixes, self.decisive = side, cause, evidence or [], fixes or [], decisive

    def as_dict(self, source: str) -> dict[str, Any]:
        return {"side": self.side, "cause": self.cause, "evidence": self.evidence[:6], "fixes": self.fixes[:6], "source": source}


# ---------------------------------------------------------------- the request, as plain data

def request_view(draft: Any) -> dict[str, Any]:
    auth = draft.authorization
    return {
        "method": str(getattr(draft.method, "value", draft.method)).upper(),
        "url": draft.url,
        "headers": [{"key": r.key, "value": r.value or "", "enabled": r.enabled is not False} for r in draft.headers],
        "query": [{"key": r.key, "value": r.value or "", "enabled": r.enabled is not False} for r in draft.query_parameters],
        "body": draft.body or "",
        "body_type": str(getattr(draft.body_type, "value", draft.body_type)),
        "auth": {
            "type": str(getattr(auth.type, "value", auth.type)) if auth else "none",
            "token": (auth.token if auth else None) or "",
            "username": (auth.username if auth else None) or "",
            "password": (auth.password if auth else None) or "",
            "api_key_name": (auth.api_key_name if auth else None) or "",
            "api_key_value": (auth.api_key_value if auth else None) or "",
        },
        "verify_ssl": bool(getattr(draft, "verify_ssl", True)),
        "timeout": int(getattr(draft, "timeout", 30) or 30),
    }


def _texts(req: dict[str, Any]) -> list[tuple[str, str]]:
    """(where, text) for every field a {{variable}} can sit in."""
    out = [("URL", req["url"]), ("Body", req["body"])]
    out += [(f"Header {h['key']}", h["value"]) for h in req["headers"] if h["enabled"]]
    out += [(f"Param {q['key']}", q["value"]) for q in req["query"] if q["enabled"]]
    a = req["auth"]
    if a["type"] in ("bearer", "oauth2"):
        out.append(("Auth token", a["token"]))
    elif a["type"] in ("basic", "digest"):
        out += [("Auth username", a["username"]), ("Auth password", a["password"])]
    elif a["type"] == "api_key":
        out.append(("API key", a["api_key_value"]))
    return [(w, t) for w, t in out if t]


def _header(req: dict[str, Any], name: str) -> str | None:
    for h in req["headers"]:
        if h["enabled"] and h["key"].strip().lower() == name.lower():
            return h["value"]
    return None


def _resp_header(resp: dict[str, Any], name: str) -> str | None:
    for k, v in (resp.get("headers") or {}).items():
        if k.lower() == name.lower():
            return str(v)
    return None


def _short(text: str, n: int = 160) -> str:
    text = " ".join(str(text).split())
    return text if len(text) <= n else text[: n - 1] + "…"


def _body_message(body: str | None) -> str | None:
    """The error message a JSON error body carries, if any."""
    try:
        data = json.loads(body or "")
    except ValueError:
        return _short(body, 140) if body and len(body.strip()) < 300 and "<html" not in body.lower() else None
    if isinstance(data, dict):
        for key in ("message", "error_description", "error", "detail", "title", "errors"):
            if key in data and data[key]:
                value = data[key]
                if isinstance(value, dict):
                    value = value.get("message") or json.dumps(value)
                return _short(json.dumps(value) if not isinstance(value, str) else value, 160)
    return None


# ---------------------------------------------------------------- Forge's own checks

def check_variables(req: dict[str, Any], variables: dict[str, dict] | None, env_name: str | None) -> Finding | None:
    known = {k: v for k, v in (variables or {}).items() if isinstance(v, dict)}
    missing, empty, off = [], [], []
    for where, text in _texts(req):
        for name in VAR.findall(text):
            v = known.get(name)
            if v is None:
                missing.append((name, where))
            elif v.get("enabled") is False:
                off.append((name, where))
            elif str(v.get("value", "")).strip() == "":
                empty.append((name, where))
    if not (missing or empty or off):
        return None
    scope = f'the "{env_name}" environment' if env_name else "your variables (no environment is active)"
    evidence, fixes = [], []
    for name, where in missing:
        close = difflib.get_close_matches(name, list(known), n=1, cutoff=0.75)
        if close and close[0] != name:
            evidence.append(f"{where} uses {{{{{name}}}}}, which does not exist; {{{{{close[0]}}}}} does.")
            fixes.append({"target": "replace", "from": f"{{{{{name}}}}}", "to": f"{{{{{close[0]}}}}}"})
        else:
            evidence.append(f"{where} uses {{{{{name}}}}}, which is not defined in {scope}, the collection or globals.")
    for name, where in empty:
        evidence.append(f"{where} uses {{{{{name}}}}}, which is empty in {scope}.")
    for name, where in off:
        evidence.append(f"{where} uses {{{{{name}}}}}, which is turned off.")
    first = (missing or empty or off)[0][0]
    if missing and not fixes:
        cause = f"The variable {{{{{first}}}}} is not defined, so the request could not be sent as intended."
    elif missing:
        cause = f"{{{{{first}}}}} looks like a typo of an existing variable."
    elif empty:
        cause = f"{{{{{first}}}}} is empty, so the request went out without that value."
    else:
        cause = f"{{{{{first}}}}} is turned off, so it has no value."
    if not missing and env_name is None and not known:
        cause += " Pick an environment in the top bar."
    return Finding("request", cause, evidence, fixes)


def check_network(req: dict[str, Any], resp: dict[str, Any]) -> Finding | None:
    if resp.get("status_code") is not None:
        return None
    error = str(resp.get("error") or "")
    low = error.lower()
    host = (urlsplit(req["url"]).hostname or "") if "://" in req["url"] else ""
    quoted = [f'Forge said: "{_short(error, 180)}"'] if error else []
    if "variable" in low and ("not found" in low or "cannot be resolved" in low or "disabled" in low):
        return None  # the variables check explains these better
    if "not allowed" in low or host in ("localhost", "127.0.0.1", "0.0.0.0") or host.endswith(".local"):
        return Finding("network", f"{host or 'This address'} is on your own computer, which the Forge server cannot reach. "
                       "Start the Forge local helper and send again.", quoted)
    if "dns" in low or "name or service" in low or "getaddrinfo" in low or "resolve" in low:
        return Finding("network", f"The address {host or req['url']} could not be found (DNS). Check the host name for a typo.", quoted)
    if "ssl" in low or "certificate" in low or "tls" in low:
        fixes = [{"target": "verify_ssl", "to": False}] if req["verify_ssl"] else []
        return Finding("network", "The server's HTTPS certificate was not accepted. On a test server with a self-signed "
                       "certificate, turn off SSL verification for this request; on a real site, the certificate is the problem.", quoted, fixes)
    if "timeout" in low or "timed out" in low:
        fixes = [{"target": "timeout", "to": min(300, max(60, req["timeout"] * 2))}] if req["timeout"] < 300 else []
        return Finding("network", f"The server did not answer within {req['timeout']} s.", quoted, fixes)
    if "refused" in low or "connect" in low:
        return Finding("network", f"Nothing accepted the connection at {host or req['url']}. The server may be down, or the port is wrong.", quoted)
    if not req["url"].strip() or ("://" in req["url"] and not host):
        return Finding("request", "The URL is not complete.", quoted)
    return Finding("network", "The request did not get a response.", quoted, decisive=False)


def check_status(req: dict[str, Any], resp: dict[str, Any]) -> Finding | None:
    status = resp.get("status_code")
    if status is None:
        return None
    said = _body_message(resp.get("body"))
    quote = [f"The response says: {said}"] if said else []
    ctype = (_header(req, "Content-Type") or "").lower()
    body = req["body"].strip()

    if status == 405:
        allow = _resp_header(resp, "Allow")
        allowed = [m.strip().upper() for m in (allow or "").split(",") if m.strip().upper() in METHODS]
        others = [m for m in allowed if m != req["method"]]
        if others:
            pick = next((m for m in ("POST", "GET", "PUT", "PATCH", "DELETE") if m in others), others[0])
            return Finding("request", f"This endpoint does not accept {req['method']}. It accepts {', '.join(allowed)}.",
                           [f"Allow header: {allow}"] + quote, [{"target": "method", "to": pick}])
    if status == 429:
        retry = _resp_header(resp, "Retry-After")
        wait = f" Try again after {retry} s." if retry and retry.isdigit() else (f" Try again after {retry}." if retry else " Wait a moment and try again.")
        return Finding("server", "The API is rate limiting you: too many requests in a short time." + wait,
                       ([f"Retry-After: {retry}"] if retry else []) + quote)
    if status in (400, 415, 422) and body and req["body_type"] in ("text", "none"):
        try:
            json.loads(body)
            looks_json = True
        except ValueError:
            looks_json = False
        if looks_json and "json" not in ctype:
            return Finding("request", "The body is JSON but was sent as plain text, so the server did not read it as JSON.",
                           [f"Body type: {req['body_type']}; Content-Type: {ctype or 'not set'}"] + quote,
                           [{"target": "body_type", "to": "json"}] + ([{"target": "header", "key": "Content-Type", "to": None}] if ctype else []))
    if status in (400, 415, 422) and req["body_type"] == "json" and ctype and "json" not in ctype:
        return Finding("request", f"The body is JSON but the Content-Type header says {ctype}.",
                       [f"Header Content-Type: {ctype}"] + quote, [{"target": "header", "key": "Content-Type", "to": "application/json"}])
    if status == 415 and req["body_type"] == "none" and req["method"] in ("POST", "PUT", "PATCH"):
        return Finding("request", "The server expects a body (and its Content-Type), but none was sent.", quote, decisive=False)
    if status in (401, 403) and req["auth"]["type"] == "none" and _header(req, "Authorization") is None and not any(
            SECRET_WORDS.search(h["key"]) for h in req["headers"] if h["enabled"]):
        challenge = _resp_header(resp, "WWW-Authenticate")
        ev = ([f"WWW-Authenticate: {challenge}"] if challenge else []) + ["Auth: No auth, and no Authorization or API key header was sent."] + quote
        return Finding("request", "The request sent no credentials and the API requires them.", ev, decisive=False)
    if status >= 500:
        return Finding("server", f"The server failed while handling the request ({status}). This is usually on the API's side, "
                       "not in your request.", quote, decisive=False)
    return None


def check_tests(resp: dict[str, Any]) -> Finding | None:
    failed = [t for t in resp.get("test_results") or [] if not t.get("passed")]
    if resp.get("script_error"):
        return Finding("request", "A script failed with an error before the tests could finish.",
                       [f"Script error: {_short(resp['script_error'], 200)}"], decisive=False)
    if failed and (resp.get("status_code") or 0) < 400:
        ev = [f"Test \"{_short(t.get('name', ''), 80)}\" failed: {_short(t.get('error') or 'assertion failed', 140)}" for t in failed[:4]]
        return Finding("request", f"{len(failed)} test{'s' if len(failed) != 1 else ''} failed although the request itself succeeded.", ev, decisive=False)
    return None


def graphql_errors(body: str | None) -> list[dict[str, Any]]:
    """GraphQL reports failures in the body's `errors` list, usually with status 200."""
    import json as _json
    try:
        data = _json.loads(body or "")
    except ValueError:
        return []
    errors = data.get("errors") if isinstance(data, dict) else None
    return [e for e in errors if isinstance(e, dict)] if isinstance(errors, list) else []


def check_graphql(req: dict[str, Any], resp: dict[str, Any]) -> Finding | None:
    errors = graphql_errors(resp.get("body"))
    if not errors or (resp.get("status_code") or 0) >= 400:
        return None
    ev = []
    for e in errors[:4]:
        path = ".".join(str(p) for p in e.get("path") or [])
        ev.append(f"GraphQL error{' at ' + path if path else ''}: {_short(str(e.get('message') or ''), 160)}")
    return Finding("request" if any("validat" in str((e.get("extensions") or {}).get("code", "")).lower() or "Cannot query field" in str(e.get("message"))
                                    for e in errors) else "server",
                   f"The server answered {resp.get('status_code')}, but the GraphQL response has {len(errors)} error{'s' if len(errors) != 1 else ''}.",
                   ev, decisive=False)


# ---------------------------------------------------------------- what last worked

def last_success_diff(req: dict[str, Any], snapshot: dict[str, Any] | None, when: datetime | None) -> list[str]:
    if not snapshot or not when:
        return []
    ago = datetime.now(timezone.utc) - (when if when.tzinfo else when.replace(tzinfo=timezone.utc))
    hours = ago.total_seconds() / 3600
    age = f"{int(ago.total_seconds() // 60)} min ago" if hours < 1 else f"{int(hours)} h ago" if hours < 48 else f"{int(hours // 24)} days ago"
    changes = []
    if str(snapshot.get("method", "")).upper() != req["method"]:
        changes.append(f"method was {snapshot.get('method')}")
    if (snapshot.get("url") or "") != req["url"]:
        changes.append("the URL changed")
    old = {h["key"].lower(): h.get("value", "") for h in snapshot.get("headers") or [] if h.get("enabled", True)}
    new = {h["key"].lower(): h["value"] for h in req["headers"] if h["enabled"]}
    for k in sorted(set(old) - set(new)):
        changes.append(f"header {k} was sent then")
    for k in sorted(set(new) - set(old)):
        changes.append(f"header {k} is new")
    for k in sorted(set(old) & set(new)):
        if old[k] != new[k]:
            changes.append(f"header {k} changed")
    if (snapshot.get("body_type") or "none") != req["body_type"]:
        changes.append(f"body type was {snapshot.get('body_type')}")
    old_auth = (snapshot.get("authorization") or {}).get("type") or "none"
    if old_auth != req["auth"]["type"]:
        changes.append(f"auth was {old_auth}")
    if (snapshot.get("body") or "") != req["body"] and req["body_type"] == (snapshot.get("body_type") or "none") != "none":
        changes.append("the body changed")
    if not changes:
        return [f"The same request succeeded {age}, unchanged: something changed on the server or in your variables."]
    return [f"This request succeeded {age}; since then: " + "; ".join(changes[:5]) + "."]


# ---------------------------------------------------------------- masking for the AI

def _mask_value(key: str, value: str) -> str:
    if VAR.fullmatch(value.strip() or "x"):
        return value  # a {{variable}} name is not a secret
    return "…(hidden)" if SECRET_WORDS.search(key) and value else _short(value, 200)


def _masked_url(url: str) -> str:
    try:
        parts = urlsplit(url)
    except ValueError:
        return _short(url, 300)
    query = "&".join(f"{k}={_mask_value(k, v)}" for k, v in parse_qsl(parts.query, keep_blank_values=True))
    host = parts.hostname or ""
    if parts.port:
        host += f":{parts.port}"
    return f"{parts.scheme}://{host}{parts.path}" + (f"?{query}" if query else "") if parts.scheme else _short(url, 300)


def _masked_body(body: str) -> str:
    try:
        data = json.loads(body)
    except ValueError:
        return _short(body, 1500)

    def walk(x: Any, key: str = "") -> Any:
        if isinstance(x, dict):
            return {k: walk(v, k) for k, v in list(x.items())[:60]}
        if isinstance(x, list):
            return [walk(v, key) for v in x[:10]]
        if isinstance(x, str) and SECRET_WORDS.search(key) and not VAR.fullmatch(x):
            return "…(hidden)"
        return x
    return json.dumps(walk(data))[:1500]


def ai_view(req: dict[str, Any], resp: dict[str, Any], variables: dict[str, dict] | None, env_name: str | None, notes: list[str]) -> str:
    a = req["auth"]
    auth = {"type": a["type"]}
    for field in ("token", "username", "password", "api_key_value"):
        if a[field]:
            auth[field] = a[field] if VAR.fullmatch(a[field].strip()) else "(set, hidden)"
    if a["api_key_name"]:
        auth["api_key_name"] = a["api_key_name"]
    var_state = {k: ("off" if v.get("enabled") is False else "empty" if str(v.get("value", "")).strip() == "" else "set")
                 for k, v in list((variables or {}).items())[:80] if isinstance(v, dict)}
    body = resp.get("body") or ""
    shown = body if len(body) <= MAX_BODY_FOR_AI else body[:MAX_BODY_FOR_AI] + "\n…(cut)"
    rheaders = {k: ("…(hidden)" if k.lower() in ("set-cookie", "authorization") else _short(v, 200)) for k, v in list((resp.get("headers") or {}).items())[:40]}
    logs = [f"{l.get('level')}: {_short(l.get('message', ''), 200)}" for l in (resp.get("console_logs") or [])[-15:]]
    tests = [{"name": t.get("name"), "passed": t.get("passed"), "error": _short(t.get("error") or "", 160)} for t in (resp.get("test_results") or [])[:15]]
    return json.dumps({
        "request": {
            "method": req["method"], "url": _masked_url(req["url"]),
            "headers": [{"key": h["key"], "value": _mask_value(h["key"], h["value"])} for h in req["headers"] if h["enabled"]][:40],
            "query_params": [{"key": q["key"], "value": _mask_value(q["key"], q["value"])} for q in req["query"] if q["enabled"]][:40],
            "body_type": req["body_type"], "body": _masked_body(req["body"]) if req["body"] else "",
            "auth": auth, "verify_ssl": req["verify_ssl"], "timeout_s": req["timeout"],
        },
        "active_environment": env_name, "variables": var_state,
        "response": {"status": resp.get("status_code"), "reason": resp.get("reason_phrase"), "error": resp.get("error"),
                     "headers": rheaders, "body": shown, "duration_ms": resp.get("duration_ms")},
        "console": logs, "tests": tests, "script_error": resp.get("script_error"),
        "forge_notes": notes,
    }, ensure_ascii=False)


SYSTEM_PROMPT = """You find why an API request failed, for Forge (an API client like Postman). You get the request
(secrets already hidden), the response, console lines, test results, variable names with their state (set, empty,
off; values are never shown) and notes from Forge's own checks.

Answer with JSON only:
{"side": "request" | "server" | "network",
 "cause": "one or two plain sentences: what went wrong and why, for a developer",
 "evidence": ["2 to 4 short plain-English sentences that prove it, quoting real values"],
 "fixes": [ ...changes to the request, only if the request itself is the problem... ]}

Rules:
- Evidence is written for a person: full sentences like 'The response says "Body must be JSON".' or
  'No Content-Type header was sent.' Never paste raw JSON, field dumps or "key": value fragments.
- forge_notes are hints for you. State the facts behind them directly; never write "Forge notes", "the data shows" or similar.
- Use only what the data shows. Quote the response's own error message when there is one. Never guess at server internals.
- side "server": the API is at fault (5xx, outage, bug, rate limit). Then fixes is [].
- A fix is one of:
  {"target": "method", "to": "POST"}
  {"target": "url", "to": "https://... (may keep {{variables}})"}
  {"target": "header", "key": "Content-Type", "to": "application/json"}   ("to": null removes the header)
  {"target": "query", "key": "page", "to": "1"}                           ("to": null removes the param)
  {"target": "body_type", "to": "json" | "text" | "form" | "multipart" | "xml" | "none"}
  {"target": "auth_type", "to": "none" | "bearer" | "basic" | "api_key" | "inherit"}
  {"target": "auth_token", "to": "{{variable_name}}"}                     (only a listed variable that is set)
  {"target": "replace", "from": "{{wrong_name}}", "to": "{{right_name}}"}
- Never put a secret, password, token or key value in a fix; only {{variable}} names from the list.
- Values shown as "…(hidden)" or "(set, hidden)" are present but hidden from you: do not call them missing.
- No fix is better than a guess. Do not suggest a fix that changes nothing."""


# ---------------------------------------------------------------- fixes: checked before they reach the page

def clean_fixes(fixes: Any, req: dict[str, Any], variables: dict[str, dict] | None) -> list[dict[str, Any]]:
    if not isinstance(fixes, list):
        return []
    set_vars = {k for k, v in (variables or {}).items() if isinstance(v, dict) and v.get("enabled") is not False and str(v.get("value", "")).strip()}
    all_text = " ".join(t for _, t in _texts(req))
    out: list[dict[str, Any]] = []

    def hidden(v: Any) -> bool:
        return isinstance(v, str) and ("…" in v or "hidden" in v.lower() or "••" in v)

    def only_known_vars(v: str) -> bool:
        return all(name in (variables or {}) for name in VAR.findall(v))

    for f in fixes[:8]:
        if not isinstance(f, dict) or f.get("target") not in TARGETS:
            continue
        t, to = f["target"], f.get("to")
        if hidden(to):
            continue
        fix: dict[str, Any] | None = None
        if t == "method" and isinstance(to, str) and to.upper() in METHODS and to.upper() != req["method"]:
            fix = {"target": t, "to": to.upper()}
        elif t == "url" and isinstance(to, str) and 0 < len(to) <= 2048 and to != req["url"] and re.match(r"^(https?://|\{\{)", to) and only_known_vars(to):
            fix = {"target": t, "to": to}
        elif t in ("header", "query") and isinstance(f.get("key"), str) and 0 < len(f["key"].strip()) <= 255:
            key = f["key"].strip()
            rows = req["headers"] if t == "header" else req["query"]
            current = next((r["value"] for r in rows if r["enabled"] and r["key"].strip().lower() == key.lower()), None)
            if to is None and current is not None:
                fix = {"target": t, "key": key, "to": None}
            elif isinstance(to, str) and len(to) <= 2048 and to != current and only_known_vars(to) and not (SECRET_WORDS.search(key) and not VAR.fullmatch(to.strip())):
                fix = {"target": t, "key": key, "to": to}
        elif t == "body_type" and to in BODY_TYPES and to != req["body_type"] and (to == "none" or req["body"].strip()):
            fix = {"target": t, "to": to}
        elif t == "auth_type" and to in AUTH_TYPES and to != req["auth"]["type"]:
            fix = {"target": t, "to": to}
        elif t == "auth_token" and isinstance(to, str) and (m := VAR.fullmatch(to.strip())) and m.group(1) in set_vars and to.strip() != req["auth"]["token"]:
            fix = {"target": t, "to": to.strip()}
        elif t == "replace" and isinstance(f.get("from"), str) and isinstance(to, str) and VAR.fullmatch(f["from"]) and (m := VAR.fullmatch(to)) \
                and m.group(1) in (variables or {}) and f["from"] in all_text and f["from"] != to:
            fix = {"target": t, "from": f["from"], "to": to}
        elif t == "verify_ssl" and to is False and req["verify_ssl"]:
            fix = {"target": t, "to": False}
        elif t == "timeout" and isinstance(to, int) and req["timeout"] < to <= 300:
            fix = {"target": t, "to": to}
        if fix and fix not in out:
            out.append(fix)
    # auth_token without a token-carrying auth type is applied with bearer
    if any(x["target"] == "auth_token" for x in out) and req["auth"]["type"] not in ("bearer", "oauth2") and not any(x["target"] == "auth_type" for x in out):
        out.insert(0, {"target": "auth_type", "to": "bearer"})
    return out


def _readable(line: str) -> bool:
    """A sentence, not a pasted JSON fragment."""
    text = line.strip()
    return bool(text) and text[0] not in '"{[' and not re.match(r"(?i)forge('s)? (notes?|checks?)", text) and not re.search(r'"\s*:\s*["\[{\d]', text) and len(re.findall(r"[A-Za-z]{2,}", text)) >= 3


def parse_ai(content: str) -> dict[str, Any] | None:
    try:
        data = json.loads(content)
    except ValueError:
        match = re.search(r"\{.*\}", content or "", re.S)
        if not match:
            return None
        try:
            data = json.loads(match.group(0))
        except ValueError:
            return None
    if not isinstance(data, dict) or not isinstance(data.get("cause"), str) or not data["cause"].strip():
        return None
    return data


# ---------------------------------------------------------------- putting it together

def run_checks(req: dict[str, Any], resp: dict[str, Any], variables: dict[str, dict] | None, env_name: str | None) -> list[Finding]:
    found = []
    for check in (lambda: check_variables(req, variables, env_name), lambda: check_network(req, resp),
                  lambda: check_status(req, resp), lambda: check_graphql(req, resp), lambda: check_tests(resp)):
        f = check()
        if f:
            found.append(f)
    return found


async def diagnose(provider: Any, req: dict[str, Any], resp: dict[str, Any], variables: dict[str, dict] | None,
                   env_name: str | None, history_note: list[str]) -> dict[str, Any]:
    found = run_checks(req, resp, variables, env_name)
    decisive = next((f for f in found if f.decisive), None)
    if decisive:
        decisive.evidence += [n for n in history_note if n not in decisive.evidence]
        decisive.fixes = clean_fixes(decisive.fixes, req, variables)
        return decisive.as_dict("checks")

    notes = [f.cause for f in found] + [e for f in found for e in f.evidence] + history_note
    fallback = found[0] if found else Finding("unknown", "Forge could not pin down the cause from this response alone.",
                                               ([f"The response says: {m}"] if (m := _body_message(resp.get("body"))) else []), decisive=False)
    fallback.evidence += [n for n in history_note if n not in fallback.evidence]
    if provider is None:
        return fallback.as_dict("checks")
    try:
        message = await provider.complete(
            [{"role": "system", "content": SYSTEM_PROMPT}, {"role": "user", "content": ai_view(req, resp, variables, env_name, notes)}],
            response_format={"type": "json_object"}, max_tokens=900)
    except Exception:  # noqa: BLE001  (the AI being busy must not hide what the checks found)
        return fallback.as_dict("checks")
    data = parse_ai(message.get("content") or "")
    if data is None:
        return fallback.as_dict("checks")
    side = data.get("side") if data.get("side") in ("request", "server", "network") else fallback.side
    evidence = [_short(e, 240) for e in data.get("evidence") or [] if isinstance(e, str) and _readable(e)][:4]
    fixes = [] if side == "server" else clean_fixes(data.get("fixes"), req, variables)
    return Finding(side, _short(data["cause"], 400), evidence or fallback.evidence, fixes).as_dict("ai")
