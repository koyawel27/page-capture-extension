// Builds the TEST-ONLY extension variant for e2e runs (DECISIONS.md D013).
//
// activeTab cannot be granted without a real user gesture, so headless automation
// uses a copy of the shipping tree with one addition: a narrow host permission for
// the loopback fixture server. The shipping manifest.json is never modified.

import { cpSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(HERE, '..', '..');
export const OUT_DIR = join(ROOT, 'tests', 'e2e', '.artifacts', 'test-extension');

export function buildTestExtension() {
  rmSync(OUT_DIR, { recursive: true, force: true });
  mkdirSync(OUT_DIR, { recursive: true });

  cpSync(join(ROOT, 'src'), join(OUT_DIR, 'src'), { recursive: true });
  cpSync(join(ROOT, 'icons'), join(OUT_DIR, 'icons'), { recursive: true });
  cpSync(join(HERE, 'runner.html'), join(OUT_DIR, 'src', 'e2e', 'runner.html'));
  cpSync(join(HERE, 'runner.js'), join(OUT_DIR, 'src', 'e2e', 'runner.js'));

  // Extension resources can retain a compiled module for the same stable test
  // extension id across repeated local runs. The shipping HTML stays untouched;
  // only the copied test page gets a fresh preview module URL.
  const previewHtml = join(OUT_DIR, 'src', 'preview', 'preview.html');
  const previewVersion = Date.now();
  writeFileSync(previewHtml, readFileSync(previewHtml, 'utf8').replace('src="preview.js"', `src="preview.js?e2e=${previewVersion}"`));

  const manifest = JSON.parse(readFileSync(join(ROOT, 'manifest.json'), 'utf8'));
  manifest.name = 'PageCapture E2E (test build)';
  // captureVisibleTab accepts only activeTab (user gesture) or <all_urls> — narrow
  // host permissions do NOT qualify (verified empirically on Edge 151 headless).
  // activeTab cannot be granted headlessly, so the test build uses <all_urls>.
  // The shipping manifest.json is never modified (DECISIONS.md D013).
  manifest.host_permissions = ['<all_urls>'];
  writeFileSync(join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2));

  return OUT_DIR;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  console.log('test extension built at', buildTestExtension());
}
