from __future__ import annotations

import asyncio
import io
import json
import socket
import time
from collections.abc import Iterator
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.config import Settings
from app.db import get_engine
from app.main import create_app
from app.services.fetcher.extract import (
    best_from_srcset,
    extract_image_urls,
    is_junk_image,
    page_title,
    pick_static_images,
)
from app.services.fetcher.guard import (
    BlockedUrlError,
    GuardedBackend,
    check_url,
    is_public_ip,
)
from tests.test_api import KEY, FakeProcessor, drain
from tests.test_storage import png_bytes

FIXTURES = Path(__file__).resolve().parents[2] / "shared" / "fixtures" / "html"


# --- extraction: same fixtures as shared/scan.ts ---


@pytest.mark.parametrize("name", sorted(p.stem for p in FIXTURES.glob("*.html")))
def test_html_fixture_matches_ts(name: str) -> None:
    html = (FIXTURES / f"{name}.html").read_text(encoding="utf-8")
    spec = json.loads((FIXTURES / f"{name}.json").read_text(encoding="utf-8"))
    assert pick_static_images(extract_image_urls(html, spec["pageUrl"])) == spec["expect"]


def test_unclosed_scripts_stay_linear() -> None:
    # Was quadratic: 8000 unclosed tags took ~13 s
    html = "<script>var a=1;" * 8000 + '<script>x="https://c.test/p/01.jpg"</script>'
    start = time.perf_counter()
    assert extract_image_urls(html, "https://s.test/") == ["https://c.test/p/01.jpg"]
    assert time.perf_counter() - start < 1.0
    closed = '<SCRIPT>a="https:\\/\\/c.test\\/p\\/01.jpg"</script><script>b="https://c.test/p/02.png"</script>'
    assert extract_image_urls(closed, "https://s.test/") == ["https://c.test/p/01.jpg", "https://c.test/p/02.png"]


@pytest.mark.parametrize(
    "html",
    [
        "<img " * 40_000,  # unclosed img tags
        "<title" * 40_000,  # unclosed title tags
        "<title>x<" * 40_000,  # title never closed
        "<script " * 40_000,  # unclosed script tags
        "<img " + "a" * 200_000 + ">",  # one long attribute name
        "<script>" + "https://" * 40_000 + "</script>",  # URLs without an image extension
    ],
)
def test_hostile_html_stays_linear(html: str) -> None:
    # Each took minutes to hours with the old regexes
    start = time.perf_counter()
    extract_image_urls(html, "https://s.test/")
    page_title(html)
    assert time.perf_counter() - start < 1.0


def test_linear_extraction_keeps_results() -> None:
    html = (
        "<TITLE lang=en>Chapter &amp; 1</title><title>second</title>"
        "<img alt=x <img data-src='https://c.test/p/01.jpg' src=\"data:image/gif;base64,AA\">"
        '<IMG src="https://c.test/p/02.jpg"/><imgx src="https://c.test/p/03.jpg">'
        '<img broken"="1" a="2"b="https://c.test/p/04.jpg" src=https://c.test/p/05.jpg>'
        "<script type=x>u='https:\\/\\/c.test\\/p\\/06.jpeg?w=1'; v='https://c.test/a/b'; w='http://c.test/p/07.PNG'</script>"
    )
    assert page_title(html) == "Chapter & 1"
    assert page_title("<title>a<b></title><title>ok</title>") == "ok"
    assert page_title("<title") == ""
    assert extract_image_urls(html, "https://s.test/") == [
        "https://c.test/p/01.jpg",
        "https://c.test/p/02.jpg",
        "https://c.test/p/05.jpg",
        "https://c.test/p/06.jpeg?w=1",
        "http://c.test/p/07.PNG",
    ]


