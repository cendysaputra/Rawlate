# CLAUDE.md — Aturan kerja

Rencana lengkap ada di `PLAN.md`. Kerjakan per fase. Pemilik repo sudah mengizinkan semua fase dikerjakan berturut-turut tanpa konfirmasi per fase; hasilnya dicek belakangan.

## Git
- Commit kecil per perubahan yang berdiri sendiri, lalu push ke `main` (dan branch kerja) supaya setiap langkah terdokumentasi.
- Jangan buat commit kosong atau commit tanpa perubahan berarti.

## Stack
- Backend: Python 3.11+ (venv di `backend/.venv`), FastAPI, SQLModel/SQLite.
- Engine: `backend/engine` adalah git submodule `zyddnys/manga-image-translator`. Jangan edit file di dalamnya; tambahkan kode custom (translator LLM, wrapper) di `backend/app/pipeline/`.
- Mobile: Expo (React Native) + TypeScript di `mobile/`.

## Aturan kode
- Semua fungsi dan method Python memakai type hints.
- Konfigurasi lewat `.env` (dibaca dengan `python-dotenv`/pydantic-settings). Setiap variabel baru wajib ditambahkan ke `backend/.env.example` dengan nilai contoh, bukan nilai asli.
- Jangan pernah commit API key, token, atau file `.env`. Jangan menulis secret di kode, log, atau commit message.
- Kode yang ditulis harus lengkap dan bisa langsung dijalankan: file utuh dengan import, bukan potongan snippet atau `# TODO: implementasi`.
- File besar (model, hasil terjemahan, sampel manga) tidak di-commit; simpan di `backend/storage/` (sudah di-.gitignore).

## Perintah umum
```bash
cd backend && source .venv/bin/activate
pip install -r engine/requirements.txt -r requirements.txt
python -m pytest                                   # tes unit
uvicorn app.main:app --host 0.0.0.0 --port 8000    # API (Fase 2)

cd mobile && npm install
npm run build:scan                                 # setelah mengubah shared/scan.ts
npx tsc --noEmit                                   # typecheck app
npm test                                           # tes unit app
npx expo start                                     # app (browser in-app butuh development build)

cd extension && npm install
npm run build && npm test && npx tsc --noEmit      # dist/chrome, dist/firefox
```
Pasang dependensi app dengan `npx expo install <paket>` (bukan npm add) supaya versinya cocok dengan SDK.

## Struktur pipeline
- `app/pipeline/llm_translator.py`: translator LLM (Claude / OpenAI-compatible), satu request per halaman, validasi JSON + retry. Provider dan model dipilih lewat `Settings.resolve_model` (`app/config.py`); kredensial dan base URL hanya dari `.env`.
- `app/security.py`: middleware `ApiGuard` (cek API key sebelum body dibaca, batas percobaan kunci salah, batas ukuran request).
- `app/pipeline/prompt.py`: system prompt (gaya, honorifik, SFX) dan prompt per halaman (glosarium).
- `app/pipeline/engine.py`: subclass engine yang mengganti tahap terjemahan dengan LLM.
- `app/services/glossary.py` + `app/models.py`: glosarium per judul di SQLite.
- `app/services/worker.py`: antrean job (SQLite) + cache hash gambar; `app/services/webtoon.py`: sambung/potong ulang webtoon.
- `app/routes/`: endpoint FastAPI (lihat docs/DOCS.md).

## Struktur app (`mobile/src`)
- `app/(tabs)/index.tsx`: browser in-app (layar awal); skrip injeksi di `lib/browserScript.ts`.
- `app/(tabs)/library.tsx`, `upload.tsx`, `settings.tsx`; `app/job`, `app/reader`, `app/edit`, `app/glossary`.
- `lib/api.ts`: klien API (header `X-API-Key`). API key tidak boleh masuk ke halaman situs di WebView.

## Kode bersama dan ekstensi
- `shared/overlay.ts`: kotak teks terjemahan di atas gambar asli (validasi, pemetaan strip webtoon ke gambar sumber, lapisan DOM). Dipakai runtime WebView app.
- `shared/scan.ts`: pindai/saring gambar, chapter berikutnya, normalisasi URL, ekstraksi HTML statis. Dipakai app (`npm run build:scan` di `mobile/`) dan ekstensi. Versi Python dari normalisasi/ekstraksi ada di backend; jaga aturannya tetap sama (fixture di `shared/fixtures/`).
- `extension/`: ekstensi MV3 (`npm run build` → `dist/chrome`, `dist/firefox`). API key hanya di background.

## Catatan
- Pemakaian pribadi saja: jangan publikasikan hasil terjemahan (hak cipta).
