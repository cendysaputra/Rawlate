from __future__ import annotations

import asyncio
import io
import os
import zipfile
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image, ImageOps

from app.config import Settings
from app.db import get_engine
from app.main import create_app
from app.pipeline.processor import OverlayPage, ProcessedPage, Region
from app.pipeline.schemas import GlossaryTerm, TranslationOptions
from app.services.storage import AVIF
from tests.test_storage import make_zip, png_bytes

KEY = {"X-API-Key": "rahasia"}


class FakeProcessor:
    """Fake processor."""

    def __init__(self) -> None:
        self.calls: list[dict] = []
        self.fail_next = False

    async def process(
        self,
        image: Image.Image,
        options: TranslationOptions,
        *,
        font: str | None = None,
        model: str | None = None,
        fixed_translations: list[Region] | None = None,
    ) -> ProcessedPage:
        self.calls.append({"options": options, "font": font, "model": model, "fixed": fixed_translations})
        if self.fail_next:
            self.fail_next = False
            raise RuntimeError("model refused")
        buf = io.BytesIO()
        ImageOps.invert(image.convert("RGB")).save(buf, format="PNG")
        regions = fixed_translations or [Region("おはよう", "Selamat pagi"), Region("ドン", "")]
        return ProcessedPage(png=buf.getvalue(), regions=list(regions))


@pytest.fixture
def env(tmp_path: Path) -> Iterator[tuple[TestClient, FakeProcessor]]:
    settings = Settings(_env_file=None, api_key="rahasia", storage_dir=tmp_path, database_url=f"sqlite:///{tmp_path}/t.db")
    proc = FakeProcessor()
    app = create_app(settings, processor=proc, db=get_engine(settings.database_url), start_worker=False)
    with TestClient(app) as client:
        client.app_state = app.state  # type: ignore[attr-defined]
        yield client, proc


def drain(client: TestClient) -> None:
    worker = client.app_state.worker  # type: ignore[attr-defined]
    while asyncio.run(worker.run_once()):
        pass


def upload(client: TestClient, files: list[tuple[str, bytes]], **form: str) -> dict:
    r = client.post("/jobs", headers=KEY, files=[("files", f) for f in files], data=form)
    assert r.status_code == 201, r.text
    return r.json()


def test_auth(env: tuple[TestClient, FakeProcessor]) -> None:
    client, _ = env
    assert client.get("/health").status_code == 200
    assert client.get("/library").status_code == 401
    assert client.get("/library", headers={"X-API-Key": "salah"}).status_code == 401
    assert client.get("/library", headers=KEY).status_code == 200


def test_auth_unset_rejects(tmp_path: Path) -> None:
    settings = Settings(_env_file=None, api_key="", storage_dir=tmp_path, database_url=f"sqlite:///{tmp_path}/t.db")
    app = create_app(settings, processor=FakeProcessor(), db=get_engine(settings.database_url), start_worker=False)
    with TestClient(app) as client:
        assert client.get("/library", headers={"X-API-Key": ""}).status_code == 503


def test_full_flow(env: tuple[TestClient, FakeProcessor]) -> None:
    client, proc = env
    cbz = make_zip({"10.png": png_bytes("white"), "2.png": png_bytes("black")})
    job = upload(client, [("Bab 5.cbz", cbz)], source_lang="ja", title="Judul A", honorifics="adapt")
    assert job["name"] == "Bab 5" and job["status"] == "queued" and job["total_pages"] == 2
    assert [p["name"] for p in job["pages"]] == ["2.png", "10.png"]
    jid = job["id"]

    assert client.get(f"/jobs/{jid}/pages/1", headers=KEY).status_code == 409
    drain(client)

    job = client.get(f"/jobs/{jid}", headers=KEY).json()
    assert job["status"] == "done" and job["done_pages"] == 2 and job["progress"] == 1
    assert proc.calls[0]["options"].source_lang == "ja" and proc.calls[0]["options"].title == "Judul A"
    assert proc.calls[0]["options"].honorifics == "adapt"

    result = Image.open(io.BytesIO(client.get(f"/jobs/{jid}/pages/1", headers=KEY).content))
    assert result.getpixel((0, 0)) == (255, 255, 255)  # page 1 inverted
    original = client.get(f"/jobs/{jid}/pages/1/original", headers=KEY)
    assert original.status_code == 200 and Image.open(io.BytesIO(original.content)).getpixel((0, 0)) == (0, 0, 0)

    text = client.get(f"/jobs/{jid}/pages/1/text", headers=KEY).json()
    assert text["regions"] == [
        {"id": 0, "text": "おはよう", "translation": "Selamat pagi"},
        {"id": 1, "text": "ドン", "translation": ""},
    ]

    lib = client.get("/library", headers=KEY).json()
    assert lib["count"] == 1 and lib["items"][0]["title"] == "Judul A" and lib["items"][0]["cover"].endswith("/pages/1/original")
    assert client.get("/library?status=failed", headers=KEY).json()["count"] == 0
    assert client.get("/library?title=Judul A", headers=KEY).json()["count"] == 1

    cbz_out = client.get(f"/jobs/{jid}/download", headers=KEY)
    assert cbz_out.status_code == 200 and "Bab_5.cbz" in cbz_out.headers["content-disposition"]
    names = zipfile.ZipFile(io.BytesIO(cbz_out.content)).namelist()
    assert [n.split(".")[0] for n in names] == ["0001", "0002"]

    assert client.delete(f"/jobs/{jid}", headers=KEY).status_code == 204
    assert client.get(f"/jobs/{jid}", headers=KEY).status_code == 404


def test_cache_reuses_result(env: tuple[TestClient, FakeProcessor]) -> None:
    client, proc = env
    img = png_bytes("gray")
    a = upload(client, [("1.png", img)], source_lang="ko")
    drain(client)
    b = upload(client, [("lain.png", img)], source_lang="ko")
    c = upload(client, [("1.png", img)], source_lang="ja")  # new options, no cache
    drain(client)
    assert len(proc.calls) == 2
    pages_b = client.get(f"/jobs/{b['id']}", headers=KEY).json()["pages"]
    assert pages_b[0]["from_cache"] is True
    assert client.get(f"/jobs/{c['id']}", headers=KEY).json()["pages"][0]["from_cache"] is False
    cache = client.get("/health", headers=KEY).json()["cache"]
    assert cache["pages"] == 2 and cache["reused"] == 1 and cache["size_mb"] >= 0
    assert "cache" not in client.get("/health").json()  # details need the key
    # Shared cache survives
    client.delete(f"/jobs/{a['id']}", headers=KEY)
    assert client.get(f"/jobs/{b['id']}/pages/1", headers=KEY).status_code == 200