def test_static_extraction_edge_cases() -> None:
    assert best_from_srcset("a.jpg 400w,b.jpg 1200w") == "b.jpg"
    assert best_from_srcset("data:image/png;base64,AA== 1x, big.jpg 2x") == "big.jpg"
    html = (
        '<img data-lazy="true" src="https://c.test/s/01.jpg">'
        '<img data-url="https://s.test/ch/2" src="https://c.test/s/02.jpg">'
    )
    assert extract_image_urls(html, "https://s.test/") == ["https://c.test/s/01.jpg", "https://c.test/s/02.jpg"]
    assert not is_junk_image("https://s.test/manga/ad-astra/ch1/01.jpg")
    assert is_junk_image("https://s.test/ads/123.jpg")


def test_srcset_and_junk() -> None:
    assert best_from_srcset("a.jpg 480w, b.jpg 1080w, c.jpg 720w") == "b.jpg"
    assert best_from_srcset("a.jpg, b.jpg 2x") == "b.jpg"
    assert is_junk_image("https://s.test/img/logo.png")
    assert not is_junk_image("https://s.test/uploads/ch1/01.jpg")
    assert is_junk_image("https://pagead2.googlesyndication.com/x.jpg")
    # A file is junk by its last word, so a title that starts with one stays a page
    for page in ("ad-astra-001.jpg", "avatar-the-last-airbender_03.jpg", "icon-of-sin-12.webp"):
        assert not is_junk_image(f"https://s.test/uploads/{page}"), page
    for junk in ("site-logo.png", "banner-728x90.jpg", "logo-dark@2x.png", "ad_1.gif", "ko-fi.png", "top-banner-new.jpg"):
        assert is_junk_image(f"https://s.test/uploads/{junk}"), junk


# --- SSRF guard ---


@pytest.mark.parametrize(
    "url",
    [
        "file:///etc/passwd",
        "ftp://site.test/a",
        "http://localhost/x",
        "http://127.0.0.1/x",
        "http://[::1]/x",
        "http://10.0.0.5/x",
        "http://169.254.169.254/latest/meta-data/",
        "http://100.64.0.1/x",
        "http://[fd12::1]/x",
        "http://[::ffff:127.0.0.1]/x",
        "http://[64:ff9b::7f00:1]/x",  # NAT64 of 127.0.0.1
        "http://[64:ff9b::a9fe:a9fe]/x",  # NAT64 of 169.254.169.254
        "http://[64:ff9b:1::808:808]/x",  # local-use NAT64
        "http://metadata/x",
        "http://api.railway.internal/x",
        "http://site.test:8080/x",
        "http://user:pw@site.test/x",
    ],
)
def test_check_url_blocks(url: str) -> None:
    with pytest.raises(BlockedUrlError):
        check_url(url)


def test_check_url_allows_public() -> None:
    assert check_url("https://example.com/manga/1") == "https://example.com/manga/1"
    assert check_url("http://93.184.215.14/x")
    assert is_public_ip("8.8.8.8")
    assert not is_public_ip("192.168.1.1")
    # NAT64: the embedded IPv4 address decides
    assert is_public_ip("64:ff9b::808:808")
    assert not is_public_ip("64:ff9b::a00:1")
    assert not is_public_ip("64:ff9b::c0a8:101")
    assert not is_public_ip("64:ff9b:1::a00:1")


def test_backend_blocks_private_dns_answer(monkeypatch: pytest.MonkeyPatch) -> None:
    # Public-looking name that resolves inside (DNS rebinding)
    async def fake_getaddrinfo(host: str, port: int, **kw: object) -> list:
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", port))]

    async def go() -> None:
        loop = asyncio.get_running_loop()
        monkeypatch.setattr(loop, "getaddrinfo", fake_getaddrinfo)
        with pytest.raises(BlockedUrlError):
            await GuardedBackend().connect_tcp("evil.example.com", 443)
        with pytest.raises(BlockedUrlError):
            await GuardedBackend().connect_tcp("example.com", 22)

    asyncio.run(go())


