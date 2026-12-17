// Glossary list helpers

import type { GlossaryEntry } from './types';

const fold = (text: string) => text.normalize('NFKC').toLocaleLowerCase();

/** User terms first, then learned ones by how often they were seen. */
export function sortEntries(entries: GlossaryEntry[]): GlossaryEntry[] {
  return [...entries].sort(
    (a, b) =>
      Number(!!a.auto) - Number(!!b.auto) || (b.hits ?? 0) - (a.hits ?? 0) || a.source.localeCompare(b.source),
  );
}

/** Terms whose source, translation or note contains the query. */
export function filterEntries(entries: GlossaryEntry[], query: string): GlossaryEntry[] {
  const q = fold(query.trim());
  if (!q) return entries;
  return entries.filter((e) => [e.source, e.target, e.note ?? ''].some((t) => fold(t).includes(q)));
}

export function learnedCount(entries: GlossaryEntry[]): number {
  return entries.filter((e) => e.auto).length;
}