def test_glossary_change_invalidates_cache(env: tuple[TestClient, FakeProcessor]) -> None:
    client, proc = env
    img = png_bytes("gray")
    upload(client, [("1.png", img)], title="T")
    drain(client)
    tid = client.get("/titles", headers=KEY).json()["items"][0]["id"]
    # A term that is not on the page keeps the cached result
    assert client.put(f"/titles/{tid}/glossary", headers=KEY, json={"source": "先輩", "target": "Senpai"}).status_code == 200
    again = upload(client, [("1.png", img)], title="T")
    drain(client)
    assert len(proc.calls) == 1
    assert client.get(f"/jobs/{again['id']}", headers=KEY).json()["pages"][0]["from_cache"] is True
    # A term on the page translates it again
    assert client.put(f"/titles/{tid}/glossary", headers=KEY, json={"source": "おはよう", "target": "Pagi"}).status_code == 200
    upload(client, [("1.png", img)], title="T")
    drain(client)
    assert len(proc.calls) == 2
    assert {t.target for t in proc.calls[1]["options"].glossary} == {"Senpai", "Pagi"}


def test_edit_and_rerender(env: tuple[TestClient, FakeProcessor]) -> None:
    client, proc = env
    jid = upload(client, [("1.png", png_bytes())])["id"]
    drain(client)
    before = client.get(f"/jobs/{jid}", headers=KEY).json()["pages"][0]["version"]

    r = client.put(f"/jobs/{jid}/pages/1/text", headers=KEY, json={"regions": [{"id": 0, "translation": " Pagi! "}]})
    assert r.status_code == 202 and r.json()["rerender_pending"] is True
    assert client.get(f"/jobs/{jid}/download", headers=KEY).status_code == 409
    # Old result served
    assert client.get(f"/jobs/{jid}/pages/1", headers=KEY).status_code == 200
    drain(client)

    assert proc.calls[-1]["fixed"] == [Region("おはよう", "Pagi!"), Region("ドン", "")]
    page = client.get(f"/jobs/{jid}", headers=KEY).json()["pages"][0]
    assert page["edited"] is True and page["version"] != before and page["rerender_pending"] is False
    regions = client.get(f"/jobs/{jid}/pages/1/text", headers=KEY).json()["regions"]
    assert regions[0]["translation"] == "Pagi!"

    bad = client.put(f"/jobs/{jid}/pages/1/text", headers=KEY, json={"regions": [{"id": 9, "translation": "x"}]})
    assert bad.status_code == 422


def test_change_font_rerenders_chapter(env: tuple[TestClient, FakeProcessor]) -> None:
    client, proc = env
    font = client.get("/fonts", headers=KEY).json()["fonts"][0]
    jid = upload(client, [("1.png", png_bytes()), ("2.png", png_bytes("red"))])["id"]
    drain(client)
    assert client.post(f"/jobs/{jid}/font", headers=KEY, json={"font": "missing.ttf"}).status_code == 422

    r = client.post(f"/jobs/{jid}/font", headers=KEY, json={"font": font})
    assert r.status_code == 202 and r.json()["rerender_pages"] == 2
    drain(client)
    assert [c["font"] for c in proc.calls[-2:]] == [font, font]
    assert all(c["fixed"] is not None for c in proc.calls[-2:])
    job = client.get(f"/jobs/{jid}", headers=KEY).json()
    assert job["options"]["font"] == font
    assert all(p["edited"] for p in job["pages"])


def test_font_change_during_render_renders_the_page_again(env: tuple[TestClient, FakeProcessor]) -> None:
    client, proc = env
    font = client.get("/fonts", headers=KEY).json()["fonts"][0]
    jid = upload(client, [("1.png", png_bytes())])["id"]
    real = proc.process
    changed: list[int] = []

    async def process(*args: object, **kwargs: object) -> object:
        if not changed:
            # The font changes while page 1 is being rendered with the old one
            r = client.post(f"/jobs/{jid}/font", headers=KEY, json={"font": font})
            changed.append(r.json()["rerender_pages"])
        return await real(*args, **kwargs)  # type: ignore[arg-type]

    proc.process = process  # type: ignore[method-assign]
    drain(client)
    assert changed == [1]
    assert [c["font"] for c in proc.calls] == [None, font]
    page = client.get(f"/jobs/{jid}", headers=KEY).json()["pages"][0]
    assert page["status"] == "done" and not page["rerender_pending"]


def test_page_is_not_stuck_when_it_cannot_be_released(env: tuple[TestClient, FakeProcessor]) -> None:
    client, _ = env
    jid = upload(client, [("1.png", png_bytes())])["id"]
    worker = client.app_state.worker  # type: ignore[attr-defined]
    real_process, real_mark = worker._process, worker._mark_failed

    async def broken_process(job_id: str, index: int) -> None:
        raise RuntimeError("database is locked")

    def broken_mark(job_id: str, index: int, error: str) -> None:
        raise RuntimeError("database is locked")

    worker._process, worker._mark_failed = broken_process, broken_mark
    assert asyncio.run(worker.run_once())
    assert client.get(f"/jobs/{jid}", headers=KEY).json()["pages"][0]["status"] == "processing"
    worker._process, worker._mark_failed = real_process, real_mark
    drain(client)
    assert client.get(f"/jobs/{jid}", headers=KEY).json()["pages"][0]["status"] == "done"


def test_failed_page_and_retry(env: tuple[TestClient, FakeProcessor]) -> None:
    client, proc = env
    proc.fail_next = True
    jid = upload(client, [("1.png", png_bytes()), ("2.png", png_bytes("red"))])["id"]
    drain(client)
    job = client.get(f"/jobs/{jid}", headers=KEY).json()
    assert job["status"] == "done" and job["failed_pages"] == 1
    assert "model refused" in job["pages"][0]["error"]
    # Failed page fallback
    assert len(zipfile.ZipFile(io.BytesIO(client.get(f"/jobs/{jid}/download", headers=KEY).content)).namelist()) == 2

    assert client.post(f"/jobs/{jid}/pages/2/retry", headers=KEY).status_code == 409
    assert client.post(f"/jobs/{jid}/pages/1/retry", headers=KEY).status_code == 202
    drain(client)
    assert client.get(f"/jobs/{jid}", headers=KEY).json()["failed_pages"] == 0


