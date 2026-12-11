<p align="center">
  <img src="docs/img/icon.png" width="112" alt="Panelingo icon: a speech bubble with a lime brush stroke">
</p>

# Panelingo

A mobile comic browser that translates manga, manhwa, and manhua into Indonesian right on the page you're reading.

<p align="center">
  <img src="docs/img/beranda.png" width="560" alt="Panelingo home: Continue reading and Sources">
</p>

![Original page, the engine's default render, and the Panelingo typesetter](docs/img/layout.png)
<sub>Left to right: original, engine default render, Panelingo typesetter (self-made test page).</sub>

> For personal use only. Don't share translated pages; copyright belongs to the authors and publishers.

## Features

- **In-place translation.** Open a chapter in the app's built-in browser, or in Chrome/Edge/Firefox with the Panelingo extension, and its images are swapped for translated ones. Sliced webtoons are stitched back together first. On the web app, paste a chapter link and the server fetches it.
- **Easy on free LLM quotas.** Optional daily page limit (jobs wait instead of failing), automatic retry after rate limits, auto-translate only on the sites you pick.
- **One LLM request per page.** Dialogue keeps its context across bubbles. Works with Claude or any OpenAI-compatible API, plus a per-title glossary for consistent names.
- **Custom typesetter.** Detects bubble shapes and cleans leftover text. Wraps by whole words (no hyphenation) and uses Comic Neue by default.
- **Library and reader.** Webtoon and manga modes. Edit a bubble and re-render, save chapters offline, export as CBZ.
- **Caching.** The same image is never translated twice.

<p align="center">
  <img src="docs/img/empty-start.png" width="220" alt="A reader looking at a comic on a phone">
  <img src="docs/img/translating.png" width="220" alt="A scribbled speech bubble turning into a clean one">
  <img src="docs/img/kind-manga.png" width="220" alt="A manga volume with a lime bookmark">
</p>

## Architecture

```
Expo app (WebView)     ─┐
Browser extension      ─┼─images──▶ FastAPI: queue + cache
Web app (paste a link) ─┘ (server fetches, SSRF-guarded)
                                 ▼
                     manga-image-translator: detect → OCR → inpaint
                                 ▼
                     LLM (validated JSON) → typesetter → WebP ──▶ app
```

- `backend/` runs on FastAPI and SQLite. It uses [manga-image-translator](https://github.com/zyddnys/manga-image-translator) as an unmodified submodule.
- `mobile/` is built with Expo SDK 58 and TypeScript.
- `extension/` is a Manifest V3 extension (Chrome/Edge, Firefox) built with esbuild. The API key stays in its background worker.
- `shared/` holds the page scanner used by both the app and the extension.

## Quick start

```bash
git clone --recurse-submodules https://github.com/cendysaputra/Panelingo.git
```

```bash
cd Panelingo/backend && cp .env.example .env && docker compose up --build
```

Set these in `.env`:
- `API_KEY`: a long random string (e.g. `openssl rand -hex 32`). The example value is rejected.
- `LLM_PROVIDER`, `LLM_MODEL`, `LLM_API_KEY`: the model that translates. Providers: `claude` (default), `openai`, `openrouter`, `gemini`, `deepseek`, `groq`, `mistral`, `xai`, `ollama`. For any other OpenAI-compatible server use `LLM_PROVIDER=openai` with `LLM_BASE_URL`.

**GPU:** if you have an NVIDIA GPU, add `-f docker-compose.gpu.yml`.

**Without Docker:**
1. `pip install -r engine/requirements.txt -r requirements.txt`
2. `uvicorn app.main:app --host 0.0.0.0 --port 8000`

The app needs a development build and won't run in Expo Go:

```bash
cd mobile && npm install && npx expo run:android
```

Then open **Settings** in the app and enter your backend URL and `API_KEY`.

## Security

- **Authentication.** Every endpoint except `/health` requires the `X-API-Key` header, checked in constant time with `secrets.compare_digest`, before the request body is read. If `API_KEY` is unset or still the example value, all requests are rejected. A client that sends too many wrong keys is blocked for a few minutes (`AUTH_MAX_FAILURES`). Without a key, `/health` only reports that the server is up, and the API docs are off unless `ENABLE_DOCS=true`.
- **Secrets.** Keys live only in `.env`, which is never committed. On the phone, the server URL and API key are stored encrypted in SecureStore.
- **WebView isolation.** The API key is never injected into third-party pages. The injected script only passes URLs and images to the app, and the app calls the backend itself.
- **LLM access.** Provider keys and base URLs come only from `.env`; the app can pick a model, never an endpoint. `LLM_ALLOWED_MODELS` limits which models a job may request.
- **Uploads.** Size and page count are capped (`MAX_UPLOAD_MB`, `MAX_PAGES_PER_JOB`), oversized requests are cut off while streaming, and only JPEG/PNG/WEBP/BMP/GIF are decoded. The server renames every file and rejects any path that escapes the storage folder.
- **Network.** Don't expose the backend to the internet without HTTPS. Use a VPN such as Tailscale, or a reverse proxy with TLS (see [`docs/DOCS.md`](docs/DOCS.md)). Narrow `CORS_ORIGINS` if you don't use the web build.
- **Data.** Images go only to your own backend and to the LLM provider you choose.

Found a vulnerability? Please report it privately; see [`SECURITY.md`](SECURITY.md).

## Docs

| Document | Contents |
|---|---|
| [`PLAN.md`](PLAN.md) | Plan v2: translate straight from the browser |
| [`docs/PLAN-v1.md`](docs/PLAN-v1.md) | Plan v1 (done) |
| [`docs/DOCS.md`](docs/DOCS.md) | Setup, LLM providers, API, security, app, roadmap |

## Status

Plan v1 and the code of plan v2 are implemented. Not yet tested:
- the app on a physical device;
- the extension on real manga sites and in Firefox;
- the real LLM API;
- the typesetter on real manga pages.

Issues and PRs are welcome.

## Responsible use

Panelingo is only a tool. It doesn't host or distribute comics and isn't affiliated with any site.

Translations are for your own reading only, so don't re-upload or sell them. Respect each site's terms of service, and support creators through official platforms.

## License

[GPL-3.0](LICENSE), following the manga-image-translator engine. The Comic Neue font in `backend/fonts/` is under the [SIL OFL 1.1](backend/fonts/OFL.txt).
