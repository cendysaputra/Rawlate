# Rawlate Documentation

One file for all technical notes: backend, LLM translator, app, security, test results, and future plans.

## 1. Running

Backend:
```bash
cd backend && source .venv/bin/activate
pip install -r engine/requirements.txt -r requirements.txt
cp .env.example .env          # fill in API_KEY and the LLM key
uvicorn app.main:app --host 0.0.0.0 --port 8000
```
With Docker:
```bash
cd backend
docker compose up --build                                                   # CPU
docker compose -f docker-compose.yml -f docker-compose.gpu.yml up --build   # GPU NVIDIA
```
App (needs a development build, not Expo Go):
```bash
cd mobile && npm install
npx expo run:android
```
The phone and the PC must be on the same network. In Settings, fill in the backend address `http://<IP-PC>:8000` and the `API_KEY`.

Engine models (detection, OCR, inpainting) are downloaded automatically to `backend/engine/models` on the first run (several GB). `HF_HUB_DISABLE_XET=1` is set so HuggingFace downloads go over plain HTTPS.

## 2. LLM translator

Code: `app/pipeline/llm_translator.py`, `app/pipeline/prompt.py`, provider selection in `app/config.py`.

- All text on one page is sent in a single request as JSON `[{id, text}]`, in the reading order from the engine.
- The prompt sets a casual style, honorifics (`keep`/`adapt`), and SFX. Skipped SFX are returned as empty strings, so the original text stays in the image.
- Output is validated: valid JSON, with no missing, duplicate, or unknown ids. On failure, the request is repeated with an error note (`LLM_MAX_RETRIES`).
- The last translated lines of the pages before (up to `LLM_CONTEXT_LINES`, default 12, from at most 3 pages back) go along as context, so speakers, pronouns, and tone carry over from page to page. They are never translated again. Pages of a chapter are processed in order, so the lines are there; a page that failed is skipped. The context is not part of the cache key. `0` turns it off.
- The series glossary (SQLite) is inserted into the prompt: only the terms whose source text is on the page, user terms first, at most `GLOSSARY_PROMPT_LIMIT` (default 60).

### Glossary per series

- Every chapter belongs to a series (`Title`). The app sends the series name (its Pustaka folder, or the series in the page title); without one, the server takes it from the chapter name with the same rules as the app (`app/services/series.py`, checked against `shared/fixtures/series/titles.json`). Names are matched ignoring case and spacing, so "solo leveling" and "Solo Leveling" are one series.
- **Learning** (`GLOSSARY_AUTO_LEARN=true`, default): for a page of a series, the LLM also returns the names it used (people, places, groups, techniques). Names whose source is on the page and whose translation was really used are kept as learned terms (`auto: true`). A learned term keeps its first translation, so the next chapters write the name the same way. A term the user saved is never changed; saving a learned term makes it the user's. At most 300 learned terms per series. A bad names list is ignored, never retried.
- The names list only adds a few output tokens, and the per-page filter keeps the prompt short as the glossary grows, so translation speed stays the same.
- Moving chapters between Pustaka folders moves them between series (`PUT /jobs/{id}/title`); moving a whole group merges the series and its glossary (`POST /titles/{id}/merge`).

### Providers and models

| `LLM_PROVIDER` | Protocol | Default base URL |
|---|---|---|
| `claude` (default) | Anthropic Messages | SDK default |
| `openai` | Chat Completions | SDK default, or `LLM_BASE_URL` for another server |
| `openrouter` | Chat Completions | `https://openrouter.ai/api/v1` |
| `gemini` | Chat Completions | `https://generativelanguage.googleapis.com/v1beta/openai/` |
| `deepseek` | Chat Completions | `https://api.deepseek.com` |
| `groq` | Chat Completions | `https://api.groq.com/openai/v1` |
| `mistral` | Chat Completions | `https://api.mistral.ai/v1` |
| `xai` | Chat Completions | `https://api.x.ai/v1` |
| `ollama` | Chat Completions | `http://localhost:11434/v1` (no key) |

`.env` variables:
- `LLM_PROVIDER`, `LLM_MODEL`, `LLM_API_KEY`: the default provider, the model name as that provider names it, and its key.
- `LLM_BASE_URL`: for another OpenAI-compatible server (`LLM_PROVIDER=openai`), or to override the default URL.
- `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENAI_API_BASE`: provider-specific keys. If set, a job may choose that provider even if it is not the default.
- `LLM_ALLOWED_MODELS`: models that may be requested per job (comma-separated). Empty means any model of the configured providers, so anyone with the API key can pick the most expensive one; list the models you want to pay for. `LLM_MODEL` is always allowed.
- `LLM_EFFORT`: Claude only.

