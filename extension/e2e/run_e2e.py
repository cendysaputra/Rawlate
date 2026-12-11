"""E2E: extension + backend (fake processor) + test site.

Needs: backend venv, `pip install playwright`, `playwright install chromium`, `npm run build` in extension/.
Run:   backend/.venv/Scripts/python extension/e2e/run_e2e.py   (or bin/python on Linux/macOS)
"""

from __future__ import annotations

import io
import json
import shutil
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
BACKEND = REPO / "backend"
EXT = REPO / "extension" / "dist" / "chrome"
sys.path.insert(0, str(BACKEND))

import uvicorn  # noqa: E402
from PIL import Image  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

from app.config import Settings  # noqa: E402
from app.db import get_engine  # noqa: E402
from app.main import create_app  # noqa: E402
from tests.test_api import FakeProcessor  # noqa: E402

KEY = "e2e-key-0123456789abcdef"
PAGES = 4
SITE = "http://127.0.0.1:8766"
CDN = "http://localhost:8767"


def png(n: int) -> bytes:
    buf = io.BytesIO()
    # Last page AVIF: extension must convert it
    Image.new("RGB", (800, 1100), (40 * n, 120, 200)).save(buf, format="AVIF" if n == PAGES else "PNG")
    return buf.getvalue()


IMAGES = {i: png(i) for i in range(1, PAGES + 1)}
log: list[str] = []


class Site(BaseHTTPRequestHandler):
    def log_message(self, *a: object) -> None:
        pass

    def do_GET(self) -> None:
        if self.path.startswith("/chapter/1"):
            imgs = "".join(
                f'<img data-src="{CDN}/img/ch1/{i:02d}.png" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" '
                f'style="display:block;width:700px;height:960px">'
                for i in range(1, PAGES + 1)
            )
            body = (
                "<!doctype html><html><head><title>Seri Uji Chapter 1</title></head><body>"
                f'<img src="{SITE}/logo.png" width="120">{imgs}'
                '<a class="next" href="/chapter/2">Next</a></body></html>'
            ).encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            self.wfile.write(body)
        else:
            self.send_response(404)
            self.end_headers()


class Cdn(BaseHTTPRequestHandler):
    def log_message(self, *a: object) -> None:
        pass

    def do_GET(self) -> None:
        ref = self.headers.get("Referer", "")
        try:
            n = int(self.path.rsplit("/", 1)[-1].split(".")[0])
        except ValueError:
            n = 0
        log.append(f"cdn {self.path} referer={ref!r} site={self.headers.get('Sec-Fetch-Site')} mode={self.headers.get('Sec-Fetch-Mode')} dest={self.headers.get('Sec-Fetch-Dest')}")
        if n not in IMAGES or not ref.startswith(SITE):
            self.send_response(403)  # hotlink protection
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", "image/avif" if n == PAGES else "image/png")
        self.end_headers()
        self.wfile.write(IMAGES[n])


def serve(handler: type, port: int) -> None:
    ThreadingHTTPServer(("127.0.0.1" if port == 8766 else "localhost", port), handler).serve_forever()


def main() -> int:
    work = HERE / ".work"
    shutil.rmtree(work, ignore_errors=True)
    work.mkdir()
    settings = Settings(_env_file=None, api_key=KEY, storage_dir=work / "storage", database_url=f"sqlite:///{work}/e2e.db")
    app = create_app(settings, processor=FakeProcessor(), db=get_engine(settings.database_url))
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=8765, log_level="warning"))
    threading.Thread(target=server.run, daemon=True).start()
    threading.Thread(target=serve, args=(Site, 8766), daemon=True).start()
    threading.Thread(target=serve, args=(Cdn, 8767), daemon=True).start()
    time.sleep(2)

    # Test build: pre-granted hosts (no permission prompt in automation)
    ext = work / "ext"
    shutil.copytree(EXT, ext)
    manifest = json.loads((ext / "manifest.json").read_text())
    manifest["host_permissions"] = ["http://127.0.0.1/*", "http://localhost/*"]
    (ext / "manifest.json").write_text(json.dumps(manifest))

    ok = True
    with sync_playwright() as p:
        ctx = p.chromium.launch_persistent_context(
            str(work / "profile"),
            headless=True,
            channel="chromium",
            args=[f"--disable-extensions-except={ext}", f"--load-extension={ext}"],
        )
        sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker")
        sw.evaluate(
            "s => chrome.storage.local.set({settings: s})",
            {"serverUrl": "http://127.0.0.1:8765", "apiKey": KEY, "autoStitch": False},
        )
        page = ctx.new_page()
        page.goto(f"{SITE}/chapter/1/?utm_source=e2e#top")  # normalized on save
        page.wait_for_timeout(500)
        tab_id = sw.evaluate("() => chrome.tabs.query({}).then(t => t.find(x => (x.url || '').includes('/chapter/1')).id)")
        sw.evaluate(
            "id => chrome.scripting.executeScript({target: {tabId: id}, files: ['content.js']})"
            ".then(() => chrome.tabs.sendMessage(id, {type: 'start'}))",
            tab_id,
        )
        try:
            page.wait_for_function(
                f"document.querySelectorAll('img[src^=\"blob:\"]').length === {PAGES}", timeout=90000
            )
            print("OK: all pages replaced with blob: results")
        except Exception as e:  # noqa: BLE001
            ok = False
            print("FAIL: pages not replaced:", e)
        state = sw.evaluate("id => chrome.tabs.sendMessage(id, {type: 'get-state'})", tab_id)
        print("state:", state)
        if not state or state["state"]["phase"] != "done" or not state["state"].get("nextUrl", "").endswith("/chapter/2"):
            ok = False
            print("FAIL: state not done / next link missing")
        sw.evaluate("id => chrome.tabs.sendMessage(id, {type: 'toggle'})", tab_id)
        page.wait_for_timeout(300)
        originals = page.evaluate("document.querySelectorAll('img[src^=\"blob:\"]').length")
        print("after toggle, blob images:", originals)
        ok = ok and originals == 0
        sw.evaluate("id => chrome.tabs.sendMessage(id, {type: 'toggle'})", tab_id)
        page.wait_for_timeout(300)
        again = page.evaluate("document.querySelectorAll('img[src^=\"blob:\"]').length")
        print("after second toggle:", again)
        ok = ok and again == PAGES
        # Key never in page
        leaked = page.evaluate(f"document.documentElement.outerHTML.includes({KEY!r})")
        print("key in page:", leaked)
        ok = ok and not leaked
        ctx.close()

    import httpx

    lib = httpx.get("http://127.0.0.1:8765/library", headers={"X-API-Key": KEY}).json()["items"]
    print("jobs:", [(j["source"], j["source_url"], j["total_pages"], j["status"]) for j in lib])
    ok = ok and len(lib) == 1 and lib[0]["source_url"] == f"{SITE}/chapter/1"
    names = [p["name"] for p in httpx.get(f"http://127.0.0.1:8765/jobs/{lib[0]['id']}", headers={"X-API-Key": KEY}).json()["pages"]]
    print("uploaded pages:", names)
    ok = ok and names[-1].endswith(".jpg")  # AVIF converted
    ext_refs = [line for line in log if "/chapter/1/?utm_source=e2e'" in line]
    print(f"cdn requests: {len(log)}, with page Referer: {len(ext_refs)}")
    ok = ok and len(ext_refs) >= PAGES
    print("RESULT:", "PASS" if ok else "FAIL")
    server.should_exit = True
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
