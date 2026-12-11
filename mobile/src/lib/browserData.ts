import { useCallback, useEffect, useState } from 'react';

import { loadJson, saveJson } from './jsonStore';

export interface SiteEntry {
  url: string;
  title: string;
  /** Gambar cover halaman (og:image), kalau ada */
  image?: string;
  /** ms sejak epoch */
  at: number;
}

const HISTORY_MAX = 100;

/** Situs populer sebagai pintasan awal (hanya tautan; app tidak terafiliasi dengan situs ini). */
export type SiteKind = 'manhwa' | 'manga' | 'manhua';

export const QUICK_SITES: { title: string; url: string; kind: SiteKind }[] = [
  { title: 'Webtoon', url: 'https://www.webtoons.com', kind: 'manhwa' },
  { title: 'Naver Comic', url: 'https://comic.naver.com', kind: 'manhwa' },
  { title: 'Kakao Page', url: 'https://page.kakao.com', kind: 'manhwa' },
  { title: 'Pixiv Comic', url: 'https://comic.pixiv.net', kind: 'manga' },
  { title: 'Shonen Jump+', url: 'https://shonenjumpplus.com', kind: 'manga' },
  { title: 'Bilibili Comics', url: 'https://manga.bilibili.com', kind: 'manhua' },
];

export function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/** Riwayat + bookmark, tersimpan di perangkat. */
export function useBrowserData() {
  const [history, setHistory] = useState<SiteEntry[]>([]);
  const [bookmarks, setBookmarks] = useState<SiteEntry[]>([]);

  useEffect(() => {
    void loadJson<SiteEntry[]>('history', []).then(setHistory);
    void loadJson<SiteEntry[]>('bookmarks', []).then(setBookmarks);
  }, []);

  const addHistory = useCallback((url: string, title: string) => {
    if (!/^https?:/i.test(url)) return;
    setHistory((prev) => {
      const old = prev.find((h) => h.url === url);
      const entry: SiteEntry = { url, title: title || old?.title || hostOf(url), image: old?.image, at: Date.now() };
      const next = [entry, ...prev.filter((h) => h.url !== url)].slice(0, HISTORY_MAX);
      void saveJson('history', next);
      return next;
    });
  }, []);

  /** Lengkapi judul/cover dari metadata halaman (dipanggil setelah halaman selesai dimuat). */
  const setMeta = useCallback((url: string, title: string, image?: string) => {
    const patch = (list: SiteEntry[]) =>
      list.map((e) => (e.url === url ? { ...e, title: title || e.title, image: image ?? e.image } : e));
    setHistory((prev) => {
      const next = patch(prev);
      void saveJson('history', next);
      return next;
    });
    setBookmarks((prev) => {
      const next = patch(prev);
      void saveJson('bookmarks', next);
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
      void saveJson('bookmarks', next);
      return next;
    });
  }, [history]);

  const isBookmarked = useCallback((url: string) => bookmarks.some((b) => b.url === url), [bookmarks]);

  return { history, bookmarks, addHistory, setMeta, clearHistory, toggleBookmark, isBookmarked };
}
