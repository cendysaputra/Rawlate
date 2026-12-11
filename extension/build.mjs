// Build extension
// Usage: node build.mjs [chrome|firefox]   (default: both) -> dist/<target>/

import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('.', import.meta.url));
const pkg = JSON.parse(readFileSync(`${root}package.json`, 'utf8'));

export function manifest(target) {
  const icons = { 16: 'icons/16.png', 32: 'icons/32.png', 48: 'icons/48.png', 128: 'icons/128.png' };
  const m = {
    manifest_version: 3,
    name: 'Panelingo',
    version: pkg.version,
    description: 'Terjemahkan manga, manhwa, dan manhua langsung di halaman lewat server Panelingo sendiri.',
    icons,
    action: { default_title: 'Panelingo', default_popup: 'popup.html', default_icon: icons },
    options_ui: { page: 'options.html', open_in_tab: true },
    permissions: ['storage', 'activeTab', 'scripting', 'declarativeNetRequestWithHostAccess'],
    optional_host_permissions: ['http://*/*', 'https://*/*'],
  };
  if (target === 'firefox') {
    m.background = { scripts: ['background.js'] };
    m.browser_specific_settings = {
      gecko: {
        id: 'panelingo@cendys.com',
        strict_min_version: '128.0',
        data_collection_permissions: { required: ['none'] },
      },
      gecko_android: { strict_min_version: '128.0' },
    };
  } else {
    m.background = { service_worker: 'background.js' };
    m.minimum_chrome_version = '116';
  }
  return m;
}

async function buildTarget(target) {
  const out = `${root}dist/${target}/`;
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  await build({
    entryPoints: ['background', 'content', 'popup', 'options'].map((n) => `${root}src/${n}.ts`),
    outdir: out,
    bundle: true,
    format: 'iife',
    target: target === 'firefox' ? ['firefox128'] : ['chrome116'],
    minify: false,
    legalComments: 'none',
    logLevel: 'warning',
    define: { __FIREFOX__: String(target === 'firefox') },
  });
  cpSync(`${root}static/`, out, { recursive: true });
  writeFileSync(`${out}manifest.json`, `${JSON.stringify(manifest(target), null, 2)}\n`);
  console.log(`built ${out}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const targets = process.argv[2] ? [process.argv[2]] : ['chrome', 'firefox'];
  for (const t of targets) {
    if (t !== 'chrome' && t !== 'firefox') throw new Error(`unknown target ${t}`);
    await buildTarget(t);
  }
}
