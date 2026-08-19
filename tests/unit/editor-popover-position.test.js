import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { placeToolPopover } from '../../src/preview/editor-popover-position.js';

const viewportSize = { width: 700, height: 520 };
const popoverSize = { width: 304, height: 250 };

test('tool popover prefers below its trigger with a viewport margin', () => {
  assert.deepEqual(placeToolPopover({ triggerRect: { left: 160, top: 30, bottom: 62 }, popoverSize, viewportSize }), { left: 160, top: 68, placement: 'below' });
});

test('tool popover shifts left for a right-edge trigger without overflowing', () => {
  const placement = placeToolPopover({ triggerRect: { left: 650, top: 30, bottom: 62 }, popoverSize, viewportSize });
  assert.deepEqual(placement, { left: 388, top: 68, placement: 'below' });
  assert.ok(placement.left + popoverSize.width <= viewportSize.width - 8);
});

test('tool popover flips above at the bottom and stays contained in a narrow viewport', () => {
  assert.deepEqual(placeToolPopover({ triggerRect: { left: 12, top: 470, bottom: 502 }, popoverSize, viewportSize }), { left: 12, top: 214, placement: 'above' });
  const narrow = placeToolPopover({ triggerRect: { left: 150, top: 20, bottom: 52 }, popoverSize, viewportSize: { width: 260, height: 400 } });
  assert.deepEqual(narrow, { left: 8, top: 58, placement: 'below' });
});

test('tool-owned popover contract has no generic Options trigger and uses a four-column palette', async () => {
  const [html, css, preview] = await Promise.all([
    readFile(new URL('../../src/preview/preview.html', import.meta.url), 'utf8'),
    readFile(new URL('../../src/preview/preview.css', import.meta.url), 'utf8'),
    readFile(new URL('../../src/preview/preview.js', import.meta.url), 'utf8'),
  ]);
  assert.doesNotMatch(html, /id="btn-options"/);
  for (const id of ['btn-shapes', 'btn-highlight', 'btn-marker', 'btn-text']) assert.match(html, new RegExp(`id="${id}"`));
  assert.match(css, /grid-template-columns:\s*repeat\(4, 24px\)/);
  assert.match(preview, /function popoverTrigger/);
  assert.match(preview, /requestAnimationFrame\(positionOptionsPopover\)/);
});
