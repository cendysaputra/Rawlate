# Hasil Fase 0 — Uji engine

Tanggal: 2026-11-30. Engine: `zyddnys/manga-image-translator` @ `89d7a8e` (submodule `backend/engine`).

## Setup
- Python 3.13, venv di `backend/.venv`, `pip install -r engine/requirements.txt` (sesuai README engine).
- Paket wajib `rusty-manga-image-translator` diambil dari index tambahan `frederik-uni.github.io`; host ini harus bisa diakses.
- Model (deteksi, OCR 48px, LaMa, NLLB) diunduh otomatis ke `backend/engine/models` saat run pertama (~beberapa GB).
- Download dari HuggingFace via protokol Xet bisa diblokir firewall; script menyetel `HF_HUB_DISABLE_XET=1` supaya lewat HTTPS biasa.

## Cara menjalankan
```bash
cd backend && source .venv/bin/activate
python scripts/test_engine.py                    # NLLB -> Bahasa Indonesia, CPU
python scripts/test_engine.py --use-gpu          # kalau ada GPU NVIDIA
```
Hasil di `backend/storage/samples_out/` beserta `report.md` dan `report.json`.

## Hasil uji (CPU 4 core, tanpa GPU)
Sampel: 5 halaman **sintetis** (3 Jepang vertikal, 2 Korea), bukan halaman manga asli.
Translator: `nllb` (offline bawaan engine, satu-satunya opsi bawaan tanpa API key yang mendukung IND).

| Halaman | Detik | Region | Catatan |
|---|---|---|---|
| 01_jp | 21.6 | 3 | model sudah di-cache; run pertama ~256 dtk karena download + load model |
| 02_jp | 15.8 | 3 | |
| 03_jp | 17.7 | 3 | |
| 04_kr | 3.8 | 0 | OCR benar, tapi NLLB gagal deteksi bahasa → tidak diterjemahkan |
| 05_kr | 3.4 | 0 | sama |

Rata-rata halaman Jepang: ~17 detik/halaman di CPU.

### Temuan
- **Deteksi:** semua balon terdeteksi di sampel JP dan KR.
- **OCR:** JP (48px) akurat. KR (48px) akurat (prob 0.91–0.99, satu typo kecil `죽겠어` → `죽겠에`). `mocr` tidak cocok untuk Korea (keluarannya sampah).
- **Terjemahan NLLB:** kualitasnya pas-pasan dan tanpa konteks. Contoh salah: `うるさいなあ` → "Aku menyesal", `先輩` → "Tuan", `絶対に負けない` → "Jangan pernah kalah". Untuk Korea, NLLB gagal mendeteksi bahasa sumber lalu melewati terjemahan.
- **Inpainting:** teks asli bersih terhapus.
- **Typesetting:** dengan arah `auto`, teks Latin ikut dirender vertikal dan meluber keluar balon. Diperbaiki dengan `render.direction = horizontal` (sekarang default script). Ukuran font antarbalon masih tidak konsisten dan teks panjang bisa sedikit keluar balon, jadi perlu auto-shrink (sesuai catatan risiko di PLAN).
- Tanda `…` yang terpisah dari teks dideteksi sebagai region sendiri dan tidak terhapus.

### Implikasi untuk Fase 1
Translator LLM akan menyelesaikan masalah terbesar (kualitas terjemahan + Korea yang di-skip), karena bahasa sumber bisa diberikan eksplisit dan satu halaman dikirim sekaligus dengan konteks.

### Yang belum dites
- Halaman manga/manhwa asli (font miring, SFX, teks di luar balon, webtoon panjang). Taruh 5–10 halaman milikmu di `backend/storage/samples/` lalu jalankan ulang script.
- GPU (environment ini tidak punya GPU).
