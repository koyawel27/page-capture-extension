// Source-contract test for Correction 1 (M-G2 popup entry): the popup gains
// one restrained "My Guides" navigation control that only opens the Guide
// Creator page, while the three capture controls remain untouched. Follows
// the established repo precedent of asserting against the real shipped files.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const popupHtml = readFileSync(fileURLToPath(new URL('../../src/popup/popup.html', import.meta.url)), 'utf8');
const popupJs = readFileSync(fileURLToPath(new URL('../../src/popup/popup.js', import.meta.url)), 'utf8');
const guideJs = readFileSync(fileURLToPath(new URL('../../src/guide/guide.js', import.meta.url)), 'utf8');

test('popup gains one My Guides navigation control that opens/focuses the Guide Creator page', () => {
  assert.match(popupHtml, /id="btn-guides"/);
  assert.match(popupHtml, /My Guides/);
  // Navigation only: focus the registered app tab, else create the page.
  assert.match(popupJs, /btn-guides/);
  assert.match(popupJs, /from '\.\.\/guide\/guide-tab-registry\.js'/);
  assert.match(popupJs, /getRegisteredAppTab\(\)/);
  assert.match(popupJs, /chrome\.tabs\.get\(record\.tabId\)/);
  assert.match(popupJs, /chrome\.tabs\.update\(record\.tabId, \{ active: true \}\)/);
  assert.match(popupJs, /chrome\.tabs\.create\(\{ url: chrome\.runtime\.getURL\('src\/guide\/guide\.html'\) \}\)/);
  // The guide page registers its own tab id via the narrow extension-page API.
  assert.match(guideJs, /chrome\.tabs\.getCurrent/);
  assert.match(guideJs, /registerAppTab/);
  // Slice B: the popup MAY show the active-guide context (fail-open block,
  // Exit) — but never guide-aware capture behavior.
  assert.match(popupJs, /activeGuideViewModel/);
  assert.match(popupJs, /btn-exit-guide/);
  assert.doesNotMatch(popupJs, /Save as Step|Add to Guide|CAPTURE_START.*guide|guideId:|activeGuideId = guideId/);
});

test('the existing popup capture controls remain present and wired', () => {
  for (const id of ['btn-fullpage', 'btn-visible', 'btn-area']) {
    assert.match(popupHtml, new RegExp(`id="${id}"`));
    assert.match(popupJs, new RegExp(id));
  }
  assert.match(popupJs, /startCapture\(MODE\.FULLPAGE, tab\)/);
  assert.match(popupJs, /startCapture\(MODE\.VISIBLE, tab\)/);
  assert.match(popupJs, /startCapture\(MODE\.AREA, tab\)/);
  // No manifest permission was added for the entry control.
  const manifest = readFileSync(fileURLToPath(new URL('../../manifest.json', import.meta.url)), 'utf8');
  assert.match(manifest, /"permissions": \["activeTab", "scripting", "clipboardWrite", "storage"\]/);
});
