import { useCallback, useEffect, useRef, useState } from 'react';

import { loadJson, saveJson } from './jsonStore';

export interface SiteEntry {
  url: string;
  title: string;
  /** Cover image */
  image?: string;
  /** epoch ms */
  at: number;
}

const HISTORY_MAX = 100;

/** Quick links. */
export type SiteKind = 'manhwa' | 'manga' | 'manhua';

// `icon`: what the site's own <link rel="icon"> points at; most have no /favicon.ico
export const QUICK_SITES: { title: string; url: string; kind: SiteKind; icon?: string }[] = [
  {
    title: 'Webtoon',
    url: 'https://www.webtoons.com',
    kind: 'manhwa',
    icon: 'https://webtoons-static.pstatic.net/image/favicon/android_192x192.png',
  },
  {
    title: 'Naver Comic',
    url: 'https://comic.naver.com',
    kind: 'manhwa',
    icon: 'https://shared-comic.pstatic.net/favicon/favicon_192x192.ico',
  },
  {
    title: 'Kakao Page',
    url: 'https://page.kakao.com',
    kind: 'manhwa',
    icon: 'https://page.kakaocdn.net/pageweb/shared/favicon/ico_web_square_192.png',
  },
  { title: 'Pixiv Comic', url: 'https://comic.pixiv.net', kind: 'manga' },
  {
    title: 'Shonen Jump+',
    url: 'https://shonenjumpplus.com',
    kind: 'manga',
    icon: 'https://cdn-ak.shonenjumpplus.com/images/apple-touch-icon.png',
  },
  {
    title: 'Bilibili Comics',
    url: 'https://manga.bilibili.com',
    kind: 'manhua',
    icon: 'https://i0.hdslb.com/bfs/activity-plat/static/20250402/1e16455b3e0f77ddb2522c3ae2aba5d9/MLIQlScSGl.ico',
  },
];

export function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/** Icon of a built-in source, for any page on it. */
export function siteIconOf(url: string): string | undefined {
  const host = hostOf(url);
  return QUICK_SITES.find((s) => hostOf(s.url) === host)?.icon;
}

/** History and bookmarks. */
export function useBrowserData() {
  const [history, setHistory] = useState<SiteEntry[]>([]);
  const [bookmarks, setBookmarks] = useState<SiteEntry[]>([]);

  // Lists change only in memory until the saved ones are read, so an early change
  // (a link opened at a cold start) cannot write a short list over the saved one.
  const ready = useRef({ history: false, bookmarks: false });
  const save = (key: 'history' | 'bookmarks', list: SiteEntry[]) => {
    if (ready.current[key]) void saveJson(key, list);
  };

  useEffect(() => {
    void loadJson<SiteEntry[]>('history', []).then((saved) => {
      ready.current.history = true;
      setHistory((early) => {
        if (!early.length) return saved;
        const next = [...early, ...saved.filter((h) => !early.some((e) => e.url === h.url))].slice(0, HISTORY_MAX);
        void saveJson('history', next);
        return next;
      });
    });
    void loadJson<SiteEntry[]>('bookmarks', []).then((saved) => {
      ready.current.bookmarks = true;
      setBookmarks(saved);
    });
  }, []);

  const addHistory = useCallback((url: string, title: string) => {
    if (!/^https?:/i.test(url)) return;
    setHistory((prev) => {
      const old = prev.find((h) => h.url === url);
      const entry: SiteEntry = { url, title: title || old?.title || hostOf(url), image: old?.image, at: Date.now() };
      const next = [entry, ...prev.filter((h) => h.url !== url)].slice(0, HISTORY_MAX);
      save('history', next);
      return next;
    });
  }, []);

  /** Update page metadata. */
  const setMeta = useCallback((url: string, title: string, image?: string) => {
    const patch = (list: SiteEntry[]) =>
      list.map((e) => (e.url === url ? { ...e, title: title || e.title, image: image ?? e.image } : e));
    setHistory((prev) => {
      const next = patch(prev);
      save('history', next);
      return next;
    });
    setBookmarks((prev) => {
      const next = patch(prev);
      save('bookmarks', next);
      return next;
    });
  }, []);

  const clearHistory = useCallback(() => {
    setHistory([]);
    void saveJson('history', []);
  }, []);

  const toggleBookmark = useCallback((url: string, title: string) => {
    setBookmarks((prev) => {
      const exists = prev.some((b) => b.url === url);
      const image = history.find((h) => h.url === url)?.image;
      const next = exists
        ? prev.filter((b) => b.url !== url)
        : [{ url, title: title || hostOf(url), image, at: Date.now() }, ...prev];
      save('bookmarks', next);
      return next;
    });
  }, [history]);

  const isBookmarked = useCallback((url: string) => bookmarks.some((b) => b.url === url), [bookmarks]);

  return { history, bookmarks, addHistory, setMeta, clearHistory, toggleBookmark, isBookmarked };
}
