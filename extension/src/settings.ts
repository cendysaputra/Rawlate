// Extension settings
// chrome.storage.local; read by background, popup and options only.

import type { Honorifics, SourceLang } from '../../mobile/src/lib/types';

export interface ExtSettings {
  serverUrl: string;
  apiKey: string;
  sourceLang: SourceLang;
  honorifics: Honorifics;
  translateSfx: boolean;
  font: string;
  model: string;
  /** Auto-stitch webtoon slices */
  autoStitch: boolean;
  /** Prefetch next chapter */
  prefetchNext: boolean;
  /** Origins with auto translate */
  autoOrigins: string[];
  /** Series title per host */
  titles: Record<string, string>;
}

export const DEFAULTS: ExtSettings = {
  serverUrl: '',
  apiKey: '',
  sourceLang: 'auto',
  honorifics: 'keep',
  translateSfx: false,
  font: '',
  model: '',
  autoStitch: true,
  prefetchNext: false,
  autoOrigins: [],
  titles: {},
};

export async function loadSettings(): Promise<ExtSettings> {
  const raw = (await chrome.storage.local.get('settings')) as { settings?: Partial<ExtSettings> };
  return { ...DEFAULTS, ...(raw.settings ?? {}) };
}

export async function saveSettings(patch: Partial<ExtSettings>): Promise<ExtSettings> {
  const next = { ...(await loadSettings()), ...patch };
  await chrome.storage.local.set({ settings: next });
  return next;
}

/** Trim and drop trailing slash. */
export function cleanServerUrl(raw: string): string {
  const t = raw.trim().replace(/\/+$/, '');
  if (!t) return '';
  if (!/^https?:\/\//i.test(t)) throw new Error('Alamat server harus diawali http:// atau https://');
  new URL(t);
  return t;
}

export const isConfigured = (s: ExtSettings): boolean => !!s.serverUrl && !!s.apiKey;
