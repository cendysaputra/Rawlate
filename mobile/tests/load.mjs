// Load TS module for tests
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

export async function loadTs(relPath) {
  const entry = fileURLToPath(new URL(relPath, import.meta.url));
  const out = await build({ entryPoints: [entry], bundle: true, write: false, format: 'esm', platform: 'neutral' });
  return import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`);
}
