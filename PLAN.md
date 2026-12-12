# PLAN: Translate Directly in the Browser

Rawlate v2 plan. The v1 plan (Phases 0 to 5, all done) moved to [`docs/PLAN-v1.md`](docs/PLAN-v1.md).

v2 goal: open a chapter in the browser as usual, and its images are replaced by the translation right on that page. No need to download images first, no need to switch apps. The pattern is the same as the common browser-based manga translators (in-app browser on the phone + browser extension on desktop), but it uses Rawlate's own backend on Railway.

Still for personal use: one user, no public accounts, translations are not shared, the extension is not published to any store.

---

## 1. Current state

| Path | How it works | Limits |
|---|---|---|
| Upload (`upload.tsx`) | Pick images/CBZ/ZIP → `POST /jobs` → read in Library | Images must be on the device first |
| In-app browser, phone app (`index.tsx` + `lib/browserScript.ts`) | WebView opens the site, the script scrolls the page and collects `<img>`, the app downloads the images with `Referer`, `POST /jobs` (`source=browser`), then the images on the page are replaced with the results | **Built, never tried on a real phone.** Needs an APK (development/preview build), does not run in Expo Go |
| Web version (lang.cendys.com) | Links only open in a new tab | **Translates nothing.** A web page cannot read or change another site's page (cross-origin rules) |

Conclusion: the "by browser" model already exists in the phone app; it only needs to be installed and tested. What is missing is a version for desktop/web browsers, and that is only possible through a **browser extension** (or a backend that fetches the page itself as a fallback).

Server state: Docker backend on Railway (Hobby, CPU, sleep mode on, 5 GB volume at `/app/storage`), LLM Gemini Flash Lite free tier, web front end on Cloudflare Pages.

## 2. Three paths, one backend

```
A. Android app  ── WebView + injected script ┐
B. Ekstensi     ── content script ───────────┼──▶ Backend Railway: POST /jobs (source=browser)
   (Chrome/Firefox)                          │       queue → engine → LLM → typesetter
C. Paste link   ── backend fetches the page ─┘       result ──▶ image replaced on the page / Library
   (lang.cendys.com, fallback)
```

Same principle for A and B: **images are fetched by the user's browser**, not by the server. The browser already has the cookies and `Referer`, and passes the site's checks; a server in a datacenter is often blocked. The server only receives images and returns results.

Priority order: B (Cendi reads on desktop more often) → A (the code exists, it only needs installing and testing) → C (fallback for the web without the extension).

## 3. User flow (target)

1. Open the site and chapter in the app's in-app browser (A) or in Chrome/Firefox with the Rawlate extension (B).
2. If the site is marked "terjemah otomatis", scanning starts right away. If not, press the **Terjemahkan** button (bottom bar in the app, extension icon/floating button on desktop).
3. The page scrolls automatically so lazy-load images load, and the chapter images are collected and sent.
4. Each finished page immediately replaces its original image on the site. Progress is visible (e.g. "Menerjemahkan 7/32").
5. **Lihat asli** restores the original images; press again to go back to the translation.
6. If that URL was translated before, the old result is used without calling the LLM.
7. Every chapter still goes into Library (offline, CBZ, bubble editing, glossary).
8. On lang.cendys.com without the extension: paste a link → the backend tries to fetch the chapter itself (C). If the site blocks it, a clear message + a suggestion to use the app/extension.

## 4. Path A: Android app (in-app browser)

The code exists; the work is installing, testing, and tidying up.

- Build a personal APK through EAS (`eas build -p android --profile preview`) or `npx expo run:android --variant release`, then install it manually (sideload).
- Test on the phone with the sites Cendi uses: lazy-load scanning, download with `Referer`, fallback that takes the bytes from inside the page, image replacement, sliced webtoons.
- Note and fix what fails per site (image selector, ad images getting picked up, page order).
- Small additions:
  - "Server sedang bangun…" when `/health` is slow (Railway sleep mode);
  - a list of "terjemah otomatis" sites (there is an auto/manual button now, make it per domain);
  - a **Chapter berikutnya** button if its link is detected on the page.
- iOS is not included for now (needs an Apple Developer account to install builds).

## 5. Path B: Browser extension

New folder `extension/` (TypeScript, Manifest V3, built with esbuild/Vite). Target: Chrome/Edge desktop, then Firefox (desktop and Android, since Firefox Android supports extensions).

### 5.1 Components

| Part | Job |
|---|---|
| Content script | Injected into the chapter page. Scans and scrolls (port of `browserScript.ts`), collects images, replaces image `src` with the result, small floating button + progress indicator |
| Background (service worker) | The only part that holds the server URL and API key. Downloads images, calls the backend, polls the job, fetches results as blobs and sends them to the content script |
| Popup | Terjemahkan button, Lihat asli, status, "terjemah otomatis di situs ini" |
| Options | Server URL, API key, source language, honorifics, SFX, font, model, title/glossary |

