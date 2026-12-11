// Options page

import { cleanServerUrl, DEFAULTS, loadSettings, saveSettings, type ExtSettings } from './settings';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;
const form = $<HTMLFormElement>('#form');
const msg = $<HTMLParagraphElement>('#msg');
const sitesEl = $<HTMLUListElement>('#sites');

function field<T extends HTMLInputElement | HTMLSelectElement>(name: string): T {
  return form.elements.namedItem(name) as T;
}

function say(text: string, error = false): void {
  msg.textContent = text;
  msg.className = error ? 'error' : 'ok';
}

function fill(s: ExtSettings): void {
  field<HTMLInputElement>('serverUrl').value = s.serverUrl;
  field<HTMLInputElement>('apiKey').value = s.apiKey;
  field<HTMLSelectElement>('sourceLang').value = s.sourceLang;
  field<HTMLSelectElement>('honorifics').value = s.honorifics;
  field<HTMLInputElement>('translateSfx').checked = s.translateSfx;
  field<HTMLInputElement>('font').value = s.font;
  field<HTMLInputElement>('model').value = s.model;
  field<HTMLInputElement>('autoStitch').checked = s.autoStitch;
  field<HTMLInputElement>('prefetchNext').checked = s.prefetchNext;
  renderSites(s.autoOrigins);
}

function renderSites(origins: string[]): void {
  sitesEl.replaceChildren();
  if (!origins.length) {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = 'Belum ada. Aktifkan dari popup di situs yang dibaca.';
    sitesEl.append(li);
    return;
  }
  for (const o of origins) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = o.replace(/\/\*$/, '');
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'ghost';
    del.textContent = 'Hapus';
    del.onclick = async () => {
      await chrome.runtime.sendMessage({ type: 'set-auto', origin: o, on: false });
      await chrome.permissions.remove({ origins: [o] }).catch(() => false);
      renderSites((await loadSettings()).autoOrigins);
    };
    li.append(name, del);
    sitesEl.append(li);
  }
}

form.onsubmit = async (e) => {
  e.preventDefault();
  let serverUrl: string;
  try {
    serverUrl = cleanServerUrl(field<HTMLInputElement>('serverUrl').value);
  } catch (err) {
    say((err as Error).message, true);
    return;
  }
  // Server host permission, inside the click
  if (serverUrl && !(await chrome.permissions.request({ origins: [`${new URL(serverUrl).origin}/*`] }))) {
    say('Izin ke alamat server ditolak; ekstensi tidak bisa menghubungi server.', true);
    return;
  }
  await saveSettings({
    serverUrl,
    apiKey: field<HTMLInputElement>('apiKey').value.trim(),
    sourceLang: field<HTMLSelectElement>('sourceLang').value as ExtSettings['sourceLang'],
    honorifics: field<HTMLSelectElement>('honorifics').value as ExtSettings['honorifics'],
    translateSfx: field<HTMLInputElement>('translateSfx').checked,
    font: field<HTMLInputElement>('font').value.trim(),
    model: field<HTMLInputElement>('model').value.trim(),
    autoStitch: field<HTMLInputElement>('autoStitch').checked,
    prefetchNext: field<HTMLInputElement>('prefetchNext').checked,
  });
  say('Tersimpan. Menguji koneksi…');
  let r: { ok: boolean; message?: string } | null;
  try {
    r = (await chrome.runtime.sendMessage({ type: 'test-server' })) as { ok: boolean; message?: string } | null;
  } catch (err) {
    say(`Gagal menguji server: ${(err as Error).message}`, true);
    return;
  }
  say(r?.message ?? (r?.ok ? 'Terhubung.' : 'Gagal menguji server (tidak ada jawaban dari background).'), !r?.ok);
};

$<HTMLButtonElement>('#all-sites').onclick = async () => {
  const ok = await chrome.permissions.request({ origins: ['http://*/*', 'https://*/*'] });
  say(ok ? 'Akses semua situs diizinkan.' : 'Izin tidak diberikan.', !ok);
};

$<HTMLButtonElement>('#reset').onclick = async () => {
  const s = await loadSettings();
  fill({ ...DEFAULTS, serverUrl: s.serverUrl, apiKey: s.apiKey, autoOrigins: s.autoOrigins, titles: s.titles });
  say('Nilai bawaan dimuat; tekan Simpan.');
};

void loadSettings().then(fill);
