# Panelingo

Baca manga, manhwa, dan manhua langsung dalam Bahasa Indonesia.

Panelingo adalah app HP berbentuk browser. Kamu buka situs komik seperti biasa, dan gambar di halaman chapter yang sedang dibaca diganti hasil terjemahan, tanpa perlu unduh atau unggah manual. Terjemahannya dikerjakan LLM (Claude atau model OpenAI-compatible), dan teksnya ditata ulang ke dalam balon.

<p align="center">
  <img src="docs/img/beranda.png" width="560" alt="Beranda browser Panelingo: Lanjut baca dan daftar Sumber">
</p>

![Teks asli, render bawaan engine, dan typesetter Panelingo](docs/img/layout.png)
<sub>Kiri ke kanan: halaman asli, render bawaan engine, typesetter Panelingo. Halaman contoh dibuat sendiri untuk pengujian.</sub>

> **Untuk pemakaian pribadi.** Hasil terjemahan jangan dipublikasikan atau dibagikan; hak cipta tetap milik pengarang dan penerbit. Lihat [Pemakaian yang bertanggung jawab](#pemakaian-yang-bertanggung-jawab).

## Fitur

- **Browser in-app.** Terjemah otomatis saat halaman chapter terbuka (bisa dimatikan dari beranda atau toolbar). Webtoon yang dipotong-potong disambung dulu sebelum diterjemahkan.
- **Beranda bergambar.** Carousel *Lanjut baca* memakai cover yang diambil otomatis dari halaman (`og:image`), daftar *Sumber* dengan filter Manhwa / Manga / Manhua, dan bookmark lengkap dengan thumbnail.
- **Terjemahan per halaman, bukan per balon.** Seluruh teks satu halaman dikirim sekaligus dalam urutan baca, jadi konteks percakapan terjaga. Gaya bahasanya santai, honorifik (*senpai*, *oppa*) bisa dipertahankan atau disesuaikan, dan SFX opsional ikut diterjemahkan.
- **Glosarium per judul.** Nama tokoh dan istilah tetap konsisten antar chapter.
- **Typesetting yang menyesuaikan balon.** Bentuk balon dideteksi, sisa teks dibersihkan, lalu teks dibungkus per kata tanpa memenggal kata dan diletakkan di tengah balon. Font bawaan Comic Neue; anime_ace dan font lain bisa dipilih per chapter.
- **Pustaka dan reader.** Mode webtoon (gulir vertikal) dan manga (kanan-ke-kiri atau kiri-ke-kanan), zoom, dan bisa membandingkan dengan gambar asli.
- **Edit per balon.** Terjemahan bisa diperbaiki manual, lalu halaman dirender ulang. Font juga bisa diganti untuk satu chapter.
- **Unggah dan share.** Terima gambar, ZIP, atau CBZ dari galeri, file, atau menu share app lain.
- **Offline.** Chapter bisa disimpan ke perangkat dan diunduh sebagai CBZ.
- **Cache.** Halaman yang sama dengan opsi yang sama tidak diterjemahkan dua kali.

## Tampilan

App memakai tema terang: dasar putih, teks dan tombol hitam (`#0B0B0F`), aksen hijau stabilo (`#C6FF3D`) untuk status aktif. Reader tetap gelap supaya nyaman dibaca. Prompt ilustrasi yang cocok dengan gaya ini ada di [`docs/PROMPT-ILUSTRASI-GEMINI.md`](docs/PROMPT-ILUSTRASI-GEMINI.md).

## Cara kerja

```
App (Expo)                         Backend (FastAPI)
───────────                        ─────────────────────────────────────────────
Browser WebView ──gambar chapter──▶ antrean job (SQLite) + cache hash gambar
  skrip injeksi:                     │
  cari & ganti gambar                ▼
                                   manga-image-translator: deteksi → OCR → inpainting
Pustaka / Reader ◀──hasil PNG─────   │
                                     ▼
                                   LLM: satu request per halaman (JSON tervalidasi)
                                     │
                                     ▼
                                   typesetter Panelingo: teks masuk ke balon
```

- `backend/`: FastAPI, SQLModel/SQLite, dan engine [manga-image-translator](https://github.com/zyddnys/manga-image-translator) (submodule di `backend/engine`, tidak diubah). Kode custom ada di `backend/app/pipeline/`.
- `mobile/`: Expo SDK 58 (React Native 0.88) + TypeScript, dengan expo-router, react-native-webview, expo-image, dan Ionicons.

## Mulai cepat

### 1. Backend

Butuh Python 3.11 atau lebih baru dan RAM sekitar 4–6 GB. GPU NVIDIA opsional, tapi jauh lebih cepat.

```bash
git clone --recurse-submodules https://github.com/cendysaputra/Panelingo.git
```

```bash
cd Panelingo/backend
python -m venv .venv && source .venv/bin/activate
pip install -r engine/requirements.txt -r requirements.txt
cp .env.example .env
```

Isi `.env`:
- `API_KEY`: string acak buatanmu sendiri, dipakai app untuk masuk.
- `ANTHROPIC_API_KEY`: kunci Claude API. Atau isi `LLM_PROVIDER=openai` + `OPENAI_API_KEY` + `OPENAI_API_BASE` untuk penyedia lain.

```bash
uvicorn app.main:app --host 0.0.0.0 --port 8000
```

Atau pakai Docker:

```bash
cd backend && docker compose up --build
```

Untuk GPU NVIDIA:

```bash
docker compose -f docker-compose.yml -f docker-compose.gpu.yml up --build
```

Model engine diunduh otomatis saat pertama jalan.

### 2. App

Browser in-app butuh development build (tidak jalan di Expo Go).

```bash
cd mobile && npm install
```

```bash
npx expo run:android
```

Di app, buka **Pengaturan**, isi alamat backend (mis. `http://192.168.1.10:8000`) dan `API_KEY`, lalu ketuk **Simpan & tes koneksi**.

> Backend jangan dibuka langsung ke internet tanpa HTTPS. Untuk akses dari luar rumah, pakai VPN seperti Tailscale, atau lihat rencana login Google + hosting di [`docs/RENCANA-LANJUTAN.md`](docs/RENCANA-LANJUTAN.md).

## Alat baris perintah

Dijalankan dari `backend/` dengan venv aktif:

```bash
python scripts/translate_llm.py --source-lang ja        # terjemahkan folder sampel
python scripts/glossary.py add "Judul" "先輩" "Senpai"  # tambah istilah glosarium
python -m pytest                                         # tes unit
```

## Dokumentasi

| Dokumen | Isi |
|---|---|
| [`PLAN.md`](PLAN.md) | Rencana awal per fase |
| [`docs/FASE0.md`](docs/FASE0.md) | Uji engine dengan translator bawaan |
| [`docs/FASE1.md`](docs/FASE1.md) | Translator LLM, prompt, glosarium |
| [`docs/FASE2.md`](docs/FASE2.md) | API backend, antrean, Docker |
| [`docs/FASE3-5.md`](docs/FASE3-5.md) | App: pustaka, reader, edit balon, browser |
| [`docs/RENCANA-LANJUTAN.md`](docs/RENCANA-LANJUTAN.md) | Login Google, hosting, hal yang belum teruji |
| [`docs/PROMPT-ILUSTRASI-GEMINI.md`](docs/PROMPT-ILUSTRASI-GEMINI.md) | Prompt ilustrasi untuk Gemini (gaya tinta manga + aksen hijau stabilo) |

## Status

Semua fase di `PLAN.md` sudah dikerjakan, tapi beberapa bagian belum diuji:

- app belum dicoba di perangkat fisik (termasuk toolbar browser dan pengambilan cover otomatis), baru dicek lewat versi web;
- terjemahan baru diuji dengan LLM tiruan, belum dengan API asli;
- typesetter baru diuji di halaman sintetis.

Laporan bug dan pull request dipersilakan.

## Pemakaian yang bertanggung jawab

- Panelingo adalah alat. Ia tidak menyediakan, menyimpan untuk umum, atau menyebarkan komik.
- Hasil terjemahan hanya untuk dibaca sendiri. **Jangan unggah ulang, jual, atau bagikan** hasil terjemahan.
- Beberapa situs melarang pengambilan gambar secara otomatis dalam ketentuan layanannya. Kamu bertanggung jawab atas pemakaianmu sendiri.
- Situs di daftar Sumber hanya tautan. Panelingo tidak terafiliasi dengan situs mana pun.
- Dukung pengarang dengan membaca di platform resmi bila tersedia.
- Gambar halaman dikirim ke backend milikmu sendiri dan ke penyedia LLM pilihanmu, tidak ke pihak lain.

## Lisensi

[GPL-3.0](LICENSE), mengikuti lisensi engine [manga-image-translator](https://github.com/zyddnys/manga-image-translator) yang dipakai backend. Kamu boleh memakai, mengubah, dan menyebarkan kode ini, asal kode turunannya juga dirilis dengan GPL-3.0.

Font bawaan [Comic Neue](https://github.com/crozynski/comicneue) di `backend/fonts/` berlisensi SIL Open Font License 1.1 (`backend/fonts/OFL.txt`). Font dan model di dalam `backend/engine` mengikuti lisensi masing-masing dari proyek tersebut.