def test_backend_blocks_nat64_dns_answer(monkeypatch: pytest.MonkeyPatch) -> None:
    # DNS64 answer that embeds an internal IPv4 address
    async def fake_getaddrinfo(host: str, port: int, **kw: object) -> list:
        return [(socket.AF_INET6, socket.SOCK_STREAM, 6, "", ("64:ff9b::a00:5", port, 0, 0))]

    async def go() -> None:
        loop = asyncio.get_running_loop()
        monkeypatch.setattr(loop, "getaddrinfo", fake_getaddrinfo)
        with pytest.raises(BlockedUrlError):
            await GuardedBackend().connect_tcp("evil.example.com", 443)

    asyncio.run(go())


# --- link jobs ---

PAGE = "https://reader.example.com/series/x/chapter-3/"
CDN = "https://cdn.example.net/x/3/"


def site(
    requests: list[httpx.Request], *, block: bool = False, missing: int | None = None, slow: float = 0.0
) -> httpx.MockTransport:
    images = "".join(f'<img data-src="{CDN}{i:02d}.png" src="/spacer.gif">' for i in range(1, 4))
    html = f"<html><head><title>Seri X Chapter 3</title></head><body><img src='/logo.png'>{images}</body></html>"

    async def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if slow:
            await asyncio.sleep(slow)
        url = str(request.url)
        if url.split("?")[0] == "https://reader.example.com/series/x/chapter-3":
            return httpx.Response(301, headers={"location": PAGE})
        if url.split("?")[0] == PAGE:
            if block:
                return httpx.Response(403, headers={"cf-mitigated": "challenge"}, text="<title>Just a moment</title>")
            return httpx.Response(200, headers={"content-type": "text/html; charset=utf-8"}, text=html)
        if url.startswith(CDN):
            n = int(url.rsplit("/", 1)[-1][:2])
            if request.headers.get("referer", "").split("?")[0] != PAGE or n == missing:
                return httpx.Response(403)
            return httpx.Response(200, headers={"content-type": "image/png"}, content=png_bytes())
        return httpx.Response(404)

    return httpx.MockTransport(handler)


@pytest.fixture
def link_env(tmp_path: Path) -> Iterator[tuple[TestClient, list[httpx.Request], dict]]:
    requests: list[httpx.Request] = []
    behaviour: dict = {"block": False, "missing": None, "slow": 0.0}
    settings = Settings(
        _env_file=None,
        api_key="rahasia",
        storage_dir=tmp_path,
        database_url=f"sqlite:///{tmp_path}/t.db",
        fetch_max_jobs_per_hour=3,
    )
    app = create_app(
        settings,
        processor=FakeProcessor(),
        db=get_engine(settings.database_url),
        start_worker=False,
        fetch_transport=lambda: site(requests, **behaviour),
    )
    with TestClient(app) as client:
        client.app_state = app.state  # type: ignore[attr-defined]
        yield client, requests, behaviour


def wait_fetch(client: TestClient) -> None:
    client.portal.call(client.app_state.fetcher.wait_idle)  # type: ignore[attr-defined]


def test_link_job_fetches_and_translates(link_env: tuple[TestClient, list[httpx.Request], dict]) -> None:
    client, requests, _ = link_env
    link = "https://reader.example.com/series/x/chapter-3?utm_source=a"
    r = client.post("/jobs/from-url", headers=KEY, json={"url": link})
    assert r.status_code == 202, r.text
    job = r.json()
    assert job["stage"] == "fetching" and job["source"] == "link"
    assert job["source_url"] == "https://reader.example.com/series/x/chapter-3"
    wait_fetch(client)
    job = client.get(f"/jobs/{job['id']}", headers=KEY).json()
    assert job["stage"] == "translating" and job["total_pages"] == 3
    assert job["name"] == "Seri X Chapter 3"
    drain(client)
    job = client.get(f"/jobs/{job['id']}", headers=KEY).json()
    assert job["status"] == "done" and job["stage"] == "done"
    image_requests = [q for q in requests if str(q.url).startswith(CDN)]
    assert len(image_requests) == 3
    assert all(q.headers["referer"] == PAGE for q in image_requests)
    assert all("Mozilla" in q.headers["user-agent"] for q in requests)
    # Same link again: reused
    again = client.post("/jobs/from-url", headers=KEY, json={"url": PAGE}).json()
    assert again["id"] == job["id"] and again["reused"] is True


