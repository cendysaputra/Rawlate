# Dokumentasi Rawlate

Satu berkas untuk semua catatan teknis: backend, penerjemah LLM, app, keamanan, hasil uji, dan rencana lanjutan. Rencana per fase ada di [`PLAN.md`](../PLAN.md).

## 1. Menjalankan

Backend:
```bash
cd backend && source .venv/bin/activate
pip install -r engine/requirements.txt -r requirements.txt
cp .env.example .env          # isi API_KEY dan kunci LLM
uvicorn app.main:app --host 0.0.0.0 --port 8000
```
Dengan Docker:
```bash
cd backend
docker compose up --build                                                   # CPU
docker compose -f docker-compose.yml -f docker-compose.gpu.yml up --build   # GPU NVIDIA
```
App (butuh development build, bukan Expo Go):
```bash
cd mobile && npm install
npx expo run:android
```
HP dan PC harus satu jaringan. Isi Pengaturan → alamat backend `http://<IP-PC>:8000` dan `API_KEY`.

Model engine (deteksi, OCR, inpainting) diunduh otomatis ke `backend/engine/models` saat pertama jalan (beberapa GB). `HF_HUB_DISABLE_XET=1` disetel supaya unduhan HuggingFace lewat HTTPS biasa.

## 2. Penerjemah LLM

Kode: `app/pipeline/llm_translator.py`, `app/pipeline/prompt.py`, pemilihan provider di `app/config.py`.

- Semua teks satu halaman dikirim dalam satu request sebagai JSON `[{id, text}]`, sesuai urutan baca dari engine.
- Prompt mengatur gaya santai, honorifik (`keep`/`adapt`), dan SFX. SFX yang dilewati dikembalikan sebagai string kosong sehingga teks aslinya dibiarkan di gambar.
- Output divalidasi: JSON valid, tidak ada id hilang, dobel, atau asing. Kalau gagal, request diulang dengan catatan error (`LLM_MAX_RETRIES`).
- Glosarium per judul (SQLite) disisipkan ke prompt.

### Provider dan model

| `LLM_PROVIDER` | Protokol | Base URL bawaan |
|---|---|---|
| `claude` (bawaan) | Anthropic Messages | bawaan SDK |
| `openai` | Chat Completions | bawaan SDK, atau `LLM_BASE_URL` untuk server lain |
| `openrouter` | Chat Completions | `https://openrouter.ai/api/v1` |
| `gemini` | Chat Completions | `https://generativelanguage.googleapis.com/v1beta/openai/` |
| `deepseek` | Chat Completions | `https://api.deepseek.com` |
| `groq` | Chat Completions | `https://api.groq.com/openai/v1` |
| `mistral` | Chat Completions | `https://api.mistral.ai/v1` |
| `xai` | Chat Completions | `https://api.x.ai/v1` |
| `ollama` | Chat Completions | `http://localhost:11434/v1` (tanpa kunci) |

Variabel `.env`:
- `LLM_PROVIDER`, `LLM_MODEL`, `LLM_API_KEY`: provider bawaan, nama model menurut provider itu, dan kuncinya.
- `LLM_BASE_URL`: untuk server OpenAI-compatible lain (`LLM_PROVIDER=openai`), atau menimpa URL bawaan.
- `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENAI_API_BASE`: kunci khusus provider. Kalau diisi, sebuah job boleh memilih provider itu walau bukan bawaan.
- `LLM_ALLOWED_MODELS`: daftar model yang boleh diminta per job (dipisah koma). Kosong berarti bebas.
- `LLM_EFFORT`: hanya untuk Claude.

Model per job diisi di Pengaturan app: `nama-model` (provider bawaan) atau `provider:nama-model`, misalnya `claude:claude-haiku-5-5`. Awalan hanya dianggap provider kalau namanya dikenal, jadi id seperti `llama3:8b` tetap utuh. Kunci dan base URL selalu dari `.env`; app tidak bisa mengirim URL.

Penyesuaian otomatis:
- Claude: request memakai adaptive thinking, effort, structured output, dan server-side fallback. Kalau model menolak parameter itu (400), request diulang dalam bentuk polos dan seterusnya memakai bentuk polos.
- OpenAI-compatible: memakai `response_format=json_object`. Kalau server menolaknya, request diulang tanpa itu.
- Parser menerima output yang dibungkus code fence, tag `<think>`, atau kalimat pembuka.