def test_all_failed_marks_job_failed(env: tuple[TestClient, FakeProcessor]) -> None:
    client, proc = env
    proc.fail_next = True
    jid = upload(client, [("1.png", png_bytes())])["id"]
    drain(client)
    job = client.get(f"/jobs/{jid}", headers=KEY).json()
    assert job["status"] == "failed" and "model refused" in job["error"]
    # A retry that works leaves no old error behind
    assert client.post(f"/jobs/{jid}/pages/1/retry", headers=KEY).status_code == 202
    drain(client)
    job = client.get(f"/jobs/{jid}", headers=KEY).json()
    assert job["status"] == "done" and job["error"] is None


def test_upload_validation(env: tuple[TestClient, FakeProcessor]) -> None:
    client, _ = env
    r = client.post("/jobs", headers=KEY, files=[("files", ("a.pdf", b"%PDF"))])
    assert r.status_code == 422 and "Unsupported" in r.json()["detail"]
    r = client.post("/jobs", headers=KEY, files=[("files", ("a.png", png_bytes()))], data={"source_lang": "fr"})
    assert r.status_code == 422
    r = client.post("/jobs", headers=KEY, files=[("files", ("a.png", png_bytes()))], data={"font": "missing"})
    assert r.status_code == 422


def test_fonts_and_model_option(env: tuple[TestClient, FakeProcessor]) -> None:
    client, proc = env
    fonts = client.get("/fonts", headers=KEY).json()["fonts"]
    assert "anime_ace" in fonts
    upload(client, [("1.png", png_bytes())], font="anime_ace", model="claude-sonnet-5-5")
    drain(client)
    assert proc.calls[0]["font"] == "anime_ace" and proc.calls[0]["model"] == "claude-sonnet-5-5"


def test_recover_requeues_processing(env: tuple[TestClient, FakeProcessor]) -> None:
    client, _ = env
    jid = upload(client, [("1.png", png_bytes())])["id"]
    worker = client.app_state.worker  # type: ignore[attr-defined]
    assert worker._claim_next() == (jid, 1)  # simulate crash
    assert client.get(f"/jobs/{jid}", headers=KEY).json()["pages"][0]["status"] == "processing"
    worker.recover()
    assert client.get(f"/jobs/{jid}", headers=KEY).json()["pages"][0]["status"] == "queued"
    drain(client)
    assert client.get(f"/jobs/{jid}", headers=KEY).json()["status"] == "done"


def test_glossary_endpoints(env: tuple[TestClient, FakeProcessor]) -> None:
    client, _ = env
    tid = client.post("/titles", headers=KEY, json={"name": "Solo"}).json()["id"]
    client.put(f"/titles/{tid}/glossary", headers=KEY, json={"source": "성진우", "target": "Sung Jin-woo", "note": "MC"})
    g = client.get(f"/titles/{tid}/glossary", headers=KEY).json()
    assert g["items"][0]["target"] == "Sung Jin-woo"
    assert client.delete(f"/titles/{tid}/glossary/성진우", headers=KEY).status_code == 204
    assert client.delete(f"/titles/{tid}/glossary/성진우", headers=KEY).status_code == 404
    assert client.get("/titles/999/glossary", headers=KEY).status_code == 404


def test_chapter_name_picks_the_series(env: tuple[TestClient, FakeProcessor]) -> None:
    client, proc = env
    img = png_bytes("white")
    first = upload(client, [("1.png", img)], name="Read Solo Leveling Chapter 12 | Site", source="browser")
    second = upload(client, [("2.png", png_bytes("black"))], name="solo leveling ch. 13")
    named = upload(client, [("3.png", png_bytes("red"))], name="Solo Leveling Chapter 14", title="Ore dake")
    plain = upload(client, [("4.png", png_bytes("blue"))], name="Bab 5")
    assert first["title"] == "Solo Leveling" and second["title"] == "Solo Leveling"
    assert named["title"] == "Ore dake" and plain["title"] is None
    titles = {t["name"]: t["chapters"] for t in client.get("/titles", headers=KEY).json()["items"]}
    assert titles == {"Solo Leveling": 2, "Ore dake": 1}
    drain(client)
    assert proc.calls[0]["options"].title == "Solo Leveling"


class NamingProcessor(FakeProcessor):
    """Reports a name on every page, like the LLM does for a series."""

    name = "성진우"

    async def process(self, image: Image.Image, options: TranslationOptions, **kwargs: object) -> ProcessedPage:
        out = await super().process(image, options, **kwargs)  # type: ignore[arg-type]
        if kwargs.get("fixed_translations") is None:
            out.terms = [GlossaryTerm(source=self.name, target="Sung Jin-woo")]
        return out


def test_worker_learns_names_for_the_series(tmp_path: Path) -> None:
    settings = Settings(_env_file=None, api_key="rahasia", storage_dir=tmp_path, database_url=f"sqlite:///{tmp_path}/t.db")
    proc = NamingProcessor()
    app = create_app(settings, processor=proc, db=get_engine(settings.database_url), start_worker=False)
    with TestClient(app) as client:
        client.app_state = app.state  # type: ignore[attr-defined]
        upload(client, [("1.png", png_bytes("white"))], name="Solo Leveling Chapter 1")
        upload(client, [("1.png", png_bytes("black"))], name="Bab 5")  # no series: nothing to keep
        drain(client)
        titles = client.get("/titles", headers=KEY).json()["items"]
        assert [(t["name"], t["terms"]) for t in titles] == [("Solo Leveling", 1)]
        assert titles[0]["learned"] == 1
        # Forgetting learned terms, then learning again
        assert client.delete(f"/titles/{titles[0]['id']}/glossary", headers=KEY).json() == {"deleted": 1}
        upload(client, [("9.png", png_bytes("green"))], name="Solo Leveling Chapter 9")
        drain(client)
        items = client.get(f"/titles/{titles[0]['id']}/glossary", headers=KEY).json()["items"]
        assert items[0]["source"] == "성진우" and items[0]["target"] == "Sung Jin-woo"
        assert items[0]["auto"] is True and items[0]["hits"] == 1
        # Saving it makes it the user's
        client.put(f"/titles/{titles[0]['id']}/glossary", headers=KEY, json={"source": "성진우", "target": "Jin-woo"})
        assert client.get(f"/titles/{titles[0]['id']}/glossary", headers=KEY).json()["items"][0]["auto"] is False
        # The next chapter sends it to the LLM
        upload(client, [("2.png", png_bytes("red"))], name="Solo Leveling Chapter 2")
        drain(client)
        assert proc.calls[-1]["options"].glossary[0].target == "Jin-woo"


