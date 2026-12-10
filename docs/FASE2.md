# Fase 2 — Backend API

## Yang dibuat
| Item di PLAN | Implementasi |
|---|---|
| Endpoint | `app/routes/`: `GET /health` (publik), `POST /jobs`, `GET/DELETE /jobs/{id}`, `GET /jobs/{id}/pages/{n}` (+ `/original`, `/text`), `PUT /jobs/{id}/pages/{n}/text`, `POST /jobs/{id}/pages/{n}/retry`, `POST /jobs/{id}/font`, `GET /jobs/{id}/download`, `GET /library`, `GET /fonts`, `/titles` + glosarium. Semua kecuali `/health` wajib header `X-API-Key` (= `API_KEY` di `.env`). |
| Job queue | `app/services/worker.py`: satu worker (thread + event loop sendiri) membaca antrean dari SQLite, jadi antrean selamat saat server restart (halaman `processing` dikembalikan ke `queued`). Satu halaman gagal tidak menghentikan halaman lain. |
| CBZ/ZIP + urutan natural | `app/services/storage.py`: `__MACOSX`/file tersembunyi dibuang, urutan `1, 2, 10`, batas ukuran & jumlah halaman (`MAX_UPLOAD_MB`, `MAX_PAGES_PER_JOB`). |
| Cache hash gambar | Kunci = hash gambar + opsi (bahasa, honorifik, SFX, instruksi, glosarium) + font + provider + model. Halaman sama dengan opsi sama tidak dikirim ke LLM lagi. Mengubah glosarium otomatis membuat kunci baru. |
| Dockerfile (+ GPU) | `backend/Dockerfile`, `docker-compose.yml` (CPU), `docker-compose.gpu.yml` (NVIDIA). |

## Menjalankan
```bash
cd backend && source .venv/bin/activate
cp .env.example .env          # isi API_KEY dan ANTHROPIC_API_KEY
uvicorn app.main:app --host 0.0.0.0 --port 8000
```
Atau dengan Docker:
```bash
cd backend
docker compose up --build                                              # CPU
docker compose -f docker-compose.yml -f docker-compose.gpu.yml up --build   # GPU NVIDIA
```

## Status pengujian
- Tes unit + API: 42 lulus (`python -m pytest`), memakai processor palsu, tanpa model.
- Uji E2E sungguhan: backend + engine (deteksi, OCR, inpainting, render di CPU) + mock server LLM OpenAI-compatible. Lima halaman (3 Jepang, 2 Korea) selesai semua, dan semua teks terkirim ke LLM dengan urutan benar.
- Dockerfile **belum bisa dibuktikan build** di sandbox ini, karena proxy memblokir apt (405) dan `download.pytorch.org`. Perlu dicoba di PC kamu.