def test_link_job_reports_blocked_site(link_env: tuple[TestClient, list[httpx.Request], dict]) -> None:
    client, _, behaviour = link_env
    behaviour["block"] = True
    job = client.post("/jobs/from-url", headers=KEY, json={"url": PAGE}).json()
    wait_fetch(client)
    job = client.get(f"/jobs/{job['id']}", headers=KEY).json()
    assert job["status"] == "failed" and job["stage"] == "failed"
    assert "HTTP 403" in job["fetch_error"] and "ekstensi" in job["fetch_error"]


def test_link_job_skips_missing_images(link_env: tuple[TestClient, list[httpx.Request], dict]) -> None:
    client, _, behaviour = link_env
    behaviour["missing"] = 2
    job = client.post("/jobs/from-url", headers=KEY, json={"url": PAGE, "name": "Ch 3"}).json()
    wait_fetch(client)
    job = client.get(f"/jobs/{job['id']}", headers=KEY).json()
    assert job["total_pages"] == 2 and job["name"] == "Ch 3"
    assert job["fetch_error"] == "1 gambar gagal diunduh dan dilewati"


def test_link_rejects_internal_and_limits_rate(link_env: tuple[TestClient, list[httpx.Request], dict]) -> None:
    client, requests, _ = link_env
    for bad in ("http://127.0.0.1/x", "http://169.254.169.254/", "file:///etc/passwd"):
        assert client.post("/jobs/from-url", headers=KEY, json={"url": bad}).status_code == 422
    assert requests == []
    assert client.post("/jobs/from-url", json={"url": PAGE}).status_code == 401
    for i in range(3):
        assert client.post("/jobs/from-url", headers=KEY, json={"url": f"https://a{i}.example.com/c"}).status_code == 202
    assert client.post("/jobs/from-url", headers=KEY, json={"url": "https://z.example.com/c"}).status_code == 429
    wait_fetch(client)


def test_interrupted_fetch_fails_on_restart(tmp_path: Path) -> None:
    settings = Settings(_env_file=None, api_key="rahasia", storage_dir=tmp_path, database_url=f"sqlite:///{tmp_path}/t.db")
    db = get_engine(settings.database_url)
    from sqlmodel import Session

    from app.services.jobs import JobOptions, create_job
    from app.services.storage import Storage

    with Session(db) as s:
        job = create_job(s, Storage(tmp_path), pages=[], options=JobOptions(), name="x", source="link", stage="fetching")
        job_id = job.id
    app = create_app(settings, processor=FakeProcessor(), db=db, start_worker=False)
    with TestClient(app) as client:
        job = client.get(f"/jobs/{job_id}", headers=KEY).json()
    assert job["status"] == "failed" and "dimulai ulang" in job["fetch_error"]


def test_link_job_total_deadline(link_env: tuple[TestClient, list[httpx.Request], dict]) -> None:
    client, _, behaviour = link_env
    behaviour["slow"] = 1.0
    client.app_state.fetcher.settings.fetch_total_seconds = 0.3  # type: ignore[attr-defined]
    job = client.post("/jobs/from-url", headers=KEY, json={"url": PAGE}).json()
    wait_fetch(client)
    job = client.get(f"/jobs/{job['id']}", headers=KEY).json()
    assert job["status"] == "failed" and "terlalu lambat" in job["fetch_error"]
    assert client.app_state.fetcher._domain_locks == {}  # type: ignore[attr-defined]


