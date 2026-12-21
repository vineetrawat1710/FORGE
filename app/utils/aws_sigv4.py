"""AWS Signature Version 4 (header form), as in AWS's "Signing AWS API requests" guide."""
from __future__ import annotations

import hashlib
import hmac
from datetime import datetime, timezone
from urllib.parse import parse_qsl, quote

import httpx


def _hmac(key: bytes, msg: str) -> bytes:
    return hmac.new(key, msg.encode("utf-8"), hashlib.sha256).digest()


def _normalize_path(path: str) -> str:
    """Remove . and .. segments (non-S3 services sign the normalized path)."""
    out: list[str] = []
    for seg in path.split("/"):
        if seg == "..":
            if out and out[-1] != "":
                out.pop()
        elif seg != ".":
            out.append(seg)
    normalized = "/".join(out)
    if not normalized.startswith("/"):
        normalized = "/" + normalized
    if path.endswith("/") and not normalized.endswith("/"):
        normalized += "/"
    return normalized.replace("//", "/") if normalized != "/" else normalized


def sign(method: str, url: httpx.URL, body: bytes | None, *, access_key: str, secret_key: str, region: str,
         service: str, session_token: str | None = None, now: datetime | None = None) -> dict[str, str]:
    """Headers to add so `method url` with `body` is signed. The Host header is signed as httpx sends it."""
    t = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    amz_date, date = t.strftime("%Y%m%dT%H%M%SZ"), t.strftime("%Y%m%d")
    payload_hash = hashlib.sha256(body or b"").hexdigest()

    signed: dict[str, str] = {"host": url.netloc.decode("ascii"), "x-amz-date": amz_date}
    if session_token:
        signed["x-amz-security-token"] = session_token
    if service == "s3":
        signed["x-amz-content-sha256"] = payload_hash

    raw_path = url.raw_path.split(b"?", 1)[0].decode("ascii") or "/"
    # S3 signs the path as sent; other services sign it normalized and URI-encoded once more
    canonical_uri = raw_path if service == "s3" else quote(_normalize_path(raw_path), safe="/~")
    pairs = parse_qsl(url.query.decode("ascii"), keep_blank_values=True)
    canonical_query = "&".join(f"{quote(k, safe='-_.~')}={quote(v, safe='-_.~')}"
                               for k, v in sorted((k, v) for k, v in pairs))
    names = sorted(signed)
    canonical_headers = "".join(f"{n}:{' '.join(signed[n].strip().split())}\n" for n in names)
    signed_headers = ";".join(names)
    canonical_request = "\n".join([method.upper(), canonical_uri, canonical_query, canonical_headers, signed_headers, payload_hash])

    scope = f"{date}/{region}/{service}/aws4_request"
    string_to_sign = "\n".join(["AWS4-HMAC-SHA256", amz_date, scope, hashlib.sha256(canonical_request.encode("utf-8")).hexdigest()])
    key = _hmac(_hmac(_hmac(_hmac(("AWS4" + secret_key).encode("utf-8"), date), region), service), "aws4_request")
    signature = hmac.new(key, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()

    headers = {
        "Authorization": f"AWS4-HMAC-SHA256 Credential={access_key}/{scope}, SignedHeaders={signed_headers}, Signature={signature}",
        "X-Amz-Date": amz_date,
    }
    if session_token:
        headers["X-Amz-Security-Token"] = session_token
    if service == "s3":
        headers["X-Amz-Content-Sha256"] = payload_hash
    return headers
