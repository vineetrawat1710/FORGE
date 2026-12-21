"""Fetch an API description (OpenAPI / Swagger / Postman JSON) from a link, the same safe way Forge sends requests:
public addresses only, no redirects to private ones, a size cap and a short timeout."""
from __future__ import annotations

import httpx

from app.core.exceptions import ImportValidationError
from app.core.net import SafeTransport

MAX_SPEC_BYTES = 5 * 1024 * 1024


async def fetch_spec(url: str) -> str:
    url = url.strip()
    if not url.lower().startswith(("http://", "https://")):
        raise ImportValidationError("Use a link that starts with http:// or https://.")
    try:
        async with httpx.AsyncClient(transport=SafeTransport(), timeout=20, follow_redirects=True, max_redirects=5,
                                     headers={"Accept": "application/json, application/yaml, text/yaml, */*", "User-Agent": "Forge-Import/1.0"}) as client:
            async with client.stream("GET", url) as response:
                if response.status_code >= 400:
                    raise ImportValidationError(f"The link answered {response.status_code}. Check it opens in your browser.")
                chunks, size = [], 0
                async for chunk in response.aiter_bytes():
                    size += len(chunk)
                    if size > MAX_SPEC_BYTES:
                        raise ImportValidationError("That file is larger than 5 MB.")
                    chunks.append(chunk)
                return b"".join(chunks).decode(response.encoding or "utf-8", errors="replace")
    except ImportValidationError:
        raise
    except Exception as exc:  # blocked target, DNS, TLS, timeout
        message = str(exc) if "not allowed" in str(exc) else "Could not download that link."
        raise ImportValidationError(message) from exc
