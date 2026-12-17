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

type Conn = Pick<Settings, 'serverUrl' | 'apiKey'>;
type Options = Pick<Settings, 'sourceLang' | 'honorifics' | 'translateSfx' | 'font' | 'model'>;

/**
 * Send the next chapter so it is translated while nothing else waits.
 * A chapter the server already has is reused; images the phone can read
 * are downloaded by the server; otherwise the server fetches the page.
 */
export async function sendAhead(conn: Conn, options: Options, req: AheadRequest): Promise<AheadResult> {
  try {
    const known = (await api.jobsBySourceUrl(conn, req.url)).find((j) => j.status !== 'failed');
    if (known) return { kind: 'sent', job: known };
    const common = {
      source_lang: options.sourceLang,
      honorifics: options.honorifics,
      translate_sfx: options.translateSfx,
      font: options.font || undefined,
      model: options.model || undefined,
      title: req.title || undefined,
      prefetch: true,
    };
    const html = await fetchChapterHtml(req.url, req.userAgent, req.referer);
    const images = html ? staticChapterImages(html, req.url) : [];
    if (html && images.length) {
      const job = await api.fromImages(conn, {
        ...common,
        page_url: req.url,
        image_urls: images,
        name: pageTitleFromHtml(html).slice(0, 120) || undefined,
        next_url: nextChapterFromHtml(html, req.url) ?? undefined,
        stitch: false,
      });
      return { kind: 'sent', job };
    }
    return { kind: 'sent', job: await api.fromUrl(conn, { ...common, url: req.url }) };
  } catch (e) {
    return aheadError(e);
  }
}

/** Server answers to a chapter made ahead, in words for the user. */
export function aheadError(e: unknown): AheadResult {
  const status = e instanceof ApiError ? e.status : 0;
  if (status === 403) return { kind: 'off', reason: 'Server tidak menerima chapter yang disiapkan duluan' };
  if (status === 429) return { kind: 'failed', reason: 'Antrean chapter berikutnya penuh, dicoba lagi nanti' };
  if (status === 422) return { kind: 'failed', reason: 'Situs chapter berikutnya menolak server' };
  return { kind: 'failed', reason: (e as Error).message || 'Gagal menyiapkan chapter berikutnya' };
}
