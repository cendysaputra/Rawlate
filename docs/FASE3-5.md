# Fase 3–5 — App Expo, fitur lanjutan, browser in-app

App ada di `mobile/` (Expo SDK 58, expo-router, TypeScript). Pemakaian utamanya seperti browser manga: buka situs, dan halaman chapter yang sedang dibaca langsung diganti hasil terjemahan. Unggah manual tetap ada untuk file di HP.

## Layar
| Tab / layar | Isi |
|---|---|
| **Browser** (layar awal) | Beranda: bilah cari/URL, Riwayat, Bookmark, situs populer. Saat membuka situs: WebView, toolbar (mundur, maju, beranda, ☆ bookmark, tombol **ID otomatis/manual**). |
| **Pustaka** | Semua chapter (dari unggah, browser, atau share), filter Diproses/Selesai/Offline, progres langsung. |
| **Unggah** | Pilih dari galeri atau file (JPG/PNG/WEBP/CBZ/ZIP), bahasa sumber, honorifik, SFX, sambung webtoon, judul (glosarium), instruksi, font. |
| **Pengaturan** | URL server + API key (tes koneksi), model LLM, default terjemahan, mode reader, glosarium per judul. |
| Chapter | Progres per halaman, ulangi halaman gagal, Baca, Unduh CBZ, Simpan offline, ganti font (render ulang tanpa LLM), Hapus. |
| Reader | Webtoon (vertikal), Manga (kanan→kiri), Buku (kiri→kanan). Pinch-zoom + ketuk dua kali di mode halaman, toggle Asli/Terjemahan. Membaca dari salinan offline kalau server tidak terjangkau. |
| Edit balon | Teks asli + kolom terjemahan per balon. Simpan → backend render ulang halaman itu saja (tanpa LLM), gambar baru otomatis tampil. |

## Cara kerja browser (Fase 5)
1. Setelah halaman selesai dimuat (mode otomatis), skrip disuntikkan ke halaman (`src/lib/browserScript.ts`). Skrip menggulir sampai bawah supaya gambar lazy-load termuat (`data-src`, `srcset`, gambar yang ditambahkan saat scroll ditangkap `MutationObserver`), lalu mengumpulkan gambar chapter. Avatar, ikon, dan iklan kecil dibuang.
2. Kalau URL ini sudah pernah diterjemahkan, hasil lama dipakai langsung tanpa unduh ulang.
3. Kalau belum, gambar diunduh **oleh app**, bukan server, dengan header `Referer` halaman, jadi lolos proteksi hotlink. Kalau tetap ditolak, byte gambar diambil dari dalam halaman (fetch dengan cookie situs, atau canvas). Gambar lalu dikirim ke backend sebagai job `source=browser`.
4. Begitu tiap halaman selesai, gambar di situs langsung diganti hasilnya, tanpa menunggu satu chapter. Tombol **Lihat asli** mengembalikan gambar asli.
5. **Webtoon terpotong**: kalau gambar terdeteksi sebagai potongan berlebar sama, backend menyambungnya lalu memotong ulang di celah panel (`app/services/webtoon.py`), supaya balon yang terbelah antar potongan tetap utuh. Dalam mode ini hasil disisipkan setelah semua halaman selesai.

API key backend **tidak pernah** dimasukkan ke halaman situs. Gambar hasil diunduh app dengan header, lalu disuntikkan sebagai data URL.

## Share dari app lain
Gambar/CBZ yang di-share masuk ke layar Unggah. Link yang di-share dibuka di Browser.

## Menjalankan app
```bash
cd mobile
npm install
npx expo start          # lalu buka di HP
```
Browser in-app (WebView), share intent, dan penyimpanan offline butuh **development build**, bukan Expo Go:
```bash
npx expo run:android            # perlu Android Studio, atau:
npx eas-cli@latest build --profile development --platform android
```
HP dan PC harus satu jaringan. Isi Pengaturan → alamat backend `http://<IP-PC>:8000` dan `API_KEY`.

## Status pengujian
- `npx tsc --noEmit` bersih. Bundle web dan Android (`npx expo export`) berhasil dibuat.
- Versi web diuji dengan Playwright terhadap backend sungguhan: atur server → unggah 5 halaman → progres → pustaka → reader (webtoon, manga, toggle asli) → edit balon → render ulang tampil.
- Skrip injeksi browser diuji di Chromium dengan halaman tiruan: gambar `data-src`, gambar yang muncul saat scroll, avatar tersaring, ambil byte, ganti gambar, kembalikan asli, dan mode sisip.
- **Belum diuji di HP sungguhan** (WebView native, share intent, offline, gesture zoom). Sandbox ini tidak punya emulator.
