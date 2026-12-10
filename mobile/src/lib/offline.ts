import { Platform } from 'react-native';
import { Directory, File, Paths } from 'expo-file-system';

import { authHeaders, pageImageUrl } from './api';
import type { Settings } from './settings';
import type { Job } from './types';

// Fase 4: simpan chapter di perangkat untuk dibaca offline.
// Struktur: <document>/offline/<jobId>/meta.json + 0001.png, 0002.png, ...

export interface OfflineMeta {
  job: Job;
  savedAt: string;
  /** index halaman → nama file lokal */
  files: Record<number, string>;
}

export const offlineSupported = Platform.OS !== 'web';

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
  if (!offlineSupported) return null;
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
  if (!offlineSupported) return [];
  const out: OfflineMeta[] = [];
  for (const entry of rootDir().list()) {
    if (entry instanceof Directory) {
      const meta = await readOffline(entry.name);
      if (meta) out.push(meta);
    }
  }
  return out.sort((a, b) => b.job.created_at.localeCompare(a.job.created_at));
}

/** Unduh semua halaman yang sudah selesai. Halaman gagal tidak diunduh. */
export async function saveOffline(
  conn: Pick<Settings, 'serverUrl' | 'apiKey'>,
  job: Job,
  onProgress?: (done: number, total: number) => void,
): Promise<OfflineMeta> {
  if (!offlineSupported) throw new Error('Simpan offline hanya tersedia di aplikasi HP');
  const pages = (job.pages ?? []).filter((p) => p.status === 'done');
  const dir = jobDir(job.id);
  if (dir.exists) dir.delete();
  dir.create({ intermediates: true });

  const files: Record<number, string> = {};
  let done = 0;
  for (const page of pages) {
    const name = `${pad(page.index)}.png`;
    await File.downloadFileAsync(pageImageUrl(conn, job.id, page.index, page.version), new File(dir, name), {
      headers: authHeaders(conn),
      idempotent: true,
    });
    files[page.index] = name;
    done += 1;
    onProgress?.(done, pages.length);
  }
  const meta: OfflineMeta = { job, savedAt: new Date().toISOString(), files };
  new File(dir, 'meta.json').write(JSON.stringify(meta));
  return meta;
}

export function deleteOffline(jobId: string): void {
  if (!offlineSupported) return;
  const dir = jobDir(jobId);
  if (dir.exists) dir.delete();
}
