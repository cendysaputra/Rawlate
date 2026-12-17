import { Directory, File, Paths } from 'expo-file-system';

import {
  cachedPage,
  EMPTY_INDEX,
  evict,
  findByJob,
  findByUrl,
  indexBytes,
  parseIndex,
  putPage,
  removeChapter,
  touch,
  upsertChapter,
  type CachedChapter,
  type CacheIndex,
} from './chapterCacheIndex';
import type { Job } from './types';

// Translated chapters kept on the phone, so a chapter read before opens without the server.
// Kept in the cache folder: the system may clear it when space runs low, and the index copes.

const ROOT = 'translations';
const INDEX_FILE = 'index.json';

let index: CacheIndex = EMPTY_INDEX;
let loaded: Promise<CacheIndex> | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function rootDir(): Directory {
  const dir = new Directory(Paths.cache, ROOT);
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  return dir;
}

function chapterDir(jobId: string): Directory {
  return new Directory(rootDir(), jobId);
}

function save(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      new File(rootDir(), INDEX_FILE).write(JSON.stringify(index));
    } catch {
      // storage unavailable: the cache just stays smaller
    }
  }, 300);
}

/** Read the index once; files the system removed are dropped from it. */
export function loadChapterCache(): Promise<CacheIndex> {
  loaded ??= (async () => {
    try {
      const file = new File(rootDir(), INDEX_FILE);
      const parsed = file.exists ? parseIndex(JSON.parse(await file.text())) : EMPTY_INDEX;
      index = {
        ...parsed,
        chapters: parsed.chapters.map((c) => ({
          ...c,
          pages: c.pages.filter((p) => new File(chapterDir(c.jobId), p.file).exists),
        })),
      };
    } catch {
      index = EMPTY_INDEX;
    }
    return index;
  })();
  return loaded;
}

export function cachedChapterByUrl(sourceUrl: string): CachedChapter | null {
  return findByUrl(index, sourceUrl);
}

export function cachedChapterByJob(jobId: string): CachedChapter | null {
  return findByJob(index, jobId);
}

/** Local file of a page result, when the phone has this version. */
export function cachedPageUri(jobId: string, page: number, version: string | null): string | null {
  const hit = cachedPage(index, jobId, page, version);
  return hit ? new File(chapterDir(jobId), hit.file).uri : null;
}

export function rememberChapter(info: Omit<CachedChapter, 'pages' | 'usedAt'>): void {
  index = upsertChapter(index, info, Date.now());
  save();
}

export function markChapterUsed(jobId: string): void {
  index = touch(index, jobId, Date.now());
  save();
}

/** Move a downloaded result into the chapter's folder and record it. */
export async function keepPage(jobId: string, page: number, version: string, downloaded: File): Promise<string | null> {
  if (!findByJob(index, jobId) || !/^[\w.-]{1,60}$/.test(version)) return null;
  const dir = chapterDir(jobId);
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  const target = new File(dir, `${String(page).padStart(4, '0')}-${version}`);
  if (target.exists) target.delete();
  await downloaded.move(target);
  const res = putPage(index, jobId, { index: page, version, file: target.name, bytes: target.size }, Date.now());
  index = res.index;
  if (res.replaced) {
    const old = new File(dir, res.replaced);
    if (old.exists) old.delete();
  }
  save();
  return target.uri;
}

export function forgetChapter(jobId: string): void {
  index = removeChapter(index, jobId);
  const dir = chapterDir(jobId);
  if (dir.exists) dir.delete();
  save();
}

/** Keep the cache under maxMb, dropping the chapters used longest ago. */
export function trimChapterCache(maxMb: number, keep?: string): void {
  const res = evict(index, maxMb * 1024 * 1024, keep);
  if (!res.dropped.length) return;
  for (const jobId of res.dropped) {
    const dir = chapterDir(jobId);
    if (dir.exists) dir.delete();
  }
  index = res.index;
  save();
}

export function chapterCacheStats(): { chapters: number; mb: number } {
  return { chapters: index.chapters.filter((c) => c.pages.length).length, mb: indexBytes(index) / 1024 / 1024 };
}

export function clearChapterCache(): void {
  index = EMPTY_INDEX;
  const dir = new Directory(Paths.cache, ROOT);
  if (dir.exists) dir.delete();
}

/** A finished job built from the phone copy, for showing it before the server answers. */
export function jobFromCache(chapter: CachedChapter): Job {
  const at = new Date(chapter.usedAt || Date.now()).toISOString();
  return {
    id: chapter.jobId,
    name: chapter.name,
    title: null,
    source: 'browser',
    source_url: chapter.sourceUrl || null,
    options: { source_lang: 'auto', honorifics: 'keep', translate_sfx: false, instructions: null, font: null, model: null },
    status: 'done',
    total_pages: chapter.totalPages,
    done_pages: chapter.pages.length,
    failed_pages: 0,
    progress: 1,
    error: null,
    stage: 'done',
    created_at: at,
    updated_at: at,
    pages: chapter.pages.map((p) => ({
      index: p.index,
      name: chapter.stitched ? `strip-${String(p.index).padStart(3, '0')}.png` : `${p.index}`,
      status: 'done',
      error: null,
      seconds: null,
      from_cache: true,
      edited: false,
      version: p.version,
      rerender_pending: false,
      overlay: true,
    })),
  };
}