def test_link_job_over_size_limit_says_so(link_env: tuple[TestClient, list[httpx.Request], dict]) -> None:
    client, _, _ = link_env
    # Room for one image, not three
    limit = len(png_bytes()) * 1.5 / (1024 * 1024)
    client.app_state.fetcher.settings.max_upload_mb = limit  # type: ignore[attr-defined]
    job = client.post("/jobs/from-url", headers=KEY, json={"url": PAGE}).json()
    wait_fetch(client)
    job = client.get(f"/jobs/{job['id']}", headers=KEY).json()
    assert job["status"] == "failed" and "melebihi" in job["fetch_error"]


def test_link_job_made_ahead(link_env: tuple[TestClient, list[httpx.Request], dict]) -> None:
    client, _, _ = link_env
    job = client.post("/jobs/from-url", headers=KEY, json={"url": PAGE, "prefetch": True}).json()
    assert job["prefetch"] is True
    wait_fetch(client)
    # A second ahead request for the same link reuses it instead of counting against the limit
    client.app_state.settings.prefetch_max_queued = 1  # type: ignore[attr-defined]
    again = client.post("/jobs/from-url", headers=KEY, json={"url": PAGE, "prefetch": True}).json()
    assert again["id"] == job["id"] and again["reused"] is True
    other = client.post("/jobs/from-url", headers=KEY, json={"url": f"{PAGE}?n=2", "prefetch": True})
    assert other.status_code == 429


def test_reading_a_chapter_made_ahead_promotes_it(link_env: tuple[TestClient, list[httpx.Request], dict]) -> None:
    client, _, _ = link_env
    ahead = {"page_url": PAGE, "image_urls": [f"{CDN}01.png"], "prefetch": True}
    job = client.post("/jobs/from-images", headers=KEY, json=ahead).json()
    assert job["prefetch"] is True
    # The same images asked for reading (another link): same job, now being read
    read = client.post("/jobs/from-images", headers=KEY, json={**ahead, "page_url": f"{PAGE}?r=1", "prefetch": False})
    assert read.json()["id"] == job["id"] and read.json()["prefetch"] is False
    # By link too
    link = client.post("/jobs/from-url", headers=KEY, json={"url": f"{PAGE}?n=7", "prefetch": True}).json()
    wait_fetch(client)
    again = client.post("/jobs/from-url", headers=KEY, json={"url": f"{PAGE}?n=7"}).json()
    assert again["id"] == link["id"] and again["prefetch"] is False


def test_same_site_links_run_one_at_a_time(link_env: tuple[TestClient, list[httpx.Request], dict]) -> None:
    client, requests, behaviour = link_env
    behaviour["slow"] = 0.05
    fetcher = client.app_state.fetcher  # type: ignore[attr-defined]
    ids = [
        client.post("/jobs/from-url", headers=KEY, json={"url": f"{PAGE}?n={n}"}).json()["id"] for n in range(3)
    ]
    wait_fetch(client)
    assert fetcher._domain_locks == {} and fetcher._domain_users == {}
    # Page requests never overlap: each job's images come before the next page
    pages = [k for k, q in enumerate(requests) if str(q.url).startswith(PAGE)]
    images = [k for k, q in enumerate(requests) if str(q.url).startswith(CDN)]
    assert len(pages) == 3 and all(sum(1 for i in images if i < p) % 3 == 0 for p in pages)
    got = [client.get(f"/jobs/{i}", headers=KEY).json() for i in ids]
    assert [j["total_pages"] for j in got] == [3, 3, 3], [(j["status"], j["fetch_error"]) for j in got]


# --- listed images (app already found them) ---


def test_from_images_downloads_on_server(link_env: tuple[TestClient, list[httpx.Request], dict]) -> None:
    client, requests, _ = link_env
    body = {"page_url": PAGE, "image_urls": [f"{CDN}{i:02d}.png" for i in range(1, 4)], "name": "Ch 3"}
    r = client.post("/jobs/from-images", headers=KEY, json=body)
    assert r.status_code == 201, r.text
    job = r.json()
    assert job["total_pages"] == 3 and job["source"] == "browser" and job["name"] == "Ch 3"
    assert job["source_url"] == "https://reader.example.com/series/x/chapter-3"
    assert all(q.headers["referer"] == PAGE for q in requests)
    drain(client)
    assert client.get(f"/jobs/{job['id']}", headers=KEY).json()["status"] == "done"