## 3. Backend API

Semua endpoint kecuali `/health` wajib header `X-API-Key`.

| Endpoint | Fungsi |
|---|---|
| `GET /health` | Status server. Detail (LLM, GPU, antrean) hanya dengan kunci yang benar. |
| `POST /jobs` | Unggah gambar atau CBZ/ZIP, buat job. |
| `POST /jobs/from-url` | Body JSON `{url, source_lang?, honorifics?, translate_sfx?, title?, name?, stitch?, …}`. Server mengambil chapter sendiri (cadangan tanpa app/ekstensi). Balas 202 dengan `stage: "fetching"`; link yang sudah pernah diterjemahkan dipakai ulang (`reused: true`). |
| `POST /jobs/from-images` | Body JSON `{page_url, image_urls[], source_lang?, honorifics?, translate_sfx?, font?, model?, name?, stitch?}`. Server mengunduh gambar yang sudah ditemukan app (Referer = `page_url`), jadi HP tidak perlu upload. Balas 201 seperti `POST /jobs`; 422 kalau ada gambar yang gagal diunduh (app lalu upload sendiri). Dimatikan bersama link kalau `FETCH_MAX_JOBS_PER_HOUR=0`. |
| `POST /jobs/{id}/pages` | Tambah halaman ke job yang sudah ada (unggah gambar). Jawaban job + `added[]`: nomor halaman tiap gambar, urut nama file. Gambar yang sudah ada di job tidak ditambah lagi, jadi aman dikirim ulang. Job hasil sambung webtoon ditolak (409). |
| `POST /jobs/{id}/pages/from-images` | Sama, body JSON `{page_url, image_urls[]}`; server yang mengunduh gambarnya. |
| `GET`/`DELETE /jobs/{id}` | Detail atau hapus job. |
| `GET /jobs/{id}/pages/{n}` (+ `/original`, `/text`) | Hasil, gambar asli, teks balon. |
| `GET /jobs/{id}/pages/{n}/overlay` | Kotak teks terjemahan (`w`, `h`, `regions[]` berisi `box`, `text`, `fg`, `bg`; di latar bertekstur atau bergradasi ada juga `cover`, area teks asli yang ditutup, dan `edges`, warna di sekelilingnya: atas, kanan, bawah, kiri; `spans` untuk strip webtoon). 409 kalau belum siap. |
| `PUT /jobs/{id}/pages/{n}/text` | Ubah terjemahan balon, render ulang tanpa LLM. Tidak dipakai app. |
| `POST /jobs/{id}/pages/{n}/retry` | Ulangi halaman gagal. |
| `POST /jobs/{id}/font` | Ganti font, render ulang. |
| `GET /jobs/{id}/download` | Unduh CBZ. Tidak dipakai app. |
| `GET /library`, `GET /fonts` | Daftar chapter, daftar font. |
| `/titles`, `/titles/{id}/glossary` | Judul dan glosarium. |

- **Antrean** (`app/services/worker.py`): satu worker membaca antrean dari SQLite, jadi antrean selamat saat restart. Satu halaman gagal tidak menghentikan halaman lain.
- **Dua tahap** (`FAST_OVERLAY=true`, bawaan): worker lebih dulu menjalankan deteksi, OCR, dan LLM untuk semua halaman, lalu menyimpan kotak teks per halaman (`pages[].overlay: true`). Baru setelah itu halaman dirender (inpainting + typeset) memakai terjemahan yang sudah tersimpan, tanpa memanggil LLM lagi. Browser di app menempel kotak teks itu di atas gambar asli sambil menunggu hasil render, lalu menggantinya. Balon polos ditutup kotak sewarna balon. Latar bertekstur, bergradasi, atau gambar hanya ditutup di area teks aslinya dengan warna sekitarnya yang memudar di tepi, dan teks terjemahan diberi garis luar. Halaman tanpa teks langsung selesai di tahap pertama. Harganya: deteksi dan OCR jalan dua kali per halaman. `FAST_OVERLAY=false` kembali ke satu tahap.
- **Unggahan** (`app/services/storage.py`): berkas tersembunyi dan `__MACOSX` dibuang, urutan natural (`1, 2, 10`), batas ukuran dan jumlah halaman.
- **Cache**: kunci = hash gambar + opsi + glosarium + font + provider + model. Halaman yang sama dengan opsi sama tidak dikirim ke LLM lagi.
- **Webtoon** (`app/services/webtoon.py`): potongan berlebar sama disambung lalu dipotong ulang di celah panel.
- **Tahap job**: `GET /jobs/{id}` dan `/library` memuat `stage` (`fetching`, `downloading`, `translating`, `done`, `failed`) dan `fetch_error` (alasan link gagal, atau jumlah gambar yang dilewati).
- **URL sumber** dinormalisasi (tanpa `#fragment`, `utm_*`, slash akhir; host huruf kecil) sebelum disimpan dan dicari, jadi chapter yang sama dari app, ekstensi, atau link memakai hasil yang sama. Hash route (`#/chapter/5`, `#!/chapter/5`) tetap dipertahankan karena menandai chapter yang berbeda. Aturan TS dan Python dijaga sama lewat `shared/fixtures/urls/normalize.json`.