The per-job model is set in the app's Settings: `nama-model` (default provider) or `provider:nama-model`, for example `claude:claude-haiku-5-5`. A prefix is treated as a provider only if the name is known, so ids like `llama3:8b` stay intact. Keys and base URLs always come from `.env`; the app cannot send a URL.

Automatic adjustments:
- Claude: requests use adaptive thinking, effort, structured output, and server-side fallback. If the model rejects those parameters (400), the request is repeated in plain form, and plain form is used from then on.
- OpenAI-compatible: uses `response_format=json_object`. If the server rejects it, the request is repeated without it.
- The parser accepts output wrapped in a code fence, `<think>` tags, or an opening sentence.

## 3. Backend API

All endpoints except `/health` require the `X-API-Key` header.

| Endpoint | Function |
|---|---|
| `GET /health` | Server status. Details (LLM, GPU, queue) only with the correct key. |
| `POST /jobs` | Upload images or a CBZ/ZIP, create a job. Form fields include `title`, `source_url`, `next_url`, `stitch`, and `prefetch=true` for a next chapter made ahead (same limits as the other routes: 403 when `PREFETCH_ENABLED=false`, 429 past `PREFETCH_MAX_QUEUED`). |
| `POST /jobs/from-url` | JSON body `{url, source_lang?, honorifics?, translate_sfx?, title?, name?, stitch?, …}`. The server fetches the chapter itself (fallback without the app/extension). Replies 202 with `stage: "fetching"`; a link that was translated before is reused (`reused: true`). |
| `POST /jobs/from-images` | JSON body `{page_url, image_urls[], source_lang?, honorifics?, translate_sfx?, instructions?, font?, model?, title?, name?, stitch?, next_url?, prefetch?}`. The server downloads the images the app already found (Referer = `page_url`), so the phone does not need to upload. Replies 201 like `POST /jobs`; 422 if any image fails to download (the app then uploads them itself). Disabled together with links when `FETCH_MAX_JOBS_PER_HOUR=0`; at most `FETCH_MAX_JOBS_PER_HOUR` such jobs per hour (429 after that, and the app uploads the images itself). `POST /jobs/{id}/pages/from-images` counts once per job per hour. |
| `POST /jobs/{id}/pages` | Add pages to an existing job (image upload). Returns the job + `added[]`: the page number of each image, in file name order. Images already in the job are not added again, so resending is safe. Jobs from webtoon stitching are rejected (409). |
| `POST /jobs/{id}/pages/from-images` | Same, with JSON body `{page_url, image_urls[]}`; the server downloads the images. |
| `GET`/`DELETE /jobs/{id}` | Job details or delete the job. |
| `GET /jobs/{id}/pages/{n}` (+ `/original`, `/text`) | Result, original image, bubble text. |
| `GET /jobs/{id}/pages/{n}/overlay` | Translated text boxes (`w`, `h`, `regions[]` with `box`, `text`, `fg`, `bg`; on textured or gradient backgrounds there is also `cover`, the original text area that gets covered, and `edges`, the colors around it: top, right, bottom, left; `spans` for webtoon strips). 409 if not ready yet. |
| `PUT /jobs/{id}/pages/{n}/text` | Change a bubble's translation, re-render without the LLM. Not used by the app. |
| `POST /jobs/{id}/pages/{n}/retry` | Retry a failed page. |
| `POST /jobs/{id}/font` | Change the font, re-render. |
| `GET /jobs/{id}/download` | Download CBZ. Not used by the app. |
| `GET /library`, `GET /fonts` | Chapter list, font list. |
| `GET /titles`, `GET /titles/{id}/glossary` | Series and their glossary. Entries include `auto` (learned) and `hits`; titles include `learned`. |
| `POST /titles` | JSON `{name, source_lang?}`: create a series, or return the existing one with that name. |
| `PUT /titles/{id}/glossary` | JSON `{source, target, note?}`: add or change one of the user's own glossary entries. |
| `DELETE /titles/{id}/glossary/{source}` | Delete one glossary entry. |
| `DELETE /titles/{id}/glossary` | Forget the learned terms of a series; the user's own stay. |
| `POST /titles/{id}/merge` | JSON `{into}`: move the chapters and terms of a series into another (created if needed). |
| `PUT /jobs/{id}/title` | JSON `{title}`: move a chapter to another series, or none with `null`. |
| `POST /jobs/{id}/open` | JSON `{next_url?}`: the reader opened this chapter; a chapter made ahead gets normal priority. |

