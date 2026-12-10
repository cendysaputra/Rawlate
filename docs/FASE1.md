# Fase 1 — Translator LLM

## Yang dibuat
| Item di PLAN | Implementasi |
|---|---|
| Translator custom Claude / OpenAI-compatible | `app/pipeline/llm_translator.py`: `ClaudeTranslator` (default, Anthropic SDK) dan `OpenAICompatTranslator`. Dipilih lewat `LLM_PROVIDER` di `.env`. |
| Semua teks satu halaman dalam satu request, urutan baca | `LLMMangaTranslator` (`app/pipeline/engine.py`) meng-override tahap terjemahan engine. Engine sudah mengurutkan region sesuai urutan baca; seluruh teks dikirim sekali sebagai JSON `[{id, text}]`. |
| Prompt: gaya santai, honorifik bisa diatur, SFX tidak diterjemahkan | `app/pipeline/prompt.py`. `--honorifics keep|adapt`, `--translate-sfx`, `--instructions "..."`. SFX yang dilewati dikembalikan sebagai string kosong sehingga engine tidak menghapus maupun menimpa teks aslinya. |
| Output JSON terstruktur + validasi + retry | Claude: structured output (JSON schema). OpenAI-compatible: `response_format=json_object`. Keduanya divalidasi (`parse_translations`): JSON valid, tidak ada id hilang/dobel/asing. Kalau gagal, request diulang dengan catatan error (`LLM_MAX_RETRIES`, default 2). Rate limit: retry SDK + backoff tambahan. |
| Glosarium per judul di SQLite, disisipkan ke prompt | `app/models.py` (`Title`, `GlossaryEntry`), `app/services/glossary.py`, CLI `scripts/glossary.py`. Dipakai otomatis kalau `--title` diisi. |

### Detail Claude
- Model default `claude-opus-5-5`, `LLM_EFFORT=medium` (bisa `low` untuk lebih hemat/cepat).
- Adaptive thinking aktif; server-side fallback aktif, jadi kalau model utama menolak sebuah halaman, API otomatis mencoba model cadangan. Kalau semua menolak, halaman ditandai gagal.
- Kredensial: `ANTHROPIC_API_KEY` di `backend/.env`, atau kosongkan kalau sudah `ant auth login`.

## Cara pakai
```bash
cd backend && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env    # isi ANTHROPIC_API_KEY
python scripts/glossary.py add "Judul Saya" "先輩" "Senpai" --note "Yuki memanggil Haruto"
python scripts/translate_llm.py --source-lang ja --title "Judul Saya"
```
Hasil dan `report.md` (teks asli → terjemahan, token terpakai) ada di `backend/storage/llm_out/`.

## Status pengujian
- Tes unit: 18 lulus (`python -m pytest`), mencakup validasi JSON, retry (termasuk output terpotong), urutan, teks kosong, opsi prompt, glosarium, serta penanganan respons Claude (refusal, max_tokens) dan OpenAI-compatible dengan client palsu.
- SDK Anthropic dan OpenAI asli dicek terhadap server HTTP lokal tiruan: parameter request diterima dan respons ter-parse dengan benar.
- Integrasi engine: dicek dengan translator stub di sampel Jepang. Urutan region benar, region dengan terjemahan kosong dibiarkan asli.
- **Belum dites dengan API Claude asli**: environment cloud ini tidak punya API key Anthropic. Kualitas terjemahan dan biaya per halaman perlu dicek dengan menjalankan `translate_llm.py` di mesin yang punya key.