### Ambil dari link (`app/services/fetcher/`)

Cadangan untuk versi web tanpa ekstensi. Banyak situs memblokir IP datacenter atau memuat gambar lewat JavaScript; untuk situs seperti itu pesan galatnya menyarankan app atau ekstensi.

- `guard.py`: hanya `http`/`https` port 80/443, tanpa user:pass, tolak `localhost`/`*.internal`/nama satu label. IP dicek **saat koneksi dibuka** (backend jaringan httpcore khusus), jadi redirect dan DNS rebinding ke IP privat, loopback, link-local (metadata cloud), CGNAT, atau jaringan privat Railway (IPv6 ULA) ditolak. Proxy dari environment diabaikan.
- `client.py`: redirect diikuti manual (maks 5, tiap tujuan dicek ulang), batas ukuran HTML (`FETCH_MAX_HTML_MB`) dan gambar, timeout (`FETCH_TIMEOUT_SECONDS`), User-Agent browser (`FETCH_USER_AGENT`), cookie per job, `Referer` = URL chapter, unduh paralel terbatas (`FETCH_CONCURRENCY`) dengan jeda kecil per host, retry dengan backoff untuk 429/5xx, cek magic bytes.
- `extract.py`: port dari `shared/scan.ts` (atribut lazy, `srcset` terbesar, `<noscript>`, URL gambar di `<script>`, buang logo/iklan, kelompok gambar sefolder terbesar, minimal 2). Diuji dengan fixture HTML yang sama dengan app/ekstensi.
- `runner.py`: satu fetch per situs sekaligus; gambar yang gagal dilewati; hasil diserahkan ke pipeline biasa (sambung webtoon → antrean). Batas `FETCH_MAX_JOBS_PER_HOUR` (0 = fitur mati). Satu job link dibatasi `FETCH_TOTAL_SECONDS` (bawaan 300; situs yang mengirim data sangat lambat tidak menahan job selamanya), dan paling banyak `FETCH_PARALLEL_JOBS` job link berjalan bersamaan (bawaan 2, menjaga memori). Parsing HTML, validasi, dan penyimpanan berjalan di thread terpisah supaya API tetap responsif. Fetch yang terputus karena restart ditandai gagal.

### Kuota LLM dan server

- `DAILY_PAGE_LIMIT` (0 = tanpa batas): jumlah halaman per hari yang dikirim ke LLM. Kalau tercapai, halaman baru **ditahan** (job tetap "Diproses", tidak gagal) sampai hari kuota berganti pada `DAILY_RESET_HOUR_UTC` (bawaan 8 = tengah malam waktu Pasifik, saat kuota harian Gemini gratis direset). Respons job memuat `quota_wait_until`; app dan ekstensi menampilkan jam lanjutnya. Halaman dari cache, halaman tanpa teks, dan render ulang setelah edit tidak dihitung dan tidak ditahan (halaman yang hasilnya sudah ada di cache tetap selesai walau kuota habis). Retry manual pada halaman mengulang hitungan penundaan 429.
- Contoh: kuota Gemini Flash Lite gratis (cek angkanya di Google AI Studio) dikurangi cadangan untuk retry, mis. `DAILY_PAGE_LIMIT=400` kalau kuotanya 500 request/hari.
- Halaman tanpa teks tidak dikirim ke LLM (dicek di `LLMTranslator.translate_page`).
- 429 dari LLM: translator mencoba lagi beberapa kali dalam satu request (5–40 detik). Kalau masih 429, halaman **tertunda** (kembali ke antrean dengan pesan "Tertunda…") dan dicoba lagi otomatis setelah 1, 2, 4 … maks 60 menit; setelah 24 kali baru ditandai gagal.
- `/health` (dengan kunci) melaporkan `quota` (terpakai/batas/jam reset) dan `storage` (sisa disk, `low` kalau < 500 MB atau < 10%, ukuran folder model, apakah model ada di volume). App (Pengaturan) dan ekstensi (tes koneksi) memberi peringatan kalau ruang hampir penuh.
- **Lokasi model engine**: engine mengunduh model saat pertama dipakai ke `backend/engine/models` (di image: `/app/engine/models`), yaitu di luar volume. Setiap container baru (redeploy) mengunduh ulang, dan halaman pertama setelahnya lambat. `ENGINE_MODEL_DIR=/app/storage/models` menyimpannya di volume Railway. Ukuran sebenarnya terlihat di `/health` → `storage.models_mb` setelah satu chapter diterjemahkan; pindahkan ke volume kalau sisa volume 5 GB masih cukup setelah dikurangi ukuran itu.

