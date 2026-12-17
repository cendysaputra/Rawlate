import { Platform } from 'react-native';

import { naturalCompare } from './naturalSort';
import type { Settings } from './settings';
import type { CreateJobInput, GlossaryEntry, Health, Job, TitleInfo, UploadFile } from './types';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

type Conn = Pick<Settings, 'serverUrl' | 'apiKey'>;

export function authHeaders(conn: Conn): Record<string, string> {
  return conn.apiKey ? { 'X-API-Key': conn.apiKey } : {};
}

export function url(conn: Conn, path: string): string {
  return `${conn.serverUrl}${path}`;
}

/** Result image URL. */
export function pageImageUrl(conn: Conn, jobId: string, index: number, version?: string | null): string {
  const v = version ? `?v=${encodeURIComponent(version)}` : '';
  return url(conn, `/jobs/${jobId}/pages/${index}${v}`);
}

const RESULT_MIME: Record<string, string> = { webp: 'image/webp', jpg: 'image/jpeg', png: 'image/png' };

/** Result file type. */
export function resultType(version?: string | null): { ext: string; mime: string } {
  const ext = version?.split('.').pop()?.toLowerCase() ?? '';
  return ext in RESULT_MIME ? { ext, mime: RESULT_MIME[ext] } : { ext: 'png', mime: 'image/png' };
}

export function originalImageUrl(conn: Conn, jobId: string, index: number): string {
  return url(conn, `/jobs/${jobId}/pages/${index}/original`);
}

async function errorMessage(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { detail?: unknown };
    if (typeof body.detail === 'string') return body.detail;
    if (Array.isArray(body.detail)) return body.detail.map((d) => (d as { msg?: string }).msg ?? '').join('; ');
  } catch {
    // not JSON
  }
  return `HTTP ${res.status}`;
}

async function request<T>(conn: Conn, path: string, init: RequestInit = {}, timeoutMs = 20000): Promise<T> {
  if (!conn.serverUrl) throw new ApiError('Alamat server belum diisi di Pengaturan', 0);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(url(conn, path), {
      ...init,
      headers: { Accept: 'application/json', ...authHeaders(conn), ...(init.headers as Record<string, string>) },
      signal: controller.signal,
    });
  } catch (e) {
    const aborted = (e as Error).name === 'AbortError';
    throw new ApiError(aborted ? 'Server tidak menjawab (timeout)' : `Tidak bisa terhubung ke server: ${(e as Error).message}`, 0);
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new ApiError(await errorMessage(res), res.status);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Wait for a sleeping server (Railway). */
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
        return await request<Health>(conn, '/health', {}, 15000);
      } catch (e) {
        const status = (e as ApiError).status;
        const booting = status === 0 || status === 502 || status === 503 || status === 504;
        if (!booting || !conn.serverUrl || Date.now() - start > maxMs) throw e;
        if (!notified) {
          notified = true;
          onWaking();
        }
        await wait(3000);
      }
    }
  } finally {
    clearTimeout(slow);
  }
}

function json(body: unknown): RequestInit {
  return { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } };
}