- **Queue** (`app/services/worker.py`): one worker reads the queue from SQLite, so the queue survives a restart. One failed page does not stop the other pages.
- **Two stages** (`FAST_OVERLAY=true`, default): the worker first runs detection, OCR, and the LLM for all pages, then saves the text boxes per page (`pages[].overlay: true`). Only after that are pages rendered (inpainting + typeset) using the saved translations, without calling the LLM again. The app's browser places those text boxes over the original image while waiting for the render, then replaces them. Plain bubbles are covered with a box in the bubble's color. Textured backgrounds, gradients, or artwork are covered only in the original text area, with the surrounding color fading at the edges, and the translated text gets an outline. Pages with no text finish in the first stage. The cost: detection and OCR run twice per page. `FAST_OVERLAY=false` goes back to a single stage.
- **Uploads** (`app/services/storage.py`): hidden files and `__MACOSX` are dropped, natural ordering (`1, 2, 10`), limits on size and page count.
- **Cache**: key = image hash + options + font + provider + model. The same page with the same options is not sent to the LLM again. The series glossary is not in the key, because it grows with every chapter: a cached page is reused while the glossary terms that appear on that page are unchanged (`page_terms`), and translated again when one of them changes. Names learned from a page are saved before the page is cached, so they count as part of it. `/health` (with the key) reports `cache`: pages kept, size, and how many pages were reused. Rows whose file is gone are dropped by the hourly cleanup.
- **Same chapter, other link**: `POST /jobs/from-images` answers with the existing job (`reused: true`) when a chapter with exactly the same images in the same order was translated before, e.g. on a mirror site.
- **Webtoon** (`app/services/webtoon.py`): slices of the same width are stitched, then re-cut at panel gaps.
- **Job stage**: `GET /jobs/{id}` and `/library` include `stage` (`fetching`, `downloading`, `translating`, `done`, `failed`) and `fetch_error` (why a link failed, or how many images were skipped).
- **Source URLs** are normalized (no `#fragment`, `utm_*`, or trailing slash; lowercase host) before they are saved and looked up, so the same chapter from the app, the extension, or a link uses the same result. Hash routes (`#/chapter/5`, `#!/chapter/5`) are kept because they mark different chapters. The TS and Python rules are kept identical through `shared/fixtures/urls/normalize.json`.

### Next chapter made ahead (prefetch)

- The app sends the next chapter while the current one is read: `POST /jobs/from-images` (or `/jobs/from-url`) with `prefetch: true`, plus `next_url` (the next chapter link seen on a page) with any new chapter.
- **Priority**: the worker takes a page of a chapter made ahead only when no page of a chapter being read waits, in the text pass and in the render pass. At most the one page already running finishes first, so the reader's own pages keep their speed.
- **Opening it** (`POST /jobs/{id}/open`, or asking for the same link or the same images without `prefetch`) makes it a chapter being read.
- **Limits**: `PREFETCH_ENABLED` (default on; off answers 403), `PREFETCH_MAX_QUEUED` unfinished chapters made ahead at once (default 2; more answers 429). With `DAILY_PAGE_LIMIT`, chapters made ahead wait for the next quota day once `PREFETCH_QUOTA_RESERVE` (default 50) or fewer pages are left; opening one lets it go on. Chapters made ahead and never opened are deleted after `PREFETCH_KEEP_DAYS` (default 7).
- `/health` (with the key) reports `prefetch`: `enabled`, `queued`, `max_queued`. Jobs carry `prefetch` and `next_url`.

### Fetch from a link (`app/services/fetcher/`)

Used by `POST /jobs/from-url` and, for image lists, by `POST /jobs/from-images` (the app and extension send image URLs; the server downloads them). Many sites block datacenter IPs or load images through JavaScript; for those sites the error message suggests the app or the extension.

- `guard.py`: only `http`/`https` on port 80/443, no user:pass, rejects `localhost`/`*.internal`/single-label names. The IP is checked **when the connection is opened** (a custom httpcore network backend), so redirects and DNS rebinding to private IPs, loopback, link-local (cloud metadata), CGNAT, or the Railway private network (IPv6 ULA) are rejected. Proxies from the environment are ignored.
- `client.py`: redirects followed manually (max 5, each target checked again), size limits for HTML (`FETCH_MAX_HTML_MB`) and images, timeout (`FETCH_TIMEOUT_SECONDS`), browser User-Agent (`FETCH_USER_AGENT`), per-job cookies, `Referer` = chapter URL, limited parallel downloads (`FETCH_CONCURRENCY`) with a small delay per host, retry with backoff for 429/5xx, magic bytes check.
- `extract.py`: port of `shared/scan.ts` (lazy attributes, largest `srcset`, `<noscript>`, image URLs in `<script>`, drop logos/ads, largest group of images from the same folder, at least 2). Tested with the same HTML fixtures as the app/extension.
- `runner.py`: one fetch per site at a time; failed images are skipped; the result is handed to the normal pipeline (webtoon stitching → queue). Limit `FETCH_MAX_JOBS_PER_HOUR` (0 = feature off). One link job is limited by `FETCH_TOTAL_SECONDS` (default 300; a site that sends data very slowly does not hold a job forever), and at most `FETCH_PARALLEL_JOBS` link jobs run at the same time (default 2, to save memory). HTML parsing, validation, and saving run in a separate thread so the API stays responsive. A fetch cut off by a restart is marked failed.

