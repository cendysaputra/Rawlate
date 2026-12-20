# CLAUDE.md: Working rules

The full plan is in `PLAN.md`. Work phase by phase. The repo owner has allowed all phases to be done one after another without confirmation per phase; the results are checked later.

## Git
- Make a small commit per self-contained change, then push to `main` (and the working branch) so every step is documented.
- Do not make empty commits or commits without a meaningful change.

## Stack
- Backend: Python 3.11+ (venv in `backend/.venv`), FastAPI, SQLModel/SQLite.
- Engine: `backend/engine` is the git submodule `zyddnys/manga-image-translator`. Do not edit files inside it; add custom code (LLM translator, wrappers) in `backend/app/pipeline/`.
- Mobile: Expo (React Native) + TypeScript in `mobile/`.

## Code rules
- All Python functions and methods use type hints.
- Configuration goes through `.env` (read with `python-dotenv`/pydantic-settings). Every new variable must be added to `backend/.env.example` with an example value, not the real value.
- Never commit API keys, tokens, or the `.env` file. Never write secrets in code, logs, or commit messages.
- Written code must be complete and runnable as is: whole files with imports, not snippet fragments or `# TODO: implement`.
- Large files (models, translation results, manga samples) are not committed; keep them in `backend/storage/` (already in .gitignore).

## Common commands
```bash
cd backend && source .venv/bin/activate
pip install -r engine/requirements.txt -r requirements.txt
python -m pytest                                   # unit tests
uvicorn app.main:app --host 0.0.0.0 --port 8000    # API (Phase 2)

cd mobile && npm install
npm run build:scan                                 # after changing shared/scan.ts
npx tsc --noEmit                                   # typecheck app
npm test                                           # app unit tests
npx expo start                                     # app (the in-app browser needs a development build)

cd extension && npm install
npm run build && npm test && npx tsc --noEmit      # dist/chrome, dist/firefox
```
Install app dependencies with `npx expo install <package>` (not npm add) so the versions match the SDK.

## Pipeline structure
- `app/pipeline/llm_translator.py`: LLM translator (Claude / OpenAI-compatible), one request per page, JSON validation + retry. Provider and model are chosen through `Settings.resolve_model` (`app/config.py`); credentials and base URL come only from `.env`.
- `app/security.py`: `ApiGuard` middleware (checks the API key before the body is read, limits wrong key attempts, limits request size).
- `app/pipeline/prompt.py`: system prompt (style, honorifics, SFX) and per-page prompt (glossary).
- `app/pipeline/engine.py`: engine subclass that replaces the translation stage with the LLM.
- `app/services/glossary.py` + `app/models.py`: glossary per series in SQLite, with names learned from translations; `app/services/series.py`: series name from a chapter title (same rules as the app, fixture `shared/fixtures/series/titles.json`).
- `app/services/worker.py`: job queue (SQLite, chapters made ahead last) + image hash cache checked against the glossary terms on each page; `app/services/webtoon.py`: stitches and re-slices webtoons.
- `app/routes/`: FastAPI endpoints (see docs/DOCS.md).

## App structure (`mobile/src`)
- `app/(tabs)/index.tsx`: in-app browser (home screen); injection script in `lib/browserScript.ts`.
- `app/(tabs)/library.tsx`, `upload.tsx`, `settings.tsx`; `app/job`, `app/reader`, `app/glossary`.
- `lib/api.ts`: API client (`X-API-Key` header). The API key must never reach site pages in the WebView.
- `lib/pageTranslate.ts` + `usePageTranslate.ts`: **文A** in the address bar translates the page's own text (menus, titles) with Google Translate from the phone, separate from the server and its LLM.
- `lib/chapterCache.ts` (+ `chapterCacheIndex.ts`): translated chapters kept on the phone. `lib/ahead.ts`, `useAhead.ts`, `prefetchChapter.ts`, `nextChapter.ts`: the next chapter made ahead. `lib/glossary.ts`, `folders.ts`: glossary list and shared Pustaka folders.

## Shared code and extension
- `shared/overlay.ts`: translated text boxes over the original image (validation, mapping webtoon strips to source images, DOM layer). Used by the app's WebView runtime.
- `shared/scan.ts`: scan/filter images, next chapter, URL normalization, static HTML extraction. Used by the app (`npm run build:scan` in `mobile/`) and the extension. A Python version of the normalization/extraction lives in the backend; keep their rules the same (fixtures in `shared/fixtures/`).
- `extension/`: MV3 extension (`npm run build` → `dist/chrome`, `dist/firefox`). The API key lives only in the background.

## Notes
- Personal use only: do not publish translation results (copyright).