def test_move_chapter_to_another_series(env: tuple[TestClient, FakeProcessor]) -> None:
    client, _ = env
    job = upload(client, [("1.png", png_bytes("white"))], name="Ore dake Level Up Chapter 3")
    assert job["title"] == "Ore dake Level Up"
    moved = client.put(f"/jobs/{job['id']}/title", headers=KEY, json={"title": " Solo Leveling "})
    assert moved.status_code == 200 and moved.json()["title"] == "Solo Leveling"
    assert client.get("/library?title=Solo Leveling", headers=KEY).json()["count"] == 1
    cleared = client.put(f"/jobs/{job['id']}/title", headers=KEY, json={"title": None}).json()
    assert cleared["title"] is None
    assert client.put("/jobs/nope/title", headers=KEY, json={"title": "X"}).status_code == 404
    assert client.put(f"/jobs/{job['id']}/title", headers=KEY, json={"title": "x" * 201}).status_code == 422


def test_merge_series_moves_chapters_and_terms(env: tuple[TestClient, FakeProcessor]) -> None:
    client, _ = env
    upload(client, [("1.png", png_bytes("white"))], name="Ore dake Level Up Chapter 1")
    upload(client, [("2.png", png_bytes("black"))], name="Solo Leveling Chapter 2")
    ids = {t["name"]: t["id"] for t in client.get("/titles", headers=KEY).json()["items"]}
    client.put(f"/titles/{ids['Ore dake Level Up']}/glossary", headers=KEY, json={"source": "성진우", "target": "Jinwoo"})
    client.put(f"/titles/{ids['Ore dake Level Up']}/glossary", headers=KEY, json={"source": "유진호", "target": "Jinho"})
    client.put(f"/titles/{ids['Solo Leveling']}/glossary", headers=KEY, json={"source": "성진우", "target": "Sung Jin-woo"})
    r = client.post(f"/titles/{ids['Ore dake Level Up']}/merge", headers=KEY, json={"into": "Solo Leveling"})
    assert r.status_code == 200 and r.json() == {"id": ids["Solo Leveling"], "name": "Solo Leveling", "moved_chapters": 1}
    titles = client.get("/titles", headers=KEY).json()["items"]
    assert [(t["name"], t["chapters"], t["terms"]) for t in titles] == [("Solo Leveling", 2, 2)]
    terms = {e["source"]: e["target"] for e in client.get(f"/titles/{ids['Solo Leveling']}/glossary", headers=KEY).json()["items"]}
    assert terms == {"성진우": "Sung Jin-woo", "유진호": "Jinho"}
    assert client.post("/titles/999/merge", headers=KEY, json={"into": "X"}).status_code == 404
    assert client.post(f"/titles/{ids['Solo Leveling']}/merge", headers=KEY, json={"into": " "}).status_code == 422


def test_pages_that_taught_names_stay_cached(tmp_path: Path) -> None:
    settings = Settings(_env_file=None, api_key="rahasia", storage_dir=tmp_path, database_url=f"sqlite:///{tmp_path}/t.db")
    proc = NamingProcessor()
    proc.name = "おはよう"  # the learned name is on the page itself
    app = create_app(settings, processor=proc, db=get_engine(settings.database_url), start_worker=False)
    with TestClient(app) as client:
        client.app_state = app.state  # type: ignore[attr-defined]
        img = png_bytes("white")
        upload(client, [("1.png", img)], name="Solo Leveling Chapter 1")
        drain(client)
        again = upload(client, [("1.png", img)], name="Solo Leveling Chapter 1 (mirror)")
        drain(client)
        assert len(proc.calls) == 1
        assert client.get(f"/jobs/{again['id']}", headers=KEY).json()["pages"][0]["from_cache"] is True


def test_cache_rows_without_a_file_are_dropped(env: tuple[TestClient, FakeProcessor]) -> None:
    client, _ = env
    upload(client, [("1.png", png_bytes("white"))])
    upload(client, [("2.png", png_bytes("black"))])
    drain(client)
    storage = client.app_state.storage  # type: ignore[attr-defined]
    worker = client.app_state.worker  # type: ignore[attr-defined]
    first = sorted(storage.abs("cache").iterdir())[0]
    first.unlink()
    assert worker.purge_dangling_cache() == 1
    assert worker.purge_dangling_cache() == 0
    assert client.get("/health", headers=KEY).json()["cache"]["pages"] == 1


def test_stitch_option_merges_webtoon_slices(env: tuple[TestClient, FakeProcessor]) -> None:
    client, _ = env
    slices = [(f"{i:02d}.png", png_bytes("white", (20, 30))) for i in range(5)]
    job = upload(client, slices, stitch="true", source="browser", source_url="https://contoh.test/ch1")
    assert job["total_pages"] == 1 and job["source"] == "browser"
    assert job["pages"][0]["name"] == "strip-001.png"
    assert upload(client, slices)["total_pages"] == 5


def test_library_filter_by_source_url(env: tuple[TestClient, FakeProcessor]) -> None:
    client, _ = env
    upload(client, [("1.png", png_bytes())], source="browser", source_url="https://contoh.test/ch1")
    upload(client, [("1.png", png_bytes())], source="browser", source_url="https://contoh.test/ch2")
    items = client.get("/library", headers=KEY, params={"source_url": "https://contoh.test/ch2"}).json()["items"]
    assert [j["source_url"] for j in items] == ["https://contoh.test/ch2"]


def test_auth_non_ascii_key_is_401(env: tuple[TestClient, FakeProcessor]) -> None:
    client, _ = env
    assert client.get("/library", headers={"X-API-Key": b"rahasi\xe9"}).status_code == 401


