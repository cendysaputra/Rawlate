"""SSRF guard for server-side fetches."""

from __future__ import annotations

import asyncio
import ipaddress
import socket
import typing
from urllib.parse import urlsplit

import httpcore
import httpx

ALLOWED_PORTS = {None, 80, 443}
MAX_URL_LEN = 2000
BLOCKED_SUFFIXES = (".internal", ".local", ".localhost", ".localdomain", ".lan", ".home.arpa")
# NAT64 (RFC 6052): IPv4 address in the last 32 bits
NAT64_WELL_KNOWN = ipaddress.ip_network("64:ff9b::/96")
# Local-use NAT64 (RFC 8215): where the IPv4 address sits depends on the network
NAT64_LOCAL_USE = ipaddress.ip_network("64:ff9b:1::/48")


class BlockedUrlError(ValueError):
    """URL or address not allowed."""


def check_url(url: str) -> str:
    """Public http(s) URL only."""
    if len(url) > MAX_URL_LEN:
        raise BlockedUrlError("URL terlalu panjang")
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError as e:
        raise BlockedUrlError("URL tidak valid") from e
    if parts.scheme.lower() not in ("http", "https"):
        raise BlockedUrlError("Hanya link http:// atau https://")
    host = (parts.hostname or "").lower().rstrip(".")
    if not host:
        raise BlockedUrlError("URL tanpa host")
    if parts.username or parts.password:
        raise BlockedUrlError("URL dengan nama pengguna/sandi tidak diizinkan")
    if port not in ALLOWED_PORTS:
        raise BlockedUrlError("Hanya port 80/443")
    if host == "localhost" or host.endswith(BLOCKED_SUFFIXES) or "." not in host and not _is_ip(host):
        raise BlockedUrlError("Alamat internal tidak diizinkan")
    if _is_ip(host) and not is_public_ip(host):
        raise BlockedUrlError("Alamat internal tidak diizinkan")
    return url


def _is_ip(host: str) -> bool:
    try:
        ipaddress.ip_address(host.strip("[]"))
    except ValueError:
        return False
    return True


def is_public_ip(raw: str) -> bool:
    """Globally routable unicast."""
    ip = ipaddress.ip_address(raw.strip("[]").split("%", 1)[0])
    if isinstance(ip, ipaddress.IPv6Address):
        if ip in NAT64_LOCAL_USE:
            return False
        mapped = ip.ipv4_mapped or ip.sixtofour
        if ip in NAT64_WELL_KNOWN:
            mapped = ipaddress.IPv4Address(int(ip) & 0xFFFFFFFF)
        if mapped is not None:
            ip = mapped
        elif ip.teredo is not None:
            return False
    return ip.is_global and not (ip.is_multicast or ip.is_reserved or ip.is_loopback or ip.is_link_local)


async def resolve_public(host: str, port: int) -> str:
    """Resolve, require public IPs."""
    host = host.strip("[]")
    if _is_ip(host):
        if not is_public_ip(host):
            raise BlockedUrlError("Alamat internal tidak diizinkan")
        return host
    if host.lower().rstrip(".") == "localhost" or host.lower().rstrip(".").endswith(BLOCKED_SUFFIXES):
        raise BlockedUrlError("Alamat internal tidak diizinkan")
    loop = asyncio.get_running_loop()
    try:
        infos = await loop.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except (socket.gaierror, UnicodeError) as e:  # UnicodeError: host that is not valid IDNA ("a..b")
        raise BlockedUrlError(f"Host tidak ditemukan: {host}") from e
    addrs = [str(info[4][0]) for info in infos]
    if not addrs:
        raise BlockedUrlError(f"Host tidak ditemukan: {host}")
    # Any private answer: refuse
    if not all(is_public_ip(a) for a in addrs):
        raise BlockedUrlError("Host mengarah ke alamat internal")
    return addrs[0]


class GuardedBackend(httpcore.AsyncNetworkBackend):
    """Checks the IP at connect time (redirects, DNS rebinding)."""

    def __init__(self) -> None:
        self._inner = httpcore.AnyIOBackend()

    async def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options: typing.Iterable[typing.Any] | None = None,
    ) -> httpcore.AsyncNetworkStream:
        if port not in (80, 443):
            raise BlockedUrlError("Hanya port 80/443")
        ip = await resolve_public(host, port)
        return await self._inner.connect_tcp(
            ip, port, timeout=timeout, local_address=local_address, socket_options=socket_options
        )

    async def connect_unix_socket(
        self,
        path: str,
        timeout: float | None = None,
        socket_options: typing.Iterable[typing.Any] | None = None,
    ) -> httpcore.AsyncNetworkStream:
        raise BlockedUrlError("Unix socket tidak diizinkan")

    async def sleep(self, seconds: float) -> None:
        await self._inner.sleep(seconds)


class GuardedTransport(httpx.AsyncHTTPTransport):
    """httpx transport using GuardedBackend."""

    def __init__(self) -> None:
        super().__init__(trust_env=False, retries=0)
        old = self._pool
        self._pool = httpcore.AsyncConnectionPool(
            ssl_context=old._ssl_context,
            max_connections=16,
            max_keepalive_connections=8,
            keepalive_expiry=5.0,
            http1=True,
            http2=False,
            network_backend=GuardedBackend(),
        )
