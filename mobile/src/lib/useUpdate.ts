import { useCallback, useEffect, useState } from 'react';
import { AppState, Linking, Platform } from 'react-native';
import Constants from 'expo-constants';

import { loadJson, saveJson } from './jsonStore';
import {
  CHECK_EVERY_MS,
  newestApk,
  NO_UPDATE_STATE,
  RELEASES_URL,
  updateFor,
  type AppRelease,
  type UpdateState,
} from './updates';

/** App version from app.json (expo.version). */
export const APP_VERSION = Constants.expoConfig?.version ?? '-';

const STORE = 'app-update';
let state: UpdateState | null = null;
let checking: Promise<void> | null = null;
const listeners = new Set<() => void>();

function set(next: UpdateState): void {
  state = next;
  void saveJson(STORE, next);
  listeners.forEach((l) => l());
}

async function check(force: boolean): Promise<void> {
  state ??= await loadJson<UpdateState>(STORE, NO_UPDATE_STATE);
  listeners.forEach((l) => l());
  if (!force && Date.now() - state.checkedAt < CHECK_EVERY_MS) return;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(RELEASES_URL, {
      headers: { Accept: 'application/vnd.github+json' },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const release = newestApk(await res.json());
    set({ ...(state ?? NO_UPDATE_STATE), checkedAt: Date.now(), release });
  } finally {
    clearTimeout(timer);
  }
}

function checkOnce(force: boolean): Promise<void> {
  checking ??= check(force).finally(() => {
    checking = null;
  });
  return checking;
}

/** The newer app version, if there is one. APKs are Android only. */
export function useUpdate() {
  const [, redraw] = useState(0);

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const listener = () => redraw((n) => n + 1);
    listeners.add(listener);
    // Offline or refused: asked again on the next return to the app
    const run = () => void checkOnce(false).catch(() => undefined);
    run();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') run();
    });
    return () => {
      listeners.delete(listener);
      sub.remove();
    };
  }, []);

  const update: AppRelease | null = updateFor(state?.release ?? null, APP_VERSION);
  const dismiss = useCallback(() => {
    if (state?.release) set({ ...state, dismissed: state.release.version });
  }, []);

  return { update, dismissed: update !== null && state?.dismissed === update.version, dismiss };
}

/** Ask GitHub now, whatever the last check said. */
export async function checkForUpdate(): Promise<AppRelease | null> {
  // One that is running may be answering from the last check
  await checking?.catch(() => undefined);
  await checkOnce(true);
  return updateFor(state?.release ?? null, APP_VERSION);
}

/** The phone's browser downloads the APK and offers to install it. */
export function downloadUpdate(release: AppRelease): void {
  Linking.openURL(release.url).catch(() => undefined);
}
