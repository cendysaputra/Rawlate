// Library grouping

import type { Job } from './types';

export interface JobGroup {
  key: string;
  title: string;
  /** Folder, series, host or none */
  kind: 'folder' | 'title' | 'site' | 'none';
  data: Job[];
}

/** Manual folders, saved on the device. */
export interface FolderState {
  /** Job id -> folder name */
  assign: Record<string, string>;
  /** Auto group key -> folder name (merged series) */
  merge: Record<string, string>;
}

export const EMPTY_FOLDERS: FolderState = { assign: {}, merge: {} };

function hostOf(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return null;
  }
}

const NUM = String.raw`\d+(?:[.,]\d+)?`;
/** "Chapter 12", "Ch. 12.5", "Ep 5", "Bab 3", "#12", "Vol. 2 Ch. 3" */
const MARKER = new RegExp(
  String.raw`(?:(?:\bvol(?:ume)?\.?\s*${NUM}\s*)?\b(?:chapter|chap|ch|episode|eps|ep|bab|chương|capitulo|capítulo|chapitre|kapitel)\.?\s*#?\s*${NUM}|#\s*${NUM}\b|第\s*${NUM}\s*[話话章回]|제\s*${NUM}\s*화|${NUM}\s*화)`,
  'i',
);
/** Separators between title parts and site names */
const SEPARATOR = /\s+[-–—|:•·»]+\s+|\s*\|\s*/;
const PREFIX = /^(?:read|baca|komik|manga|manhwa|manhua|webtoon)\s+(?:online\s+)?/i;
const SUFFIX =
  /\s+(?:bahasa\s+indonesia|sub(?:title)?\s+indo(?:nesia)?|indo|english|eng|raw|online|free|terbaru|full|update)\b.*$/i;

