// "Terjemahkan halaman": page text to Indonesian through Google Translate.

import { useEffect, useRef, useState } from 'react';

import type { PageMessage } from './browserScript';
import {
  createTranslatorState,
  failureMessage,
  runTextApply,
  runTextFinish,
  runTextRestore,
  runTextStart,
  textHost,
  translateTexts,
} from './pageTranslate';

/** Cache and Google cooldown, shared by every page in this app run. */
const STATE = createTranslatorState();

export type PageTextStatus = 'off' | 'working' | 'on';
export type PageTextNote = { text: string; error: boolean };

type TextsMessage = Extract<PageMessage, { type: 'texts' }>;

/** A first answer that never comes does not keep the spinner forever. */
const START_TIMEOUT_MS = 30000;
const INFO_MS = 4000;
const ERROR_MS = 8000;

export function usePageTranslate(inject: (js: string) => void) {
  const [status, setStatus] = useState<PageTextStatus>('off');
  const [note, setNote] = useState<PageTextNote | null>(null);
  /** Site being translated; pages of the same site follow */
  const mode = useRef<string | null>(null);
  /** Changes whenever translation is turned on or off */
  const token = useRef(0);
  /** The reader tapped the button and waits for the first answer */
  const asked = useRef(false);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Last time a failure was shown for text the page added by itself */
  const lastQuietError = useRef(0);

  const showNote = (text: string, error: boolean) => {
    if (noteTimer.current) clearTimeout(noteTimer.current);
    setNote({ text, error });
    noteTimer.current = setTimeout(() => setNote(null), error ? ERROR_MS : INFO_MS);
  };

  const dismissNote = () => {
    if (noteTimer.current) clearTimeout(noteTimer.current);
    setNote(null);
  };

  const begin = () => {
    const t = token.current;
    setStatus('working');
    if (startTimer.current) clearTimeout(startTimer.current);
    startTimer.current = setTimeout(() => {
      if (t === token.current && mode.current) setStatus('on');
      asked.current = false;
    }, START_TIMEOUT_MS);
    inject(runTextStart());
  };

  /** Turn translation on for this page and its site. */
  const turnOn = (url: string | null | undefined) => {
    const host = textHost(url);
    if (!host) return;
    token.current += 1;
    mode.current = host;
    asked.current = true;
    dismissNote();
    begin();
  };

  /** Back to the site's own text. */
  const turnOff = () => {
    token.current += 1;
    mode.current = null;
    asked.current = false;
    if (startTimer.current) clearTimeout(startTimer.current);
    inject(runTextRestore());
    setStatus('off');
    dismissNote();
  };

  const toggle = (url: string | null | undefined) => {
    if (mode.current) turnOff();
    else turnOn(url);
  };

  /** The browser closed: nothing to restore. */
  const reset = () => {
    token.current += 1;
    mode.current = null;
    asked.current = false;
    if (startTimer.current) clearTimeout(startTimer.current);
    setStatus('off');
    dismissNote();
  };

  /** A page finished loading: keep translating on the same site, stop elsewhere. */
  const onPageLoaded = (url: string) => {
    if (!mode.current) return;
    if (textHost(url) !== mode.current) {
      reset();
      return;
    }
    begin();
  };

  const onTexts = async (msg: TextsMessage) => {
    if (!mode.current) return;
    const t = token.current;
    const current = () => t === token.current;
    const done = () => {
      if (!msg.initial || !current()) return;
      if (startTimer.current) clearTimeout(startTimer.current);
      setStatus('on');
    };
    if (!msg.texts.length) {
      done();
      if (msg.initial && asked.current) showNote('Tidak ada teks yang perlu diterjemahkan di halaman ini.', false);
      if (msg.initial) asked.current = false;
      return;
    }
    const res = await translateTexts(msg.texts, {
      fetch: (url, init) => fetch(url, init),
      state: STATE,
      isCurrent: current,
      onPairs: (pairs) => {
        if (current()) inject(runTextApply(msg.sid, msg.id, pairs));
      },
    }).catch(() => ({ translated: 0, failure: 'network' as const }));
    if (!current()) return;
    inject(runTextFinish(msg.sid, msg.id));
    done();
    const tapped = msg.initial && asked.current;
    if (msg.initial) asked.current = false;
    if (res.failure) {
      // Text the page keeps adding: say it once a minute, not on every change
      const now = Date.now();
      if (msg.initial || now - lastQuietError.current > 60000) showNote(failureMessage(res.failure), true);
      if (!msg.initial) lastQuietError.current = now;
    }
    else if (tapped) showNote('Teks halaman diterjemahkan Google Translate. Ketuk 文A lagi untuk teks asli.', false);
  };

  useEffect(
    () => () => {
      if (noteTimer.current) clearTimeout(noteTimer.current);
      if (startTimer.current) clearTimeout(startTimer.current);
    },
    [],
  );

  return { status, note, toggle, reset, onPageLoaded, onTexts, dismissNote };
}