### Engine di GPU Modal (`app/pipeline/modal_engine.py`)

Antrean, cache, kuota, dan penyimpanan tetap di server ini. Setiap halaman dikirim ke container GPU di Modal yang menjalankan deteksi, OCR, panggilan LLM, dan inpainting, lalu hasilnya dikembalikan. Tidak ada deploy terpisah: app Modal dijalankan dari server saat halaman pertama masuk dan berhenti saat server berhenti.

1. Daftar di modal.com, lalu buat token di Settings → API Tokens.
2. Isi variabel server (di Railway: tab Variables, sekaligus supaya cukup satu redeploy): `ENGINE_BACKEND=modal`, `MODAL_TOKEN_ID`, `MODAL_TOKEN_SECRET`.
3. Halaman pertama setelah itu lama (sekitar 10 menit) karena Modal membangun image, lalu mengunduh model ke volume Modal `rawlate-models`. Setelah itu container menyala dalam hitungan detik dan tetap hidup `MODAL_IDLE_SECONDS` (bawaan 120) setelah halaman terakhir.

- `MODAL_GPU` (bawaan `T4`, paling murah). Biaya per detik GPU menyala; cek di dashboard Modal.
- Variabel LLM (`LLM_*`, `ANTHROPIC_API_KEY`, `OPENAI_*`) diteruskan ke container sebagai Modal Secret. `API_KEY` dan token Modal tidak ikut dikirim.
- Kalau Modal tidak bisa dihubungi (token salah, gangguan), halaman memakai engine lokal selama 5 menit lalu Modal dicoba lagi. `MODAL_FALLBACK_LOCAL=false` membuat halaman gagal saja.
- Kesalahan halaman itu sendiri (JSON LLM salah, 429) tidak memicu fallback; tampil sebagai `EngineError: …` atau ditunda seperti biasa.
- `/health` (dengan kunci) → `engine.backend` menunjukkan `modal` atau `local`.
- Kembali ke CPU: `ENGINE_BACKEND=local`.

### Ukuran dan penyimpanan

- Hasil terjemahan disimpan sebagai WebP (`RESULT_FORMAT=webp`, `RESULT_QUALITY=90`), kira-kira sepertiga ukuran PNG. Pilihan lain: `jpeg`, atau `png` untuk hasil tanpa kompresi lossy.
- Resolusi hasil selalu sama dengan gambar asli (lebar × tinggi piksel); kompresi hanya mengubah ukuran berkas. Strip yang lebih tinggi dari 16.383 px otomatis memakai JPEG.
- Potongan webtoon yang disambung ulang disimpan sebagai JPEG kalau sumbernya JPEG/WebP.
- Menghapus chapter juga menghapus berkas cache yang tidak dipakai chapter lain.
- `JOB_RETENTION_DAYS=30` menghapus otomatis chapter yang sudah selesai dan tidak berubah selama 30 hari. Bawaan `0` (tidak pernah dihapus).
- Gambar dilayani dengan `Cache-Control: immutable` (URL berversi), jadi app tidak mengunduh ulang halaman yang sama.
- App: berkas sementara dibersihkan saat app dibuka; Pengaturan → Penyimpanan → **Hapus cache gambar**.
- Build Android rilis memakai minify + shrink resources. Untuk APK pribadi yang lebih kecil, bangun satu arsitektur saja: `npx expo run:android --variant release -- -PreactNativeArchitectures=arm64-v8a`.
- Versi web (`npx expo export -p web`): sekitar 1 MB terkirim (gzip), dipecah per layar.