export const api = {
  health: (c: Conn) => request<Health>(c, '/health', {}, 8000),
  library: (c: Conn) => request<{ items: Job[] }>(c, '/library?limit=200').then((r) => r.items),
  jobsBySourceUrl: (c: Conn, sourceUrl: string) =>
    request<{ items: Job[] }>(c, `/library?limit=5&source_url=${encodeURIComponent(sourceUrl)}`).then((r) => r.items),
  job: (c: Conn, id: string) => request<Job>(c, `/jobs/${id}`),
  /** Server downloads the listed images. */
  fromImages: (
    c: Conn,
    body: {
      page_url: string;
      image_urls: string[];
      source_lang: string;
      honorifics: string;
      translate_sfx: boolean;
      font?: string;
      model?: string;
      name?: string;
      /** Series, for the glossary */
      title?: string;
      stitch: boolean;
      /** Next chapter link seen on the page */
      next_url?: string;
      /** Made ahead: translated only when nothing being read waits */
      prefetch?: boolean;
    },
  ) => request<Job>(c, '/jobs/from-images', { method: 'POST', ...json(body) }, 330000),
  /** Server fetches the chapter page itself (when the app cannot read it). */
  fromUrl: (
    c: Conn,
    body: {
      url: string;
      source_lang: string;
      honorifics: string;
      translate_sfx: boolean;
      font?: string;
      model?: string;
      title?: string;
      prefetch?: boolean;
    },
  ) => request<Job>(c, '/jobs/from-url', { method: 'POST', ...json(body) }, 30000),
  /** The reader opened this chapter: normal priority, and the next chapter link. */
  openJob: (c: Conn, id: string, nextUrl?: string | null) =>
    request<Job>(c, `/jobs/${id}/open`, { method: 'POST', ...json({ next_url: nextUrl || null }) }),
  /** Server downloads more images into a job; `added` is the page number of each URL. */
  moreImages: (c: Conn, id: string, body: { page_url: string; image_urls: string[] }) =>
    request<Job & { added: number[] }>(c, `/jobs/${id}/pages/from-images`, { method: 'POST', ...json(body) }, 330000),
  deleteJob: (c: Conn, id: string) => request<void>(c, `/jobs/${id}`, { method: 'DELETE' }),
  /** Text boxes, ready before the rendered page. */
  pageOverlay: (c: Conn, id: string, index: number) => request<unknown>(c, `/jobs/${id}/pages/${index}/overlay`),
  retryPage: (c: Conn, id: string, index: number) =>
    request<{ index: number }>(c, `/jobs/${id}/pages/${index}/retry`, { method: 'POST' }),
  changeFont: (c: Conn, id: string, font: string | null) =>
    request<{ font: string | null; rerender_pages: number }>(c, `/jobs/${id}/font`, { method: 'POST', ...json({ font }) }),
  fonts: (c: Conn) => request<{ fonts: string[] }>(c, '/fonts').then((r) => r.fonts),
  titles: (c: Conn) => request<{ items: TitleInfo[] }>(c, '/titles').then((r) => r.items),
  createTitle: (c: Conn, name: string) => request<TitleInfo>(c, '/titles', { method: 'POST', ...json({ name }) }),
  glossary: (c: Conn, titleId: number) =>
    request<{ title: string; items: GlossaryEntry[] }>(c, `/titles/${titleId}/glossary`).then((r) => r.items),
  putGlossary: (c: Conn, titleId: number, entry: { source: string; target: string; note?: string | null }) =>
    request<GlossaryEntry>(c, `/titles/${titleId}/glossary`, { method: 'PUT', ...json(entry) }),
  deleteGlossary: (c: Conn, titleId: number, source: string) =>
    request<void>(c, `/titles/${titleId}/glossary/${encodeURIComponent(source)}`, { method: 'DELETE' }),
  /** Forget learned terms; the user's own stay. */
  clearLearned: (c: Conn, titleId: number) =>
    request<{ deleted: number }>(c, `/titles/${titleId}/glossary`, { method: 'DELETE' }),
  /** Move a whole series, glossary included, into another one. */
  mergeTitle: (c: Conn, titleId: number, into: string) =>
    request<{ id: number; name: string; moved_chapters: number }>(c, `/titles/${titleId}/merge`, {
      method: 'POST',
      ...json({ into }),
    }),
  /** Put a chapter in a series (null: none). */
  setJobTitle: (c: Conn, jobId: string, title: string | null) =>
    request<Job>(c, `/jobs/${jobId}/title`, { method: 'PUT', ...json({ title }) }),
};

async function appendFile(form: FormData, file: UploadFile): Promise<void> {
  form.append('files', { uri: file.uri, name: file.name, type: file.type } as unknown as Blob);
}

/** Files per upload request: small requests survive weak links and proxy limits */
const UPLOAD_BATCH = 8;
const UPLOAD_ATTEMPTS = 3;
const ARCHIVE_RE = /\.(zip|cbz)$/i;

function sendForm<T>(conn: Conn, path: string, form: FormData, onProgress?: (fraction: number) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url(conn, path));
    for (const [k, v] of Object.entries(authHeaders(conn))) xhr.setRequestHeader(k, v);
    xhr.setRequestHeader('Accept', 'application/json');
    xhr.upload.onprogress = (e) => {
      if (!e.lengthComputable || !onProgress || !e.total) return;
      // RN Android counts each byte twice
      const loaded = Platform.OS === 'android' ? e.loaded / 2 : e.loaded;
      onProgress(Math.min(1, loaded / e.total));
    };
    xhr.onload = () => {
      let body: unknown = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        // ignore
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(body as T);
      } else {
        const detail = (body as { detail?: unknown } | null)?.detail;
        reject(new ApiError(typeof detail === 'string' ? detail : `HTTP ${xhr.status}`, xhr.status));
      }
    };
    xhr.onerror = () => reject(new ApiError('Unggah gagal: koneksi ke server terputus', 0));
    xhr.ontimeout = () => reject(new ApiError('Unggah gagal: timeout', 0));
    xhr.timeout = 10 * 60 * 1000;
    xhr.send(form);
  });
}

