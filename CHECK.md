# CHECK — hal yang perlu dicek nanti

## Kotak teks sementara (overlay) kurang rapi

Ditemukan di comic.pixiv.net (12 Des 2026), saat tahap pertama ("Menerjemahkan 0/12 · teks di 1 halaman"), sebelum halaman selesai di-render.

**Gejala**
- Huruf Jepang asli masih menyembul di luar kotak terjemahan. Contoh: balon gelap di bawah halaman, "だよ" masih terlihat di bawah kotak.
- Teks Indonesia dipaksa masuk ke kolom sempit setinggi teks vertikal aslinya, sehingga hurufnya kecil dan banyak patah baris.
- Di balon gelap bergradasi, kotak berwarna abu-abu rata dengan teks gelap, kurang kontras dan tampak menempel kasar.

**Dugaan penyebab** (belum diverifikasi)
- `_overlay_box` di `backend/app/pipeline/typeset.py`: padding `OVERLAY_PAD = 0.08` dihitung dari sisi terpendek kotak. Pada teks vertikal yang tinggi, padding di sisi panjangnya terlalu kecil, sementara kotak deteksi sering memotong ujung kolom.
- Balon bergradasi kemungkinan tidak terdeteksi sebagai balon (`block.bubble is None`). Akibatnya kotak hanya mengikuti teks yang dilebarkan, bukan bentuk balonnya. Warnanya pun diambil dari rata-rata latar (`block.bg`).
- Di app, `fit` di `shared/overlay.ts` hanya mengecilkan font atau menambah tinggi kotak. Kotak tidak pernah dilebarkan.

**Ide perbaikan**
- Padding di sisi panjang dibuat proporsional terhadap sisi panjang (mis. 10–12%), terutama untuk teks vertikal.
- Untuk balon yang tidak seragam (gradasi atau gelap), pakai warna dominan dari pinggir area teks, atau tetap gunakan bentuk balon walau warnanya tidak seragam.
- Verifikasi pakai engine asli + LLM tiruan pada halaman pixiv yang berisi balon vertikal dan balon gelap, lalu bandingkan sebelum dan sesudah.

**Catatan**
- Hasil akhir (tahap kedua, setelah inpainting) tidak terpengaruh. Masalah ini hanya pada tampilan sementara, yang terlihat cukup lama karena render di CPU sekitar 1–3 menit per halaman.
