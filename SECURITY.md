# Kebijakan Keamanan

## Melaporkan celah

Jangan laporkan celah keamanan lewat issue publik. Gunakan **Security → Report a vulnerability** (GitHub private vulnerability reporting) di repo ini. Sertakan:

- deskripsi celah dan dampaknya;
- langkah reproduksi;
- versi atau commit yang terdampak.

Laporan akan ditanggapi secepatnya. Perbaikan dirilis sebelum detail celah diumumkan.

## Cakupan

Termasuk:
- backend FastAPI (`backend/app`): autentikasi, upload, akses file;
- app Expo (`mobile/`): penyimpanan kredensial, isolasi WebView.

Di luar cakupan:
- celah di engine `backend/engine` (laporkan ke [manga-image-translator](https://github.com/zyddnys/manga-image-translator));
- celah di penyedia LLM;
- celah di situs pihak ketiga;
- backend yang dibuka ke internet tanpa HTTPS atau dengan `API_KEY` lemah.

## Versi yang didukung

Hanya commit terbaru di branch `main`.
