# Prompt ilustrasi untuk Gemini

Aset gambar untuk app Panelingo. Prompt ditulis dalam bahasa Inggris karena model gambar lebih patuh dengan bahasa Inggris; penjelasannya dalam Bahasa Indonesia.

Cara pakai:
1. Tempel **Gaya dasar** sekali di awal percakapan Gemini.
2. Kirim prompt aset satu per satu, masih di percakapan yang sama, supaya gayanya konsisten.
3. Kalau hasilnya melenceng, balas: "Keep the exact same style as the base style, only change: ...".

## Arah visual

UI app: hitam-putih (`#0B0B0F` dan `#FFFFFF`) dengan satu aksen hijau stabilo (`#C6FF3D`).

Supaya tidak generik ("AI slop"), ilustrasinya **tidak** memakai gaya 3D clay, blob pastel, atau orang flat ala corporate. Gayanya mengambil dari dunia komik itu sendiri:
- garis tinta manga hitam;
- *screentone* (titik halftone);
- banyak ruang putih;
- hijau stabilo hanya sebagai aksen.

## Gaya dasar (tempel sekali di awal)

```
You are creating a consistent illustration set for a mobile app called Panelingo, an app that translates manga, manhwa and manhua into Indonesian while you read.

Base style for EVERY image in this conversation:
- Hand-inked manga line art: confident black ink lines (#0B0B0F) with varied line weight, like a professional manga artist's clean final inks.
- Shading only with classic screentone: halftone dot patterns and fine hatching, no soft airbrush gradients on the line art.
- Exactly one accent color: flat neon lime green #C6FF3D (like a highlighter marker), used sparingly on one focal element per image (a speech bubble, a highlight stroke). No gradients. Everything else is black ink on white.
- Background: plain pure white (#FFFFFF) unless the prompt says otherwise. Generous empty space around the subject.
- Composition: simple, one clear focal point, readable at small sizes on a phone.
- Characters, if any, are original: a young adult reader with an expressive manga face, neutral casual clothing. Never resemble any existing manga, manhwa or anime character, franchise or artist.
- No text, no letters, no numbers, no logos, no watermarks, no signatures anywhere in the image. Speech bubbles must be empty or contain only abstract squiggle lines.
- No 3D render, no clay style, no glossy plastic, no pastel blobs, no corporate flat vector people, no photorealism.

Reply "OK" and wait for my image requests.
```

## Daftar aset

| # | Aset | Ukuran | Nama file | Dipakai di |
|---|---|---|---|---|
| 1 | Ikon app | 1024×1024 | `icon.png` | `mobile/assets/` (ikon + splash) |
| 2 | Latar kartu "Lanjut baca" | 1200×600 | `hero-card.png` | Kartu hitam di beranda (`BrowserHome.tsx`) |
| 3 | Kosong: belum ada riwayat | 800×800 | `empty-start.png` | Beranda saat riwayat kosong |
| 4 | Kosong: pustaka kosong | 800×800 | `empty-library.png` | `library.tsx` |
| 5 | Belum terhubung ke server | 800×800 | `connect-server.png` | `upload.tsx`, `settings.tsx` |
| 6 | Ikon kategori (3 buah) | 512×512 | `kind-manhwa.png`, `kind-manga.png`, `kind-manhua.png` | Chip filter Sumber |
| 7 | Sedang menerjemahkan | 800×800 | `translating.png` | Panel status browser |

Simpan hasil di `mobile/assets/illustrations/`. Gemini tidak menghasilkan latar transparan, jadi latarnya diminta polos (putih atau hitam) supaya menyatu dengan kartu di app.

Catatan: beranda sekarang memakai cover asli dari halaman yang kamu buka (`og:image`), jadi ilustrasi terutama dipakai untuk ikon app, tampilan kosong, dan ikon kategori.

### 1. Ikon app

```
App icon, 1024x1024, square, full-bleed solid black background (#0B0B0F).
Centered: a single bold manga speech bubble drawn in thick black ink with a white fill, its tail pointing down-left. A short neon lime (#C6FF3D) highlighter stroke sweeps across the lower part of the bubble. Simple, iconic, readable at 48 px. No text, no letters.
```

### 2. Latar kartu "Lanjut baca"

```
Wide banner, 1200x600. Background solid near-black #0B0B0F.
On the right third: a loose stack of three tilted manga pages drawn as white ink line art (panel borders and abstract figures, no readable text), with one empty speech bubble filled with flat neon lime #C6FF3D as if being translated.
The left two-thirds stay almost empty and dark so white text can sit on top. Subtle white halftone dots fading into the dark. Ink style, no 3D.
```

### 3. Kosong: belum ada riwayat

```
Square 800x800, white background.
An original young adult reader sitting cross-legged, holding a phone, looking curious. Above the phone floats one empty speech bubble filled with flat neon lime #C6FF3D, with a few small ink sparkle marks around it. Light screentone shading on clothes and floor shadow. Lots of white space around.
```

### 4. Kosong: pustaka kosong

```
Square 800x800, white background.
An empty wooden bookshelf drawn in black manga ink with screentone shading, a single thin manga volume leaning on its side. A small neon lime #C6FF3D bookmark ribbon hangs from it as the only color. Calm, slightly humorous mood. Lots of white space.
```

### 5. Belum terhubung ke server

```
Square 800x800, white background.
A phone and a small server box drawn in black manga ink, connected by a dashed cable with a plug that is not yet plugged in. The plug tip is neon lime #C6FF3D. Speed lines around the plug like a manga action moment. Screentone shading.
```

### 6. Ikon kategori (kirim tiga kali)

```
Square 512x512, white background, small icon-like illustration, same ink + screentone style, centered, thick lines so it reads at 40 px. Neon lime #C6FF3D only on one small detail.
Subject: [PILIH SATU]
- manhwa: a tall vertical scrolling comic strip curling slightly at the bottom, like a webtoon on a phone.
- manga: a closed paperback manga volume seen at a slight angle, spine on the right.
- manhua: a horizontal hand scroll partly unrolled with comic panels, a small round paper lantern beside it.
```

### 7. Sedang menerjemahkan

```
Square 800x800, white background.
A single manga panel drawn in black ink. Its speech bubble is mid-transformation: the left half shows abstract brush squiggles, the right half dissolves into clean empty space, with a sweeping neon lime #C6FF3D highlighter stroke passing through it like a magic wipe. Speed lines and screentone. No readable characters or letters.
```

## Cek sebelum dipakai

- Tidak ada huruf atau angka. Model gambar sering menyelipkan teks palsu; kalau ada, minta ulang.
- Tokoh tidak mirip karakter terkenal mana pun.
- Hijau stabilo hanya di satu titik fokus. Kalau warnanya merembet ke mana-mana, minta: "Use the lime green only on the focal element".
- Cek di ukuran kecil (perkecil ke 25%): masih terbaca atau tidak.
- Kompres PNG sebelum di-commit (mis. lewat squoosh.app). Target di bawah 200 KB per ilustrasi dan di bawah 500 KB untuk ikon.
