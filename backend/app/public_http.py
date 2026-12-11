"""HTTP client for sources whose URLs are outside the application's trust boundary."""

import asyncio
import ipaddress
import logging
import socket
import ssl
from contextlib import asynccontextmanager, nullcontext
from pathlib import Path
from urllib.parse import urljoin, urlsplit

import aiohttp
import certifi
from aiohttp.abc import AbstractResolver

logger = logging.getLogger(__name__)
REDIRECTS = {301, 302, 303, 307, 308}
RUSSIAN_ROOT_CA = Path(__file__).resolve().parents[1] / "data" / "russian_trusted_root_ca.pem"
TLS = ssl.create_default_context(cafile=certifi.where())
if RUSSIAN_ROOT_CA.is_file():
    TLS.load_verify_locations(cafile=str(RUSSIAN_ROOT_CA))


class SourceUnavailable(Exception):
    def __init__(self, message, reason="network"):
        super().__init__(message)
        self.reason = reason


def _public_address(value, proxy_subnet=None):
    ip = ipaddress.ip_address(value)
    if ip.version == 6 and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    return (ip.is_global and not ip.is_multicast and not ip.is_reserved and not ip.is_link_local
            and not getattr(ip, "is_site_local", False)
            or proxy_subnet is not None and ip in proxy_subnet)


def source_host(url, *, https_only=False):
    try:
        # Keep URL parsing and connection targets consistent across libraries.
        if any(ord(char) <= 32 or ord(char) == 127 for char in url) or "\\" in url:
            return None
        parts = urlsplit(url)
        host = parts.hostname
        if not host or "%" in host or parts.username is not None or parts.password is not None:
            return None
        scheme = parts.scheme
        if scheme not in (("https",) if https_only else ("http", "https")):
            return None
        if parts.port not in (None, 443 if scheme == "https" else 80):
            return None
        try:
            ipaddress.ip_address(host)
        except ValueError:
            return host.rstrip(".").encode("idna").decode("ascii").lower()
        return host if _public_address(host) else None
    except (ValueError, UnicodeError):
        return None


class PublicResolver(AbstractResolver):
    def __init__(self, proxy_subnet=None):
        self.proxy_subnet = proxy_subnet

    async def resolve(self, host, port=0, family=socket.AF_UNSPEC):
        records = await asyncio.wait_for(asyncio.get_running_loop().getaddrinfo(
            host, port, family=family, type=socket.SOCK_STREAM,
        ), timeout=3)
        if not records or any(not _public_address(row[4][0], self.proxy_subnet) for row in records):
            logger.warning("Rejected source DNS for %s", host)
            raise OSError("Source DNS did not resolve exclusively to public addresses")
        return [{"hostname": host, "host": row[4][0], "port": port, "family": row[0],
                 "proto": row[2], "flags": socket.AI_NUMERICHOST} for row in records]

    async def close(self):
        pass


class PublicHTTP:
    def __init__(self, *, user_agent="T-Navigation/2.0", proxy_subnet=None, proxy=None, proxy_hosts=(), read_timeout=8):
        self.resolver = PublicResolver(proxy_subnet)
        self.user_agent = user_agent
        self.proxy = proxy
        self.proxy_hosts = proxy_hosts
        self.read_timeout = read_timeout

    async def __aenter__(self):
        connector = aiohttp.TCPConnector(resolver=self.resolver, use_dns_cache=False, force_close=True, ssl=TLS, limit=24)
        self.client = aiohttp.ClientSession(
            connector=connector, trust_env=False, cookie_jar=aiohttp.DummyCookieJar(),
            timeout=aiohttp.ClientTimeout(total=None, connect=8, sock_read=self.read_timeout),
            auto_decompress=False, max_line_size=8190, max_field_size=8190, max_headers=100,
            headers={"User-Agent": self.user_agent, "Accept-Encoding": "identity"},
        )
        return self

    async def __aexit__(self, *exc):
        await self.client.close()

    @staticmethod
    def allowed(url, domains, *, https_only=False, subdomains=True):
        host = source_host(url, https_only=https_only)
        return bool(host and (host in domains or subdomains and any(host.endswith("." + root) for root in domains)))

    @asynccontextmanager
    async def stream(self, url, domains, *, params=None, headers=None, https_only=False, subdomains=True, timeout=20, before_redirect=None, access=None):
        async with asyncio.timeout(timeout):
            for hop in range(5):
                if not self.allowed(url, domains, https_only=https_only, subdomains=subdomains):
                    logger.debug("Rejected source URL for host %s", source_host(url) or "(invalid)")
                    raise SourceUnavailable("Адрес вне сайта источника или недоступен", "address")
                if before_redirect and hop:
                    await before_redirect(url)
                host = source_host(url)
                proxy = self.proxy if host in self.proxy_hosts else None
                async with (
                    access(host) if access else nullcontext(),
                    self.client.get(
                        url, params=params, headers=headers, allow_redirects=False, proxy=proxy,
                    ) as response,
                ):
                    if sum(len(k) + len(v) + 4 for k, v in response.raw_headers) > 65_536:
                        raise SourceUnavailable("Слишком большие заголовки", "size")
                    if response.status in REDIRECTS and response.headers.get("Location"):
                        target = urljoin(str(response.url), response.headers["Location"])
                        https_only = https_only or response.url.scheme == "https"
                        url, params, headers = target, None, None
                        continue
                    if response.headers.get("Content-Encoding", "identity").lower() != "identity":
                        raise SourceUnavailable("Сжатый ответ источника недоступен", "format")
                    yield response
                    return
            raise SourceUnavailable("Слишком много перенаправлений")


async def bounded_body(response, max_bytes):
    if response.content_length and response.content_length > max_bytes:
        raise SourceUnavailable("Размер ответа превышает лимит", "size")
    body = bytearray()
    async for chunk in response.content.iter_chunked(65_536):
        if len(body) + len(chunk) > max_bytes:
            raise SourceUnavailable("Размер ответа превышает лимит", "size")
        body.extend(chunk)
    return bytes(body)
