// Library grouping

import type { Job } from './types';

export interface JobGroup {
  key: string;
  title: string;
  /** Host or series */
  kind: 'title' | 'site' | 'none';
  data: Job[];
}

function hostOf(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return null;
  }
}

/** Group by series, then site. */
export function groupJobs(jobs: Job[]): JobGroup[] {
  const groups = new Map<string, JobGroup>();
  for (const job of jobs) {
    const title = job.title?.trim();
    const host = hostOf(job.source_url);
    const key = title ? `t:${title.toLowerCase()}` : host ? `s:${host}` : 'none';
    let g = groups.get(key);
    if (!g) {
      g = {
        key,
        title: title || host || 'Tanpa judul',
        kind: title ? 'title' : host ? 'site' : 'none',
        data: [],
      };
      groups.set(key, g);
    }
    g.data.push(job);
  }
  // Ungrouped last
  return [...groups.values()].sort((a, b) => Number(a.kind === 'none') - Number(b.kind === 'none'));
}