def test_glossary_term_with_slash_can_be_deleted(env: tuple[TestClient, FakeProcessor]) -> None:
    client, _ = env
    tid = client.post("/titles", headers=KEY, json={"name": "Judul"}).json()["id"]
    assert client.put(f"/titles/{tid}/glossary", headers=KEY, json={"source": "A/B", "target": "AB"}).status_code == 200
    assert client.delete(f"/titles/{tid}/glossary/A%2FB", headers=KEY).status_code == 204
    assert client.get(f"/titles/{tid}/glossary", headers=KEY).json()["items"] == []
    assert client.put(f"/titles/{tid}/glossary", headers=KEY, json={"source": " ", "target": "x"}).status_code == 422


def test_library_matches_normalized_url(env: tuple[TestClient, FakeProcessor]) -> None:
    client, _ = env
    job = upload(client, [("1.png", png_bytes())], source="browser", source_url="https://Contoh.test/ch1/?utm_source=x#p2")
    assert job["source_url"] == "https://contoh.test/ch1"
    items = client.get("/library", headers=KEY, params={"source_url": "https://contoh.test/ch1/"}).json()["items"]
    assert [j["id"] for j in items] == [job["id"]]


@pytest.mark.skipif(not AVIF, reason="Pillow without AVIF")
def test_avif_upload_accepted(env: tuple[TestClient, FakeProcessor]) -> None:
    client, _ = env
    buf = io.BytesIO()
    Image.new("RGB", (64, 80), (10, 20, 30)).save(buf, format="AVIF")
    job = upload(client, [("1.avif", buf.getvalue())])
    drain(client)
    assert client.get(f"/jobs/{job['id']}", headers=KEY).json()["status"] == "done"


def test_source_url_must_be_http(env: tuple[TestClient, FakeProcessor]) -> None:
    client, _ = env
    r = client.post(
        "/jobs", headers=KEY, files=[("files", ("1.png", png_bytes()))], data={"source_url": "javascript:alert(1)"}
    )
    assert r.status_code == 422


def test_worker_survives_corrupt_page(env: tuple[TestClient, FakeProcessor]) -> None:
    from sqlmodel import Session, select

    from app.models import Page

    client, _ = env
    job = upload(client, [("1.png", png_bytes()), ("2.png", png_bytes("black"))])
    drain(client)
    with Session(client.app_state.db) as s:  # type: ignore[attr-defined]
        page = s.exec(select(Page).where(Page.job_id == job["id"], Page.index == 1)).one()
        page.regions_json = "{not json"
        page.rerender = True
        s.add(page)
        s.commit()
    drain(client)  # worker survives
    pages = client.get(f"/jobs/{job['id']}", headers=KEY).json()["pages"]
    assert pages[0]["status"] == "done" and pages[0]["rerender_pending"] is False
    assert "Re-render failed" in pages[0]["error"]


def test_missing_page_file_is_404(env: tuple[TestClient, FakeProcessor]) -> None:
    client, _ = env
    job = upload(client, [("1.png", png_bytes())])
    storage = client.app_state.storage  # type: ignore[attr-defined]
    storage.delete(f"jobs/{job['id']}/original/0001.png")
    assert client.get(f"/jobs/{job['id']}/pages/1/original", headers=KEY).status_code == 404


def make_client(tmp_path: Path, **overrides: object) -> TestClient:
    settings = Settings(
        _env_file=None, storage_dir=tmp_path, database_url=f"sqlite:///{tmp_path}/t.db", **{"api_key": "rahasia", **overrides}
    )
    app = create_app(settings, processor=FakeProcessor(), db=get_engine(settings.database_url), start_worker=False)
    return TestClient(app)


def test_placeholder_api_key_is_rejected(tmp_path: Path) -> None:
    with make_client(tmp_path, api_key="change-me-to-a-random-string") as client:
        r = client.get("/library", headers={"X-API-Key": "change-me-to-a-random-string"})
        assert r.status_code == 503
        assert client.get("/health").json()["auth_configured"] is False


def test_wrong_keys_are_rate_limited(tmp_path: Path) -> None:
    with make_client(tmp_path, auth_max_failures=3) as client:
        for _ in range(3):
            assert client.get("/library", headers={"X-API-Key": "salah"}).status_code == 401
        blocked = client.get("/library", headers={"X-API-Key": "salah"})
        assert blocked.status_code == 429 and int(blocked.headers["retry-after"]) > 0
        assert client.get("/library").status_code == 429  # missing key too
        # The right key is never locked out (clients may share a proxy IP)
        assert client.get("/library", headers=KEY).status_code == 200
        assert client.get("/library", headers={"X-API-Key": "salah"}).status_code == 429
        assert client.get("/health").status_code == 200


def test_lockout_is_per_forwarded_client(tmp_path: Path) -> None:
    from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

    settings = Settings(
        _env_file=None, api_key="rahasia", storage_dir=tmp_path, database_url=f"sqlite:///{tmp_path}/t.db", auth_max_failures=2
    )
    app = create_app(settings, processor=FakeProcessor(), db=get_engine(settings.database_url), start_worker=False)
    # What uvicorn does with --proxy-headers and FORWARDED_ALLOW_IPS=*
    with TestClient(ProxyHeadersMiddleware(app, trusted_hosts="*")) as client:  # type: ignore[arg-type]
        stranger = {"X-API-Key": "salah", "X-Forwarded-For": "203.0.113.7"}
        for _ in range(2):
            assert client.get("/library", headers=stranger).status_code == 401
        assert client.get("/library", headers=stranger).status_code == 429
        other = {"X-API-Key": "salah", "X-Forwarded-For": "198.51.100.9"}
        assert client.get("/library", headers=other).status_code == 401  # not blocked
        assert client.get("/library", headers={**KEY, "X-Forwarded-For": "203.0.113.7"}).status_code == 200


def test_health_hides_details_without_key(env: tuple[TestClient, FakeProcessor]) -> None:
    client, _ = env
    assert set(client.get("/health").json()) == {"status", "version", "auth_configured"}
    assert "llm" in client.get("/health", headers=KEY).json()


def test_docs_disabled_by_default(env: tuple[TestClient, FakeProcessor]) -> None:
    client, _ = env
    assert client.get("/openapi.json", headers=KEY).status_code == 404
    assert client.get("/docs", headers=KEY).status_code == 404


