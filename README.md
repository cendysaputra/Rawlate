# Panelingo

Browser komik di HP yang menerjemahkan manga, manhwa, dan manhua ke Bahasa Indonesia langsung di halaman yang sedang dibaca.

<p align="center">
  <img src="docs/img/beranda.png" width="560" alt="Beranda Panelingo: Lanjut baca dan daftar Sumber">
</p>

![Halaman asli, render bawaan engine, dan typesetter Panelingo](docs/img/layout.png)
<sub>Kiri ke kanan: asli, render bawaan engine, typesetter Panelingo (halaman uji buatan sendiri).</sub>

> Untuk pemakaian pribadi. Jangan bagikan hasil terjemahan; hak cipta milik pengarang dan penerbit.

## Fitur

- **Terjemah di tempat.** Buka chapter di browser in-app, gambarnya otomatis diganti hasil terjemahan. Webtoon yang terpotong disambung dulu.
- **Satu request LLM per halaman.** Konteks percakapan tetap terjaga. Bisa memakai Claude atau API OpenAI-compatible, dengan glosarium per judul supaya nama tetap konsisten.
- **Typesetter sendiri.** Bentuk balon dideteksi dan sisa teks dibersihkan. Teks dibungkus per kata tanpa pemenggalan, dengan font bawaan Comic Neue.
- **Pustaka dan reader.** Mode webtoon atau manga. Balon bisa diedit lalu dirender ulang, chapter bisa disimpan offline, dan bisa diekspor ke CBZ.
- **Cache.** Gambar yang sama tidak diterjemahkan dua kali.

## Arsitektur

```
App Expo (WebView) ──gambar──▶ FastAPI: antrean + cache
                                 ▼
                     manga-image-translator: deteksi → OCR → inpainting
                                 ▼
                     LLM (JSON tervalidasi) → typesetter → PNG ──▶ App
```

`backend/` memakai FastAPI dan SQLite. Engine-nya [manga-image-translator](https://github.com/zyddnys/manga-image-translator), dipasang sebagai submodule dan tidak diubah. `mobile/` memakai Expo SDK 58 dan TypeScript.

## Mulai cepat

```bash
git clone --recurse-submodules https://github.com/cendysaputra/Panelingo.git
```

```bash
cd Panelingo/backend && cp .env.example .env && docker compose up --build
```

Isi `.env` dengan:
- `API_KEY`: string acak buatanmu sendiri;
- `ANTHROPIC_API_KEY`, atau `LLM_PROVIDER=openai` + `OPENAI_API_KEY`.

Ada GPU NVIDIA? Tambahkan `-f docker-compose.gpu.yml`. Tanpa Docker juga bisa: `pip install -r engine/requirements.txt -r requirements.txt`, lalu `uvicorn app.main:app --host 0.0.0.0 --port 8000`.

App butuh development build (tidak bisa dijalankan di Expo Go):

```bash
cd mobile && npm install && npx expo run:android
```

Setelah itu, buka **Pengaturan** di app dan isi alamat backend serta `API_KEY`.

## Keamanan

- **Autentikasi.** Semua endpoint selain `/health` wajib memakai header `X-API-Key`, yang dicek dengan perbandingan waktu-konstan (`secrets.compare_digest`). Kalau `API_KEY` belum diset, semua request ditolak.
- **Secret.** Kunci hanya disimpan di `.env`, yang tidak ikut di-commit. Di HP, alamat server dan API key disimpan terenkripsi di SecureStore.
- **Isolasi WebView.** API key tidak pernah disuntikkan ke halaman situs. Skrip injeksi hanya mengirim URL dan gambar ke app, lalu app yang memanggil backend.
- **Upload.** Ukuran dan jumlah halaman dibatasi (`MAX_UPLOAD_MB`, `MAX_PAGES_PER_JOB`). Nama file dibuat ulang oleh server, dan path yang keluar dari folder storage ditolak.
- **Jaringan.** Jangan buka backend ke internet tanpa HTTPS. Pakai VPN seperti Tailscale, atau reverse proxy dengan TLS (lihat [`docs/RENCANA-LANJUTAN.md`](docs/RENCANA-LANJUTAN.md)). Persempit `CORS_ORIGINS` kalau tidak memakai app versi web.
- **Data.** Gambar hanya dikirim ke backend milikmu dan ke penyedia LLM yang kamu pilih.

Kalau menemukan celah keamanan, laporkan secara privat sesuai [`SECURITY.md`](SECURITY.md).

## Dokumentasi

| Dokumen | Isi |
|---|---|
| [`PLAN.md`](PLAN.md) | Rencana per fase |
| [`docs/FASE0.md`](docs/FASE0.md) – [`docs/FASE3-5.md`](docs/FASE3-5.md) | Engine, translator LLM, API, app |
| [`docs/RENCANA-LANJUTAN.md`](docs/RENCANA-LANJUTAN.md) | Login Google, hosting |
| [`docs/PROMPT-ILUSTRASI-GEMINI.md`](docs/PROMPT-ILUSTRASI-GEMINI.md) | Prompt ilustrasi |

## Status

Semua fase sudah dikerjakan, tapi beberapa bagian belum diuji:
- app di perangkat fisik;
- LLM dengan API asli;
- typesetter di halaman manga sungguhan.

Issue dan PR dipersilakan.

## Pemakaian yang bertanggung jawab

Panelingo hanyalah alat. Ia tidak menyediakan atau menyebarkan komik, dan tidak terafiliasi dengan situs mana pun. Hasil terjemahan hanya untuk dibaca sendiri, jadi jangan diunggah ulang atau dijual. Patuhi ketentuan layanan tiap situs, dan dukung pengarang lewat platform resmi.

## Lisensi

[GPL-3.0](LICENSE), mengikuti lisensi engine manga-image-translator. Font Comic Neue di `backend/fonts/` berlisensi [SIL OFL 1.1](backend/fonts/OFL.txt).
