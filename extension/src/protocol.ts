// Messages between parts

import type { ScannedImage } from '../../shared/scan';

export const PORT_NAME = 'rawlate-page';
export const MAX_IMAGES = 500;
const MAX_DATA_URL = 40 * 1024 * 1024;

export type Phase =
  | 'idle'
  | 'waking'
  | 'scanning'
  | 'downloading'
  | 'uploading'
  | 'translating'
  | 'done'
  | 'error';

/** UI state per tab. */
export interface TabState {
  phase: Phase;
  done?: number;
  total?: number;
  message?: string;
  jobId?: string;
  showing?: boolean;
  /** Hosts needing permission */
  blockedHosts?: string[];
  nextUrl?: string;
  prefetch?: string;
}

/** Content to background (port). */
export type PageToBg =
  | {
      type: 'scanned';
      pageUrl: string;
      title: string;
      images: ScannedImage[];
      nextUrl?: string;
      /** Static next chapter scan */
      prefetch?: boolean;
    }
  | { type: 'page-bytes'; i: number; prefetch?: boolean; dataUrl?: string; error?: string }
  | { type: 'cancel' };

/** Background to content (port). */
export type BgToPage =
  | { type: 'status'; state: TabState }
  | { type: 'fetch-in-page'; i: number; prefetch?: boolean }
  | { type: 'result'; k: number; mode: 'swap' | 'insert'; total: number; dataUrl: string };

/** Popup/background to content (tabs.sendMessage). */
export type TabCommand =
  | { type: 'get-state' }
  | { type: 'start' }
  | { type: 'toggle' }
  | { type: 'cancel' };

/** Content/popup to background (runtime.sendMessage). */
export type RuntimeRequest =
  | { type: 'auto-check'; url: string }
  | { type: 'set-auto'; origin: string; on: boolean }
  | { type: 'test-server' };

export const isHttpUrl = (v: unknown): v is string => typeof v === 'string' && /^https?:\/\//i.test(v) && v.length <= 4000;

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');

/** Validate content message. */
export function parsePageMessage(raw: unknown): PageToBg | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Record<string, unknown>;
  switch (m.type) {
    case 'scanned': {
      if (!isHttpUrl(m.pageUrl) || !Array.isArray(m.images)) return null;
      const images: ScannedImage[] = [];
      for (const it of m.images.slice(0, MAX_IMAGES) as Record<string, unknown>[]) {
        if (!it || !Number.isInteger(it.i) || !isHttpUrl(it.src)) continue;
        images.push({ i: it.i as number, src: it.src, w: Number(it.w) || 0, h: Number(it.h) || 0 });
      }
      return {
        type: 'scanned',
        pageUrl: m.pageUrl,
        title: str(m.title, 300),
        images,
        nextUrl: isHttpUrl(m.nextUrl) ? m.nextUrl : undefined,
        prefetch: m.prefetch === true,
      };
    }
    case 'page-bytes':
      if (!Number.isInteger(m.i)) return null;
      return {
        type: 'page-bytes',
        i: m.i as number,
        prefetch: m.prefetch === true,
        dataUrl:
          typeof m.dataUrl === 'string' && m.dataUrl.startsWith('data:') && m.dataUrl.length <= MAX_DATA_URL
            ? m.dataUrl
            : undefined,
        error: typeof m.error === 'string' ? m.error.slice(0, 200) : undefined,
      };
    case 'cancel':
      return { type: 'cancel' };
    default:
      return null;
  }
}

/** Origin pattern for permissions. */
export function originPattern(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return `${u.protocol}//${u.host}/*`;
  } catch {
    return null;
  }
}

/** Base64 to bytes; native when available. */
export function base64Bytes(b64: string): Uint8Array<ArrayBuffer> {
  const native = (Uint8Array as unknown as { fromBase64?: (s: string) => Uint8Array<ArrayBuffer> }).fromBase64;
  if (native) return native(b64);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
  return bytes;
}

// Host permission patterns for image hosts, one per scheme: each requested pattern
// must sit inside a single optional_host_permissions entry, so a wildcard-scheme
// pattern is refused by Chrome.
export function hostPermissionOrigins(hosts: string[]): string[] {
  const out = new Set<string>();
  for (const h of hosts) {
    if (!/^[a-z0-9.-]+(:\d+)?$/i.test(h)) continue;
    out.add(`https://${h}/*`);
    out.add(`http://${h}/*`);
  }
  return [...out];
}
