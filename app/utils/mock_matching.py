"""Pick the saved example that answers a mock call, the way Postman's mock servers do:
same method, same path (variables like :id or {{id}} match any value), then the best query match.
x-mock-response-name / x-mock-response-code choose a specific example."""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from urllib.parse import parse_qsl, unquote, urlsplit

_VAR = re.compile(r"^(:[^/]+|\{\{[^}]*\}\}|\{[^}]+\})$")
_LEADING_VAR = re.compile(r"^\{\{[^}]*\}\}")


@dataclass
class Candidate:
    example: object          # RequestExample
    request: object          # Request
    method: str
    paths: list[list[str]]   # one or more path templates as segments
    query: list[tuple[str, str]] = field(default_factory=list)


def split_url(url: str | None) -> tuple[list[str], list[tuple[str, str]]]:
    """'{{base_url}}/users/:id?x=1' -> (['users', ':id'], [('x', '1')]). Hosts and leading variables are dropped."""
    raw = (url or "").strip()
    raw = _LEADING_VAR.sub("", raw)
    if "://" in raw:
        parts = urlsplit(raw)
        path, query = parts.path, parts.query
    else:
        path, _, query = raw.partition("?")
        path = path.split("#", 1)[0]
        if path and not path.startswith("/"):
            # 'api.example.com/users' (no scheme): the first part is a host
            first, _, rest = path.partition("/")
            path = "/" + rest if "." in first or ":" in first else "/" + path
    segments = [unquote(s) for s in path.split("/") if s]
    return segments, parse_qsl(query, keep_blank_values=True)


def path_score(template: list[str], actual: list[str]) -> int | None:
    """None if the path does not fit; otherwise higher is better (exact parts beat variables)."""
    if len(template) != len(actual):
        return None
    score = 0
    for want, got in zip(template, actual):
        if _VAR.match(want):
            score += 1
        elif want == got:
            score += 3
        else:
            return None
    return score


def choose(candidates: list[Candidate], method: str, path: str, query: list[tuple[str, str]],
           want_name: str | None = None, want_code: str | None = None) -> Candidate | None:
    method = method.upper()
    actual = [unquote(s) for s in path.split("/") if s]
    asked = set(query)

    def method_fits(c: Candidate) -> bool:
        return c.method == method or (method == "HEAD" and c.method == "GET")

    scored: list[tuple[int, int, int, Candidate]] = []
    for i, c in enumerate(candidates):
        if not method_fits(c):
            continue
        best = max((s for s in (path_score(p, actual) for p in c.paths) if s is not None), default=None)
        if best is None:
            continue
        query_score = sum(2 for pair in c.query if pair in asked) - sum(1 for pair in c.query if pair not in asked)
        status = getattr(c.example, "status_code", None) or 200
        ok_bonus = 1 if 200 <= status < 300 else 0
        scored.append((best * 10 + query_score, ok_bonus, -i, c))

    if want_name:
        name = want_name.strip().lower()
        named = [row for row in scored if (row[3].example.name or "").strip().lower() == name]
        if not named:  # Postman also finds a named example when the path differs
            named = [(0, 0, -i, c) for i, c in enumerate(candidates) if method_fits(c) and (c.example.name or "").strip().lower() == name]
        scored = named
    if want_code:
        scored = [row for row in scored if str(getattr(row[3].example, "status_code", None) or 200) == want_code.strip()]
    if not scored:
        return None
    scored.sort(key=lambda row: (row[0], row[1], row[2]), reverse=True)
    return scored[0][3]
