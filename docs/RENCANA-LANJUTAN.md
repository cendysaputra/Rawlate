# Rencana lanjutan

Catatan keputusan setelah semua fase di `PLAN.md` selesai. Belum dikerjakan.

## Status saat ini (belum teruji)

- App belum dicoba di HP: browser in-app, terjemah otomatis, share, offline, gestur.
- Belum dicoba dengan Claude API asli (uji memakai LLM tiruan).
- Typesetter baru (`backend/app/pipeline/typeset.py`) baru diuji di halaman sampel sintetis.
- Build Docker belum terverifikasi (apt diblokir di lingkungan uji).
- Branch `claude/sharp-noether-n2j4r9` masih perlu dihapus manual di GitHub.

## Keputusan: tetap Expo

Flutter tidak lebih ringan secara berarti. Expo dipertahankan karena:

- skrip injeksi WebView juga JavaScript (satu bahasa);
- bisa diuji lewat web;
- EAS build tanpa Mac + update OTA.

## 1. Login Google

Tujuan: backend akan terbuka ke internet (lihat bagian 2), jadi akses dikunci per akun, bukan satu API key bersama.

Biaya: gratis (Google Sign-In untuk login biasa tidak berbayar).

### Yang disiapkan pemilik

1. Google Cloud Console → project baru → OAuth consent screen:
   - tipe External, status Testing;
   - email sendiri sebagai test user.
2. OAuth Client ID:
   - Android: package `com.panelingo.app` + SHA-1 keystore build (lihat `eas credentials`).
   - iOS: bundle ID app (kalau dipakai di iPhone).
   - Web: dipakai backend untuk verifikasi token.
3. Client ID bukan rahasia; client secret tidak diperlukan. Nilai masuk ke `.env` / `app.json`, tidak ditulis di chat atau commit message.

### Implementasi

- Backend:
  - verifikasi ID token Google (`google-auth`);
  - `ALLOWED_EMAILS` di `.env` (+ contoh di `.env.example`);
  - mengeluarkan token sesi sendiri yang bisa dicabut;
  - `X-API-Key` tetap ada sebagai opsi lokal.
- App:
  - tombol "Masuk dengan Google" (`@react-native-google-signin/google-signin`, butuh development build);
  - token sesi disimpan di `expo-secure-store`;
  - token tidak pernah masuk ke halaman situs di WebView.

## 2. Hosting backend: Oracle Cloud Always Free

PC sendiri ditolak: kalau PC mati, terjemahan ikut mati.

Kebutuhan backend:
- RAM ±3–6 GB (torch + model deteksi/OCR/inpainting) dan beberapa GB disk;
- tanpa GPU, perkiraan belasan sampai puluhan detik per halaman.

Perbandingan (sesuai info terakhir, belum dicek ulang; harga/kuota bisa berubah):

| Opsi | Catatan |
|---|---|
| Oracle Cloud Always Free | **Dipilih.** VM ARM Ampere A1 sampai 4 OCPU / 24 GB RAM, tidak tidur. Daftar butuh kartu kredit untuk verifikasi; slot ARM kadang penuh. |
| Hugging Face Spaces (CPU gratis) | Cadangan. ±2 vCPU / 16 GB, tapi tidur saat tidak dipakai (start pertama lambat). |
| Railway | Tidak gratis permanen (kredit trial, lalu berbayar). |
| Render (gratis) | RAM 512 MB, tidur → tidak cukup. |

Biaya LLM (Claude API) tetap terpisah dari server.

### Yang disiapkan pemilik

1. Akun Oracle Cloud.
2. VM Ampere A1 (misal 4 OCPU / 24 GB), Ubuntu. Kalau "out of capacity", coba region/jam lain.
3. SSH key.

### Implementasi

- Dockerfile disesuaikan untuk ARM (aarch64); torch punya wheel ARM.
- Skrip setup VM:
  - Docker;
  - HTTPS lewat Caddy + domain gratis (mis. DuckDNS);
  - firewall: hanya 80/443 + SSH.
- Login Google (bagian 1) dipasang sebelum backend dibuka ke internet.