def test_upload_rejected_before_body_is_parsed(tmp_path: Path) -> None:
    with make_client(tmp_path, max_upload_mb=1) as client:
        big = b"x" * (3 * 1024 * 1024)
        files = [("files", ("1.png", big))]
        assert client.post("/jobs", files=files).status_code == 401  # not parsed
        assert client.post("/jobs", headers=KEY, files=files).status_code == 413

        def chunks() -> Iterator[bytes]:  # no Content-Length
            for _ in range(3):
                yield b"x" * (1024 * 1024)

        r = client.post("/jobs", headers={**KEY, "Content-Type": "multipart/form-data; boundary=b"}, content=chunks())
        assert r.status_code == 413
        r = client.put("/titles/1/glossary", headers={**KEY, "Content-Type": "application/json"}, content=big)
        assert r.status_code == 413
        assert client.get("/library", headers=KEY).headers["x-content-type-options"] == "nosniff"


def test_download_with_non_ascii_name(env: tuple[TestClient, FakeProcessor]) -> None:
    client, _ = env
    job = upload(client, [("1.png", png_bytes())], name="進撃の巨人 第1話")
    drain(client)
    r = client.get(f"/jobs/{job['id']}/download", headers=KEY)
    assert r.status_code == 200
    assert "filename*=UTF-8''" in r.headers["content-disposition"]


def test_per_job_model_must_be_usable(tmp_path: Path) -> None:
    page = [("files", ("1.png", png_bytes()))]
    with make_client(tmp_path, llm_allowed_models="claude-haiku-5-5") as client:
        assert client.post("/jobs", headers=KEY, files=page, data={"model": "claude-haiku-5-5"}).status_code == 201
        assert client.post("/jobs", headers=KEY, files=page, data={"model": "claude-fable-5-2"}).status_code == 422
        # unconfigured provider
        assert client.post("/jobs", headers=KEY, files=page, data={"model": "openai:gpt-x"}).status_code == 422


def test_health_is_not_a_key_oracle(tmp_path: Path) -> None:
    with make_client(tmp_path, auth_max_failures=2) as client:
        for _ in range(2):
            assert "llm" not in client.get("/health", headers={"X-API-Key": "salah"}).json()
        # Blocked: wrong keys are no longer counted or answered differently
        assert "llm" not in client.get("/health", headers={"X-API-Key": "salah"}).json()
        assert client.get("/library", headers={"X-API-Key": "salah"}).status_code == 429
        # The right key still works
        assert "llm" in client.get("/health", headers=KEY).json()
        assert client.get("/library", headers=KEY).status_code == 200


