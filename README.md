# Panelingo

A mobile comic browser that translates manga, manhwa, and manhua into Indonesian right on the page you're reading.

<p align="center">
  <img src="docs/img/beranda.png" width="560" alt="Panelingo home: Continue reading and Sources">
</p>

![Original page, the engine's default render, and the Panelingo typesetter](docs/img/layout.png)
<sub>Left to right: original, engine default render, Panelingo typesetter (self-made test page).</sub>

> For personal use only. Don't share translated pages; copyright belongs to the authors and publishers.

## Features

- **In-place translation.** Open a chapter in the built-in browser and its images are swapped for translated ones automatically. Sliced webtoons are stitched back together first.
- **One LLM request per page.** Dialogue keeps its context across bubbles. Works with Claude or any OpenAI-compatible API, plus a per-title glossary for consistent names.
- **Custom typesetter.** Detects bubble shapes and cleans leftover text. Wraps by whole words (no hyphenation) and uses Comic Neue by default.
- **Library and reader.** Webtoon and manga modes. Edit a bubble and re-render, save chapters offline, export as CBZ.
- **Caching.** The same image is never translated twice.

## Architecture

```
Expo app (WebView) ──images──▶ FastAPI: queue + cache
                                 ▼
                     manga-image-translator: detect → OCR → inpaint
                                 ▼
                     LLM (validated JSON) → typesetter → PNG ──▶ app
```

- `backend/` runs on FastAPI and SQLite. It uses [manga-image-translator](https://github.com/zyddnys/manga-image-translator) as an unmodified submodule.
- `mobile/` is built with Expo SDK 58 and TypeScript.

## Quick start

```bash
git clone --recurse-submodules https://github.com/cendysaputra/Panelingo.git
```

```bash
cd Panelingo/backend && cp .env.example .env && docker compose up --build
```

Set these in `.env`:
- `API_KEY`: any random string you choose.
- `ANTHROPIC_API_KEY`, or `LLM_PROVIDER=openai` together with `OPENAI_API_KEY`.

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

- **Authentication.** Every endpoint except `/health` requires the `X-API-Key` header, checked in constant time with `secrets.compare_digest`. If `API_KEY` is unset, all requests are rejected.
- **Secrets.** Keys live only in `.env`, which is never committed. On the phone, the server URL and API key are stored encrypted in SecureStore.
- **WebView isolation.** The API key is never injected into third-party pages. The injected script only passes URLs and images to the app, and the app calls the backend itself.
- **Uploads.** Size and page count are capped (`MAX_UPLOAD_MB`, `MAX_PAGES_PER_JOB`). The server renames every file and rejects any path that escapes the storage folder.
- **Network.** Don't expose the backend to the internet without HTTPS. Use a VPN such as Tailscale, or a reverse proxy with TLS (see [`docs/RENCANA-LANJUTAN.md`](docs/RENCANA-LANJUTAN.md)). Narrow `CORS_ORIGINS` if you don't use the web build.
- **Data.** Images go only to your own backend and to the LLM provider you choose.

Found a vulnerability? Please report it privately; see [`SECURITY.md`](SECURITY.md).

## Docs

| Document | Contents |
|---|---|
| [`PLAN.md`](PLAN.md) | Phase-by-phase plan |
| [`docs/FASE0.md`](docs/FASE0.md) – [`docs/FASE3-5.md`](docs/FASE3-5.md) | Engine, LLM translator, API, app |
| [`docs/RENCANA-LANJUTAN.md`](docs/RENCANA-LANJUTAN.md) | Google sign-in, hosting |
| [`docs/PROMPT-ILUSTRASI-GEMINI.md`](docs/PROMPT-ILUSTRASI-GEMINI.md) | Illustration prompts |

## Status

Every phase is implemented. Not yet tested:
- the app on a physical device;
- the real LLM API;
- the typesetter on real manga pages.

Issues and PRs are welcome.

## Responsible use

Panelingo is only a tool. It doesn't host or distribute comics and isn't affiliated with any site.

Translations are for your own reading only, so don't re-upload or sell them. Respect each site's terms of service, and support creators through official platforms.

## License

[GPL-3.0](LICENSE), following the manga-image-translator engine. The Comic Neue font in `backend/fonts/` is under the [SIL OFL 1.1](backend/fonts/OFL.txt).
