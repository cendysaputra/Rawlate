// Next chapter made ahead: what to send, read from the chapter's HTML

import { extractImageUrlsFromHtml, pickNextChapter, pickStaticImages, type LinkInfo } from '../../../shared/scan';

/** Chapter images in a page's HTML, without running it; empty when the site builds them with scripts. */
export function staticChapterImages(html: string, pageUrl: string): string[] {
  return pickStaticImages(extractImageUrlsFromHtml(html, pageUrl));
}

const ATTR_RE = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
const ANCHOR_RE = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;
const LINK_RE = /<link\b([^>]*)>/gi;

function attrs(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of raw.matchAll(ATTR_RE)) {
    const key = m[1].toLowerCase();
    if (!(key in out)) out[key] = (m[2] ?? m[3] ?? m[4] ?? '').replace(/&amp;/g, '&').trim();
  }
  return out;
}

function plainText(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&raquo;/g, '»')
    .replace(/&rsaquo;/g, '›')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
}

/** The next chapter link in a page's HTML, by the same rules as the in-page scan. */
export function nextChapterFromHtml(html: string, pageUrl: string): string | null {
  const links: LinkInfo[] = [];
  for (const m of html.matchAll(LINK_RE)) {
    const a = attrs(m[1]);
    if (/(^|\s)next(\s|$)/i.test(a.rel ?? '') && a.href) links.push({ href: a.href, text: '', rel: 'next' });
  }
  for (const m of html.matchAll(ANCHOR_RE)) {
    const a = attrs(m[1]);
    if (!a.href) continue;
    links.push({
      href: a.href,
      text: plainText(m[2]),
      rel: a.rel ?? '',
      className: `${a.id ?? ''} ${a.class ?? ''}`,
      ariaLabel: a['aria-label'] ?? a.title ?? '',
    });
  }
  return pickNextChapter(links, pageUrl);
}

/** Text of the page's <title>, as the in-page scan reports document.title. */
export function pageTitleFromHtml(html: string): string {
  const m = html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i);
  if (!m) return '';
  return m[1]
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}
