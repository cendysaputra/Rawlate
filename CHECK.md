# CHECK — hal yang perlu dicek nanti

## Kotak teks sementara (overlay) kurang rapi

Ditemukan di comic.pixiv.net (12 Des 2026), saat tahap pertama ("Menerjemahkan 0/12 · teks di 1 halaman"), sebelum halaman selesai di-render.

Status: **belum selesai**. Dicek ulang 12 Des 2026 dengan membaca kode dan menguji `overlay_regions` pada gambar sintetis (balon elips 220×520 px, kolom teks vertikal 40×380 px). Belum diuji pada halaman pixiv asli dengan engine.

**Gejala**
- Huruf Jepang asli masih menyembul di luar kotak terjemahan. Contoh: balon gelap di bawah halaman, "だよ" masih terlihat di bawah kotak.
- Teks Indonesia dipaksa masuk ke kolom sempit setinggi teks vertikal aslinya, sehingga hurufnya kecil dan banyak patah baris.
- Di balon gelap bergradasi, kotak berwarna abu-abu rata dengan teks gelap, kurang kontras dan tampak menempel kasar.

**Yang sudah berubah** (commit `e47ec8c`, setelah catatan ini dibuat)
- Padding sisi panjang sekarang `OVERLAY_PAD_LONG = 0.1` dari sisi panjang; sisi pendek tetap `OVERLAY_PAD = 0.08`.
- Kotak di dalam balon dihitung dari lobus balon tempat teks berada (`_bubble_lobe`), dengan skala coba 0,9 sampai 0,48.

**Hasil cek**

| Dugaan | Hasil |
| --- | --- |
| Padding sisi panjang terlalu kecil | Sebagian teratasi. Kalau kotak deteksi berhenti 55 px sebelum ujung kolom, masih 21 px huruf asli yang terlihat. Padding 10% hanya menutup selisih sampai sekitar 10% tinggi kolom. |
| Balon bergradasi tidak terdeteksi sebagai balon | Sebagian salah. Hasilnya bergantung pada kuatnya gradasi (lihat tabel di bawah). Kasus terburuk justru saat balon **terdeteksi**. |
| `fit` di `shared/overlay.ts` tidak pernah melebarkan kotak | Benar. `fit` hanya mengecilkan font sampai 9 px layar, lalu menambah tinggi kotak. |

Balon gelap bergradasi vertikal, kotak deteksi pas dengan hurufnya:

| Gradasi (gelap–terang) | Terdeteksi balon | Kotak | Huruf asli yang terlihat |
| --- | --- | --- | --- |
| 20–110 | ya | 140×455, abu-abu rata (66) | tidak ada |
| 10–160 | ya | 156×277, abu-abu rata (87) | 52 px di atas, 51 px di bawah |
| 10–220 ke atas | tidak | 344×460, warna `block.bg` | tidak ada |

**Penyebab yang terbukti**
- Huruf menyembul di balon bergradasi: `_find_bubble` hanya mengambil piksel yang warnanya dalam `COLOR_TOLERANCE = 40` dari median area teks. Pada gradasi sedang, "balon" yang ditemukan hanya pita di tengah. Syarat "menutup teks" cukup 70%, jadi pita itu lolos. Lalu `_overlay_box` memotong kotak ke batas pita (`max(x1, bx1) ... min(y2, by2)`), sehingga kotak lebih pendek daripada teksnya. Ini cocok dengan gejala "だよ" di bawah kotak.
- Abu-abu rata: warna kotak adalah median area teks (`bubble.color`), satu warna untuk seluruh kotak, sehingga berbeda dari gradasi di sekitarnya.
- Kolom sempit: di dalam balon, kotak hanya 124–156 px pada balon selebar 220 px (56–70%). Teks di luar balon mendapat lebar 75% dari tingginya (294–344 px), jadi kasus balon lebih sempit daripada kasus tanpa balon.

**Belum terbukti**
- "Teks gelap di atas abu-abu". Pada uji sintetis, teks otomatis diganti putih atau hitam saat selisih terang kurang dari `MIN_CONTRAST = 90`. Teks gelap baru bertahan kalau latar terhitung cukup terang, misalnya median area teks ikut terangkat oleh huruf putih yang tebal. Perlu dicek pada halaman aslinya.

**Ide perbaikan**
- Jangan potong kotak lebih kecil dari batas teks: batasi ke balon dulu, lalu gabungkan lagi dengan kotak teks yang sudah diberi padding.
- Di dalam balon, perpanjang kotak sampai menutup semua piksel bukan-warna-balon (`mask & ~uniform`) di sekitar kolom teks. Itu tinta huruf yang sebenarnya, jadi tidak bergantung pada padding tebakan.
- Tolak "balon" yang tidak menutup seluruh tinggi teks (naikkan syarat 70%), supaya gradasi jatuh ke jalur tanpa balon yang kotaknya lebih lebar.
- Untuk latar tidak seragam, ambil warna dari pinggir area teks, atau pakai kotak semi-transparan (jalur tanpa balon sudah memakai alpha 0,88 di app).
- Di app, biarkan `fit` melebarkan kotak (sampai batas gambar) sebelum mengecilkan font ke ukuran minimum.
- Tambah tes di `backend/tests/test_typeset.py`: balon bergradasi 10–160 dan kotak deteksi yang kependekan; kotak harus selalu menutup batas teks.
- Verifikasi akhir pakai engine asli + LLM tiruan pada halaman pixiv yang berisi balon vertikal dan balon gelap, lalu bandingkan sebelum dan sesudah.

**Catatan**
- Hasil akhir (tahap kedua, setelah inpainting) tidak terpengaruh. Masalah ini hanya pada tampilan sementara, yang terlihat cukup lama karena render di CPU sekitar 1–3 menit per halaman.
