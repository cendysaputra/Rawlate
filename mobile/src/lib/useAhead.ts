import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { aheadStatus, findEntry, putEntry, type AheadEntry } from './ahead';
import { api } from './api';
import { sendAhead, type AheadRequest } from './prefetchChapter';
import type { Settings } from './settings';

// Chapters made ahead, shared by the browser and the reader

const POLL_MS = 10_000;
const MAX_POLLS = 90; // 15 minutes

let entries: AheadEntry[] = [];
/** The server said it takes no chapters made ahead: stop asking until the app restarts. */
let serverOff = false;
const listeners = new Set<(e: AheadEntry[]) => void>();
const polling = new Set<string>();

function publish(entry: AheadEntry): void {
  entries = putEntry(entries, entry);
  listeners.forEach((l) => l(entries));
}

async function poll(conn: Pick<Settings, 'serverUrl' | 'apiKey'>, url: string, jobId: string): Promise<void> {
  if (polling.has(jobId)) return;
  polling.add(jobId);
  try {
    for (let n = 0; n < MAX_POLLS; n++) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      // In the background: no requests, and the round does not count
      if (AppState.currentState !== 'active') {
        n -= 1;
        continue;
      }
      const current = findEntry(entries, url);
      if (!current || current.jobId !== jobId || current.status !== 'waiting') return;
      try {
        const job = await api.job(conn, jobId);
        const status = aheadStatus(job);
        if (status !== 'waiting') {
          publish({ ...current, status, at: Date.now() });
          return;
        }
      } catch {
        // try again on the next round
      }
    }
    // Waited long enough (e.g. held by the daily quota): let it be asked again later
    const last = findEntry(entries, url);
    if (last && last.jobId === jobId && last.status === 'waiting') {
      publish({ ...last, status: 'failed', at: Date.now(), reason: 'Terlalu lama menunggu server' });
    }
  } finally {
    polling.delete(jobId);
  }
}

/** Server the entries belong to: another server knows none of these jobs. */
let server = '';

function switchServer(serverUrl: string): void {
  if (serverUrl === server) return;
  server = serverUrl;
  serverOff = false;
  entries = [];
  listeners.forEach((l) => l(entries));
}

/** Send a next chapter and follow it until its text is ready. */
export async function startAhead(settings: Settings, req: AheadRequest): Promise<void> {
  switchServer(settings.serverUrl);
  const before = findEntry(entries, req.url);
  if (before && (before.status === 'sending' || before.status === 'waiting' || before.status === 'ready')) return;
  const attempts = (before?.attempts ?? 0) + 1;
  publish({ url: req.url, status: 'sending', at: Date.now(), attempts });
  const res = await sendAhead(settings, settings, req);
  if (res.kind === 'off') {
    serverOff = true;
    publish({ url: req.url, status: 'skipped', at: Date.now(), attempts, reason: res.reason });
    return;
  }
  if (res.kind === 'failed') {
    publish({ url: req.url, status: 'failed', at: Date.now(), attempts, reason: res.reason });
    return;
  }
  const status = aheadStatus(res.job);
  publish({ url: req.url, status, jobId: res.job.id, at: Date.now(), attempts });
  if (status === 'waiting') void poll(settings, req.url, res.job.id);
}

export function aheadServerOff(serverUrl?: string): boolean {
  return serverOff && (serverUrl === undefined || serverUrl === server);
}

/** Entries as React state. */
export function useAhead(): { entries: AheadEntry[]; entry: (url: string | null) => AheadEntry | null } {
  const [state, setState] = useState(entries);
  useEffect(() => {
    listeners.add(setState);
    setState(entries);
    return () => {
      listeners.delete(setState);
    };
  }, []);
  const entry = useCallback((url: string | null) => findEntry(state, url), [state]);
  return { entries: state, entry };
}
