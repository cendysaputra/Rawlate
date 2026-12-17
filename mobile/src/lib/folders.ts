import { useCallback, useEffect, useState } from 'react';

import { loadJson, saveJson } from './jsonStore';
import { EMPTY_FOLDERS, type FolderState } from './library';

const STORE = 'library-folders';

function clean(raw: unknown): FolderState {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<FolderState>;
  const pick = (v: unknown): Record<string, string> => {
    const out: Record<string, string> = {};
    if (v && typeof v === 'object') {
      for (const [k, name] of Object.entries(v as Record<string, unknown>)) {
        if (typeof name === 'string' && name.trim()) out[k] = name.trim().slice(0, 120);
      }
    }
    return out;
  };
  return { assign: pick(r.assign), merge: pick(r.merge) };
}

// One copy for every screen: the browser files new chapters by the folders Pustaka sets
let current: FolderState = EMPTY_FOLDERS;
let loading: Promise<void> | null = null;
let touched = false;
const listeners = new Set<(s: FolderState) => void>();

function publish(next: FolderState): void {
  current = next;
  listeners.forEach((l) => l(next));
}

function load(): Promise<void> {
  loading ??= loadJson<unknown>(STORE, EMPTY_FOLDERS).then((raw) => {
    if (!touched) publish(clean(raw)); // keep newer changes
  });
  return loading;
}

/** Manual Pustaka folders, kept on the device and shared by all screens. */
export function useFolders(): [FolderState, (next: (s: FolderState) => FolderState) => void] {
  const [state, setState] = useState<FolderState>(current);

  useEffect(() => {
    listeners.add(setState);
    setState(current);
    void load();
    return () => {
      listeners.delete(setState);
    };
  }, []);

  const change = useCallback((next: (s: FolderState) => FolderState) => {
    touched = true;
    publish(next(current));
    void saveJson(STORE, current);
  }, []);

  return [state, change];
}