## 4. Keamanan

- `app/security.py` (`ApiGuard`) memeriksa kunci sebelum body dibaca, jadi unggahan tanpa kunci tidak pernah ditulis ke disk.
- Kunci dibandingkan dalam waktu konstan. Kunci kosong atau masih nilai contoh ditolak (503).
- Terlalu banyak kunci salah dari satu klien (`AUTH_MAX_FAILURES` per 5 menit) diblokir sementara (429).
- Ukuran request dibatasi saat streaming: `MAX_UPLOAD_MB` untuk unggahan (`POST /jobs` dan `POST /jobs/{id}/pages`), 1 MB untuk endpoint lain.
- App mengunggah bertahap, 8 file per request ke job yang sama, dan mengulang request yang koneksinya putus setelah server menjawab lagi (maks 3 kali). CBZ/ZIP dan webtoon yang disambung tetap satu request.
- Hanya JPEG/PNG/WEBP/BMP/GIF (dan AVIF kalau Pillow mendukungnya) yang didekode; batas piksel dan batas ekstraksi arsip berlaku untuk seluruh unggahan.
- `/docs` dan `/openapi.json` mati kecuali `ENABLE_DOCS=true`.
- API key backend tidak pernah masuk ke halaman situs di WebView atau ke content script ekstensi; pesan dari halaman divalidasi sebelum dipakai.
- Jangan buka backend ke internet tanpa HTTPS. Pakai VPN (mis. Tailscale) atau reverse proxy dengan TLS.

## 5. App (`mobile/`)

Expo SDK 58, expo-router, TypeScript.

| Layar | Isi |
|---|---|
| Browser (awal) | Bilah URL, riwayat, bookmark, situs populer; WebView dengan tombol terjemah otomatis/manual. Versi web: tempel link chapter, server yang mengambil (`POST /jobs/from-url`). |
| Pustaka | Semua chapter, filter Diproses/Selesai/Offline. |
| Unggah | Galeri atau berkas, bahasa, honorifik, SFX, sambung webtoon, judul, instruksi, font. |
| Pengaturan | URL server, API key, model LLM, default terjemahan, mode reader, glosarium. |
| Chapter | Progres per halaman, ulangi, baca, simpan offline, ganti font, hapus. |
| Reader | Webtoon, manga (kanan→kiri), buku (kiri→kanan), zoom, toggle asli/terjemahan. |

Cara kerja browser:
1. Skrip (`src/lib/browserScript.ts`, dibangun dari `shared/scan.ts`) menggulir halaman supaya gambar lazy-load termuat, lalu mengumpulkan gambar chapter.
2. Kalau URL sudah pernah diterjemahkan, hasil lama dipakai.
3. Kalau belum, gambar diunduh oleh app dengan header `Referer` halaman. Kalau ditolak, byte diambil dari dalam halaman. Gambar dikirim ke backend sebagai job `source=browser`.
4. Tiap halaman yang selesai langsung menggantikan gambar di situs. **Lihat asli** mengembalikannya.
5. Untuk webtoon terpotong, hasil disisipkan setelah semua halaman selesai.
6. **Viewer per halaman** (manga yang digeser atau diklik untuk pindah halaman): setelah terjemahan dimulai, skrip memantau gambar di layar. Halaman yang baru muncul otomatis dikirim ke job yang sama (`POST /jobs/{id}/pages`) dan diganti di tempat, selama alamat halamannya sama (query dan hash boleh berubah). Halaman yang pernah dibuka tidak dikirim ulang. Viewer yang menggambar ulang di satu canvas yang sama belum terdeteksi.
7. Halaman yang berjajar dalam satu baris diurutkan dari kanan kalau viewer-nya `direction: rtl`.

Gambar atau CBZ yang di-share dari app lain masuk ke layar Unggah; link dibuka di Browser.

Terjemah otomatis berlaku per situs: tekan pil **ID** di bilah bawah browser untuk menyalakan/mematikan situs yang sedang dibuka. Sakelar di beranda browser mematikan semuanya sekaligus. Setelah chapter selesai, tombol **Berikutnya →** muncul kalau link chapter berikutnya ditemukan. Kalau server baru bangun dari sleep, panel menampilkan "Server sedang bangun…" dan menunggu sampai 90 detik.