function tidy(text: string): string {
  let t = text.replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 3; i++) {
    const next = t
      .replace(PREFIX, '')
      .replace(SUFFIX, '')
      .replace(/[\s\-–—|:,.#(\[]+$/, '')
      .replace(/^[\s\-–—|:,.#)\]]+/, '')
      .trim();
    if (next === t) break;
    t = next;
  }
  return t;
}

/** True when the text names a chapter or episode. */
export function hasChapterMarker(text: string): boolean {
  return MARKER.test(text);
}

/**
 * Series name from a page or chapter title:
 * "Read Solo Leveling Chapter 12 | Site" -> "Solo Leveling".
 * Null when no chapter marker is found.
 */
export function seriesFromTitle(raw: string | null | undefined): string | null {
  const text = raw?.replace(/\s+/g, ' ').trim();
  if (!text || !hasChapterMarker(text)) return null;
  const parts = text
    .split(SEPARATOR)
    .map((p) => p.trim())
    .filter(Boolean);
  const at = parts.findIndex((p) => hasChapterMarker(p));
  if (at < 0) return null;
  const part = parts[at];
  const before = tidy(part.slice(0, part.search(MARKER)));
  if (before) return before;
  // Marker alone: series sits next to it
  for (const near of [parts[at - 1], parts[at + 1]]) {
    if (!near) continue;
    const t = tidy(near.replace(MARKER, ''));
    if (t) return t;
  }
  const after = tidy(part.replace(MARKER, ''));
  return after || null;
}

/** Stable key for grouping. */
export function seriesKey(name: string): string {
  return name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’'`"“”]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Automatic group of one job (before folders). */
export function autoGroup(job: Job): { key: string; title: string; kind: 'title' | 'site' | 'none' } {
  const named = job.title?.trim();
  if (named) {
    const clean = seriesFromTitle(named) ?? named;
    return { key: `t:${seriesKey(clean)}`, title: clean, kind: 'title' };
  }
  const fromName = seriesFromTitle(job.name);
  if (fromName) return { key: `t:${seriesKey(fromName)}`, title: fromName, kind: 'title' };
  const host = hostOf(job.source_url);
  if (host) return { key: `s:${host}`, title: host, kind: 'site' };
  return { key: 'none', title: 'Tanpa judul', kind: 'none' };
}

export const folderKey = (name: string) => `f:${seriesKey(name)}`;

/** Folder names by series key. */
function folderByKey(folders: FolderState): Map<string, string> {
  const named = new Map<string, string>();
  for (const name of [...Object.values(folders.assign), ...Object.values(folders.merge)]) {
    const key = seriesKey(name);
    if (key && !named.has(key)) named.set(key, name.trim());
  }
  return named;
}

/**
 * Folder of a job: moved there, its series merged there, or a series with
 * the folder's own name (the server files folder chapters under that name).
 */
function folderOf(
  job: Job,
  auto: { key: string; title: string; kind: string },
  folders: FolderState,
  named: Map<string, string>,
): string | null {
  const manual = folders.assign[job.id]?.trim() || folders.merge[auto.key]?.trim();
  if (manual) return manual;
  return auto.kind === 'title' ? (named.get(seriesKey(auto.title)) ?? null) : null;
}

/** Series the server should file a job under for these folders. */
export function serverSeries(job: Job, folders: FolderState): string | null {
  return folderOf(job, autoGroup(job), folders, folderByKey(folders)) ?? seriesFromTitle(job.name);
}

export interface SeriesSync {
  /** Whole series moved: merge it, glossary included */
  merges: { from: string; to: string }[];
  /** Single chapters moved */
  moves: { jobId: string; to: string | null }[];
}

/**
 * Server calls that follow a folder change, so each chapter keeps the
 * glossary of the folder it sits in. A series moved as a whole is merged.
 */
export function planSeriesSync(jobs: Job[], before: FolderState, after: FolderState): SeriesSync {
  const changed = new Map<string, { job: Job; to: string | null }>();
  for (const job of jobs) {
    const was = serverSeries(job, before);
    const now = serverSeries(job, after);
    if ((now ?? '') !== (was ?? '') && (now ?? '') !== (job.title ?? '')) changed.set(job.id, { job, to: now });
  }
  const merges: SeriesSync['merges'] = [];
  const moves: SeriesSync['moves'] = [];
  const byTitle = new Map<string, { to: string | null; ids: string[] }[]>();
  for (const { job, to } of changed.values()) {
    const from = job.title?.trim();
    if (!from || !to) {
      moves.push({ jobId: job.id, to });
      continue;
    }
    const list = byTitle.get(from) ?? [];
    const same = list.find((x) => x.to === to);
    if (same) same.ids.push(job.id);
    else list.push({ to, ids: [job.id] });
    byTitle.set(from, list);
  }
  const folderNamesAfter = folderByKey(after);
  for (const [from, targets] of byTitle) {
    const total = jobs.filter((j) => j.title?.trim() === from).length;
    const into = targets[0].to;
    // Only into a folder: leaving one sends chapters back to their own series
    if (targets.length === 1 && targets[0].ids.length === total && into && folderNamesAfter.has(seriesKey(into))) {
      merges.push({ from, to: into });
    } else {
      for (const t of targets) for (const id of t.ids) moves.push({ jobId: id, to: t.to });
    }
  }
  return { merges, moves };
}

/** Group by folder, then series, then site. */
export function groupJobs(jobs: Job[], folders: FolderState = EMPTY_FOLDERS): JobGroup[] {
  const groups = new Map<string, JobGroup>();
  const named = folderByKey(folders);
  for (const job of jobs) {
    const auto = autoGroup(job);
    const folder = folderOf(job, auto, folders, named);
    const key = folder ? folderKey(folder) : auto.key;
    let g = groups.get(key);
    if (!g) {
      g = folder ? { key, title: folder, kind: 'folder', data: [] } : { ...auto, data: [] };
      groups.set(key, g);
    }
    g.data.push(job);
  }
  // Ungrouped last
  return [...groups.values()].sort((a, b) => Number(a.kind === 'none') - Number(b.kind === 'none'));
}

/** Folder names to offer: manual ones first. */
export function folderNames(groups: JobGroup[], folders: FolderState): string[] {
  const seen = new Map<string, string>();
  for (const name of [...Object.values(folders.assign), ...Object.values(folders.merge)]) {
    if (name.trim() && !seen.has(seriesKey(name))) seen.set(seriesKey(name), name.trim());
  }
  for (const g of groups) {
    if (g.kind === 'title' && !seen.has(seriesKey(g.title))) seen.set(seriesKey(g.title), g.title);
  }
  return [...seen.values()];
}

/** Put one job in a folder, or back to auto (null). */
export function moveJob(state: FolderState, jobId: string, folder: string | null): FolderState {
  const assign = { ...state.assign };
  if (folder?.trim()) assign[jobId] = folder.trim();
  else delete assign[jobId];
  return { ...state, assign };
}

/**
 * Move a whole group into a folder. Auto groups stay merged, so new
 * chapters of the series land there too. Null splits it back.
 */
export function mergeGroup(state: FolderState, group: JobGroup, folder: string | null): FolderState {
  const assign = { ...state.assign };
  const merge = { ...state.merge };
  const target = folder?.trim() || null;
  if (group.kind === 'folder') {
    // Rename or empty a folder
    for (const [id, name] of Object.entries(assign)) {
      if (folderKey(name) === group.key) {
        if (target) assign[id] = target;
        else delete assign[id];
      }
    }
    for (const [k, name] of Object.entries(merge)) {
      if (folderKey(name) === group.key) {
        if (target) merge[k] = target;
        else delete merge[k];
      }
    }
    return { assign, merge };
  }
  if (target) merge[group.key] = target;
  else delete merge[group.key];
  return { assign, merge };
}

/**
 * Series to send with a new chapter: its Pustaka folder when the series was
 * moved into one, else the series in the page title. Null: let the server decide.
 */
export function seriesForChapter(pageTitle: string | null | undefined, folders: FolderState = EMPTY_FOLDERS): string | null {
  const series = seriesFromTitle(pageTitle);
  if (!series) return null;
  return folders.merge[`t:${seriesKey(series)}`]?.trim() || series;
}
