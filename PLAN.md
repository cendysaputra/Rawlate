# PLAN — Terjemah Langsung dari Browser

Rencana v2 Panelingo. Rencana v1 (Fase 0–5, semua sudah selesai) dipindah ke [`docs/PLAN-v1.md`](docs/PLAN-v1.md).

Tujuan v2: buka chapter di browser seperti biasa, lalu gambarnya langsung diganti terjemahan di halaman itu. Tidak perlu mengunduh gambar dulu, tidak perlu pindah app. Polanya sama dengan penerjemah manga berbasis browser yang sudah umum (browser bawaan di app HP + ekstensi browser di desktop), tapi memakai backend Panelingo sendiri di Railway.

Tetap untuk pemakaian pribadi: satu pengguna, tanpa akun publik, hasil terjemahan tidak dibagikan, ekstensi tidak dipublikasikan di toko.

---

## 1. Kondisi sekarang

| Jalur | Cara kerja | Batasan |
|---|---|---|
| Unggah (`upload.tsx`) | Pilih gambar/CBZ/ZIP → `POST /jobs` → baca di Pustaka | Gambar harus ada di perangkat dulu |
| Browser bawaan, app HP (`index.tsx` + `lib/browserScript.ts`) | WebView membuka situs, skrip menggulir halaman, mengumpulkan `<img>`, app mengunduh gambar dengan `Referer`, `POST /jobs` (`source=browser`), lalu gambar di halaman diganti hasilnya | **Sudah dibangun, belum pernah dicoba di HP sungguhan.** Butuh APK (development/preview build), tidak jalan di Expo Go |
| Versi web (lang.cendys.com) | Link hanya dibuka di tab baru | **Tidak menerjemahkan apa pun.** Halaman web tidak bisa membaca atau mengubah halaman situs lain (aturan lintas-origin) |

Kesimpulan: model "by browser" sebenarnya sudah ada di app HP, tinggal dipasang dan diuji. Yang belum ada adalah versi untuk browser desktop/web, dan itu hanya bisa lewat **ekstensi browser** (atau backend yang mengambil halaman sendiri sebagai cadangan).

Kondisi server: backend Docker di Railway (Hobby, CPU, sleep mode aktif, volume 5 GB di `/app/storage`), LLM Gemini Flash Lite tier gratis, front end web di Cloudflare Pages.

## 2. Tiga jalur, satu backend

```
A. App Android  ── WebView + skrip injeksi ──┐
B. Ekstensi     ── content script ───────────┼──▶ Backend Railway: POST /jobs (source=browser)
   (Chrome/Firefox)                          │       antrean → engine → LLM → typesetter
C. Tempel link  ── backend ambil halaman ────┘       hasil ──▶ gambar diganti di halaman / Pustaka
   (lang.cendys.com, cadangan)
```

Prinsip yang sama untuk A dan B: **gambar diambil oleh browser pengguna**, bukan oleh server. Browser sudah punya cookie, `Referer`, dan lolos pengecekan situs; server di datacenter sering diblokir. Server hanya menerima gambar dan mengembalikan hasil.

Urutan prioritas: B (Cendi lebih sering baca di desktop) → A (kodenya sudah ada, tinggal dipasang dan diuji) → C (cadangan untuk web tanpa ekstensi).

## 3. Alur pengguna (target)

1. Buka situs dan chapter di browser bawaan app (A) atau di Chrome/Firefox dengan ekstensi Panelingo (B).
2. Kalau situs ditandai "terjemah otomatis", pemindaian langsung jalan. Kalau tidak, tekan tombol **Terjemahkan** (bilah bawah di app, ikon ekstensi/tombol melayang di desktop).
3. Halaman digulir otomatis supaya gambar lazy-load termuat, gambar chapter dikumpulkan dan dikirim.
4. Tiap halaman yang selesai langsung menggantikan gambar aslinya di situs. Progres terlihat (mis. "Menerjemahkan 7/32").
5. **Lihat asli** mengembalikan gambar asli; tekan lagi untuk kembali ke terjemahan.
6. Kalau URL itu sudah pernah diterjemahkan, hasil lama dipakai tanpa memanggil LLM.
7. Semua chapter tetap masuk Pustaka (offline, CBZ, edit balon, glosarium).
8. Di lang.cendys.com tanpa ekstensi: tempel link → backend mencoba mengambil chapter sendiri (C). Kalau situs memblokir, pesan jelas + saran pakai app/ekstensi.