### LLM and server quota

- `DAILY_PAGE_LIMIT` (0 = no limit): the number of pages per day sent to the LLM. When it is reached, new pages are **held** (the job stays "Diproses" (Processing), it does not fail) until the quota day changes at `DAILY_RESET_HOUR_UTC` (default 8 = midnight Pacific time, when the free Gemini daily quota resets). The job response includes `quota_wait_until`; the app and the extension show when it resumes. Pages from the cache, pages with no text, and re-renders after an edit are not counted and not held (a page whose result is already in the cache still finishes even when the quota is used up). A manual retry on a page resets the 429 delay count.
- Example: the free Gemini Flash Lite quota (check the number in Google AI Studio) minus a reserve for retries, e.g. `DAILY_PAGE_LIMIT=400` if the quota is 500 requests/day.
- Pages with no text are not sent to the LLM (checked in `LLMTranslator.translate_page`).
- 429 from the LLM: the translator retries several times within one request (5 to 40 seconds). If it still gets 429, the page is **deferred** (back in the queue with the message "Tertunda…" (Deferred)) and retried automatically after 1, 2, 4 … up to 60 minutes; only after 24 attempts is it marked failed.
- `/health` (with the key) reports `quota` (used/limit/reset hour) and `storage` (free disk, `low` if < 500 MB or < 10%, model folder size, whether the models are on the volume). The app (Settings) and the extension (connection test) warn when space is nearly full.
- **Engine model location**: the engine downloads models on first use to `backend/engine/models` (in the image: `/app/engine/models`), which is outside the volume. Every new container (redeploy) downloads them again, and the first page after that is slow. `ENGINE_MODEL_DIR=/app/storage/models` stores them on the Railway volume. The actual size shows in `/health` → `storage.models_mb` after one chapter is translated; move them to the volume if the remaining space on the 5 GB volume is still enough after subtracting that size.

### Engine on Modal GPU (`app/pipeline/modal_engine.py`)

The queue, cache, quota, and storage stay on this server. Each page is sent to a GPU container on Modal that runs detection, OCR, the LLM call, and inpainting, and the result is sent back. There is no separate deploy: the Modal app is started from the server when the first page comes in and stops when the server stops.

1. Sign up at modal.com, then create a token in Settings → API Tokens.
2. Set the server variables (on Railway: the Variables tab, all at once so one redeploy is enough): `ENGINE_BACKEND=modal`, `MODAL_TOKEN_ID`, `MODAL_TOKEN_SECRET`.
3. The first page after that takes long (about 10 minutes) because Modal builds the image, then downloads the models to the Modal volume `rawlate-models`. After that the container starts in seconds and stays up for `MODAL_IDLE_SECONDS` (default 120) after the last page.

- `MODAL_GPU` (default `T4`, the cheapest). Billed per second while the GPU is on; check the Modal dashboard.
- LLM variables (`LLM_*`, `ANTHROPIC_API_KEY`, `OPENAI_*`) are passed to the container as a Modal Secret. `API_KEY` and the Modal token are not sent.
- If Modal cannot be reached (wrong token, outage), pages use the local engine for 5 minutes, then Modal is tried again. `MODAL_FALLBACK_LOCAL=false` makes the page fail instead.
- Errors in the page itself (bad LLM JSON, 429) do not trigger the fallback; they show as `EngineError: …` or are deferred as usual.
- `/health` (with the key) → `engine.backend` shows `modal` or `local`.
- Back to CPU: `ENGINE_BACKEND=local`.

### Size and storage

- Translation results are stored as WebP (`RESULT_FORMAT=webp`, `RESULT_QUALITY=90`), roughly a third of the PNG size. Other options: `jpeg`, or `png` for results without lossy compression.
- The result resolution is always the same as the original image (width × height in pixels); compression only changes the file size. Strips taller than 16,383 px use JPEG automatically.
- Re-stitched webtoon slices are stored as JPEG if the source is JPEG/WebP.
- Deleting a chapter also deletes cache files not used by other chapters.
- `JOB_RETENTION_DAYS=30` automatically deletes chapters that are finished and unchanged for 30 days. Default `0` (never deleted).
- Images are served with `Cache-Control: immutable` (versioned URLs), so the app does not download the same page again.
- App: temporary files are cleaned when the app opens; Settings → Storage → **Hapus cache gambar** (Clear image cache).
- App translation cache (`src/lib/chapterCache.ts`): result images the browser shows are kept per chapter in the phone's cache folder, up to 100 MB, 300 MB (default) or 1 GB; the chapters used longest ago go first, never the one just read. The reader uses those files too. Deleting a chapter, or **Hapus terjemahan di HP**, removes them.
- The Android release build uses minify + shrink resources. For a smaller personal APK, build a single architecture: `npx expo run:android --variant release -- -PreactNativeArchitectures=arm64-v8a`.