def test_from_images_reuses_a_chapter_with_the_same_images(link_env: tuple[TestClient, list[httpx.Request], dict]) -> None:
    client, _, _ = link_env
    body = {"page_url": PAGE, "image_urls": [f"{CDN}01.png", f"{CDN}02.png"]}
    first = client.post("/jobs/from-images", headers=KEY, json=body).json()
    drain(client)
    # Another link for the same chapter (the test site checks the Referer, so only the query differs)
    mirror = {"page_url": f"{PAGE}?mirror=1", "image_urls": body["image_urls"]}
    r = client.post("/jobs/from-images", headers=KEY, json=mirror)
    assert r.status_code == 201, r.text
    again = r.json()
    assert again["id"] == first["id"] and again["reused"] is True
    assert len(client.get("/library", headers=KEY).json()["items"]) == 1
    # A different number of pages is another chapter
    other = client.post("/jobs/from-images", headers=KEY, json={**mirror, "image_urls": [f"{CDN}01.png"]}).json()
    assert other["id"] != first["id"] and "reused" not in other


def test_from_images_ahead_and_next_link(link_env: tuple[TestClient, list[httpx.Request], dict]) -> None:
    client, _, _ = link_env
    body = {
        "page_url": PAGE,
        "image_urls": [f"{CDN}01.png"],
        "prefetch": True,
        "next_url": "https://Reader.example.com/series/x/chapter-4/#top",
    }
    job = client.post("/jobs/from-images", headers=KEY, json=body).json()
    assert job["prefetch"] is True and job["next_url"] == "https://reader.example.com/series/x/chapter-4"
    bad = {**body, "page_url": f"{PAGE}?b=1", "next_url": "javascript:alert(1)"}
    assert client.post("/jobs/from-images", headers=KEY, json=bad).status_code == 422


def test_from_images_ahead_is_limited(link_env: tuple[TestClient, list[httpx.Request], dict]) -> None:
    client, _, _ = link_env
    settings = client.app_state.settings  # type: ignore[attr-defined]
    settings.prefetch_max_queued = 1
    ahead = {"page_url": PAGE, "image_urls": [f"{CDN}01.png"], "prefetch": True}
    assert client.post("/jobs/from-images", headers=KEY, json=ahead).status_code == 201
    # One unfinished chapter made ahead is enough
    r = client.post("/jobs/from-images", headers=KEY, json={**ahead, "image_urls": [f"{CDN}01.png", f"{CDN}02.png"]})
    assert r.status_code == 429
    settings.prefetch_enabled = False
    assert client.post("/jobs/from-images", headers=KEY, json=ahead).status_code == 403


def test_from_images_rejects_partial_and_internal(link_env: tuple[TestClient, list[httpx.Request], dict]) -> None:
    client, _, behaviour = link_env
    behaviour["missing"] = 2
    body = {"page_url": PAGE, "image_urls": [f"{CDN}{i:02d}.png" for i in range(1, 4)]}
    r = client.post("/jobs/from-images", headers=KEY, json=body)
    assert r.status_code == 422 and "1 of 3" in r.json()["detail"]
    r = client.post("/jobs/from-images", headers=KEY, json={"page_url": PAGE, "image_urls": ["http://127.0.0.1/a.png"]})
    assert r.status_code == 422
    assert client.get("/library", headers=KEY).json()["items"] == []


