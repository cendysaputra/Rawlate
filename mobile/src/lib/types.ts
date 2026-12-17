// API response types

export type SourceLang = 'auto' | 'ja' | 'ko' | 'zh' | 'en';
export type Honorifics = 'keep' | 'adapt';
export type JobStatus = 'queued' | 'processing' | 'done' | 'failed';
export type ReaderMode = 'vertical' | 'rtl' | 'ltr';
export type JobStage = 'fetching' | 'downloading' | 'translating' | 'done' | 'failed';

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
  /** Cache-busting version. */
  version: string | null;
  rerender_pending: boolean;
  /** Text boxes ready before the render. */
  overlay?: boolean;
}

export interface Job {
  id: string;
  name: string;
  title: string | null;
  source: 'upload' | 'browser' | 'share' | 'link';
  source_url: string | null;
  options: JobOptions;
  status: JobStatus;
  total_pages: number;
  done_pages: number;
  failed_pages: number;
  progress: number;
  error: string | null;
  /** Link jobs: fetching, downloading first. */
  stage?: JobStage;
  /** Why a link fetch failed, or skipped images. */
  fetch_error?: string | null;
  /** server returned an earlier job */
  reused?: boolean;
  /** Held by the daily LLM limit until */
  quota_wait_until?: string;
  /** Made ahead as the next chapter and not opened yet. */
  prefetch?: boolean;
  /** Next chapter link seen on its page. */
  next_url?: string | null;
  created_at: string;
  updated_at: string;
  pages?: PageInfo[];
  cover?: string;
}

export interface Health {
  status: string;
  version: string;
  auth_configured: boolean;
  /** Authenticated only. */
  gpu?: { available?: boolean; name?: string | null; enabled: boolean };
  llm?: { provider: string; model: string };
  queue?: { pending_pages: number; current: { job_id: string; page: number } | null };
  quota?: { daily_limit: number; used_today: number; remaining: number | null; exhausted: boolean; resets_at: string };
  storage?: { free_mb: number; total_mb: number; low: boolean; models_mb: number; models_on_volume: boolean };
  /** Shared page cache on the server. */
  cache?: { pages: number; size_mb: number; reused: number };
  /** Chapters made ahead. */
  prefetch?: { enabled: boolean; queued: number; max_queued: number };
}

export interface TitleInfo {
  id: number;
  name: string;
  source_lang: string | null;
  terms: number;
  /** Terms picked up from translations. */
  learned?: number;
  chapters: number;
}

export interface GlossaryEntry {
  id: number;
  source: string;
  target: string;
  note: string | null;
  /** Learned from a translated page, not typed by the user. */
  auto?: boolean;
  /** Pages the term was seen on. */
  hits?: number;
}

/** File to upload. */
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
  /** Restitch webtoon slices. */
  stitch?: boolean;
  /** Next chapter link seen on the page. */
  next_url?: string;
}
