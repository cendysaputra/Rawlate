// Bentuk respons API backend (lihat backend/app/services/jobs.py).

export type SourceLang = 'auto' | 'ja' | 'ko' | 'zh' | 'en';
export type Honorifics = 'keep' | 'adapt';
export type JobStatus = 'queued' | 'processing' | 'done' | 'failed';
export type ReaderMode = 'vertical' | 'rtl' | 'ltr';

export interface JobOptions {
  source_lang: SourceLang;
  honorifics: Honorifics;
  translate_sfx: boolean;
  instructions: string | null;
  font: string | null;
  model: string | null;
}

export interface PageInfo {
  index: number;
  name: string;
  status: JobStatus;
  error: string | null;
  seconds: number | null;
  from_cache: boolean;
  edited: boolean;
  /** Nama file hasil; berubah setiap render ulang → dipakai untuk cache-busting gambar. */
  version: string | null;
  rerender_pending: boolean;
}

export interface Job {
  id: string;
  name: string;
  title: string | null;
  source: 'upload' | 'browser' | 'share';
  source_url: string | null;
  options: JobOptions;
  status: JobStatus;
  total_pages: number;
  done_pages: number;
  failed_pages: number;
  progress: number;
  error: string | null;
  created_at: string;
  updated_at: string;
  pages?: PageInfo[];
  cover?: string;
}

export interface Region {
  id: number;
  text: string;
  translation: string;
}

export interface PageText {
  index: number;
  status: JobStatus;
  edited: boolean;
  rerender_pending: boolean;
  regions: Region[];
}

export interface Health {
  status: string;
  version: string;
  gpu: { available?: boolean; name?: string | null; enabled: boolean };
  llm: { provider: string; model: string };
  queue: { pending_pages: number; current: { job_id: string; page: number } | null };
  auth_configured: boolean;
}

export interface TitleInfo {
  id: number;
  name: string;
  source_lang: string | null;
  terms: number;
  chapters: number;
}

export interface GlossaryEntry {
  id: number;
  source: string;
  target: string;
  note: string | null;
}

/** File yang akan diunggah: dari picker, share, atau hasil unduhan browser. */
export interface UploadFile {
  uri: string;
  name: string;
  type: string;
}

export interface CreateJobInput {
  files: UploadFile[];
  source_lang: SourceLang;
  honorifics: Honorifics;
  translate_sfx: boolean;
  instructions?: string;
  font?: string;
  model?: string;
  title?: string;
  name?: string;
  source?: 'upload' | 'browser' | 'share';
  source_url?: string;
  /** Sambung potongan webtoon berlebar sama sebelum diproses. */
  stitch?: boolean;
}
