import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { readValue, writeValue } from './storage';
import type { Honorifics, ReaderMode, SourceLang } from './types';

export interface Settings {
  serverUrl: string;
  apiKey: string;
  sourceLang: SourceLang;
  honorifics: Honorifics;
  translateSfx: boolean;
  /** Empty: backend default. */
  model: string;
  font: string;
  readerMode: ReaderMode;
  /** Master switch for auto translate. */
  autoTranslate: boolean;
  /** Sites with auto translate (host, no www). */
  autoSites: string[];
}

export const DEFAULT_SETTINGS: Settings = {
  serverUrl: '',
  apiKey: '',
  sourceLang: 'auto',
  honorifics: 'keep',
  translateSfx: false,
  model: '',
  font: '',
  readerMode: 'vertical',
  autoTranslate: true,
  autoSites: [],
};

const STORAGE_KEY = 'panelingo.settings';

interface SettingsContextValue {
  settings: Settings;
  loaded: boolean;
  update: (patch: Partial<Settings>) => Promise<void>;
}

const SettingsContext = createContext<SettingsContextValue | null>(null);

export function normalizeServerUrl(url: string): string {
  let u = url.trim().replace(/\/+$/, '');
  if (u && !/^https?:\/\//i.test(u)) u = `http://${u}`;
  return u;
}

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [loaded, setLoaded] = useState(false);
  const current = useRef<Settings>(DEFAULT_SETTINGS);

  useEffect(() => {
    readValue(STORAGE_KEY)
      .then((raw) => {
        if (!raw) return;
        current.current = { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<Settings>) };
        setSettings(current.current);
      })
      .catch(() => undefined)
      .finally(() => setLoaded(true));
  }, []);

  const update = useCallback(async (patch: Partial<Settings>) => {
    const next: Settings = { ...current.current, ...patch };
    if (patch.serverUrl !== undefined) next.serverUrl = normalizeServerUrl(patch.serverUrl);
    current.current = next;
    setSettings(next);
    await writeValue(STORAGE_KEY, JSON.stringify(next));
  }, []);

  const value = useMemo(() => ({ settings, loaded, update }), [settings, loaded, update]);
  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useSettings(): SettingsContextValue {
  const ctx = useContext(SettingsContext);
  if (!ctx) throw new Error('useSettings must be used inside SettingsProvider');
  return ctx;
}

export function isConfigured(s: Settings): boolean {
  return Boolean(s.serverUrl && s.apiKey);
}
