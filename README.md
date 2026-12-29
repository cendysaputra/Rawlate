<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/img/logo-dark.svg">
    <img src="docs/img/logo.svg" width="260" alt="Rawlate">
  </picture>
</p>

<p align="center">
  <b>Read any comic in Indonesian, right on the page.</b>
</p>

<p align="center">
  <a href="https://github.com/cendysaputra/Rawlate/releases/latest"><img src="https://img.shields.io/badge/version-1.3.0-c6ff3d?style=flat-square" alt="Version 1.3.0"></a>
  <img src="https://img.shields.io/badge/license-GPL--3.0-0b0b0f?style=flat-square" alt="License: GPL-3.0">
  <img src="https://img.shields.io/badge/platform-Android-0b0b0f?style=flat-square&logo=android&logoColor=c6ff3d" alt="Platform: Android">
  <img src="https://img.shields.io/badge/Expo-SDK%2058-0b0b0f?style=flat-square&logo=expo&logoColor=c6ff3d" alt="Expo SDK 58">
  <img src="https://img.shields.io/badge/TypeScript-0b0b0f?style=flat-square&logo=typescript&logoColor=c6ff3d" alt="TypeScript">
  <img src="https://img.shields.io/badge/Python-3.11%2B-0b0b0f?style=flat-square&logo=python&logoColor=c6ff3d" alt="Python 3.11+">
  <img src="https://img.shields.io/badge/FastAPI-0b0b0f?style=flat-square&logo=fastapi&logoColor=c6ff3d" alt="FastAPI">
  <img src="https://img.shields.io/badge/LLM-Claude%20%7C%20OpenAI--compatible-0b0b0f?style=flat-square" alt="LLM: Claude or OpenAI-compatible">
  <img src="https://img.shields.io/badge/use-personal%20only-c6ff3d?style=flat-square" alt="Personal use only">
</p>

<br>

<table align="center">
  <tr>
    <td align="center" valign="top">
      <img src="docs/img/demo-app.gif" width="260" alt="Rawlate app: translating a manga chapter in the built-in browser and switching between original and translation"><br>
      <sub><b>Android app</b>: translate in the built-in browser</sub>
    </td>
    <td align="center" valign="top">
      <img src="docs/img/demo-extension.gif" width="520" alt="Rawlate extension: translating a manga chapter in Chrome with the floating Rawlate bar"><br>
      <sub><b>Browser extension</b>: translate in Chrome, Edge, or Firefox</sub>
    </td>
  </tr>
</table>