Hasil terjemahan tidak keluar dari app: screenshot, rekam layar, dan pratinjau di daftar app terbaru diblokir (`expo-screen-capture`; Android dan iOS 13+), app tidak punya tombol unduh atau bagikan, dan gambar terjemahan di Browser tidak bisa disimpan lewat tekan lama. Salinan offline disimpan di penyimpanan privat app. Ini tidak berlaku untuk web app dan ekstensi, karena browser tidak bisa memblokir screenshot.

Saat app dibuka, layar splash menampilkan logo (`expo-splash-screen`, `assets/splash.png`) sampai layar pertama siap.

Build APK pribadi (browser bawaan dan blokir screenshot butuh build native, tidak jalan di Expo Go):

```bash
cd mobile
npx eas-cli@latest login                                 # sekali, akun Expo milik sendiri
npx eas-cli@latest build -p android --profile preview    # APK, unduh dari link yang diberikan
# atau lokal (butuh Android SDK + JDK 17): npx expo run:android --variant release
```

Pasang APK di HP (izinkan "instal dari sumber tidak dikenal"), buka Pengaturan, isi alamat server dan API key.

Logika pindai dipakai bersama app dan ekstensi: `shared/scan.ts`. Setelah mengubahnya, jalankan `npm run build:scan` di `mobile/` (membuat ulang `src/lib/scanRuntime.generated.ts`); `npm test` gagal kalau file itu basi. Fixture pola situs ada di `shared/fixtures/`.

## 5a. Ekstensi browser (`extension/`)

Manifest V3, TypeScript, dibangun dengan esbuild. Satu sumber untuk Chrome/Edge dan Firefox.

```bash
cd extension && npm install
npm run build        # dist/chrome dan dist/firefox
npm run typecheck && npm test
```

Pasang di Chrome/Edge (pribadi, tanpa Web Store):
1. Buka `chrome://extensions`, nyalakan **Developer mode**.
2. **Load unpacked** → pilih `extension/dist/chrome`.
3. Halaman Pengaturan terbuka otomatis: isi alamat server (mis. URL Railway) dan API key, tekan **Simpan**. Chrome meminta izin ke alamat server; izinkan. Pesan "Terhubung · provider model" berarti siap.
4. Setelah `npm run build` ulang, tekan tombol muat ulang ekstensi di `chrome://extensions`.

Pasang di Firefox (desktop dan Android), pribadi lewat AMO *unlisted* (tidak tampil di toko):
1. Buat kunci API di addons.mozilla.org → Developer Hub → *Manage API Keys* (sekali).
2. `cd extension && npm run build:firefox`, lalu
   `WEB_EXT_API_KEY=... WEB_EXT_API_SECRET=... npm run sign:firefox` (jangan simpan kunci ini di repo). Hasilnya `.xpi` di `dist/signed/`.
3. Desktop: `about:addons` → ikon roda → *Install Add-on From File…* → pilih `.xpi`.
4. Android (Firefox 128+): *Settings → About Firefox*, ketuk logo 5 kali untuk menyalakan menu debug, lalu *Settings → Install add-on from file* dan pilih `.xpi` yang sudah disalin ke HP.
5. Uji cepat tanpa tanda tangan (desktop, hilang saat browser ditutup): `about:debugging` → *This Firefox* → *Load Temporary Add-on* → `dist/firefox/manifest.json`.

Di Firefox, hasil dipasang sebagai `data:` URL (halaman Firefox tidak bisa memuat `blob:` buatan content script).