def test_cors_preflight_needs_no_key(env: tuple[TestClient, FakeProcessor]) -> None:
    client, _ = env
    r = client.options(
        "/library",
        headers={"Origin": "http://localhost:8081", "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "x-api-key"},
    )
    assert r.status_code == 200 and r.headers["access-control-allow-origin"] == "*"
    denied = client.get("/library", headers={"Origin": "http://localhost:8081"})
    assert denied.status_code == 401 and denied.headers["access-control-allow-origin"] == "*"


def test_rerender_replaces_old_edit_file(env: tuple[TestClient, FakeProcessor]) -> None:
    client, _ = env
    job = upload(client, [("1.png", png_bytes())])
    drain(client)
    storage = client.app_state.storage  # type: ignore[attr-defined]
    for n, text in ((1, "Pagi"), (2, "Halo")):
        r = client.put(f"/jobs/{job['id']}/pages/1/text", headers=KEY, json={"regions": [{"id": 0, "translation": text}]})
        assert r.status_code == 202
        drain(client)
        names = [f.stem for f in (storage.job_dir(job["id"]) / "result").iterdir()]
        assert names == [f"0001-e{n}"]
    assert any(storage.abs("cache").iterdir())  # shared cache kept


def test_job_deleted_while_processing_leaves_no_files(env: tuple[TestClient, FakeProcessor]) -> None:
    client, proc = env
    job = upload(client, [("1.png", png_bytes())])
    drain(client)
    client.put(f"/jobs/{job['id']}/pages/1/text", headers=KEY, json={"regions": [{"id": 0, "translation": "X"}]})
    original = proc.process

    async def delete_midway(*args: object, **kwargs: object) -> ProcessedPage:
        out = await original(*args, **kwargs)  # type: ignore[arg-type]
        assert client.delete(f"/jobs/{job['id']}", headers=KEY).status_code == 204
        return out

    proc.process = delete_midway  # type: ignore[method-assign]
    drain(client)
    storage = client.app_state.storage  # type: ignore[attr-defined]
    assert not storage.job_dir(job["id"]).exists()


def test_delete_job_removes_unused_cache_only(env: tuple[TestClient, FakeProcessor]) -> None:
    client, _ = env
    img = png_bytes("gray")
    a = upload(client, [("1.png", img)])
    b = upload(client, [("1.png", img)])
    drain(client)
    cache = client.app_state.storage.abs("cache")  # type: ignore[attr-defined]
    assert len(list(cache.iterdir())) == 1
    client.delete(f"/jobs/{a['id']}", headers=KEY)
    assert len(list(cache.iterdir())) == 1  # still used
    assert client.get(f"/jobs/{b['id']}/pages/1", headers=KEY).status_code == 200
    client.delete(f"/jobs/{b['id']}", headers=KEY)
    assert list(cache.iterdir()) == []


def test_image_cache_headers(env: tuple[TestClient, FakeProcessor]) -> None:
    client, _ = env
    job = upload(client, [("1.png", png_bytes())])
    drain(client)
    version = client.get(f"/jobs/{job['id']}", headers=KEY).json()["pages"][0]["version"]
    base = f"/jobs/{job['id']}/pages/1"
    assert "immutable" in client.get(f"{base}?v={version}", headers=KEY).headers["cache-control"]
    assert client.get(base, headers=KEY).headers["cache-control"] == "no-cache"
    assert client.get(f"{base}?v=old.png", headers=KEY).headers["cache-control"] == "no-cache"
    assert "immutable" in client.get(f"{base}/original", headers=KEY).headers["cache-control"]


def test_old_jobs_are_purged(tmp_path: Path) -> None:
    from datetime import timedelta

    from sqlmodel import Session

    from app.models import Job

    with make_client(tmp_path, job_retention_days=7) as client:
        old = upload(client, [("1.png", png_bytes())])
        new = upload(client, [("2.png", png_bytes("black"))])
        while asyncio.run(client.app.state.worker.run_once()):  # type: ignore[attr-defined]
            pass
        worker = client.app.state.worker  # type: ignore[attr-defined]
        with Session(worker.db) as s:
            row = s.get(Job, old["id"])
            assert row is not None
            row.updated_at = row.updated_at - timedelta(days=8)
            s.add(row)
            s.commit()
        assert worker.purge_expired() == 1
        assert client.get(f"/jobs/{old['id']}", headers=KEY).status_code == 404
        assert client.get(f"/jobs/{new['id']}", headers=KEY).status_code == 200
        assert not client.app.state.storage.job_dir(old["id"]).exists()  # type: ignore[attr-defined]


def test_webtoon_restitch_keeps_jpeg(env: tuple[TestClient, FakeProcessor]) -> None:
    client, _ = env

    def jpg() -> bytes:
        buf = io.BytesIO()
        Image.new("RGB", (20, 30), "white").save(buf, format="JPEG")
        return buf.getvalue()

    job = upload(client, [(f"{i:02d}.jpg", jpg()) for i in range(5)], stitch="true")
    assert job["pages"][0]["name"] == "strip-001.jpg"


def test_result_keeps_original_resolution(env: tuple[TestClient, FakeProcessor]) -> None:
    client, proc = env
    buf = io.BytesIO()
    Image.effect_noise((640, 900), 30).convert("RGB").save(buf, format="PNG")
    job = upload(client, [("1.png", buf.getvalue())])
    original = proc.process

    async def shrink(image: Image.Image, *args: object, **kwargs: object) -> ProcessedPage:
        out = await original(image, *args, **kwargs)  # type: ignore[arg-type]
        small = io.BytesIO()
        Image.open(io.BytesIO(out.png)).resize((320, 450)).save(small, format="PNG")
        return ProcessedPage(png=small.getvalue(), regions=out.regions)

    proc.process = shrink  # type: ignore[method-assign]
    drain(client)
    result = client.get(f"/jobs/{job['id']}/pages/1", headers=KEY)
    assert Image.open(io.BytesIO(result.content)).size == (640, 900)
    proc.process = original  # type: ignore[method-assign]
    edit = client.put(f"/jobs/{job['id']}/pages/1/text", headers=KEY, json={"regions": [{"id": 0, "translation": "Hai"}]})
    assert edit.status_code == 202
    drain(client)
    assert Image.open(io.BytesIO(client.get(f"/jobs/{job['id']}/pages/1", headers=KEY).content)).size == (640, 900)


class OverlayProcessor(FakeProcessor):
    """Fake processor with the fast first pass."""

    def __init__(self) -> None:
        super().__init__()
        self.overlay_calls = 0
        self.textless = False

    async def overlay(self, image: Image.Image, options: TranslationOptions, *, model: str | None = None) -> OverlayPage:
        self.overlay_calls += 1
        if self.textless:
            buf = io.BytesIO()
            image.convert("RGB").save(buf, format="PNG")
            return OverlayPage(regions=[], overlay=None, png=buf.getvalue())
        boxes = {"w": image.width, "h": image.height, "regions": [{"box": [1, 2, 30, 20], "text": "Selamat pagi"}]}
        return OverlayPage(regions=[Region("おはよう", "Selamat pagi")], overlay=boxes)


@pytest.fixture
def fast_env(tmp_path: Path) -> Iterator[tuple[TestClient, OverlayProcessor]]:
    settings = Settings(_env_file=None, api_key="rahasia", storage_dir=tmp_path, database_url=f"sqlite:///{tmp_path}/t.db")
    proc = OverlayProcessor()
    app = create_app(settings, processor=proc, db=get_engine(settings.database_url), start_worker=False)
    with TestClient(app) as client:
        client.app_state = app.state  # type: ignore[attr-defined]
        yield client, proc


def test_overlay_pass_runs_before_any_render(fast_env: tuple[TestClient, OverlayProcessor]) -> None:
    client, proc = fast_env
    job = upload(client, [("1.png", png_bytes("red", (40, 40))), ("2.png", png_bytes("blue", (40, 40)))])
    worker = client.app_state.worker  # type: ignore[attr-defined]
    assert client.get(f"/jobs/{job['id']}/pages/1/overlay", headers=KEY).status_code == 409

    # Two steps: boxes for both pages, nothing rendered yet
    asyncio.run(worker.run_once())
    asyncio.run(worker.run_once())
    data = client.get(f"/jobs/{job['id']}", headers=KEY).json()
    assert [(p["overlay"], p["status"]) for p in data["pages"]] == [(True, "queued"), (True, "queued")]
    assert proc.overlay_calls == 2 and proc.calls == []
    boxes = client.get(f"/jobs/{job['id']}/pages/2/overlay", headers=KEY).json()
    assert boxes["regions"][0]["text"] == "Selamat pagi" and boxes["spans"] is None
    assert client.get(f"/jobs/{job['id']}/pages/1/text", headers=KEY).json()["regions"][0]["translation"] == "Selamat pagi"

    # Render pass reuses the saved translations
    drain(client)
    data = client.get(f"/jobs/{job['id']}", headers=KEY).json()
    assert data["status"] == "done" and [p["status"] for p in data["pages"]] == ["done", "done"]
    assert len(proc.calls) == 2 and all(c["fixed"] == [Region("おはよう", "Selamat pagi")] for c in proc.calls)
    assert client.get(f"/jobs/{job['id']}/pages/1", headers=KEY).status_code == 200
    assert client.get("/health", headers=KEY).json()["quota"]["used_today"] == 2


def test_overlay_pass_finishes_textless_pages(fast_env: tuple[TestClient, OverlayProcessor]) -> None:
    client, proc = fast_env
    proc.textless = True
    job = upload(client, [("1.png", png_bytes("red", (40, 40)))])
    drain(client)
    data = client.get(f"/jobs/{job['id']}", headers=KEY).json()
    assert data["status"] == "done" and data["pages"][0]["overlay"] is False
    assert proc.overlay_calls == 1 and proc.calls == []


def test_stitched_strips_keep_source_spans(fast_env: tuple[TestClient, OverlayProcessor]) -> None:
    client, _ = fast_env
    files = [(f"{i}.png", png_bytes("white", (100, 300))) for i in range(1, 4)]
    job = upload(client, files, stitch="true")
    drain(client)
    boxes = client.get(f"/jobs/{job['id']}/pages/1/overlay", headers=KEY).json()
    assert boxes["spans"] == [[0, 0, 0, 300], [1, 0, 300, 300], [2, 0, 600, 300]]


def test_append_pages_to_a_finished_job(env: tuple[TestClient, FakeProcessor]) -> None:
    client, proc = env
    job = upload(client, [("0001.png", png_bytes("white")), ("0002.png", png_bytes("black"))])
    jid = job["id"]
    drain(client)
    assert client.get(f"/jobs/{jid}", headers=KEY).json()["status"] == "done"

    # Page 2 again and a new page: only the new one is added
    more = [("files", ("0003.png", png_bytes("black"))), ("files", ("0004.png", png_bytes("red")))]
    r = client.post(f"/jobs/{jid}/pages", headers=KEY, files=more)
    assert r.status_code == 201, r.text
    data = r.json()
    assert data["added"] == [2, 3] and data["total_pages"] == 3 and data["status"] == "processing"
    assert [p["status"] for p in data["pages"]] == ["done", "done", "queued"]

    done = len(proc.calls)
    drain(client)
    assert len(proc.calls) == done + 1
    data = client.get(f"/jobs/{jid}", headers=KEY).json()
    assert data["status"] == "done" and data["done_pages"] == 3
    assert client.get(f"/jobs/{jid}/pages/3", headers=KEY).status_code == 200
    assert client.post("/jobs/nope/pages", headers=KEY, files=more).status_code == 404
    # Above the small-body limit of other routes
    noise = Image.frombytes("RGB", (800, 800), os.urandom(800 * 800 * 3))
    buf = io.BytesIO()
    noise.save(buf, "PNG")
    assert len(buf.getvalue()) > 1024 * 1024
    r = client.post(f"/jobs/{jid}/pages", headers=KEY, files=[("files", ("0005.png", buf.getvalue()))])
    assert r.status_code == 201 and r.json()["added"] == [4]


def test_append_pages_respects_limits(env: tuple[TestClient, FakeProcessor]) -> None:
    client, _ = env
    job = upload(client, [("0001.png", png_bytes("white"))])
    client.app_state.settings.max_pages_per_job = 2  # type: ignore[attr-defined]
    more = [("files", (f"000{i}.png", png_bytes(c))) for i, c in ((2, "black"), (3, "red"))]
    assert client.post(f"/jobs/{job['id']}/pages", headers=KEY, files=more).status_code == 422
    bad = [("files", ("0002.txt", b"x"))]
    assert client.post(f"/jobs/{job['id']}/pages", headers=KEY, files=bad).status_code == 422


def test_oversized_page_is_rejected(tmp_path: Path) -> None:
    with make_client(tmp_path, max_image_megapixels=0.001) as client:  # 1000 px
        big = [("files", ("big.png", png_bytes(size=(40, 30))))]
        r = client.post("/jobs", headers=KEY, files=big)
        assert r.status_code == 422 and "Image too large: big.png" in r.json()["detail"]
        ok = [("files", ("ok.png", png_bytes(size=(20, 30))))]
        assert client.post("/jobs", headers=KEY, files=ok).status_code == 201


class ContextProcessor(FakeProcessor):
    """Remembers the context each page was sent with."""

    def __init__(self) -> None:
        super().__init__()
        self.contexts: list[list[tuple[str, str]]] = []

    async def process(self, image: Image.Image, options: TranslationOptions, **kwargs: object) -> ProcessedPage:
        self.contexts.append([(c.source, c.translation) for c in options.context])
        n = len(self.contexts)
        out = await super().process(image, options, **kwargs)  # type: ignore[arg-type]
        regions = [Region(text=f"s{n}", translation=f"t{n}"), Region(text=f"sfx{n}", translation="")]
        return ProcessedPage(png=out.png, regions=regions)


@pytest.mark.parametrize(
    ("limit", "expected"),
    [
        (2, [[], [("s1", "t1")], [("s1", "t1"), ("s2", "t2")], [("s2", "t2"), ("s3", "t3")]]),
        (0, [[], [], [], []]),
    ],
)
def test_pages_get_the_lines_before_them(
    tmp_path: Path, limit: int, expected: list[list[tuple[str, str]]]
) -> None:
    settings = Settings(
        _env_file=None,
        api_key="rahasia",
        storage_dir=tmp_path,
        database_url=f"sqlite:///{tmp_path}/t.db",
        llm_context_lines=limit,
    )
    processor = ContextProcessor()
    app = create_app(settings, processor=processor, db=get_engine(settings.database_url), start_worker=False)
    with TestClient(app) as client:
        client.app_state = app.state  # type: ignore[attr-defined]
        upload(client, [(f"{i}.png", png_bytes(color=c)) for i, c in enumerate(["red", "green", "blue", "white"])])
        drain(client)
        # A new chapter starts without lines from another one
        upload(client, [("other.png", png_bytes(color="black"))])
        drain(client)
    assert processor.contexts == [*expected, []]


def test_adding_pages_to_a_job_deleted_meanwhile_gives_404(env: tuple[TestClient, FakeProcessor]) -> None:
    client, _ = env
    jid = upload(client, [("1.png", png_bytes())])["id"]
    import app.routes.jobs as routes

    real = routes.run_in_threadpool

    async def delete_then_collect(*args: object, **kwargs: object) -> object:
        # The job is deleted while its new pages are being read
        from sqlmodel import Session

        from app.models import Job
        from app.services.jobs import delete_job_data

        with Session(client.app_state.db) as s:  # type: ignore[attr-defined]
            job = s.get(Job, jid)
            assert job is not None
            delete_job_data(s, client.app_state.storage, job)  # type: ignore[attr-defined]
        return await real(*args, **kwargs)  # type: ignore[arg-type]

    routes.run_in_threadpool = delete_then_collect  # type: ignore[assignment]
    try:
        r = client.post(f"/jobs/{jid}/pages", headers=KEY, files=[("files", ("2.png", png_bytes("red")))])
    finally:
        routes.run_in_threadpool = real
    assert r.status_code == 404
    assert not (client.app_state.settings.storage_dir / "jobs" / jid).exists()  # type: ignore[attr-defined]
