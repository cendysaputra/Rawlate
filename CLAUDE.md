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
python scripts/test_engine.py                      # uji engine dengan translator bawaan (Fase 0)
python scripts/translate_llm.py --source-lang ja   # terjemahan LLM (Fase 1)
python scripts/glossary.py add "Judul" "先輩" "Senpai"
```

## Struktur pipeline
- `app/pipeline/llm_translator.py`: translator LLM (Claude / OpenAI-compatible), satu request per halaman, validasi JSON + retry.
- `app/pipeline/prompt.py`: system prompt (gaya, honorifik, SFX) dan prompt per halaman (glosarium).
- `app/pipeline/engine.py`: subclass engine yang mengganti tahap terjemahan dengan LLM.
- `app/services/glossary.py` + `app/models.py`: glosarium per judul di SQLite.

## Catatan
- Pemakaian pribadi saja: jangan publikasikan hasil terjemahan (hak cipta).
