import type { Job } from './types';

// Which chapters to tell the user about, and what to say (no native modules here: tested in Node)

export interface WatchedJob {
  id: string;
  /** Server the chapter is on. */
  server: string;
  at: number;
}

/** Older ones are dropped: held by the quota for days, or forgotten. */
const MAX_AGE_MS = 48 * 3600_000;
const MAX_WATCHED = 10;

export function isActive(job: Pick<Job, 'status'>): boolean {
  return job.status === 'queued' || job.status === 'processing';
}

export function addWatched(list: WatchedJob[], item: WatchedJob): WatchedJob[] {
  return [...list.filter((w) => w.id !== item.id), item].slice(-MAX_WATCHED);
}

/** Still worth asking about, on this server. */
export function currentWatched(list: WatchedJob[], server: string, now: number): WatchedJob[] {
  return list.filter((w) => w.server === server && now - w.at < MAX_AGE_MS);
}

export interface JobMessage {
  title: string;
  body: string;
}

/** What to say about a chapter that ended; null while it is being made. */
export function jobMessage(job: Pick<Job, 'name' | 'status' | 'failed_pages' | 'total_pages'>): JobMessage | null {
  if (isActive(job)) return null;
  if (job.status === 'failed') return { title: 'Terjemahan gagal', body: job.name };
  return {
    title: 'Terjemahan selesai',
    body: job.failed_pages ? `${job.name} · ${job.failed_pages} dari ${job.total_pages} halaman gagal` : job.name,
  };
}

/** Screen of the chapter in a notification; anything else is refused. */
export function jobRoute(data: unknown): string | null {
  const id = (data as { jobId?: unknown } | null | undefined)?.jobId;
  return typeof id === 'string' && /^[0-9a-f]{32}$/.test(id) ? `/job/${id}` : null;
}
