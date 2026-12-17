import { api, ApiError } from './api';
import { nextChapterFromHtml, pageTitleFromHtml, staticChapterImages } from './nextChapter';
import type { Settings } from './settings';
import type { Job } from './types';

// Send the next chapter to the server ahead of time

const HTML_TIMEOUT_MS = 15_000;
const HTML_MAX_CHARS = 5_000_000;

export interface AheadRequest {
  /** Next chapter link (normalized). */
  url: string;
  /** Series of the chapter being read: the next one belongs to it too. */
  title?: string;
  /** Browser User-Agent and the page that linked to it, as a reader's browser would send. */
  userAgent?: string;
  referer?: string;
}

export type AheadResult =
  | { kind: 'sent'; job: Job }
  | { kind: 'off'; reason: string }
  | { kind: 'failed'; reason: string };

/** The chapter page's HTML, as the phone sees it; null when the site refuses or is too slow. */
export async function fetchChapterHtml(url: string, userAgent?: string, referer?: string): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HTML_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: {
        Accept: 'text/html,application/xhtml+xml',
        ...(userAgent ? { 'User-Agent': userAgent } : {}),
        ...(referer ? { Referer: referer } : {}),
      },
      signal: controller.signal,
    });
    if (!res.ok || !/html/i.test(res.headers.get('content-type') ?? 'text/html')) return null;
    const html = await res.text();
    return html.length > HTML_MAX_CHARS ? null : html;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