## 4. Jalur A — App Android (browser bawaan)

Kodenya sudah ada; pekerjaannya memasang, menguji, dan merapikan.

- Build APK pribadi lewat EAS (`eas build -p android --profile preview`) atau `npx expo run:android --variant release`, lalu pasang manual (sideload).
- Uji di HP dengan situs yang Cendi pakai: pemindaian lazy-load, unduh dengan `Referer`, cadangan ambil byte dari dalam halaman, penggantian gambar, webtoon terpotong.
- Catat dan perbaiki yang gagal per situs (pemilih gambar, gambar iklan ikut terambil, urutan halaman).
- Tambahan kecil:
  - "Server sedang bangun…" saat `/health` lambat (sleep mode Railway);
  - daftar situs "terjemah otomatis" (sekarang ada tombol otomatis/manual, jadikan per domain);
  - tombol **Chapter berikutnya** kalau link-nya terdeteksi di halaman.
- iOS tidak termasuk dulu (butuh akun Apple Developer untuk memasang build).

## 5. Jalur B — Ekstensi browser

Folder baru `extension/` (TypeScript, Manifest V3, build dengan esbuild/Vite). Target: Chrome/Edge desktop, lalu Firefox (desktop dan Android, karena Firefox Android mendukung ekstensi).

### 5.1 Komponen

| Bagian | Tugas |
|---|---|
| Content script | Disuntikkan ke halaman chapter. Pindai dan gulir (port dari `browserScript.ts`), kumpulkan gambar, ganti `src` gambar dengan hasil, tombol melayang kecil + indikator progres |
| Background (service worker) | Satu-satunya yang memegang URL server dan API key. Mengunduh gambar, memanggil backend, polling job, mengambil hasil sebagai blob lalu dikirim ke content script |
| Popup | Tombol Terjemahkan, Lihat asli, status, "terjemah otomatis di situs ini" |
| Options | URL server, API key, bahasa sumber, honorifik, SFX, font, model, judul/glosarium |

### 5.2 Mengambil gambar

1. Coba `fetch` dari background dengan izin host situs itu (lolos CORS). `Referer` dipasang lewat aturan `declarativeNetRequest` khusus untuk request ekstensi.
2. Kalau ditolak (hotlink protection ketat), ambil dari dalam halaman: `fetch` di content script dengan cookie halaman, atau gambar yang sudah tampil digambar ke canvas (hanya bisa kalau gambar tidak "tainted").
3. Gambar yang gagal diambil ditandai dan dilewati, chapter tetap jalan.

### 5.3 Keamanan ekstensi

- API key hanya di `chrome.storage.local` milik ekstensi dan dipakai oleh background. Tidak pernah masuk ke halaman atau content script.
- Pesan dari content script divalidasi (tipe, ukuran, hanya URL `http(s)`/`data:`), sama seperti app.
- Izin minimal: `activeTab` + izin host opsional yang diminta per situs saat pertama dipakai, bukan `<all_urls>` permanen. Host backend diberi izin tetap supaya tidak kena CORS.
- Hasil terjemahan disisipkan sebagai `blob:` URL; kode situs tidak bisa memakai kunci untuk memanggil backend.

### 5.4 Berbagi kode dengan app

- Logika pindai/saring gambar dipindah ke modul bersama (`shared/scan.ts`) yang dipakai `browserScript.ts` (dijadikan string saat build) dan content script, supaya perbaikan untuk satu situs berlaku di dua tempat.
- Tipe API (`types.ts`) dan klien (`api.ts`) dipakai ulang sebisanya.

### 5.5 Distribusi

- Pribadi saja: Chrome "Load unpacked" (mode developer), Firefox lewat penandatanganan AMO *unlisted* (tidak tampil di toko).
- Tidak dipublikasikan di Chrome Web Store / AMO publik.

## 6. Jalur C — Backend mengambil dari link (cadangan)

Untuk lang.cendys.com saat ekstensi tidak tersedia (mis. Chrome Android). Banyak situs akan memblokir IP datacenter, jadi ini cadangan, bukan jalur utama.

### 6.1 Endpoint

| Method | Endpoint | Fungsi |
|---|---|---|
| POST | `/jobs/from-url` | Body JSON: `url`, opsi terjemahan, `title?`, `stitch?`. Langsung balas `job_id` dengan tahap `fetching` |
| GET | `/jobs/{id}` | Ditambah `stage` (`fetching`, `downloading`, `translating`, `done`, `failed`) dan `fetch_error` |

