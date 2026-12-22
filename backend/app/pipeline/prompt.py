"""LLM translator prompts."""

from __future__ import annotations

import json
import re
import unicodedata

from app.pipeline.schemas import (
    SOURCE_LANG_NAMES,
    GlossaryTerm,
    TextItem,
    TranslationOptions,
)

_BASE_SYSTEM = """\
Kamu penerjemah komik profesional (manga, manhwa, manhua) ke Bahasa Indonesia.

Input: semua teks dari SATU halaman komik, hasil OCR, sudah diurutkan sesuai urutan baca. \
Setiap teks punya `id`. Terjemahkan setiap teks dengan memperhatikan konteks seluruh halaman, \
supaya percakapan antarbalon nyambung dan kata ganti konsisten.

Gaya bahasa:
- Bahasa Indonesia percakapan yang santai dan natural, seperti scanlation/terjemahan resmi yang enak dibaca. \
Hindari bahasa kaku atau terjemahan harfiah.
- Sesuaikan register dengan karakter: "aku/kamu/kau/gue/lo" untuk akrab atau kasar, \
"saya/Anda" hanya untuk situasi formal.
- Terjemahan harus ringkas karena akan ditulis ulang di dalam balon yang ukurannya terbatas.
- Pertahankan tanda baca ekspresif (!?, ..., —) secukupnya.
- Jangan memakai kurung siku [ ] (renderer mengubahnya jadi 【 】); pakai kurung biasa ( ) kalau perlu.
- Teks OCR bisa mengandung salah baca kecil; tebak maksud yang paling masuk akal dari konteks.
- Teks bertanda "balon": true ada di dalam balon kata, jadi itu dialog. Selalu terjemahkan, \
termasuk yang pendek seperti seruan atau jawaban satu kata; jangan dikosongkan sebagai SFX.

{honorifics}

{sfx}

Format output:
- Kembalikan JSON {{"translations": [{{"id": <id>, "translation": "<teks>"}}]}}.
- Wajib ada tepat satu entri untuk setiap id input, tidak boleh ada id tambahan.
- Kalau teks hanya berisi tanda baca, angka, atau tidak bisa dibaca sama sekali, isi translation dengan string kosong "".
- Jangan tambahkan catatan, penjelasan, atau teks lain di luar JSON."""

_HONORIFICS_KEEP = """\
Honorifik: PERTAHANKAN honorifik bahasa sumber apa adanya dalam romanisasi \
(mis. -san, -kun, -chan, -sama, senpai, sensei, oppa, hyung, unnie, noona, sunbae, gege, shixiong). \
Nama orang ditulis dalam romanisasi baku (Jepang: Hepburn, Korea: Revised Romanization, Mandarin: Pinyin tanpa nada)."""

_HONORIFICS_ADAPT = """\
Honorifik: GANTI honorifik bahasa sumber dengan padanan Indonesia yang wajar sesuai konteks \
(mis. senpai/sunbae → Kak/Senior, sensei → Pak/Bu Guru, -sama → Tuan/Nona, oppa/hyung → Kak/Bang), \
atau hilangkan kalau terasa janggal. \
Nama orang ditulis dalam romanisasi baku (Jepang: Hepburn, Korea: Revised Romanization, Mandarin: Pinyin tanpa nada)."""

_SFX_SKIP = """\
Efek suara (SFX/onomatope, mis. ドキドキ, ゴゴゴ, 쾅, 두근두근, 砰): JANGAN diterjemahkan. \
Isi translation dengan string kosong "" supaya teks aslinya dibiarkan di gambar. \
Ini hanya berlaku untuk SFX murni; onomatope yang diucapkan karakter di dalam dialog tetap diterjemahkan."""

_SFX_TRANSLATE = """\
Efek suara (SFX/onomatope): terjemahkan ke onomatope Indonesia yang wajar \
(mis. ドキドキ → deg-deg, 쾅 → BRAK, ゴゴゴ → GRRR)."""


_NAMES = """\
Daftar nama:
- Tambahkan juga "names": [{{"source": "<teks sumber>", "target": "<terjemahan>"}}] di JSON yang sama.
- Isi dengan nama orang, julukan, nama tempat, organisasi, jurus, atau istilah khusus cerita \
yang muncul di halaman ini, persis seperti teks sumbernya dan persis seperti kamu menulisnya di terjemahan.
- Jangan masukkan kata umum, seruan, atau SFX. Kosongkan ([]) kalau tidak ada nama.
- Nama di glosarium tidak perlu diulang di sini."""


def match_form(text: str) -> str:
    """Case, width and spacing ignored: OCR splits names over lines."""
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", text).casefold())


def relevant_terms(glossary: list[GlossaryTerm], texts: list[str], limit: int = 0) -> list[GlossaryTerm]:
    """Glossary terms whose source text appears on the page, in glossary order.

    Keeps the prompt short when a series has hundreds of terms. limit 0 keeps all matches.
    """
    page = match_form(" ".join(texts))
    if not page:
        return []
    out = [t for t in glossary if (form := match_form(t.source)) and form in page]
    return out[:limit] if limit > 0 else out


def build_system_prompt(options: TranslationOptions, *, learn_names: bool = False) -> str:
    """System prompt; learn_names also asks for the names used on the page."""
    system = _BASE_SYSTEM.format(
        honorifics=_HONORIFICS_KEEP if options.honorifics == "keep" else _HONORIFICS_ADAPT,
        sfx=_SFX_TRANSLATE if options.translate_sfx else _SFX_SKIP,
    )
    if learn_names:
        system += "\n\n" + _NAMES.format()
    if options.extra_instructions:
        system += f"\n\nInstruksi tambahan dari pengguna:\n{options.extra_instructions.strip()}"
    return system


def build_user_prompt(items: list[TextItem], options: TranslationOptions) -> str:
    parts: list[str] = [f"Bahasa sumber: {SOURCE_LANG_NAMES[options.source_lang]}."]
    if options.title:
        parts.append(f"Judul: {options.title}")
    if options.glossary:
        lines = [
            f"- {t.source} → {t.target}" + (f" ({t.note})" if t.note else "") for t in options.glossary
        ]
        parts.append(
            "Glosarium (WAJIB dipakai setiap kali istilah ini muncul, termasuk di dalam kalimat):\n"
            + "\n".join(lines)
        )
    if options.context:
        previous = [{"text": c.source, "translation": c.translation} for c in options.context]
        parts.append(
            "Dialog terakhir dari halaman sebelumnya (HANYA konteks supaya pembicara, kata ganti, dan nada "
            "tetap konsisten; jangan diterjemahkan ulang dan jangan dimasukkan ke output):\n"
            + json.dumps(previous, ensure_ascii=False)
        )
    payload = [{"id": it.id, "text": it.text, **({"balon": True} if it.in_bubble else {})} for it in items]
    parts.append("Teks halaman (urutan baca):\n" + json.dumps(payload, ensure_ascii=False, indent=1))
    return "\n\n".join(parts)


def build_retry_note(error: str) -> str:
    return (
        "\n\nCATATAN: jawaban kamu sebelumnya tidak valid "
        f"({error}). Kembalikan ulang JSON lengkap dengan tepat satu entri untuk setiap id."
    )
