# CLAUDE.md — Aturan kerja

Rencana lengkap ada di `PLAN.md`. Kerjakan per fase, dan jangan lanjut ke fase berikutnya sebelum pemilik repo mengonfirmasi hasil fase sebelumnya.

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
python scripts/test_engine.py            # uji engine (Fase 0)
```

## Catatan
- Pemakaian pribadi saja: jangan publikasikan hasil terjemahan (hak cipta).