> [!WARNING]
> **Personal use only. Do not republish anything Rawlate translates.** See the [disclaimer](#disclaimer).

<br>

## What it does

Rawlate is a self-hosted comic translator. You open a chapter in its built-in browser, or in your desktop browser with the extension. The images go to your own server, which reads the text, asks an LLM to translate it, and draws the translation back into the speech bubbles. The page then swaps the originals for the translated images.

- **Translate where you read.** Works inside the app's browser, and in Chrome, Edge, and Firefox through the extension.
- **Natural dialogue.** One LLM request per page, so each line keeps the context of the bubbles around it, plus the last lines of the pages before. A glossary per series keeps names and terms consistent across chapters. It fills itself with the names the LLM uses, marked "Otomatis", which you can keep, edit, or forget.
- **Clean typesetting.** Detects bubble shapes, wipes the original text, and wraps whole words in Comic Neue by default.
- **Any LLM.** Claude, or any OpenAI-compatible API: OpenAI, OpenRouter, Gemini, DeepSeek, Groq, Mistral, xAI, or a local Ollama.
- **Friendly to free quotas.** Optional daily page limit, automatic retry after rate limits, and identical images are never translated twice. A cached page is only redone when the glossary changes a term that appears on it.
- **Instant re-reads.** Chapters you read before open straight from the phone, without waiting for the server to wake up. You choose how much space they may use (100 MB, 300 MB, or 1 GB).
- **Next chapter ready.** While you read, the next chapter is translated in the background, after the pages you are reading, and part of the daily quota stays free for what you open yourself. It can be switched off in Settings.
- **Told when it is done.** Leave the app while a chapter is translated and the phone notifies you once it is done or failed. Android checks every 15 minutes at the earliest, so it can come a little late.
- **Update notice.** The app tells you when a newer APK is in the releases.
- **Cleaner browsing.** The in-app browser blocks ads, pop-ups, and redirects to other sites. It can be switched off in Settings.
- **Library and reader.** Chapters are grouped by series, with folders you can arrange yourself. A folder and its series share one glossary. Webtoon, manga (right to left), and book modes. Save chapters offline. Translated pages stay in the app: screenshots and screen recording are blocked, and there is no export.
- **Uploads too.** Translate images, ZIP, or CBZ files from your phone. Sliced webtoon strips are stitched back together first.

### New in 1.3.0

- **Dialogue that follows the story.** Each page is translated with the last lines of the pages before it, so pronouns and tone carry over. This runs on the server (`LLM_CONTEXT_LINES`).
- **Chapter notification.** Your phone tells you when a chapter is done or failed after you leave the app. Tap it to open the chapter. Allow notifications when the app asks; the switch is in **Pengaturan** (Settings).
- **Update notice.** A newer version shows up on the home screen and in Settings with a download button. It works from 1.3.0 on, so 1.3.0 itself has to be installed by hand.
- **Extension 1.1.0.** A simpler popup, and error messages that stay on screen.

Older versions are described on the [releases page](https://github.com/cendysaputra/Rawlate/releases).

![Original page, the engine's default render, and the Rawlate typesetter](docs/img/layout.png)
<sub>Left to right: original page, the engine's default render, Rawlate's typesetter (self-made test page).</sub>

<br>

## How it works

<p align="center">
  <img src="docs/img/how-it-works.svg" width="900" alt="Flow: the app or extension sends images to the server, then the engine, the LLM, the typesetter, and back to the reader">
</p>

1. **Collect.** The app or extension finds the chapter images on the page and sends them to your server. When the site allows it, the server downloads the images itself, with SSRF protection.
2. **Detect.** [manga-image-translator](https://github.com/zyddnys/manga-image-translator) finds the speech bubbles, reads the text (OCR), and erases it from the image.
3. **Translate.** All the text on a page goes to the LLM in one request, together with the title's glossary and the last lines of the pages before. The reply must be valid JSON, or it is retried.
4. **Typeset.** Rawlate's typesetter fits the Indonesian text into each bubble and saves the page as WebP. Results are cached by image hash.
5. **Swap.** The translated pages replace the originals on the page you're reading, and are kept in your library.

### Project layout

| Folder | What's inside |
|---|---|
| `backend/` | FastAPI + SQLite server. Uses [manga-image-translator](https://github.com/zyddnys/manga-image-translator) as an unmodified git submodule. |
| `mobile/` | Android app built with Expo SDK 58 and TypeScript. |
| `extension/` | Manifest V3 browser extension for Chrome/Edge and Firefox. The API key stays in its background worker. |
| `shared/` | Page scanner shared by the app and the extension. |

<br>

## Requirements

**Server.** The engine runs on CPU or an NVIDIA GPU. The LLM is a hosted API, so the server never runs a language model itself.

| | Minimum (CPU) | Recommended |
|---|---|---|
| CPU | 2 vCPU, x86-64 or ARM64 | 4+ vCPU |
| RAM | 4 GB (the engine peaks around 3 GB on a page) | 8 GB |
| GPU | None | NVIDIA with 6 GB+ VRAM and CUDA (e.g. RTX 3060 12 GB, T4) |
| Disk | 10 GB free (Docker image, about 1 GB of engine models, results) | 20 GB+ |
| OS | Linux, or Windows/macOS with Docker | Linux with Docker |
| Network | Outbound HTTPS to your LLM provider; a public URL or tunnel for the app | |

Rough speed per tall webtoon strip (about 690×3900 px):

- **CPU (2 vCPU cloud instance):** about 3 minutes. Inpainting takes most of it.
- **GPU:** seconds per strip. With `ENGINE_BACKEND=modal`, pages run on a Modal GPU instead; see [docs/DOCS.md](docs/DOCS.md).

Translating the text adds 1 to 3 seconds per page, depending on the provider.

**Phone.** Android 7.0 (API 24) or newer. The in-app browser needs the development or release build, not Expo Go.

**LLM.** An API key for one supported provider. Each page with text is one request. Gemini's free tier is enough for personal reading; set `DAILY_PAGE_LIMIT` to stay under its daily quota.

<br>

## Quick start

**1. Get the code** (the engine is a submodule):

```bash
git clone --recurse-submodules https://github.com/cendysaputra/Rawlate.git
```

**2. Configure the server:**

```bash
cd Rawlate/backend && cp .env.example .env
```

Edit `.env` and set at least:

| Variable | Meaning |
|---|---|
| `API_KEY` | A long random string, e.g. from `openssl rand -hex 32`. The example value is rejected. |
| `LLM_PROVIDER` | `claude` (default), `openai`, `openrouter`, `gemini`, `deepseek`, `groq`, `mistral`, `xai`, or `ollama`. For another OpenAI-compatible server, use `openai` and set `LLM_BASE_URL`. |
| `LLM_MODEL` | The model that translates. |
| `LLM_API_KEY` | Your provider key. Never commit it. |

The other settings in `.env.example` are optional and have working defaults, including the series glossary (`GLOSSARY_AUTO_LEARN`), the next chapter prepared ahead (`PREFETCH_ENABLED`), and the lines sent along from earlier pages (`LLM_CONTEXT_LINES`).

**3. Run the server:**

```bash
docker compose up --build
```

With an NVIDIA GPU, add `-f docker-compose.yml -f docker-compose.gpu.yml`. Without Docker, install `engine/requirements.txt` and `requirements.txt` with pip, then run `uvicorn app.main:app --host 0.0.0.0 --port 8000`.

**4. Install the app.** The easiest way is the APK from the [latest release](https://github.com/cendysaputra/Rawlate/releases/latest). To build it yourself (a development build; it won't run in Expo Go):

```bash
cd mobile && npm install && npx expo run:android
```

On an iPhone, build the IPA with the **iOS IPA** workflow and install it with Sideloadly; the steps are in [`docs/DOCS.md`](docs/DOCS.md).

**5. Connect.** Open **Pengaturan** (Settings) in the app, then enter your server URL and `API_KEY`.

**6. Browser extension (optional).** Download the Chrome or Firefox zip from the [latest release](https://github.com/cendysaputra/Rawlate/releases/latest). For Chrome or Edge, unzip it, open `chrome://extensions`, turn on Developer mode, and choose **Load unpacked**. Firefox and the details are in [`docs/DOCS.md`](docs/DOCS.md).

The app's interface is in Indonesian, since that is the language it translates into.

<br>

## Security

- **Authentication.** Every endpoint except `/health` needs the `X-API-Key` header. The key is checked in constant time before the request body is read. If `API_KEY` is unset or still the example value, every request is rejected. Too many wrong keys block the client for a few minutes (`AUTH_MAX_FAILURES`); the right key is never blocked. API docs are off unless `ENABLE_DOCS=true`.
- **Secrets.** Keys live only in `.env`, which is never committed. On the phone, the server URL and API key are stored encrypted in SecureStore.
- **WebView isolation.** The API key is never injected into third-party pages. The injected script only hands URLs and images to the app, and the app calls your server itself.
- **LLM access.** Provider keys and base URLs come only from `.env`. The app can choose a model, never an endpoint, and `LLM_ALLOWED_MODELS` limits which models a job may use.
- **Uploads.** Size and page count are capped (`MAX_UPLOAD_MB`, `MAX_PAGES_PER_JOB`), oversized requests are cut off while streaming, and only JPEG, PNG, WebP, BMP, and GIF are decoded. Every file is renamed, and paths that escape the storage folder are rejected.
- **Network.** Don't expose the server to the internet without HTTPS. Use a VPN such as Tailscale, or a reverse proxy with TLS (see [`docs/DOCS.md`](docs/DOCS.md)).
- **Data.** Images go only to your own server and the LLM provider you choose.

Found a vulnerability? Please report it privately, as described in [`SECURITY.md`](SECURITY.md).

<br>

## Docs

| Document | Contents |
|---|---|
| [`docs/DOCS.md`](docs/DOCS.md) | Setup, LLM providers, API reference, security, app, roadmap |

<br>

## Status

Everything listed above is implemented. Not yet fully tested:

- the extension on live manga sites and in Firefox;
- the real LLM APIs across providers;
- the typesetter on a wide range of real pages;
- the series glossary, kept chapters, and the next chapter prepared ahead on a real phone and real comic sites;
- the chapter notification on a real phone (it was checked on an Android 14 emulator).
- the iPhone build on a real iPhone (it was checked in the iOS Simulator).

Issues and pull requests are welcome.

<br>

## Disclaimer

Rawlate is a personal reading tool. It does not host, store, or distribute any comics, and it is not affiliated with, endorsed by, or connected to any comic site, publisher, or author.

**Do not republish translated content.** Everything Rawlate produces (translated pages, chapters, CBZ exports, screenshots, or extracted text) is derived from copyrighted work and is for your own private reading only. You may not:

- upload, post, or share it on any website, scanlation group, forum, social media, chat group, or file-sharing service;
- sell it, monetize it, or use it commercially in any way;
- present it as an official or authorized translation.

The copyright of every comic belongs to its authors and publishers. Follow each site's terms of service, and support creators by reading and buying through official platforms.

You are solely responsible for how you use Rawlate and anything it produces. The authors and contributors of this project accept no liability for misuse.

<br>

## License

[GPL-3.0](LICENSE), following the manga-image-translator engine. The Comic Neue font in `backend/fonts/` is under the [SIL OFL 1.1](backend/fonts/OFL.txt). The license covers the source code only and grants no rights to any comic you translate with it.
