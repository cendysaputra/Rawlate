// New app versions, read from the public GitHub Releases of this project

export const RELEASES_URL = 'https://api.github.com/repos/cendysaputra/Rawlate/releases?per_page=10';
/** Only downloads from this project's own releases are offered. */
const DOWNLOAD_RE = /^https:\/\/github\.com\/cendysaputra\/rawlate\/releases\/download\//i;
/** GitHub allows 60 requests an hour without a login: ask a few times a day. */
export const CHECK_EVERY_MS = 6 * 3600_000;

export interface AppRelease {
  version: string;
  url: string;
}

export interface UpdateState {
  checkedAt: number;
  release: AppRelease | null;
  /** Version the user closed the notice for. */
  dismissed: string | null;
}

export const NO_UPDATE_STATE: UpdateState = { checkedAt: 0, release: null, dismissed: null };

/** Above 0 when `a` is newer than `b`. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const x = parts(a);
  const y = parts(b);
  for (let k = 0; k < Math.max(x.length, y.length); k++) {
    const diff = (x[k] ?? 0) - (y[k] ?? 0);
    if (diff) return diff;
  }
  return 0;
}

/**
 * The newest APK in the releases. The version is read from the file name
 * (rawlate-1.2.2.apk), as a release can be tagged for the extension; else the tag.
 */
export function newestApk(releases: unknown): AppRelease | null {
  if (!Array.isArray(releases)) return null;
  let best: AppRelease | null = null;
  for (const r of releases as { tag_name?: unknown; draft?: unknown; prerelease?: unknown; assets?: unknown }[]) {
    if (!r || r.draft || r.prerelease || !Array.isArray(r.assets)) continue;
    for (const a of r.assets as { name?: unknown; browser_download_url?: unknown }[]) {
      if (typeof a?.name !== 'string' || typeof a.browser_download_url !== 'string') continue;
      if (!/\.apk$/i.test(a.name) || !DOWNLOAD_RE.test(a.browser_download_url)) continue;
      const version = (/(\d+(?:\.\d+)+)/.exec(a.name) ?? /(\d+(?:\.\d+)+)/.exec(String(r.tag_name ?? '')))?.[1];
      if (version && (!best || compareVersions(version, best.version) > 0)) {
        best = { version, url: a.browser_download_url };
      }
    }
  }
  return best;
}

/** The release, when it is newer than the app that is running. */
export function updateFor(release: AppRelease | null, current: string): AppRelease | null {
  return release && compareVersions(release.version, current) > 0 ? release : null;
}