def test_more_images_join_the_same_job(link_env: tuple[TestClient, list[httpx.Request], dict]) -> None:
    client, requests, _ = link_env
    shot = io.BytesIO()
    Image.new("RGB", (40, 60), "navy").save(shot, "PNG")
    r = client.post("/jobs", headers=KEY, files=[("files", ("0001.png", shot.getvalue()))])
    job = r.json()
    # The test CDN serves one picture for every URL: both land on the same new page
    more = {"page_url": PAGE, "image_urls": [f"{CDN}01.png", f"{CDN}02.png"]}
    r = client.post(f"/jobs/{job['id']}/pages/from-images", headers=KEY, json=more)
    assert r.status_code == 201, r.text
    assert r.json()["added"] == [2, 2] and r.json()["total_pages"] == 2
    assert all(q.headers["referer"] == PAGE for q in requests)
    drain(client)
    assert client.get(f"/jobs/{job['id']}", headers=KEY).json()["done_pages"] == 2
    blocked = {"page_url": PAGE, "image_urls": ["http://127.0.0.1/a.png"]}
    assert client.post(f"/jobs/{job['id']}/pages/from-images", headers=KEY, json=blocked).status_code == 422


def test_from_images_share_the_hourly_budget(link_env: tuple[TestClient, list[httpx.Request], dict]) -> None:
    client, requests, behaviour = link_env  # FETCH_MAX_JOBS_PER_HOUR=3
    body = {"page_url": PAGE, "image_urls": [f"{CDN}01.png"]}
    first = client.post("/jobs/from-images", headers=KEY, json=body).json()
    # More pages for a job the server already downloaded for are free
    more = {"page_url": PAGE, "image_urls": [f"{CDN}02.png"]}
    for _ in range(3):
        assert client.post(f"/jobs/{first['id']}/pages/from-images", headers=KEY, json=more).status_code == 201
    # A job made by upload uses one unit the first time only
    shot = io.BytesIO()
    Image.new("RGB", (40, 60), "navy").save(shot, "PNG")
    uploaded = client.post("/jobs", headers=KEY, files=[("files", ("0001.png", shot.getvalue()))]).json()
    for _ in range(2):
        assert client.post(f"/jobs/{uploaded['id']}/pages/from-images", headers=KEY, json=more).status_code == 201
    behaviour["missing"] = 1  # failed downloads still count
    assert client.post("/jobs/from-images", headers=KEY, json=body).status_code == 422
    sent = len(requests)
    r = client.post("/jobs/from-images", headers=KEY, json=body)
    assert r.status_code == 429 and r.headers["retry-after"] == "600"
    other = client.post("/jobs", headers=KEY, files=[("files", ("0001.png", shot.getvalue()))]).json()
    assert client.post(f"/jobs/{other['id']}/pages/from-images", headers=KEY, json=more).status_code == 429
    assert len(requests) == sent  # nothing downloaded
    assert client.post(f"/jobs/{first['id']}/pages/from-images", headers=KEY, json=more).status_code == 201
    too_many = {"page_url": PAGE, "image_urls": [f"{CDN}01.png"] * 501}
    assert client.post(f"/jobs/{first['id']}/pages/from-images", headers=KEY, json=too_many).status_code == 422


def test_hourly_budget_expires(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.services.fetcher import runner

    now = [100.0]
    monkeypatch.setattr(runner.time, "monotonic", lambda: now[0])
    budget = runner.HourlyBudget(window=60)
    assert budget.take(2) and budget.take(2, "job") and not budget.take(2)
    assert budget.take(2, "job")  # covered
    now[0] += 60
    assert budget.take(2) and budget.take(2) and not budget.take(2, "job")


def test_from_images_malformed_url_is_not_a_server_error(link_env: tuple[TestClient, list[httpx.Request], dict]) -> None:
    client, _, _ = link_env
    for bad in (f"{CDN}a\x01.png", "https://a..b.example.com/1.png"):
        body = {"page_url": PAGE, "image_urls": [f"{CDN}01.png", bad]}
        r = client.post("/jobs/from-images", headers=KEY, json=body)
        assert r.status_code == 422, (bad, r.status_code, r.text)
