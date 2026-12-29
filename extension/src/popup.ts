// Popup

import { hostPermissionOrigins, originPattern, type TabState } from './protocol';
import { isConfigured, loadSettings, saveSettings } from './settings';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;

const statusEl = $<HTMLParagraphElement>('#status');
const fill = $<HTMLElement>('#bar i');
const bar = $<HTMLElement>('#bar');
const startBtn = $<HTMLButtonElement>('#start');
const toggleBtn = $<HTMLButtonElement>('#toggle');
const cancelBtn = $<HTMLButtonElement>('#cancel');
const autoBox = $<HTMLInputElement>('#auto');
const titleInput = $<HTMLInputElement>('#title');
const grantBtn = $<HTMLButtonElement>('#grant');
const setupEl = $<HTMLElement>('#setup');
const mainEl = $<HTMLElement>('#main');
const hostEl = $<HTMLElement>('#host');

let tab: chrome.tabs.Tab | undefined;
let origin: string | null = null;
let blocked: string[] = [];
/** Error the popup hit itself (inject, permission); kept until the next action or run */
let note: string | null = null;
let last: { state: TabState; canToggle: boolean } | null = null;

const PHASE_TEXT: Record<TabState['phase'], string> = {
  idle: 'Siap.',
  waking: 'Server sedang bangun…',
  scanning: 'Mencari gambar chapter…',
  downloading: 'Mengambil gambar…',
  uploading: 'Mengirim ke server…',
  translating: 'Menerjemahkan…',
  done: 'Selesai.',
  error: 'Gagal.',
};

async function tabState(): Promise<{ state: TabState; canToggle: boolean } | null> {
  if (tab?.id === undefined) return null;
  try {
    return (await chrome.tabs.sendMessage(tab.id, { type: 'get-state' })) ?? null;
  } catch {
    return null; // not injected yet
  }
}

function showError(text: string): void {
  note = text;
  render(last);
}

function render(r: { state: TabState; canToggle: boolean } | null): void {
  last = r;
  const s = r?.state ?? { phase: 'idle' as const };
  const busy = ['waking', 'scanning', 'downloading', 'uploading', 'translating'].includes(s.phase);
  // A run started since: its own state wins
  if (busy) note = null;
  let text = PHASE_TEXT[s.phase];
  if (s.total && (s.phase === 'downloading' || s.phase === 'translating')) text = `${text} ${s.done ?? 0}/${s.total}`;
  if (s.message) text = s.phase === 'error' ? s.message : `${text} ${s.message}`;
  const failed = !!note || s.phase === 'error';
  statusEl.textContent = note ?? text;
  statusEl.className = failed ? 'error' : '';
  mainEl.dataset.phase = note ? 'error' : s.phase;
  bar.hidden = !(s.total && busy);
  fill.style.width = `${s.total ? Math.round(((s.done ?? 0) / s.total) * 100) : 0}%`;
  startBtn.hidden = busy;
  startBtn.textContent =
    s.phase === 'done'
      ? r?.canToggle
        ? 'Terjemahkan ulang'
        : 'Ambil hasil'
      : s.phase === 'error'
        ? 'Coba lagi'
        : 'Terjemahkan halaman ini';
  cancelBtn.hidden = !busy;
  toggleBtn.hidden = !r?.canToggle;
  toggleBtn.textContent = s.showing === false ? 'Tampilkan terjemahan' : 'Lihat asli';
  blocked = s.blockedHosts ?? [];
  grantBtn.hidden = blocked.length === 0;
  // Name how many hosts the prompt will cover, not only the first two
  grantBtn.textContent = `Izinkan gambar dari ${blocked.slice(0, 2).join(', ')}${blocked.length > 2 ? ` dan ${blocked.length - 2} host lain` : ''}`;
}

async function inject(): Promise<boolean> {
  if (tab?.id === undefined) return false;
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
    return true;
  } catch (e) {
    showError(`Halaman ini tidak bisa diterjemahkan (${(e as Error).message}).`);
    return false;
  }
}

async function start(force = false): Promise<void> {
  note = null;
  if (tab?.id === undefined || !(await inject())) return;
  await chrome.tabs.sendMessage(tab.id, { type: 'start', force });
  render(await tabState());
}

// "Terjemahkan ulang" on a finished chapter makes a new job; when no result reached the
// page, the finished job is fetched again rather than paid for twice
startBtn.onclick = () => void start(mainEl.dataset.phase === 'done' && !!last?.canToggle);
toggleBtn.onclick = async () => {
  note = null;
  if (tab?.id !== undefined) await chrome.tabs.sendMessage(tab.id, { type: 'toggle' });
  render(await tabState());
};
cancelBtn.onclick = async () => {
  note = null;
  if (tab?.id !== undefined) await chrome.tabs.sendMessage(tab.id, { type: 'cancel' });
  render(await tabState());
};
grantBtn.onclick = async () => {
  // Must run inside the click
  let ok: boolean;
  try {
    ok = await chrome.permissions.request({ origins: hostPermissionOrigins(blocked) });
  } catch (e) {
    showError(`Izin gagal diminta: ${(e as Error).message}`);
    return;
  }
  if (!ok) {
    showError('Izin tidak diberikan.');
    return;
  }
  // A chapter sent without some images gets a new job, or the old one would be reused
  await start(!!last?.state.jobId);
};
autoBox.onchange = async () => {
  if (!origin) return;
  const on = autoBox.checked;
  try {
    if (on && !(await chrome.permissions.request({ origins: [origin] }))) {
      autoBox.checked = false;
      return;
    }
    const r = (await chrome.runtime.sendMessage({ type: 'set-auto', origin, on })) as { ok?: boolean } | null;
    if (!r?.ok) throw new Error('pengaturan tidak tersimpan');
  } catch (e) {
    // Switch shows what is saved
    autoBox.checked = !on;
    showError(`Terjemah otomatis gagal diubah: ${(e as Error).message}`);
  }
};
titleInput.onchange = async () => {
  if (!tab?.url) return;
  const host = new URL(tab.url).hostname;
  const s = await loadSettings();
  const titles = { ...s.titles };
  if (titleInput.value.trim()) titles[host] = titleInput.value.trim().slice(0, 200);
  else delete titles[host];
  await saveSettings({ titles });
};
$<HTMLButtonElement>('#options').onclick = () => void chrome.runtime.openOptionsPage();
$<HTMLButtonElement>('#setup-btn').onclick = () => void chrome.runtime.openOptionsPage();

async function init(): Promise<void> {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const s = await loadSettings();
  const configured = isConfigured(s);
  setupEl.hidden = configured;
  mainEl.hidden = !configured;
  origin = tab?.url ? originPattern(tab.url) : null;
  if (!origin) {
    startBtn.disabled = true;
    autoBox.disabled = true;
    titleInput.disabled = true;
    statusEl.textContent = 'Buka halaman chapter (http/https) dulu.';
    return;
  }
  const host = new URL(tab!.url!).hostname;
  hostEl.textContent = host;
  autoBox.checked = s.autoOrigins.includes(origin) && (await chrome.permissions.contains({ origins: [origin] }));
  titleInput.value = s.titles[host] ?? '';
  render(await tabState());
  setInterval(async () => render(await tabState()), 800);
}

void init();