## 4. Security

- `app/security.py` (`ApiGuard`) checks the key before the body is read, so uploads without a key are never written to disk.
- Keys are compared in constant time. An empty key or one still set to the example value is rejected (503).
- Too many wrong keys from one client (`AUTH_MAX_FAILURES` per 5 minutes) are blocked temporarily (429). The key is checked first, so a request with the right key is never blocked, even when a stranger shares the client's address. The limit only slows guessing; a long random `API_KEY` (`openssl rand -hex 32`) is what keeps the server safe.
- Behind a proxy, the client address comes from `X-Forwarded-For`: the Docker image starts uvicorn with `--proxy-headers`. On Railway the entrypoint sets `FORWARDED_ALLOW_IPS=*`, because every request passes Railway's proxy. Anywhere else it stays unset (uvicorn then trusts `127.0.0.1` only), so a client that reaches port 8000 directly (e.g. `docker compose` on a LAN) cannot choose its own address for the limit. Behind another proxy, set `FORWARDED_ALLOW_IPS` to its address. Without Docker, add `--proxy-headers --forwarded-allow-ips '*'` to the uvicorn command only when it runs behind a proxy.
- Request size is limited while streaming: `MAX_UPLOAD_MB` for uploads (`POST /jobs` and `POST /jobs/{id}/pages`), 1 MB for other endpoints.
- The app uploads in batches, 8 files per request to the same job, and repeats requests whose connection dropped once the server answers again (max 3 times). CBZ/ZIP and stitched webtoons are still one request.
- Only JPEG/PNG/WEBP/BMP/GIF (and AVIF if Pillow supports it) are decoded; the pixel limit and the archive extraction limit apply to the whole upload.
- Each page may have at most `MAX_IMAGE_MEGAPIXELS` million pixels (default 50, e.g. a 1,000 × 50,000 px strip), read from the image header before anything is decoded; bigger pages are rejected (422, `Image too large`). Webtoon stitching decodes at most `MAX_STITCH_MEGAPIXELS` million pixels at once (default 100); a longer chapter is stitched in consecutive parts, so a part boundary falls between two original slices.
- `/docs` and `/openapi.json` are off unless `ENABLE_DOCS=true`.
- The Docker image runs the server as the unprivileged user `rawlate`. `backend/entrypoint.py` starts as root, hands the storage folder, the engine model folder (`ENGINE_MODEL_DIR`), `engine/result` and the SQLite folder to that user (so volumes written by older root containers keep working; the first start after the update may take a little longer on a big volume), then drops root and sets `HOME=/home/rawlate` for model caches. If a folder cannot be handed over (e.g. a read-only mount), it logs why and keeps running as root. `RAWLATE_RUN_AS_ROOT=1` skips the switch.
- The backend API key never reaches site pages in the WebView or the extension's content script; messages from the page are validated before use.
- `CORS_ORIGINS` (default `*`) only matters for the web version of the app: the phone app and the extension's background page are not limited by CORS. With `*`, any web page can send requests, but they still need the API key. Set it to your web app's origin, or leave it empty (CORS off) if you don't use the web version.
- Do not expose the backend to the internet without HTTPS. Use a VPN (e.g. Tailscale) or a reverse proxy with TLS.

## 5. App (`mobile/`)

Expo SDK 58, expo-router, TypeScript.

