// Backend client (background only)

import type { Health, Job } from '../../mobile/src/lib/types';
import type { ExtSettings } from './settings';

type Conn = Pick<ExtSettings, 'serverUrl' | 'apiKey'>;

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function detail(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { detail?: unknown };
    if (typeof body.detail === 'string') return body.detail;
  } catch {
    // not JSON
  }
  return `HTTP ${res.status}`;
}

async function call(
  conn: Conn,
  path: string,
  init: RequestInit = {},
  timeoutMs = 20000,
  cancel?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${conn.serverUrl}${path}`, {
      ...init,
      headers: { Accept: 'application/json', 'X-API-Key': conn.apiKey, ...(init.headers as Record<string, string>) },
      signal: cancel ? AbortSignal.any([controller.signal, cancel]) : controller.signal,
      credentials: 'omit',
    });
    if (!res.ok) throw new ApiError(await detail(res), res.status);
    return res;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    const aborted = (e as Error).name === 'AbortError';
    throw new ApiError(aborted ? 'Server tidak menjawab (timeout)' : `Tidak bisa terhubung ke server: ${(e as Error).message}`, 0);
  } finally {
    clearTimeout(timer);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Wait for sleeping server. */
export async function wakeServer(conn: Conn, onWaking: () => void, maxMs = 90000): Promise<Health> {
  const start = Date.now();
  let notified = false;
  const slow = setTimeout(() => {
    notified = true;
    onWaking();
  }, 2500);
  try {
    for (;;) {
      try {
        const res = await call(conn, '/health', {}, 15000);
        return (await res.json()) as Health;
      } catch (e) {
        const status = (e as ApiError).status;
        // Railway proxy while booting
        const booting = status === 0 || status === 502 || status === 503 || status === 504;
        if (!booting || Date.now() - start > maxMs) throw e;
        if (!notified) {
          notified = true;
          onWaking();
        }
        await sleep(3000);
      }
    }
  } finally {
    clearTimeout(slow);
  }
}

export const api = {
  job: async (c: Conn, id: string) => (await (await call(c, `/jobs/${id}`)).json()) as Job,
  jobsBySourceUrl: async (c: Conn, sourceUrl: string) =>
    ((await (await call(c, `/library?limit=5&source_url=${encodeURIComponent(sourceUrl)}`)).json()) as { items: Job[] })
      .items,
  /** The user opened this chapter: a chapter made ahead gets normal priority. */
  openJob: async (c: Conn, id: string, nextUrl?: string) =>
    (await (
      await call(c, `/jobs/${id}/open`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ next_url: nextUrl || null }),
      })
    ).json()) as Job,
  fonts: async (c: Conn) => ((await (await call(c, '/fonts')).json()) as { fonts: string[] }).fonts,
  /** Result image bytes. */
  pageResult: async (c: Conn, jobId: string, index: number, version: string | null) => {
    const v = version ? `?v=${encodeURIComponent(version)}` : '';
    const res = await call(c, `/jobs/${jobId}/pages/${index}${v}`, { headers: { Accept: 'image/*' } }, 60000);
    return res.blob();
  },
  createJob: async (c: Conn, form: FormData, cancel?: AbortSignal) =>
    (await (await call(c, '/jobs', { method: 'POST', body: form }, 10 * 60 * 1000, cancel)).json()) as Job,
};