### 5.2 Fetching images

1. Try `fetch` from the background with host permission for that site (passes CORS). `Referer` is set through a `declarativeNetRequest` rule only for extension requests.
2. If refused (strict hotlink protection), fetch from inside the page: `fetch` in the content script with the page's cookies, or draw an already displayed image onto a canvas (only works if the image is not "tainted").
3. Images that fail to load are marked and skipped; the chapter still goes on.

### 5.3 Extension security

- The API key lives only in the extension's own `chrome.storage.local` and is used by the background. It never reaches the page or the content script.
- Messages from the content script are validated (type, size, only `http(s)`/`data:` URLs), same as the app.
- Minimal permissions: `activeTab` + optional host permissions requested per site on first use, not a permanent `<all_urls>`. The backend host gets a fixed permission so it does not hit CORS.
- Translations are inserted as `blob:` URLs; site code cannot use the key to call the backend.

### 5.4 Sharing code with the app

- The image scan/filter logic moves to a shared module (`shared/scan.ts`) used by `browserScript.ts` (turned into a string at build time) and by the content script, so a fix for one site applies in both places.
- API types (`types.ts`) and the client (`api.ts`) are reused where possible.

### 5.5 Distribution

- Personal only: Chrome "Load unpacked" (developer mode), Firefox through *unlisted* AMO signing (not shown in the store).
- Not published on the Chrome Web Store / public AMO.

## 6. Path C: Backend fetches from a link (fallback)

For lang.cendys.com when the extension is not available (e.g. Chrome Android). Many sites will block datacenter IPs, so this is a fallback, not the main path.

### 6.1 Endpoints

| Method | Endpoint | Function |
|---|---|---|
| POST | `/jobs/from-url` | JSON body: `url`, translation options, `title?`, `stitch?`. Replies right away with `job_id` at stage `fetching` |
| GET | `/jobs/{id}` | Adds `stage` (`fetching`, `downloading`, `translating`, `done`, `failed`) and `fetch_error` |

The job uses `source="link"`. `Page` is created after the images are downloaded, so the old worker does not change. New columns are added with `ALTER TABLE` at startup.

### 6.2 Fetcher (`app/services/fetcher/`)

1. **SSRF protection (required):** only `http`/`https` on ports 80/443; resolve DNS first and reject private, loopback, link-local, cloud metadata, and Railway internal network IPs; every redirect is checked again (max 5); size limits on HTML and images; timeouts.
2. Fetch HTML with `httpx`, a normal browser User-Agent, a cookie jar per job.
3. Extract images with the same logic as the Python version of `shared/scan.ts`: `src`, lazy attributes (`data-src`, `data-lazy-src`, `data-original`, `data-cfsrc`, …), largest `srcset`, `<noscript>`, image URLs in JSON inside `<script>`; drop logos/ads/icons; pick the largest group of similar images; at least 2 images.
4. Limited parallel downloads with `Referer` = chapter URL, retry with backoff, magic bytes check.
5. Hand off to the old pipeline (`collect_pages` → `stitch_webtoon` → worker).
6. One fetch per domain at a time with a small delay. Limit on link jobs per hour (e.g. 30).

A headless browser (Playwright) is left out on purpose: it adds hundreds of MB of image size and RAM on Railway, while paths A/B already use a real browser.

## 7. Cache and reuse

- The existing image cache (hash + options + model) applies to all paths.
- URLs are normalized (drop `#fragment`, `utm_*`, trailing slash) before being checked against `source_url`, so opening the same chapter from the app or the extension uses the same result.
- Original images are stored on the server, so "Lihat asli" in Library still works even if the site deletes the chapter.

## 8. Quota and cost

- **LLM (Gemini Flash Lite, free tier):** one request per page, plus retries if the JSON is broken. The free tier's daily quota is limited (check the exact number in Google AI Studio). Example: if the quota is 500 requests/day and one chapter is about 40 to 60 pages, that is roughly 8 to 12 chapters per day.
  - `.env` `DAILY_PAGE_LIMIT` (0 = no limit). When reached, the job is held, not failed.
  - Pages that get a 429 from the LLM are marked "tertunda" and retried automatically.
  - Pages without text are not sent to the LLM (check first whether it already works that way).
  - Auto-translate only for chosen sites, so the quota is not spent on pages that are only glanced at.