Job memakai `source="link"`. `Page` dibuat setelah gambar terunduh, jadi worker lama tidak berubah. Kolom baru ditambah dengan `ALTER TABLE` saat startup.

### 6.2 Pengambil (`app/services/fetcher/`)

1. **Perlindungan SSRF (wajib):** hanya `http`/`https` port 80/443; resolve DNS dulu dan tolak IP privat, loopback, link-local, metadata cloud, jaringan internal Railway; setiap redirect dicek ulang (maks 5); batas ukuran HTML dan gambar; timeout.
2. Ambil HTML dengan `httpx`, User-Agent browser biasa, cookie jar per job.
3. Ekstraksi gambar dengan logika yang sama dengan `shared/scan.ts` versi Python: `src`, atribut lazy (`data-src`, `data-lazy-src`, `data-original`, `data-cfsrc`, …), `srcset` terbesar, `<noscript>`, URL gambar dalam JSON di `<script>`; buang logo/iklan/ikon; pilih kelompok gambar terbesar yang sejenis; minimal 2 gambar.
4. Unduh paralel terbatas dengan `Referer` = URL chapter, retry dengan backoff, cek magic bytes.
5. Serahkan ke pipeline lama (`collect_pages` → `stitch_webtoon` → worker).
6. Satu fetch per domain sekaligus dengan jeda kecil. Batas job dari link per jam (mis. 30).

Browser headless (Playwright) sengaja tidak dimasukkan: menambah ratusan MB image dan RAM di Railway, sementara jalur A/B sudah memakai browser sungguhan.

## 7. Cache dan pemakaian ulang

- Cache gambar yang ada (hash + opsi + model) berlaku untuk semua jalur.
- URL dinormalisasi (buang `#fragment`, `utm_*`, slash akhir) sebelum dicek ke `source_url`, jadi membuka chapter yang sama dari app atau ekstensi memakai hasil yang sama.
- Gambar asli disimpan di server, jadi "Lihat asli" di Pustaka tetap jalan walau situs menghapus chapter.

## 8. Kuota dan biaya

- **LLM (Gemini Flash Lite, tier gratis):** satu request per halaman, ditambah retry kalau JSON rusak. Kuota harian tier gratis terbatas (angka pastinya cek di Google AI Studio). Contoh: kalau kuotanya 500 request/hari dan satu chapter sekitar 40–60 halaman, itu kira-kira 8–12 chapter per hari.
  - `.env` `DAILY_PAGE_LIMIT` (0 = tanpa batas). Kalau tercapai, job ditahan, bukan gagal.
  - Halaman yang kena 429 dari LLM ditandai "tertunda" dan dicoba lagi otomatis.
  - Halaman tanpa teks tidak dikirim ke LLM (cek dulu apakah sudah begitu).
  - Terjemah otomatis hanya untuk situs yang dipilih, supaya kuota tidak habis untuk halaman yang cuma dilihat sekilas.
- **Railway:** CPU dan RAM dibayar sesuai pakai. Perlu dicek apakah bangun dari sleep atau redeploy membuat model engine (beberapa GB) diunduh ulang; kalau iya, pertimbangkan menyimpannya di volume setelah ukurannya diukur (volume maks 5 GB).
- **Penyimpanan:** `JOB_RETENTION_DAYS=14` sudah aktif; `/health` melaporkan sisa ruang, app/ekstensi memberi peringatan kalau hampir penuh.

## 9. Risiko

| Risiko | Dampak | Penanganan |
|---|---|---|
| Struktur situs berubah | Pemindaian gagal | Modul pindai bersama + fixture HTML per situs + tombol "laporkan gagal" yang mencatat domain |
| Hotlink protection / anti-bot | Gambar tidak terambil | Ambil dari dalam halaman (A/B); jalur C hanya cadangan; tidak mencoba membobol CAPTCHA atau proteksi berat |
| Gambar di-scramble/canvas | Hasil kacau | Di luar cakupan; deteksi lalu beri pesan |
| Kuota LLM gratis habis | Antrean tertahan | `DAILY_PAGE_LIMIT`, status tertunda, cache, otomatis hanya di situs pilihan |
| Ekstensi membawa API key | Kunci bocor ke situs | Kunci hanya di background, tidak pernah di halaman |
| Terms of service situs dan hak cipta | Risiko hukum | Hanya dibaca sendiri, tanpa berbagi hasil, tanpa crawling (hanya chapter yang dibuka), ekstensi tidak dipublikasikan |
| Backend terbuka di internet | Penyalahgunaan | API key + batas laju + SSRF guard; Login Google (rencana di DOCS) tetap kandidat |

