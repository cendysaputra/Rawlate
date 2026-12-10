# PLAN — Manga Translator Pribadi

App pribadi untuk menerjemahkan manga/manhwa/manhua ke Bahasa Indonesia, dengan LLM sebagai mesin terjemahannya. Hanya dipakai sendiri: tanpa sistem akun publik, pembayaran, atau skala besar.

---

## 1. Tujuan

- Input: gambar halaman (JPG/PNG/WEBP), arsip chapter (CBZ/ZIP), dan nantinya halaman web langsung.
- Output: halaman yang sama dengan teks di balon sudah diganti terjemahan Bahasa Indonesia.
- Bahasa sumber: Jepang, Korea, Mandarin, Inggris.
- Akses dari HP (Android/iOS) lewat app Expo.

## 2. Arsitektur

```
[Expo App (HP)]  --HTTP-->  [Backend FastAPI]  -->  [Pipeline terjemahan]
                                   |                      |
                                   |                      +--> Deteksi balon (comic-text-detector)
                                   |                      +--> OCR (manga-ocr / PaddleOCR)
                                   |                      +--> Terjemahan (LLM API: Claude/OpenAI)
                                   |                      +--> Inpainting (LaMa / isi putih)
                                   |                      +--> Typesetting (render teks)
                                   |
                                   +--> Storage lokal (hasil + cache) + SQLite (library, bookmark)
```

### Keputusan utama
- **Basis pipeline:** pakai project open source `manga-image-translator` (zyddnys/manga-image-translator) sebagai engine, jangan membangun deteksi/OCR/inpainting dari nol.
- **Backend:** Python + FastAPI, membungkus engine di atas dan menambah endpoint, job queue, dan cache.
- **LLM:** lewat API (Claude atau OpenAI-compatible). Kalau Claude belum didukung langsung oleh engine, tambahkan modul translator custom.
- **Hosting:** PC sendiri (lebih cepat kalau ada GPU NVIDIA) atau VPS (DigitalOcean). Akses dari HP lewat Tailscale/Cloudflare Tunnel supaya tidak perlu membuka port ke publik.
- **Mobile:** Expo (React Native) + TypeScript.

## 3. Struktur Repo

```
manga-translator/
├── backend/
│   ├── app/
│   │   ├── main.py            # FastAPI entry
│   │   ├── routes/            # jobs, library, health
│   │   ├── pipeline/          # wrapper engine + translator LLM custom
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
└── CLAUDE.md                  # aturan kerja untuk Claude Code
```

## 4. Kontrak API (v1)

| Method | Endpoint | Fungsi |
|---|---|---|
| GET | `/health` | Cek server hidup + status GPU |
| POST | `/jobs` | Upload gambar/CBZ + opsi (bahasa sumber, target, model LLM). Return `job_id` |
| GET | `/jobs/{id}` | Status (`queued`, `processing`, `done`, `failed`) + progres per halaman |
| GET | `/jobs/{id}/pages/{n}` | Gambar hasil terjemahan halaman ke-n |
| GET | `/jobs/{id}/pages/{n}/original` | Gambar asli |
| GET | `/jobs/{id}/pages/{n}/text` | JSON teks OCR + terjemahan per balon |
| GET | `/library` | Daftar chapter yang sudah diterjemahkan |
| DELETE | `/jobs/{id}` | Hapus job + file |

Autentikasi: satu API key statis di header (`X-API-Key`), cukup untuk pemakaian pribadi.

## 5. Fase Pengerjaan

### Fase 0 — Setup & uji engine (1–2 hari)
- [x] Clone `manga-image-translator` sebagai submodule, jalankan sesuai README-nya.
- [x] Tes 5–10 halaman (Jepang & Korea) dengan translator bawaan. _(5 halaman sintetis; lihat docs/FASE0.md)_
- [x] Catat kualitas deteksi, OCR, dan waktu proses per halaman (CPU vs GPU).

### Fase 1 — Translator LLM (1–2 hari)
- [x] Buat translator custom yang memanggil Claude API (atau OpenAI-compatible).
- [x] Kirim **semua teks satu halaman sekaligus** dalam satu request, dengan urutan baca, supaya konteksnya konsisten.
- [x] Prompt sistem: gaya bahasa santai/natural, pertahankan honorifik (-san, -kun) atau ganti (bisa diatur), jangan terjemahkan SFX kecuali diminta.
- [x] Output JSON terstruktur (`[{id, translation}]`), dengan validasi dan retry kalau format rusak.
- [x] Glosarium per judul (nama karakter, istilah) disimpan di SQLite dan disisipkan ke prompt.

