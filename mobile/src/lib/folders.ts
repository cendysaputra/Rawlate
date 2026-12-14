import { useCallback, useEffect, useRef, useState } from 'react';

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

/** Manual Pustaka folders, kept on the device. */
export function useFolders(): [FolderState, (next: (s: FolderState) => FolderState) => void] {
  const [state, setState] = useState<FolderState>(EMPTY_FOLDERS);
  const current = useRef<FolderState>(EMPTY_FOLDERS);
  const touched = useRef(false);

  useEffect(() => {
    let alive = true;
    loadJson<unknown>(STORE, EMPTY_FOLDERS).then((raw) => {
      if (!alive || touched.current) return; // keep newer changes
      current.current = clean(raw);
      setState(current.current);
    });
    return () => {
      alive = false;
    };
  }, []);

  const change = useCallback((next: (s: FolderState) => FolderState) => {
    touched.current = true;
    current.current = next(current.current);
    setState(current.current);
    void saveJson(STORE, current.current);
  }, []);

  return [state, change];
}
