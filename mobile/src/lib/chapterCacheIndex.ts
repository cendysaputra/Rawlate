// Translated chapters kept on the phone: the index (pure, no file access)

export interface CachedPage {
  index: number;
  /** Result version from the server; a new render gets a new one. */
  version: string;
  /** File name inside the chapter's folder. */
  file: string;
  bytes: number;
}

export interface CachedChapter {
  jobId: string;
  /** Normalized source URL; empty for chapters without one. */
  sourceUrl: string;
  name: string;
  /** Pages in the job, done or not, when it was last seen. */
  totalPages: number;
  /** Results replace the chapter (stitched webtoon) instead of each image. */
  stitched: boolean;
  pages: CachedPage[];
  usedAt: number;
}

export interface CacheIndex {
  version: 1;
  chapters: CachedChapter[];
}

export const EMPTY_INDEX: CacheIndex = { version: 1, chapters: [] };

export function chapterBytes(chapter: CachedChapter): number {
  return chapter.pages.reduce((sum, p) => sum + p.bytes, 0);
}

export function indexBytes(index: CacheIndex): number {
  return index.chapters.reduce((sum, c) => sum + chapterBytes(c), 0);
}

export function findByUrl(index: CacheIndex, sourceUrl: string): CachedChapter | null {
  if (!sourceUrl) return null;
  return index.chapters.find((c) => c.sourceUrl === sourceUrl) ?? null;
}

export function findByJob(index: CacheIndex, jobId: string): CachedChapter | null {
  return index.chapters.find((c) => c.jobId === jobId) ?? null;
}

/** The cached file of a page, if it is still the current version. */
export function cachedPage(index: CacheIndex, jobId: string, page: number, version: string | null): CachedPage | null {
  if (!version) return null;
  const hit = findByJob(index, jobId)?.pages.find((p) => p.index === page);
  return hit && hit.version === version ? hit : null;
}

/** Every page of the chapter is on the phone. */
export function isComplete(chapter: CachedChapter): boolean {
  return chapter.totalPages > 0 && chapter.pages.length >= chapter.totalPages;
}

/** Add or update a chapter (without its pages). */
export function upsertChapter(
  index: CacheIndex,
  info: Omit<CachedChapter, 'pages' | 'usedAt'>,
  now: number,
): CacheIndex {
  const old = findByJob(index, info.jobId);
  const chapter: CachedChapter = { ...info, pages: old?.pages ?? [], usedAt: now };
  return { ...index, chapters: [chapter, ...index.chapters.filter((c) => c.jobId !== info.jobId)] };
}

/** Record one page file; returns the new index and the file it replaced, if any. */
export function putPage(index: CacheIndex, jobId: string, page: CachedPage, now: number): { index: CacheIndex; replaced: string | null } {
  const chapter = findByJob(index, jobId);
  if (!chapter) return { index, replaced: null };
  const old = chapter.pages.find((p) => p.index === page.index);
  const pages = [...chapter.pages.filter((p) => p.index !== page.index), page].sort((a, b) => a.index - b.index);
  const next = { ...chapter, pages, usedAt: now };
  return {
    index: { ...index, chapters: index.chapters.map((c) => (c.jobId === jobId ? next : c)) },
    replaced: old && old.file !== page.file ? old.file : null,
  };
}

export function touch(index: CacheIndex, jobId: string, now: number): CacheIndex {
  return { ...index, chapters: index.chapters.map((c) => (c.jobId === jobId ? { ...c, usedAt: now } : c)) };
}

export function removeChapter(index: CacheIndex, jobId: string): CacheIndex {
  return { ...index, chapters: index.chapters.filter((c) => c.jobId !== jobId) };
}

/**
 * Drop the chapters used longest ago until the rest fits in maxBytes.
 * The chapter being read (keep) always stays. Returns the dropped job ids.
 */
export function evict(index: CacheIndex, maxBytes: number, keep?: string): { index: CacheIndex; dropped: string[] } {
  let total = indexBytes(index);
  if (total <= maxBytes) return { index, dropped: [] };
  const dropped: string[] = [];
  const oldestFirst = [...index.chapters].sort((a, b) => a.usedAt - b.usedAt);
  for (const chapter of oldestFirst) {
    if (total <= maxBytes) break;
    if (chapter.jobId === keep) continue;
    dropped.push(chapter.jobId);
    total -= chapterBytes(chapter);
  }
  return { index: { ...index, chapters: index.chapters.filter((c) => !dropped.includes(c.jobId)) }, dropped };
}

/** Index read from disk: anything unexpected is dropped. */
export function parseIndex(raw: unknown): CacheIndex {
  const chapters = (raw as { chapters?: unknown } | null)?.chapters;
  if (!Array.isArray(chapters)) return EMPTY_INDEX;
  const out: CachedChapter[] = [];
  for (const c of chapters as Partial<CachedChapter>[]) {
    if (!c || typeof c.jobId !== 'string' || !/^[\w-]{1,64}$/.test(c.jobId) || !Array.isArray(c.pages)) continue;
    const pages = c.pages.filter(
      (p): p is CachedPage =>
        !!p &&
        Number.isInteger(p.index) &&
        typeof p.version === 'string' &&
        typeof p.file === 'string' &&
        /^[\w.-]{1,80}$/.test(p.file) &&
        typeof p.bytes === 'number',
    );
    out.push({
      jobId: c.jobId,
      sourceUrl: typeof c.sourceUrl === 'string' ? c.sourceUrl : '',
      name: typeof c.name === 'string' ? c.name : '',
      totalPages: typeof c.totalPages === 'number' ? c.totalPages : pages.length,
      stitched: !!c.stitched,
      pages,
      usedAt: typeof c.usedAt === 'number' ? c.usedAt : 0,
    });
  }
  return { version: 1, chapters: out };
}
