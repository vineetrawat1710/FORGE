"""AI writes tests: pm.test checks for a request, proven against the response the user is looking at.

The model proposes tests from the request line and the real response. Each test is then run in the
script sandbox against that same response, and only tests that pass are returned: the user never gets
a test that is broken or that fails on a response they already consider correct.
"""
from __future__ import annotations

import json
import re
from typing import Any
from urllib.parse import parse_qsl, urlsplit, urlunsplit

from app.scripting.sandbox import run_script_async

MAX_BODY_FOR_AI = 6000
MAX_TESTS = 12
SECRET_HEADERS = {"set-cookie", "authorization", "proxy-authorization", "cookie", "x-api-key"}

SYSTEM_PROMPT = """You write API tests for Forge, an API client. Tests use the pm scripting API (the same as Postman's).

You get one request line and the real response it produced. Write 4 to 8 focused tests that would catch
a real regression in this endpoint, using only what the response shows. Good tests check:
- the status code;
- the content type;
- the body's shape: required fields exist and have the right types (string, number, array, object);
- array responses: it is an array, it is not empty if it is not empty now, and items have the expected fields;
- values that identify this resource and will not change between calls (an id that matches the URL, a fixed enum value).

Never test: timestamps, dates, tokens, random ids, counts that can change, response time, or exact long text.
Never repeat a test the request already has.

Available API (nothing else exists):
pm.response.code, pm.response.status, pm.response.json(), pm.response.text(), pm.response.headers.get(name),
pm.response.to.have.status(code), pm.response.to.have.header(name),
pm.expect(value) with: .to.equal(x) .to.eql(x) .to.be.a('string'|'number'|'boolean'|'object'|'array') .to.be.an('array')
.to.have.property(name) .to.have.lengthOf(n) .to.include(x) .to.match(/re/) .to.be.above(n) .to.be.below(n)
.to.be.at.least(n) .to.be.oneOf([..]). There is no .empty: for "not empty" use pm.expect(x.length).to.be.above(0).

Answer with JSON only: {"tests": [{"name": "Status is 200", "code": "pm.response.to.have.status(200);"}]}
"name" is a short sentence a person reads in a test report. "code" is the body of the test function:
plain statements, no pm.test wrapper, no functions, no loops over more than the first 5 items."""


def _safe_url(url: str) -> str:
    """The URL without query values or user info: keys and tokens in a query string never reach the AI."""
    try:
        parts = urlsplit(url)
    except ValueError:
        return url[:300]
    query = "&".join(f"{k}=…" for k, _ in parse_qsl(parts.query, keep_blank_values=True))
    netloc = parts.hostname or ""
    if parts.port:
        netloc += f":{parts.port}"
    return urlunsplit((parts.scheme, netloc, parts.path, query, ""))[:500]


def _visible_headers(headers: dict[str, str]) -> dict[str, str]:
    return {k: ("…" if k.lower() in SECRET_HEADERS else str(v)[:200]) for k, v in list(headers.items())[:40]}


def _existing_names(script: str | None) -> list[str]:
    return [m[1] for m in re.findall(r"pm\.test\(\s*(['\"`])(.+?)\1", script or "")][:50]


def build_messages(method: str, url: str, response: dict[str, Any], existing_script: str | None) -> list[dict[str, str]]:
    body = response.get("body") or ""
    shown = body if len(body) <= MAX_BODY_FOR_AI else body[:MAX_BODY_FOR_AI] + "\n…(cut; the full body is longer)"
    existing = _existing_names(existing_script)
    user = (
        f"Request: {method.upper()} {_safe_url(url)}\n"
        f"Response status: {response.get('code')} {response.get('status') or ''}\n"
        f"Response headers: {json.dumps(_visible_headers(response.get('headers') or {}))}\n"
        f"Response body:\n{shown}\n"
        + (f"\nTests the request already has (do not repeat): {json.dumps(existing)}\n" if existing else "")
    )
    return [{"role": "system", "content": SYSTEM_PROMPT}, {"role": "user", "content": user}]


def parse_tests(content: str) -> list[dict[str, str]]:
    """The model's JSON answer as [{name, code}], dropping anything malformed."""
    text = (content or "").strip()
    match = re.search(r"\{.*\}", text, re.S)
    try:
        data = json.loads(match.group(0) if match else text)
    except (json.JSONDecodeError, AttributeError):
        return []
    tests = data.get("tests") if isinstance(data, dict) else None
    out, seen = [], set()
    for item in tests if isinstance(tests, list) else []:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()[:120]
        code = str(item.get("code") or "").strip()
        code = re.sub(r"^pm\.test\([^,]+,\s*(?:function\s*\(\)|\(\)\s*=>)\s*\{(.*)\}\s*\)\s*;?$", r"\1", code, flags=re.S).strip()
        if not name or not code or len(code) > 2000 or name.lower() in seen:
            continue
        seen.add(name.lower())
        out.append({"name": name, "code": code})
    return out[:MAX_TESTS]


def as_script(tests: list[dict[str, str]]) -> str:
    blocks = []
    for t in tests:
        body = "\n".join("    " + line for line in t["code"].splitlines())
        blocks.append(f"pm.test({json.dumps(t['name'])}, function () {{\n{body}\n}});")
    return "\n\n".join(blocks)


async def check_tests(tests: list[dict[str, str]], method: str, url: str, response: dict[str, Any]) -> tuple[list[dict[str, str]], list[dict[str, str]]]:
    """Run each test alone against the response. Returns (passing, rejected with the reason)."""
    passing, rejected = [], []
    request_view = {"method": method.upper(), "url": url, "headers": [], "body": ""}
    for test in tests:
        result = await run_script_async("test", as_script([test]), request=request_view, response=response, timeout_seconds=1.0)
        outcome = result.tests[0] if len(result.tests) == 1 else None
        if result.error or not outcome:
            rejected.append({**test, "reason": result.error or "did not run as one test"})
        elif not outcome.get("passed") or outcome.get("skipped"):
            rejected.append({**test, "reason": outcome.get("error") or "failed on this response"})
        else:
            passing.append(test)
    return passing, rejected


async def write_tests(provider: Any, method: str, url: str, response: dict[str, Any], existing_script: str | None = None) -> dict[str, Any]:
    message = await provider.complete(
        build_messages(method, url, response, existing_script),
        response_format={"type": "json_object"},
        max_tokens=1600,
    )
    proposed = parse_tests(message.get("content") or "")
    passing, rejected = await check_tests(proposed, method, url, response)
    return {
        "tests": [{"name": t["name"], "code": t["code"]} for t in passing],
        "script": as_script(passing),
        "rejected": [{"name": t["name"], "reason": str(t["reason"])[:200]} for t in rejected],
    }