Pakai:
- Buka chapter, klik ikon Rawlate → **Terjemahkan halaman ini**. Tombol melayang di kanan bawah menampilkan progres, **Lihat asli**/**Tampilkan terjemahan**, dan **Chapter berikutnya** kalau link-nya ditemukan.
- **Terjemah otomatis di situs ini** (popup) meminta izin untuk situs itu saja, lalu setiap halaman chapter di situs itu langsung diterjemahkan.
- Kalau gambar ada di host lain yang menolak permintaan, popup menampilkan **Izinkan gambar dari …**; klik, lalu terjemahan diulang. Opsi **Izinkan semua situs** ada di Pengaturan (tidak wajib).
- **Judul seri** di popup disimpan per situs dan dipakai untuk glosarium.
- Server Railway yang tidur: ekstensi menunggu sampai 90 detik dengan status "Server sedang bangun…".

Cara kerja dan keamanan:
- Content script hanya disuntikkan saat tombol ditekan (`activeTab`) atau di situs yang dipilih untuk otomatis; tidak ada izin `<all_urls>` permanen.
- API key hanya dibaca oleh background (service worker). Content script tidak pernah membacanya; hasil dikirim ke halaman sebagai gambar lalu dipasang sebagai `blob:` URL.
- Background mengunduh gambar dengan `Referer` halaman (aturan `declarativeNetRequest` sesi, hanya untuk request ekstensi). Kalau gagal, gambar diambil dari dalam halaman (fetch dengan cookie halaman, lalu canvas). Gambar yang tetap gagal dilewati.
- Pesan dari content script divalidasi (tipe, ukuran, hanya URL `http(s)` dan `data:`).
- Chapter berikutnya di latar (opsi, mati secara bawaan): setelah chapter selesai dan tab sedang dilihat, HTML chapter berikutnya diambil sekali, gambar diekstrak tanpa render (`extractImageUrlsFromHtml`), lalu dikirim sebagai job. Saat dibuka, hasilnya dipakai ulang.

Uji end-to-end (backend dengan prosesor tiruan, situs uji dengan hotlink protection, Chromium dari Playwright):

```bash
pip install playwright && playwright install chromium   # sekali
cd extension && npm run build && cd ..
backend/.venv/Scripts/python extension/e2e/run_e2e.py   # Linux/macOS: backend/.venv/bin/python
```

## 6. Catatan uji

Tes unit: `python -m pytest` di `backend/` (butuh submodule `engine` dan OpenCV untuk tes typesetter), `npm test` di `mobile/` dan `extension/` (Node 22+).

- Engine di CPU 4 core: sekitar 17 detik per halaman Jepang (sampel sintetis). OCR 48px akurat untuk Jepang dan Korea; `mocr` tidak cocok untuk Korea.
- Translator bawaan engine (NLLB) kualitasnya rendah dan melewati teks Korea; karena itu dipakai LLM.
- Render bawaan engine membuat teks Latin vertikal; dipakai arah horizontal dan typesetter sendiri (`app/pipeline/typeset.py`).

Sudah teruji otomatis (tanpa perangkat):
- ekstensi Chrome end-to-end dengan backend tiruan dan situs uji ber-hotlink-protection (`extension/e2e/run_e2e.py`): pindai, unduh dengan Referer, konversi AVIF, ganti gambar, Lihat asli, API key tidak masuk halaman;
- versi web: tempel link → server mengambil → chapter selesai; link internal ditolak;
- bundle Android dan web (`npx expo export`).

Belum teruji:
- app di HP sungguhan (WebView native, share, offline, gestur);
- ekstensi di situs manga sungguhan, di Firefox desktop/Android, dan tanda tangan AMO;
- jalur tempel link terhadap situs sungguhan dari IP Railway;
- API LLM asli (uji memakai klien tiruan);
- build Docker;
- halaman manga asli dan GPU.

## 7. Rencana lanjutan

Belum dikerjakan.

### Login Google
Tujuan: akses per akun saat backend dibuka ke internet.
- Backend: verifikasi ID token Google (`google-auth`), `ALLOWED_EMAILS` di `.env`, token sesi sendiri yang bisa dicabut; `X-API-Key` tetap sebagai opsi lokal.
- App: tombol masuk (`@react-native-google-signin/google-signin`), token di `expo-secure-store`, tidak pernah masuk ke WebView.
- Disiapkan pemilik: project Google Cloud, OAuth consent screen (External, Testing), Client ID Android/iOS/Web.

### Hosting: Oracle Cloud Always Free
- VM ARM Ampere A1 (sampai 4 OCPU / 24 GB), tidak tidur. Kebutuhan backend sekitar 3–6 GB RAM.
- Dockerfile disesuaikan untuk aarch64; HTTPS lewat Caddy + domain gratis; firewall hanya 80/443 + SSH.
- Login Google dipasang sebelum backend dibuka ke internet.
- Cadangan: Hugging Face Spaces (tidur saat tidak dipakai). Railway dan Render gratis tidak cukup.