## 10. Fase pengerjaan

### Fase 1 — Modul pindai bersama
- [x] Pindahkan logika pindai/saring ke `shared/scan.ts`, `browserScript.ts` dibangun dari modul itu (app tetap jalan seperti sebelumnya).
- [x] Fixture per pola situs + tes (`npm test`). Fixture JSON di `shared/fixtures/`; fixture situs asli menunggu daftar situs dari Cendi (bagian 12).
- [x] Normalisasi URL untuk pemakaian ulang hasil.

### Fase 2 — Ekstensi Chrome (desktop)
- [x] `extension/` Manifest V3: content script, background, popup, options.
- [x] Ambil gambar (background + `declarativeNetRequest` untuk `Referer`, cadangan dari dalam halaman).
- [x] Kirim ke `POST /jobs` (`source=browser`), polling, ganti gambar per halaman, Lihat asli.
- [x] Izin host per situs, API key hanya di background.
- [x] Panduan pasang di `docs/DOCS.md`.
- [ ] Uji di 3–5 situs yang Cendi baca; catat hasil per situs. (Uji E2E otomatis dengan situs tiruan sudah lulus: `extension/e2e/run_e2e.py`; situs asli menunggu daftar dari Cendi.)
- [x] Pesan "server sedang bangun" saat backend Railway baru bangun dari sleep.

### Fase 3 — Firefox dan kenyamanan
- [x] Build Firefox (desktop + Android) dan skrip tanda tangan AMO unlisted (`npm run sign:firefox`). Tanda tangan butuh kunci AMO milik Cendi; belum diuji di Firefox sungguhan.
- [x] Chapter berikutnya, terjemah chapter berikutnya di latar (maks 1, hanya kalau sedang dibaca). Di ekstensi; opsi mati secara bawaan.
- [x] Kelompokkan chapter per judul di Pustaka (judul seri, lalu situs).

### Fase 4 — App Android di HP sungguhan
- [ ] Profil `preview` di `eas.json` (sudah), build APK, pasang di HP (butuh akun Expo dan HP Cendi; langkah di DOCS bagian 5).
- [ ] Uji browser bawaan di 3–5 situs yang Cendi pakai; catat hasil per situs di `docs/DOCS.md`.
- [x] Perbaiki pemindaian/unduhan yang gagal (modul pindai bersama dari Fase 1); pesan "server sedang bangun". Perbaikan per situs menyusul hasil uji di HP.
- [x] Terjemah otomatis per domain, tombol Chapter berikutnya.

### Fase 5 — Tempel link di lang.cendys.com (cadangan)
- [x] `app/services/fetcher/` + SSRF guard + tes.
- [x] `POST /jobs/from-url`, kolom `stage`/`fetch_error`.
- [x] Kolom tempel link di versi web, pesan saat situs memblokir.
- [x] `.env.example`: `FETCH_TIMEOUT_SECONDS`, `FETCH_MAX_HTML_MB`, `FETCH_CONCURRENCY`, `FETCH_USER_AGENT`, `FETCH_MAX_JOBS_PER_HOUR`.

### Fase 6 — Hemat kuota dan server
- [x] `DAILY_PAGE_LIMIT`, halaman tertunda, retry otomatis.
- [x] Lewati LLM untuk halaman tanpa teks (sudah begitu sejak v1; kini juga tidak dihitung kuota).
- [x] Ukur lokasi model engine (volume vs unduh ulang); sisa ruang di `/health`. Model ada di luar volume (unduh ulang tiap container baru); `ENGINE_MODEL_DIR` bisa memindahkannya. Ukuran MB dibaca dari `/health` di Railway.

## 11. Di luar cakupan

- Crawling seluruh seri atau situs.
- Melewati CAPTCHA, paywall, login, atau proteksi anti-bot berat.
- Membagikan hasil terjemahan atau memublikasikan ekstensi.
- iOS dan akun banyak pengguna.

## 12. Yang perlu diputuskan Cendi

Sudah diputuskan: Cendi lebih sering baca di desktop, jadi ekstensi didahulukan.

1. Daftar 3–5 situs yang paling sering dibaca, untuk fixture Fase 1 dan uji Fase 2.
2. Jalur C (tempel link di web) perlu atau cukup app + ekstensi?
3. Batas halaman per hari untuk menjaga kuota Gemini.
