# Panelingo

Penerjemah manga/manhwa/manhua ke Bahasa Indonesia untuk pemakaian pribadi. Bentuknya app HP yang berupa browser: buka situs komik, lalu halaman chapter yang sedang dibaca otomatis diganti hasil terjemahan. Bisa juga unggah file (gambar/CBZ) atau share dari app lain.

- **Backend** (`backend/`, jalan di PC): FastAPI + manga-image-translator (deteksi, OCR, hapus teks, render) + LLM (Claude atau OpenAI-compatible) untuk terjemahan.
- **App** (`mobile/`): Expo / React Native. Browser in-app, pustaka, reader, edit per balon, offline.

## Mulai cepat
```bash
git clone --recurse-submodules <repo> && cd Panelingo/backend
python -m venv .venv && source .venv/bin/activate
pip install -r engine/requirements.txt -r requirements.txt
cp .env.example .env      # isi API_KEY (bebas) dan ANTHROPIC_API_KEY
uvicorn app.main:app --host 0.0.0.0 --port 8000
```
```bash
cd mobile && npm install && npx expo run:android
```
Di app: Pengaturan → alamat `http://<IP-PC>:8000` + `API_KEY` → Simpan & tes koneksi.

Detail per fase: `docs/FASE0.md` … `docs/FASE3-5.md`. Rencana: `PLAN.md`. Lanjutan (login Google, hosting): `docs/RENCANA-LANJUTAN.md`.

Hasil terjemahan hanya untuk dibaca sendiri. Jangan dipublikasikan (hak cipta).
