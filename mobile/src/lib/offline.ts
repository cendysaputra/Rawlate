import { Directory, File, Paths } from 'expo-file-system';

import { authHeaders, pageImageUrl, resultType } from './api';
import type { Settings } from './settings';
import type { Job } from './types';

// Offline chapter storage

export interface OfflineMeta {
  job: Job;
  savedAt: string;
  /** page → file */
  files: Record<number, string>;
}

/** Folder a new copy is downloaded to before it replaces the old one. */
const SAVING = '.saving';

function rootDir(): Directory {
  const dir = new Directory(Paths.document, 'offline');
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  return dir;
}

function jobDir(jobId: string): Directory {
  return new Directory(rootDir(), jobId);
}

function pad(n: number): string {
  return String(n).padStart(4, '0');
}

export async function readOffline(jobId: string): Promise<OfflineMeta | null> {
  const meta = new File(jobDir(jobId), 'meta.json');
  if (!meta.exists) return null;
  try {
    return JSON.parse(await meta.text()) as OfflineMeta;
  } catch {
    return null;
  }
}

export function offlinePageUri(jobId: string, meta: OfflineMeta, index: number): string | null {
  const name = meta.files[index];
  return name ? new File(jobDir(jobId), name).uri : null;
}

export async function listOffline(): Promise<OfflineMeta[]> {
  const out: OfflineMeta[] = [];
  for (const entry of rootDir().list()) {
    if (entry instanceof Directory) {
      if (entry.name.endsWith(SAVING)) continue;
      const meta = await readOffline(entry.name);
      if (meta) out.push(meta);
    }
  }
  return out.sort((a, b) => b.job.created_at.localeCompare(a.job.created_at));
}

/** Save finished pages. The earlier copy stays until the new one is complete. */
export async function saveOffline(
  conn: Pick<Settings, 'serverUrl' | 'apiKey'>,
  job: Job,
  onProgress?: (done: number, total: number) => void,
): Promise<OfflineMeta> {
  const pages = (job.pages ?? []).filter((p) => p.status === 'done');
  const tmp = new Directory(rootDir(), `${job.id}${SAVING}`);
  if (tmp.exists) tmp.delete();
  tmp.create({ intermediates: true });

  try {
    const files: Record<number, string> = {};
    let done = 0;
    for (const page of pages) {
      const name = `${pad(page.index)}.${resultType(page.version).ext}`;
      await File.downloadFileAsync(pageImageUrl(conn, job.id, page.index, page.version), new File(tmp, name), {
        headers: authHeaders(conn),
        idempotent: true,
      });
      files[page.index] = name;
      done += 1;
      onProgress?.(done, pages.length);
    }
    const meta: OfflineMeta = { job, savedAt: new Date().toISOString(), files };
    new File(tmp, 'meta.json').write(JSON.stringify(meta));
    const dir = jobDir(job.id);
    if (dir.exists) dir.delete();
    tmp.rename(job.id);
    return meta;
  } catch (e) {
    // A failed download (weak signal) leaves the earlier copy as it was
    try {
      if (tmp.exists) tmp.delete();
    } catch {
      // best effort
    }
    throw e;
  }
}

export function deleteOffline(jobId: string): void {
  const dir = jobDir(jobId);
  if (dir.exists) dir.delete();
}
