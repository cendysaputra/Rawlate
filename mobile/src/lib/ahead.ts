// Next chapter made ahead: when to send it and how far it got (pure)

import type { Job } from './types';

export type AheadStatus = 'sending' | 'waiting' | 'ready' | 'failed' | 'skipped';

export interface AheadEntry {
  /** Normalized link of the next chapter. */
  url: string;
  status: AheadStatus;
  jobId?: string;
  /** Last change, ms. */
  at: number;
  attempts: number;
  /** Why it was skipped or failed, for the user. */
  reason?: string;
}

/** Retry a failed send once, after this long. */
export const RETRY_MS = 60_000;
export const MAX_ATTEMPTS = 2;

/** Every page has its text (boxes or the final image): the chapter can be read. */
export function textReady(job: Pick<Job, 'status' | 'pages' | 'total_pages'>): boolean {
  if (job.status === 'done') return true;
  const pages = job.pages ?? [];
  return pages.length > 0 && pages.length >= job.total_pages && pages.every((p) => p.status === 'done' || p.overlay);
}

/** Status of a chapter made ahead from its job. */
export function aheadStatus(job: Pick<Job, 'status' | 'pages' | 'total_pages'>): AheadStatus {
  if (job.status === 'failed') return 'failed';
  return textReady(job) ? 'ready' : 'waiting';
}

export interface AheadInput {
  enabled: boolean;
  /** Server accepts chapters made ahead (unknown: true). */
  serverAllows: boolean;
  nextUrl: string | null;
  /** The chapter being read. */
  current: Pick<Job, 'status' | 'pages' | 'total_pages' | 'quota_wait_until'> | null;
  entry: AheadEntry | null;
  now: number;
}

/**
 * Send the next chapter now? Only once the chapter being read has all its
 * text, so it never competes with it, and not while the daily quota is out.
 */
export function shouldSendAhead(input: AheadInput): boolean {
  const { enabled, serverAllows, nextUrl, current, entry, now } = input;
  if (!enabled || !serverAllows || !nextUrl || !current) return false;
  if (current.quota_wait_until || !textReady(current)) return false;
  if (!entry) return true;
  return entry.status === 'failed' && entry.attempts < MAX_ATTEMPTS && now - entry.at >= RETRY_MS;
}

/** Entries by link, newest first, at most `max`. */
export function putEntry(entries: AheadEntry[], entry: AheadEntry, max = 20): AheadEntry[] {
  return [entry, ...entries.filter((e) => e.url !== entry.url)].slice(0, max);
}

export function findEntry(entries: AheadEntry[], url: string | null): AheadEntry | null {
  return url ? (entries.find((e) => e.url === url) ?? null) : null;
}

/** A failed send in words for the user; off means the server will not take any. */
export function describeAheadFailure(status: number, message: string): { off: boolean; reason: string } {
  if (status === 403) return { off: true, reason: 'Server tidak menerima chapter yang disiapkan duluan' };
  if (status === 429) return { off: false, reason: 'Antrean chapter berikutnya penuh, dicoba lagi nanti' };
  if (status === 422) return { off: false, reason: 'Situs chapter berikutnya menolak server' };
  return { off: false, reason: message || 'Gagal menyiapkan chapter berikutnya' };
}

/** How the next chapter button looks for a status. */
export function nextButton(status: AheadStatus | null, reason?: string): {
  icon: 'play-skip-forward' | 'hourglass-outline' | 'play-skip-forward-outline';
  primary: boolean;
  label: string;
} {
  if (status === 'ready') return { icon: 'play-skip-forward', primary: true, label: 'Chapter berikutnya, terjemahannya siap' };
  if (status === 'waiting' || status === 'sending') {
    return { icon: 'hourglass-outline', primary: false, label: 'Chapter berikutnya, sedang disiapkan' };
  }
  if ((status === 'failed' || status === 'skipped') && reason) {
    return { icon: 'play-skip-forward-outline', primary: false, label: `Chapter berikutnya (belum disiapkan: ${reason})` };
  }
  return { icon: 'play-skip-forward-outline', primary: false, label: 'Chapter berikutnya' };
}
