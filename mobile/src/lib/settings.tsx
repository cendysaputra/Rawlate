import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { readValue, resaveValue, writeValue } from './storage';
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
  /** In-app browser ad blocking */
  adBlock: boolean;
  /** Keep translated chapters on the phone */
  cacheTranslations: boolean;
  /** Size limit for those, in MB */
  cacheLimitMb: number;
  /** Translate the next chapter in the background while reading */
  prefetchNext: boolean;
  /** Notify when a chapter ends while the app is closed */
  notifyDone: boolean;
}

/** Rawlate backend on Railway. Used when no address has been saved. */
export const DEFAULT_SERVER_URL = 'https://backend-production-ca42bd17.up.railway.app';

export const DEFAULT_SETTINGS: Settings = {
  serverUrl: DEFAULT_SERVER_URL,
  apiKey: '',
  sourceLang: 'auto',
  honorifics: 'keep',
  translateSfx: false,
  model: '',
  font: '',
  readerMode: 'vertical',
  adBlock: true,
  cacheTranslations: true,
  cacheLimitMb: 300,
  prefetchNext: true,
  notifyDone: true,
};

const STORAGE_KEY = 'rawlate.settings';
/** Key used before the rename to Rawlate; read once so saved settings carry over. */
const LEGACY_STORAGE_KEY = 'panelingo.settings';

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

/** Saved settings, also for code that runs without a screen. */
export async function loadSettings(): Promise<Settings> {
  const raw = (await readValue(STORAGE_KEY)) ?? (await readValue(LEGACY_STORAGE_KEY));
  if (!raw) return DEFAULT_SETTINGS;
  const saved = { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<Settings>) };
  if (!saved.serverUrl) saved.serverUrl = DEFAULT_SERVER_URL;
  return saved;
}

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [loaded, setLoaded] = useState(false);
  const current = useRef<Settings>(DEFAULT_SETTINGS);

  useEffect(() => {
    loadSettings()
      .then(async (saved) => {
        current.current = saved;
        setSettings(saved);
        // Before anything can be changed, so a newer value is never written over
        await resaveValue(STORAGE_KEY).catch(() => undefined);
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