### Fase 2 — Backend FastAPI (2–3 hari)
- [x] Endpoint sesuai tabel di bagian 4.
- [x] Job queue sederhana (asyncio + worker tunggal, atau RQ/Celery kalau perlu).
- [x] Ekstrak CBZ/ZIP, urutkan halaman secara natural (1, 2, 10, bukan 1, 10, 2).
- [x] Cache berbasis hash gambar, supaya halaman yang sama tidak diterjemahkan dua kali.
- [x] Dockerfile (+ opsi GPU). _(build belum bisa diuji di sandbox: proxy memblokir apt)_

### Fase 3 — Mobile app Expo (3–5 hari)
- [x] Layar **Library**: daftar chapter.
- [x] Layar **Upload**: pilih gambar/CBZ (expo-document-picker / image-picker), pilih bahasa sumber.
- [x] Layar **Progress**: polling status job.
- [x] Layar **Reader**: mode vertikal (webtoon) dan horizontal RTL (manga), pinch-zoom, toggle asli/terjemahan.
- [x] Settings: URL server, API key, bahasa default, model LLM.
- [x] Share intent: kirim gambar dari app lain langsung ke app ini.

### Fase 4 — Peningkatan kualitas (opsional)
- [x] Edit terjemahan per balon secara manual dari reader, lalu render ulang.
- [x] Pilih font komik (mis. Anime Ace, Wild Words, atau font gratis sejenis).
- [x] Download untuk baca offline.

### Fase 5 — Browser bawaan (opsional, paling kompleks)
- [x] WebView di app + script injeksi untuk mendeteksi `<img>` halaman chapter.
- [x] Kirim URL/gambar ke backend, lalu ganti gambar di WebView dengan hasilnya.
- [x] Tangani lazy-load, gambar yang dipotong-potong (sliced webtoon), dan proteksi hotlink (ambil gambar lewat app, bukan lewat server).

## 6. Estimasi Biaya

- Dengan OCR lokal, yang dikirim ke LLM hanya teks: kira-kira ratusan sampai ~1.500 token per halaman (input + output), jadi biayanya murah untuk pemakaian pribadi.
- Kalau memakai LLM vision untuk OCR (mengirim gambar), biayanya naik signifikan. Pakai hanya sebagai fallback kalau OCR lokal gagal.
- Server: PC sendiri gratis; untuk VPS tanpa GPU, prosesnya lambat (bisa puluhan detik per halaman).

## 7. Risiko & Catatan

- **Kualitas OCR** untuk font miring, teks vertikal Jepang, dan teks di luar balon bisa jelek, jadi perlu toggle "lewati teks di luar balon".
- **Typesetting** balon kecil dengan terjemahan panjang (Indonesia cenderung lebih panjang dari Jepang) butuh auto-shrink font dan hyphenation.
- **Batas rate API LLM**, sehingga perlu retry dengan backoff.
- **Pemakaian pribadi saja**, jadi jangan dipublikasikan atau dibagikan hasil terjemahannya (hak cipta).

## 8. Prompt Awal untuk Claude Code

```
Baca PLAN.md di root repo. Kita kerjakan Fase 0 dulu.

1. Tambahkan zyddnys/manga-image-translator sebagai git submodule di backend/engine.
2. Baca README engine tersebut, lalu siapkan environment Python (venv) dan
   install dependencies-nya sesuai instruksi resminya.
3. Buat script backend/scripts/test_engine.py yang menerjemahkan semua gambar di
   backend/storage/samples/ ke backend/storage/samples_out/ memakai translator
   bawaan engine, lalu mencatat waktu proses per halaman.
4. Buat CLAUDE.md berisi aturan kerja: Python 3.11+, type hints, FastAPI,
   konfigurasi lewat .env, jangan commit API key, kode harus lengkap (bukan snippet).

Jangan lanjut ke Fase 1 sebelum aku konfirmasi hasil tes Fase 0.
```
