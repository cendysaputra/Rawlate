// Auto translate per site

/** Site key: host without www. */
export function siteKey(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

export function isAutoSite(sites: string[], url: string): boolean {
  const key = siteKey(url);
  return !!key && sites.includes(key);
}

/** Add or remove site. */
export function toggleAutoSite(sites: string[], url: string): string[] {
  const key = siteKey(url);
  if (!key) return sites;
  return sites.includes(key) ? sites.filter((s) => s !== key) : [...sites, key];
}