- **Railway:** CPU and RAM are paid by usage. Need to check whether waking from sleep or a redeploy makes the engine models (several GB) download again; if so, consider storing them on the volume after measuring their size (volume max 5 GB).
- **Storage:** `JOB_RETENTION_DAYS=14` is already active; `/health` reports free space, and the app/extension warns when it is nearly full.

## 9. Risks

| Risk | Impact | Handling |
|---|---|---|
| Site structure changes | Scanning fails | Shared scan module + HTML fixtures per site + a "laporkan gagal" button that logs the domain |
| Hotlink protection / anti-bot | Images not fetched | Fetch from inside the page (A/B); path C is only a fallback; no attempt to break CAPTCHAs or heavy protection |
| Scrambled/canvas images | Garbled results | Out of scope; detect and show a message |
| Free LLM quota runs out | Queue held | `DAILY_PAGE_LIMIT`, pending status, cache, auto only on chosen sites |
| Extension carries the API key | Key leaks to the site | Key only in the background, never in the page |
| Site terms of service and copyright | Legal risk | Personal reading only, no sharing of results, no crawling (only opened chapters), extension not published |
| Backend open on the internet | Abuse | API key + rate limit + SSRF guard; Google Login (planned in DOCS) stays a candidate |

## 10. Work phases

### Phase 1: Shared scan module
- [x] Move the scan/filter logic to `shared/scan.ts`, `browserScript.ts` is built from that module (the app keeps working as before).
- [x] Fixtures per site pattern + tests (`npm test`). JSON fixtures in `shared/fixtures/`; real site fixtures wait for Cendi's site list (section 12).
- [x] URL normalization for reusing results.

### Phase 2: Chrome extension (desktop)
- [x] `extension/` Manifest V3: content script, background, popup, options.
- [x] Fetch images (background + `declarativeNetRequest` for `Referer`, fallback from inside the page).
- [x] Send to `POST /jobs` (`source=browser`), polling, replace images per page, Lihat asli.
- [x] Host permission per site, API key only in the background.
- [x] Install guide in `docs/DOCS.md`.
- [ ] Test on 3 to 5 sites Cendi reads; note results per site. (Automated E2E test with a mock site already passes: `extension/e2e/run_e2e.py`; real sites wait for Cendi's list.)
- [x] "server sedang bangun" message when the Railway backend has just woken from sleep.

### Phase 3: Firefox and comfort
- [x] Firefox build (desktop + Android) and an unlisted AMO signing script (`npm run sign:firefox`). Signing needs Cendi's AMO key; not yet tested in a real Firefox.
- [x] Next chapter, translate the next chapter in the background (max 1, only while reading). In the extension; the option is off by default.
- [x] Group chapters by title in Library (series title, then site).

### Phase 4: Android app on a real phone
- [ ] `preview` profile in `eas.json` (done), build the APK, install on the phone (needs an Expo account and Cendi's phone; steps in DOCS section 5).
- [ ] Test the in-app browser on 3 to 5 sites Cendi uses; note results per site in `docs/DOCS.md`.
- [x] Fix failing scans/downloads (shared scan module from Phase 1); "server sedang bangun" message. Per-site fixes follow the phone test results.
- [x] Auto-translate per domain, Chapter berikutnya button.

### Phase 5: Paste link on lang.cendys.com (fallback)
- [x] `app/services/fetcher/` + SSRF guard + tests.
- [x] `POST /jobs/from-url`, `stage`/`fetch_error` columns.
- [x] Paste-link field in the web version, message when the site blocks.
- [x] `.env.example`: `FETCH_TIMEOUT_SECONDS`, `FETCH_MAX_HTML_MB`, `FETCH_CONCURRENCY`, `FETCH_USER_AGENT`, `FETCH_MAX_JOBS_PER_HOUR`.

### Phase 6: Save quota and server
- [x] `DAILY_PAGE_LIMIT`, pending pages, automatic retry.
- [x] Skip the LLM for pages without text (already the case since v1; now also not counted against the quota).
- [x] Measure where the engine models live (volume vs re-download); free space in `/health`. Models are outside the volume (re-downloaded for every new container); `ENGINE_MODEL_DIR` can move them. Size in MB is read from `/health` on Railway.

## 11. Out of scope

- Crawling a whole series or site.
- Bypassing CAPTCHAs, paywalls, logins, or heavy anti-bot protection.
- Sharing translations or publishing the extension.
- iOS and multi-user accounts.

## 12. For Cendi to decide

Already decided: Cendi reads on desktop more often, so the extension comes first.

1. A list of the 3 to 5 most-read sites, for the Phase 1 fixtures and Phase 2 tests.
2. Is path C (paste link on the web) needed, or are the app + extension enough?
3. Page limit per day to protect the Gemini quota.
