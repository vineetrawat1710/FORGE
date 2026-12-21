"""Stored cookies <-> http.cookiejar, so httpx applies browser rules (domain, path, Secure, expiry)."""
from __future__ import annotations

import time
from http.cookiejar import Cookie, CookieJar, DefaultCookiePolicy
from typing import Any

MAX_COOKIES = 300
MAX_VALUE_CHARS = 4096


def _cookie(row: dict[str, Any]) -> Cookie | None:
    name, domain = str(row.get("name") or ""), str(row.get("domain") or "").lower().strip()
    if not name or not domain:
        return None
    host_only = bool(row.get("host_only", False))
    domain = domain.lstrip(".")
    expires = row.get("expires")
    return Cookie(
        version=0, name=name, value=str(row.get("value") or "")[:MAX_VALUE_CHARS],
        port=None, port_specified=False,
        # a Domain= cookie is stored with a leading dot so subdomains match; host-only cookies are exact
        domain=domain if host_only else "." + domain, domain_specified=not host_only, domain_initial_dot=not host_only,
        path=str(row.get("path") or "/"), path_specified=True,
        secure=bool(row.get("secure", False)),
        expires=int(expires) if isinstance(expires, (int, float)) else None,
        discard=expires is None, comment=None, comment_url=None,
        rest={"HttpOnly": ""} if row.get("http_only") else {}, rfc2109=False,
    )


def new_jar() -> CookieJar:
    # browser rule: a cookie set without Domain= goes back only to that exact host, not its subdomains
    return CookieJar(policy=DefaultCookiePolicy(strict_ns_domain=DefaultCookiePolicy.DomainStrictNonDomain))


def jar_from_rows(rows: list | None) -> CookieJar:
    jar = new_jar()
    for row in rows or []:
        if isinstance(row, dict):
            cookie = _cookie(row)
            if cookie is not None and not cookie.is_expired(time.time()):
                jar.set_cookie(cookie)
    return jar


def rows_from_jar(jar: CookieJar) -> list[dict[str, Any]]:
    now = time.time()
    rows = []
    for c in jar:
        if c.is_expired(now):
            continue
        rows.append({
            "name": c.name, "value": (c.value or "")[:MAX_VALUE_CHARS],
            "domain": c.domain.lstrip("."), "host_only": not c.domain_specified,
            "path": c.path or "/", "secure": bool(c.secure),
            "http_only": c.has_nonstandard_attr("HttpOnly") or c.has_nonstandard_attr("httponly"),
            "expires": int(c.expires) if c.expires else None,
        })
    rows.sort(key=lambda r: (r["domain"], r["path"], r["name"]))
    return rows[-MAX_COOKIES:]


def names_for(jar: CookieJar) -> set[tuple[str, str, str]]:
    return {(c.domain.lstrip("."), c.path, c.name) for c in jar}