/** A dropped connection, or a proxy answering for a server that is restarting. */
const dropped = (e: unknown): boolean => {
  const status = (e as ApiError).status;
  return status === 0 || status === 502 || status === 503 || status === 504;
};

/**
 * Upload files, again after a dropped connection once the server answers.
 * `landed` looks for the result of an attempt whose answer was lost.
 */
async function sendFiles<T>(
  conn: Conn,
  path: string,
  files: UploadFile[],
  fields: Record<string, string | undefined>,
  onProgress?: (fraction: number) => void,
  landed?: () => Promise<T | null>,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const form = new FormData();
    for (const f of files) await appendFile(form, f);
    for (const [k, v] of Object.entries(fields)) {
      if (v !== undefined && v !== '') form.append(k, v);
    }
    try {
      return await sendForm<T>(conn, path, form, onProgress);
    } catch (e) {
      if (!dropped(e) || attempt >= UPLOAD_ATTEMPTS) throw e;
      await wait(1500 * attempt);
      await wakeServer(conn, () => {}, 60000);
      const done = await landed?.().catch(() => null);
      if (done) return done;
    }
  }
}

/** More pages for a job; `added` is the page number of each file, in name order. */
export function addPages(
  conn: Conn,
  jobId: string,
  files: UploadFile[],
  onProgress?: (fraction: number) => void,
): Promise<Job & { added: number[] }> {
  // Safe to resend: the server keeps one page per image
  return sendFiles(conn, `/jobs/${jobId}/pages`, files, {}, onProgress);
}

/** Upload with progress. */
export async function createJob(
  conn: Conn,
  input: CreateJobInput,
  onProgress?: (fraction: number) => void,
): Promise<Job> {
  if (!conn.serverUrl) throw new ApiError('Alamat server belum diisi di Pengaturan', 0);
  if (input.files.length === 0) throw new ApiError('Belum ada file yang dipilih', 0);
  // A sleeping server drops the first big request
  await wakeServer(conn, () => {});
  const fields: Record<string, string | undefined> = {
    source_lang: input.source_lang,
    honorifics: input.honorifics,
    translate_sfx: input.translate_sfx ? 'true' : 'false',
    instructions: input.instructions,
    font: input.font,
    model: input.model,
    title: input.title,
    name: input.name,
    source: input.source ?? 'upload',
    source_url: input.source_url,
    stitch: input.stitch ? 'true' : undefined,
    next_url: input.next_url,
  };
  // Stitching and archives need everything in one request
  const whole = input.stitch || input.files.length <= UPLOAD_BATCH || input.files.some((f) => ARCHIVE_RE.test(f.name));
  // The server orders one request by name; keep that order across requests
  const files = whole ? input.files : [...input.files].sort((a, b) => naturalCompare(a.name, b.name));
  const batches: UploadFile[][] = [];
  for (let k = 0; k < files.length; k += whole ? files.length : UPLOAD_BATCH) {
    batches.push(files.slice(k, k + (whole ? files.length : UPLOAD_BATCH)));
  }
  const progress = (k: number) => (f: number) => onProgress?.((k + f) / batches.length);
  const sourceUrl = input.source_url;
  let job = await sendFiles<Job>(conn, '/jobs', batches[0], fields, progress(0), async () => {
    // The job may exist although its answer never arrived
    if (!sourceUrl) return null;
    const found = (await api.jobsBySourceUrl(conn, sourceUrl)).find((j) => j.status !== 'failed');
    return found ? api.job(conn, found.id) : null;
  });
  for (let k = 1; k < batches.length; k++) {
    job = await addPages(conn, job.id, batches[k], progress(k));
  }
  return job;
}

export function guessMime(name: string, fallback = 'application/octet-stream'): string {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  const map: Record<string, string> = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
    gif: 'image/gif',
    zip: 'application/zip',
    cbz: 'application/x-cbz',
  };
  return map[ext] ?? fallback;
}

export const LANG_LABELS: Record<string, string> = {
  auto: 'Otomatis',
  ja: 'Jepang (manga)',
  ko: 'Korea (manhwa)',
  zh: 'Mandarin (manhua)',
  en: 'Inggris',
};

export const STATUS_LABELS: Record<string, string> = {
  queued: 'Antre',
  processing: 'Diproses',
  done: 'Selesai',
  failed: 'Gagal',
};
