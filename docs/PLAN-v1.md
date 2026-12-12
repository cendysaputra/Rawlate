# PLAN: Personal Manga Translator

A personal app to translate manga/manhwa/manhua into Indonesian, with an LLM as the translation engine. For my own use only: no public account system, payments, or large scale.

---

## 1. Goals

- Input: page images (JPG/PNG/WEBP), chapter archives (CBZ/ZIP), and later web pages directly.
- Output: the same pages with the text in the bubbles replaced by the Indonesian translation.
- Source languages: Japanese, Korean, Chinese, English.
- Access from the phone (Android/iOS) through an Expo app.

## 2. Architecture

```
[Expo App (phone)] --HTTP--> [Backend FastAPI]  -->  [Translation pipeline]
                                   |                      |
                                   |                      +--> Bubble detection (comic-text-detector)
                                   |                      +--> OCR (manga-ocr / PaddleOCR)
                                   |                      +--> Translation (LLM API: Claude/OpenAI)
                                   |                      +--> Inpainting (LaMa / white fill)
                                   |                      +--> Typesetting (text render)
                                   |
                                   +--> Local storage (results + cache) + SQLite (library, bookmarks)
```

### Key decisions
- **Pipeline base:** use the open source project `manga-image-translator` (zyddnys/manga-image-translator) as the engine; do not build detection/OCR/inpainting from scratch.
- **Backend:** Python + FastAPI, wrapping the engine above and adding endpoints, a job queue, and a cache.
- **LLM:** through an API (Claude or OpenAI-compatible). If the engine does not support Claude directly yet, add a custom translator module.
- **Hosting:** my own PC (faster with an NVIDIA GPU) or a VPS (DigitalOcean). Access from the phone through Tailscale/Cloudflare Tunnel so no port has to be opened to the public.
- **Mobile:** Expo (React Native) + TypeScript.

## 3. Repo Structure

```
manga-translator/
├── backend/
│   ├── app/
│   │   ├── main.py            # FastAPI entry
│   │   ├── routes/            # jobs, library, health
│   │   ├── pipeline/          # engine wrapper + custom LLM translator
│   │   ├── services/          # cache, storage, queue
│   │   └── models.py          # SQLite (SQLModel)
│   ├── engine/                # manga-image-translator (submodule)
│   ├── storage/               # input, output, cache
│   ├── .env.example
│   ├── requirements.txt
│   └── Dockerfile
├── mobile/                    # Expo app
│   ├── app/                   # expo-router screens
│   ├── components/
│   ├── lib/api.ts
│   └── app.json
├── PLAN.md
└── CLAUDE.md                  # working rules for Claude Code
```

## 4. API Contract (v1)

| Method | Endpoint | Function |
|---|---|---|
| GET | `/health` | Check the server is up + GPU status |
| POST | `/jobs` | Upload images/CBZ + options (source language, target, LLM model). Returns `job_id` |
| GET | `/jobs/{id}` | Status (`queued`, `processing`, `done`, `failed`) + progress per page |
| GET | `/jobs/{id}/pages/{n}` | Translated image of page n |
| GET | `/jobs/{id}/pages/{n}/original` | Original image |
| GET | `/jobs/{id}/pages/{n}/text` | JSON of OCR text + translation per bubble |
| GET | `/library` | List of translated chapters |
| DELETE | `/jobs/{id}` | Delete job + files |

Authentication: one static API key in a header (`X-API-Key`), enough for personal use.

## 5. Work Phases

### Phase 0: Setup & engine test (1 to 2 days)
- [x] Clone `manga-image-translator` as a submodule, run it per its README.
- [x] Test 5 to 10 pages (Japanese & Korean) with the built-in translator. _(5 synthetic pages; see docs/DOCS.md)_
- [x] Note detection and OCR quality and processing time per page (CPU vs GPU).

### Phase 1: LLM translator (1 to 2 days)
- [x] Build a custom translator that calls the Claude API (or OpenAI-compatible).
- [x] Send **all the text of one page at once** in one request, in reading order, so the context stays consistent.
- [x] System prompt: casual/natural language style, keep honorifics (-san, -kun) or replace them (configurable), do not translate SFX unless asked.
- [x] Structured JSON output (`[{id, translation}]`), with validation and retry if the format is broken.
- [x] Glossary per title (character names, terms) stored in SQLite and inserted into the prompt.

### Phase 2: FastAPI backend (2 to 3 days)
- [x] Endpoints per the table in section 4.
- [x] Simple job queue (asyncio + single worker, or RQ/Celery if needed).
- [x] Extract CBZ/ZIP, sort pages naturally (1, 2, 10, not 1, 10, 2).
- [x] Cache based on image hash, so the same page is not translated twice.
- [x] Dockerfile (+ GPU option). _(build could not be tested in the sandbox: the proxy blocks apt)_

### Phase 3: Expo mobile app (3 to 5 days)
- [x] **Library** screen: list of chapters.
- [x] **Upload** screen: pick images/CBZ (expo-document-picker / image-picker), pick the source language.
- [x] **Progress** screen: poll the job status.
- [x] **Reader** screen: vertical mode (webtoon) and horizontal RTL (manga), pinch-zoom, original/translation toggle.
- [x] Settings: server URL, API key, default language, LLM model.
- [x] Share intent: send images from other apps straight to this app.

### Phase 4: Quality improvements (optional)
- [x] Edit translations per bubble manually from the reader, then re-render.
- [x] Pick a comic font (e.g. Anime Ace, Wild Words, or a similar free font).
- [x] Download for offline reading.

### Phase 5: In-app browser (optional, most complex)
- [x] WebView in the app + an injected script to detect the chapter page's `<img>`.
- [x] Send URLs/images to the backend, then replace the images in the WebView with the results.
- [x] Handle lazy-load, sliced images (sliced webtoon), and hotlink protection (fetch images through the app, not through the server).

## 6. Cost Estimate

- With local OCR, only text is sent to the LLM: roughly a few hundred to ~1,500 tokens per page (input + output), so the cost is low for personal use.
- Using a vision LLM for OCR (sending images) raises the cost significantly. Use it only as a fallback when local OCR fails.
- Server: my own PC is free; on a VPS without a GPU, processing is slow (can be tens of seconds per page).

## 7. Risks & Notes

- **OCR quality** for slanted fonts, vertical Japanese text, and text outside bubbles can be poor, so a "lewati teks di luar balon" toggle is needed.
- **Typesetting** small bubbles with long translations (Indonesian tends to be longer than Japanese) needs font auto-shrink and hyphenation.
- **LLM API rate limits**, so retry with backoff is needed.
- **Personal use only**, so do not publish or share the translations (copyright).

## 8. Initial Prompt for Claude Code

```
Read PLAN.md in the repo root. We start with Phase 0.

1. Add zyddnys/manga-image-translator as a git submodule in backend/engine.
2. Read that engine's README, then set up a Python environment (venv) and
   install its dependencies following its official instructions.
3. Create the script backend/scripts/test_engine.py that translates every image in
   backend/storage/samples/ into backend/storage/samples_out/ with the engine's
   built-in translator, and logs the processing time per page.
4. Create CLAUDE.md with the working rules: Python 3.11+, type hints, FastAPI,
   configuration through .env, never commit API keys, code must be complete (not snippets).

Do not move on to Phase 1 until I confirm the Phase 0 test results.
```