| Screen | Contents |
|---|---|
| Browser (start) | URL bar, history, bookmarks, popular sites; WebView with the **Terjemahkan halaman ini** (Translate this page) button. Web version: paste a chapter link, the server fetches it (`POST /jobs/from-url`). |
| Library | All chapters, filter Diproses/Selesai/Offline (Processing/Done/Offline). Grouped by series (chapter markers such as `Chapter 12`, `Ep. 5`, `12화` are dropped from the title); long-press a chapter or use a group's `…` menu to move or merge into folders kept on the device. The `…` menu also opens the series glossary (**Glosarium seri**). A folder is also a series on the server: moving chapters moves them to the folder's series, and moving a whole group merges its glossary into the folder's. A series with the folder's name joins the folder. |
| Upload | Gallery or files, language, honorifics, SFX, webtoon stitching, title, instructions, font. |
| Settings | Server URL, API key, LLM model, translation defaults, reader mode, browser ad blocking, glossary (learned names are marked **Otomatis**; **Pakai** keeps one as the user's own, **Lupakan** forgets them all). |
| Chapter | Per-page progress, retry, read, save offline, change font, delete. |
| Reader | Webtoon, manga (right→left), book (left→right), zoom, original/translation toggle. |

How the browser works:
1. The script (`src/lib/browserScript.ts`, built from `shared/scan.ts`) scrolls the page so lazy-load images load, then collects the chapter images. It scrolls the window and the largest scroll box in the page (vertical or sideways, including right-to-left; scroll snapping is switched off meanwhile). At each step it waits for on-screen images that still show a spinner (up to 3 s each), and pages the site unloads off screen are put back from the URL they loaded with. Pages laid out side by side are ordered by DOM order. Page-by-page viewers that show a `3/50` counter and only keep a few canvases (e.g. the pixiv store's PUBLUS reader) are turned through every page with the arrow keys at scan time; a copy of each page is sent, the reader ends back on its page, and each translation is drawn onto the screen whenever its page is shown.
2. If the URL was translated before, the old result is used. When every page of that chapter is still on the phone (Settings > Penyimpanan > **Simpan terjemahan di HP**, on by default), the translation is drawn from the phone at once, before the server is woken up; a small phone icon on the bottom bar shows it. The app then checks the job with the server in the background and redraws pages that were rendered again since.
3. If not, the app downloads the images with the page's `Referer` header. If that is refused, the bytes are taken from inside the page. The images are sent to the backend as a `source=browser` job, with the series (its Pustaka folder, or the series in the page title) for the glossary.
4. Each finished page replaces the image on the site right away. **Lihat asli** (View original) restores it.
5. For sliced webtoons, the results are inserted after all pages finish.
6. **Next chapter** (Settings > **Siapkan chapter berikutnya**, on by default): once every page of the chapter on screen has its text, the app sends the next chapter link the scan found. It reads that page's HTML itself (`src/lib/nextChapter.ts`, the shared static extraction) and lets the server download the images, or asks the server to fetch the page (`src/lib/prefetchChapter.ts`). The server translates it only when nothing being read waits. The next button shows an hourglass while it is prepared and lights up once its text is ready; on that chapter the main button reads **Terjemahan siap**. The reader shows a next button too, and prepares the next chapter two pages before the end. Chapters made ahead carry a **disiapkan** badge in Pustaka until opened.

Page text (`src/lib/pageTranslate.ts`, `src/lib/usePageTranslate.ts`): the **文A** button in the address bar puts the page's own text (titles, menus, buttons, chapter lists, search placeholders) in Indonesian through Google Translate's free web endpoint, called from the phone. It never goes through the Rawlate server or its LLM, so comic translation speed and the LLM quota are untouched. Text on screen goes first, up to 100 texts per request, two requests at a time; results are cached for the app run. Text the site adds later (menus that open, lists that load) is translated as it appears. Images, Rawlate's text boxes, scripts, code, fields being typed in and `translate="no"` parts are left alone, and the page title is kept, so chapter names and series stay as the site wrote them; the next chapter link is found from the original text. It keeps translating while you stay on the same site; another site starts in its own language. Tap **文A** again for the original text. That endpoint is not an official API: when Google limits it (HTTP 429), the text done so far stays, a notice says so, and the app waits a minute before asking again.

Chapter notification (`src/lib/notify.ts`, `src/lib/watchedJobs.ts`, on by default, **Beri tahu saat chapter selesai** in Settings): a chapter sent from the browser or the upload tab is remembered until it ends. While one is waiting, a background task (`expo-background-task`) asks the server and shows a local notification when the chapter is done or failed; tapping it opens the chapter. Android runs such a task every 15 minutes at the earliest and later when saving battery, so the notification can come a while after the chapter is done. There is no push service (that would need a Firebase project). Chapters seen to end in the app, chapters made ahead, and chapters older than 48 hours give no notification. The task is defined in `index.ts`, the app entry, because the system can start the app only to run it.

New versions (`src/lib/updates.ts`, `src/lib/useUpdate.ts`, Android only): at most every 6 hours the app reads the public list of GitHub Releases and offers the newest `.apk` on the home screen and at the bottom of Settings. The version comes from the file name, so an APK must be attached as `rawlate-<version>.apk` to a published release (not a draft or prerelease). The request carries no key and nothing about the user.

Ad blocking (`src/lib/adblock.ts`, on by default, **Blokir iklan** in Settings): pop-ups and moves to another site need a tap on a link, known ad hosts and `intent://` or store links are stopped, ad slots are hidden, and ad scripts and frames do not load. A notice offers to open a blocked page anyway. It does not touch `fetch` or images, so scanning and translating are unchanged.
6. **Paged viewers** (manga that you swipe or click to change pages): after translation starts, the script watches the images on screen. Newly shown pages are sent automatically to the same job (`POST /jobs/{id}/pages`) and replaced in place, as long as the page address stays the same (query and hash may change). Pages already opened are not sent again. Viewers that redraw on one shared canvas are not detected yet.
7. Pages laid out in one row are ordered from the right if the viewer is `direction: rtl`.

Images or CBZ files shared from other apps go to the Upload screen; links open in the Browser. This is Android only: the iOS share extension needs an App Group, which a free Apple ID cannot sign, so it is turned off on iOS.


Translation results do not leave the app: screenshots, screen recording, and the recent apps preview are blocked (`expo-screen-capture`; Android and iOS 13+), the app has no download or share button, and translated images in the Browser cannot be saved with a long press. Offline copies are kept in the app's private storage. This does not apply to the extension, because browsers cannot block screenshots.

When the app opens, the splash screen shows the logo (`expo-splash-screen`, `assets/splash.png`) until the first screen is ready.

Personal APK build (the built-in browser and screenshot blocking need a native build, they do not work in Expo Go):

```bash
cd mobile
npx eas-cli@latest login                                 # once, with your own Expo account
npx eas-cli@latest build -p android --profile preview    # APK, download it from the link shown
# or locally (needs Android SDK + JDK 17): npx expo run:android --variant release
```

To publish a version: raise the version in `mobile/app.json` (`version`, `versionCode`) and `mobile/package.json`, run **Android APK** in GitHub Actions, then run **Release** with that run's ID and the notes. It checks the version and that the APK has the same signing key as the last release, builds the extension zips, and publishes the tag `v<version>`. Do not create the release by hand as well: a tag can only have one release.

Install the APK on the phone (allow "install from unknown sources"), open Settings, fill in the server address and API key.

iPhone (`.github/workflows/ios-ipa.yml`): run **iOS IPA** in GitHub Actions. It builds an unsigned `rawlate-<version>.ipa` on a macOS runner (no Mac, Apple Developer account or Expo quota needed) and also opens the app in the iOS Simulator to check that it starts. The IPA is signed when it is installed, for example with [Sideloadly](https://sideloadly.io) and a free Apple ID:

1. On a Windows PC, install iTunes and iCloud from apple.com (not the Microsoft Store versions) and Sideloadly.
2. Download the `rawlate-<version>-b<build>-ipa` artifact from the workflow run and unzip it.
3. Connect the iPhone with a cable, trust the computer, drop the `.ipa` into Sideloadly, enter your Apple ID and press Start.
4. On the iPhone, allow the app under Settings > General > VPN & Device Management, and turn on Developer Mode (Settings > Privacy & Security) on iOS 16 or later.

With a free Apple ID the app stops opening after 7 days and has to be installed again the same way; installing over it keeps the app's data. Sharing images into the app and the new version notice are Android only.

The scan logic is shared by the app and the extension: `shared/scan.ts`. After changing it, run `npm run build:scan` in `mobile/` (regenerates `src/lib/scanRuntime.generated.ts`); `npm test` fails if that file is stale. Site pattern fixtures are in `shared/fixtures/`.

## 5a. Browser extension (`extension/`)

Manifest V3, TypeScript, built with esbuild. One source for Chrome/Edge and Firefox.

```bash
cd extension && npm install
npm run build        # dist/chrome and dist/firefox
npm run typecheck && npm test
```

Install in Chrome/Edge (personal, no Web Store):
1. Open `chrome://extensions`, turn on **Developer mode**.
2. **Load unpacked** → choose `extension/dist/chrome`.
3. The Settings page opens automatically: fill in the server address (e.g. the Railway URL) and API key, press **Simpan** (Save). Chrome asks for permission to the server address; allow it. The message "Terhubung · provider model" (Connected · provider model) means it is ready.
4. After running `npm run build` again, press the extension's reload button in `chrome://extensions`.

Install in Firefox (desktop and Android), personally through AMO *unlisted* (not shown in the store):
1. Create an API key at addons.mozilla.org → Developer Hub → *Manage API Keys* (once).
2. `cd extension && npm run build:firefox`, then
   `WEB_EXT_API_KEY=... WEB_EXT_API_SECRET=... npm run sign:firefox` (do not keep these keys in the repo). The result is a `.xpi` in `dist/signed/`.
3. Desktop: `about:addons` → gear icon → *Install Add-on From File…* → choose the `.xpi`.
4. Android (Firefox 128+): *Settings → About Firefox*, tap the logo 5 times to turn on the debug menu, then *Settings → Install add-on from file* and choose the `.xpi` copied to the phone.
5. Quick test without signing (desktop, gone when the browser closes): `about:debugging` → *This Firefox* → *Load Temporary Add-on* → `dist/firefox/manifest.json`.

In Firefox, results are applied as `data:` URLs (Firefox pages cannot load `blob:` URLs created by a content script).

Usage:
- Open a chapter, click the Rawlate icon → **Terjemahkan halaman ini**. The floating button at the bottom right shows progress, **Lihat asli**/**Tampilkan terjemahan** (Show translation), and **Chapter berikutnya** (Next chapter) if its link is found.
- **Otomatis di situs ini** (Automatic on this site, in the popup) asks for permission for that site only. After that, a page on that site starts translating about 1.5 seconds after it opens when its address or title looks like a chapter and it has at least 3 chapter images; other pages are left alone.
- If the images are on another host that refuses the request, the popup shows **Izinkan gambar dari …** (Allow images from …); click it, and the translation is repeated. The **Izinkan semua situs** (Allow all sites) option is in Settings (optional).
- **Judul seri** (Series title) in the popup is saved per site and used for the glossary.
- A sleeping Railway server: the extension waits up to 90 seconds with the status "Server sedang bangun…" (Server is waking up…).

How it works and security:
- The content script is injected only when the button is pressed (`activeTab`) or on sites chosen for auto mode; there is no permanent `<all_urls>` permission.
- The API key is read only by the background (service worker). The content script never reads it; results are sent to the page as images and applied as `blob:` URLs.
- The background downloads images with the page's `Referer` (session `declarativeNetRequest` rules, only for extension requests). If that fails, images are taken from inside the page (fetch with the page's cookies, then canvas). Images that still fail are skipped.
- Messages from the content script are validated (type, size, only `http(s)` and `data:` URLs).
- Next chapter in the background (option, off by default): after a chapter finishes and the tab is being viewed, the next chapter's HTML is fetched once, images are extracted without rendering (`extractImageUrlsFromHtml`), then sent as a job made ahead (`prefetch=true`), so it waits behind chapters being read. When it is opened, the result is reused and the job gets normal priority.

End-to-end test (backend with a fake processor, test site with hotlink protection, Chromium from Playwright):

```bash
pip install playwright && playwright install chromium   # once
cd extension && npm run build && cd ..
backend/.venv/Scripts/python extension/e2e/run_e2e.py   # Linux/macOS: backend/.venv/bin/python
```

## 6. Test notes

Unit tests: `python -m pytest` in `backend/` (needs the `engine` submodule and OpenCV for the typesetter tests), `npm test` in `mobile/` and `extension/` (Node 22+).

- Engine on a 4-core CPU: about 17 seconds per Japanese page (synthetic sample). The 48px OCR is accurate for Japanese and Korean; `mocr` is not suitable for Korean.
- The engine's built-in translator (NLLB) has low quality and skips Korean text; that is why the LLM is used.
- The engine's built-in renderer makes Latin text vertical; horizontal direction and a custom typesetter (`app/pipeline/typeset.py`) are used instead.

Already tested automatically (without a device):
- Chrome extension end-to-end with a fake backend and a hotlink-protected test site (`extension/e2e/run_e2e.py`): scan, download with Referer, AVIF conversion, image replacement, Lihat asli, API key not exposed to the page;
- server link fetch: paste link → server fetches → chapter done; internal links rejected;
- Android bundle (`npx expo export --platform android`).

Not yet tested:
- the app on a real phone (native WebView, share, offline, gestures);
- the extension on real manga sites, on Firefox desktop/Android, and AMO signing;
- the paste-link path against real sites from a Railway IP;
- real LLM APIs (tests use a fake client);
- the Docker build;
- real manga pages and GPU.

## 7. Future plans

Not done yet.

### Google login
Goal: per-account access when the backend is exposed to the internet.
- Backend: verify Google ID tokens (`google-auth`), `ALLOWED_EMAILS` in `.env`, its own revocable session tokens; `X-API-Key` stays as a local option.
- App: sign-in button (`@react-native-google-signin/google-signin`), token in `expo-secure-store`, never passed to the WebView.
- Prepared by the owner: Google Cloud project, OAuth consent screen (External, Testing), Android/iOS/Web Client IDs.

### Hosting: Oracle Cloud Always Free
- ARM Ampere A1 VM (up to 4 OCPU / 24 GB), does not sleep. The backend needs about 3 to 6 GB RAM.
- Dockerfile adjusted for aarch64; HTTPS through Caddy + a free domain; firewall only 80/443 + SSH.
- Google login is set up before the backend is exposed to the internet.
- Fallback: Hugging Face Spaces (sleeps when not in use). Free Railway and Render are not enough.
