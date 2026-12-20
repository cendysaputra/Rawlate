"""HTTP fetch of a chapter page and its images."""

from __future__ import annotations

import asyncio
import random
from urllib.parse import urljoin, urlsplit

import httpx

from app.config import Settings
from app.services.fetcher.guard import BlockedUrlError, GuardedTransport, check_url
from app.services.storage import AVIF

MAX_REDIRECTS = 5
MAX_IMAGE_MB = 25
IMAGE_RETRIES = 2
HOST_GAP_SECONDS = 0.15

IMAGE_MAGIC = (b"\xff\xd8\xff", b"\x89PNG", b"GIF8", b"BM")


class FetchError(RuntimeError):
    """Readable fetch failure."""


def blocked_message(status: int) -> str:
    return (
        f"Situs menolak server (HTTP {status}). Situs ini kemungkinan memblokir server datacenter atau butuh "
        "JavaScript; buka chapter lewat app atau ekstensi browser."
    )


def make_client(settings: Settings, transport: httpx.AsyncBaseTransport | None = None) -> httpx.AsyncClient:
    """One client per job: own cookie jar."""
    return httpx.AsyncClient(
        transport=transport or GuardedTransport(),
        timeout=httpx.Timeout(settings.fetch_timeout_seconds),
        follow_redirects=False,
        trust_env=False,
        headers={
            "User-Agent": settings.fetch_user_agent,
            "Accept-Language": "en-US,en;q=0.9,id;q=0.8,ja;q=0.7,ko;q=0.6,zh;q=0.5",
        },
    )


async def _get(
    client: httpx.AsyncClient, url: str, *, headers: dict[str, str], max_bytes: int
) -> tuple[httpx.Response, bytes, str]:
    """GET with checked redirects and a size cap."""
    current = url
    for _ in range(MAX_REDIRECTS + 1):
        check_url(current)
        async with client.stream("GET", current, headers=headers) as res:
            if res.is_redirect:
                location = res.headers.get("location")
                if not location:
                    raise FetchError(f"Redirect tanpa tujuan dari {current}")
                current = urljoin(current, location)
                continue
            declared = res.headers.get("content-length")
            if declared and declared.isdigit() and int(declared) > max_bytes:
                raise FetchError(f"Berkas terlalu besar: {current}")
            body = bytearray()
            async for chunk in res.aiter_bytes():
                body.extend(chunk)
                if len(body) > max_bytes:
                    raise FetchError(f"Berkas terlalu besar: {current}")
            return res, bytes(body), current
    raise FetchError("Terlalu banyak redirect")


async def fetch_html(client: httpx.AsyncClient, url: str, settings: Settings) -> tuple[str, str]:
    """Chapter HTML and final URL."""
    try:
        res, body, final = await _get(
            client,
            url,
            headers={"Accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8"},
            max_bytes=int(settings.fetch_max_html_mb * 1024 * 1024),
        )
    except BlockedUrlError as e:
        raise FetchError(str(e)) from e
    except httpx.TimeoutException as e:
        raise FetchError("Situs tidak menjawab (timeout)") from e
    except httpx.HTTPError as e:
        raise FetchError(f"Gagal membuka link: {type(e).__name__}") from e
    if res.status_code in (401, 403, 429, 503) or res.headers.get("cf-mitigated"):
        raise FetchError(blocked_message(res.status_code))
    if res.status_code >= 400:
        raise FetchError(f"Situs membalas HTTP {res.status_code}")
    kind = res.headers.get("content-type", "")
    if kind and "html" not in kind and "xml" not in kind and "text" not in kind:
        raise FetchError("Link ini bukan halaman web")
    html = body.decode(res.encoding or "utf-8", errors="replace")
    if "<title>Just a moment" in html or "challenge-platform" in html:
        raise FetchError(blocked_message(res.status_code))
    return html, final


def looks_like_image(data: bytes) -> bool:
    head = data[:16]
    if head.startswith(IMAGE_MAGIC):
        return True
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return True
    # Major or compatible brand
    return AVIF and head[4:8] == b"ftyp" and (b"avif" in data[8:40] or b"avis" in data[8:40])


async def download_images(
    client: httpx.AsyncClient,
    urls: list[str],
    *,
    referer: str,
    settings: Settings,
    max_total_bytes: int,
) -> tuple[list[tuple[str, bytes]], list[str]]:
    """Images in order; failures listed."""
    sem = asyncio.Semaphore(settings.fetch_concurrency)
    host_locks: dict[str, asyncio.Lock] = {}
    total = 0
    per_image = min(MAX_IMAGE_MB * 1024 * 1024, max_total_bytes)
    headers = {"Referer": referer, "Accept": "image/avif,image/webp,image/*,*/*;q=0.8"}

    async def one(k: int, url: str) -> tuple[str, bytes] | None:
        nonlocal total
        host = urlsplit(url).hostname or ""
        lock = host_locks.setdefault(host, asyncio.Lock())
        for attempt in range(IMAGE_RETRIES + 1):
            async with sem:
                async with lock:  # small gap per host
                    await asyncio.sleep(HOST_GAP_SECONDS)
                try:
                    res, data, _ = await _get(client, url, headers=headers, max_bytes=per_image)
                except (BlockedUrlError, FetchError, httpx.InvalidURL, ValueError):
                    return None  # blocked or malformed URL: skip this image, keep the rest
                except httpx.HTTPError:
                    res, data = None, b""
            if res is not None and res.status_code == 200 and looks_like_image(data):
                total += len(data)
                if total > max_total_bytes:
                    raise FetchError(f"Chapter melebihi {max_total_bytes // (1024 * 1024)} MB")
                name = f"{k + 1:04d}{_ext(data)}"
                return name, data
            retryable = res is None or res.status_code in (429, 500, 502, 503, 504)
            if not retryable or attempt == IMAGE_RETRIES:
                return None
            await asyncio.sleep(1.0 * 2**attempt + random.uniform(0, 0.3))
        return None

    # First error cancels the rest
    try:
        async with asyncio.TaskGroup() as group:
            tasks = [group.create_task(one(k, u)) for k, u in enumerate(urls)]
    except* FetchError as eg:
        raise eg.exceptions[0] from None
    results = [t.result() for t in tasks]
    files = [r for r in results if r is not None]
    failed = [u for u, r in zip(urls, results, strict=True) if r is None]
    return files, failed


def _ext(data: bytes) -> str:
    head = data[:16]
    if head.startswith(b"\x89PNG"):
        return ".png"
    if head.startswith(b"GIF8"):
        return ".gif"
    if head.startswith(b"BM"):
        return ".bmp"
    if head[:4] == b"RIFF":
        return ".webp"
    if head[4:8] == b"ftyp":
        return ".avif"
    return ".jpg"
