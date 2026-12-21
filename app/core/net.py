"""Outbound HTTP safety for user-supplied URLs (SSRF protection).

Every connection, including each redirect hop, goes through SafeTransport: the host is resolved once,
every address is checked, and the connection is pinned to the checked address (TLS still verifies the
real hostname via SNI). That closes redirect-to-internal and DNS-rebinding bypasses."""
from __future__ import annotations

import asyncio
import ipaddress
import socket

import httpx


class BlockedTargetError(httpx.TransportError):
    """The URL resolves to an address user requests may not reach."""


def is_blocked_ip(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    # not is_global covers loopback, private, link-local (cloud metadata 169.254.169.254), CGNAT,
    # unspecified (0.0.0.0), reserved and documentation ranges.
    return not ip.is_global or ip.is_multicast


async def resolve_public(host: str, port: int) -> str:
    """Resolve `host` and return one address to connect to; raise if any address is internal."""
    try:
        literal = ipaddress.ip_address(host.strip("[]"))
        infos = [(None, None, None, None, (str(literal), port))]
    except ValueError:
        try:
            infos = await asyncio.to_thread(socket.getaddrinfo, host, port, 0, socket.SOCK_STREAM)
        except socket.gaierror as exc:
            raise httpx.ConnectError(f"DNS resolution failed for {host}.") from exc
    addresses = []
    for info in infos:
        ip = ipaddress.ip_address(info[4][0].split("%")[0])
        if is_blocked_ip(ip):
            raise BlockedTargetError("Target host is not allowed.")
        addresses.append(str(ip))
    if not addresses:
        raise httpx.ConnectError(f"DNS resolution failed for {host}.")
    return addresses[0]


class SafeTransport(httpx.AsyncBaseTransport):
    def __init__(self, *, verify: bool = True, allow_private: bool = False, local=None):
        self._inner = httpx.AsyncHTTPTransport(verify=verify, retries=0)
        self._allow_private = allow_private
        # optional: answers some requests inside this server (our own mock servers) with no network at all
        self._local = local

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        if self._local is not None:
            answered = await self._local(request)
            if answered is not None:
                return answered
        if not self._allow_private:
            host = request.url.host
            port = request.url.port or (443 if request.url.scheme == "https" else 80)
            address = await resolve_public(host, port)
            if address != host:
                # Connect to the checked address; the Host header (already set) and SNI keep the real name.
                request.url = request.url.copy_with(host=address)
                request.extensions = {**request.extensions, "sni_hostname": host}
        return await self._inner.handle_async_request(request)

    async def aclose(self) -> None:
        await self._inner.aclose()
