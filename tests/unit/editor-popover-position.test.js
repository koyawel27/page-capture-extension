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

test('Phase B closure: toolbar controls expose keyboard focus rings and menu semantics', async () => {
  const css = await readFile(new URL('../../src/preview/preview.css', import.meta.url), 'utf8');
  const html = await readFile(new URL('../../src/preview/preview.html', import.meta.url), 'utf8');
  // Every interactive control gets a visible keyboard focus ring (pointer
  // users never see it; :focus-visible only matches keyboard activation).
  assert.match(css, /\.btn:focus-visible\s*,\s*\n?\.color-swatch:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--accent\)/);
  // The two dropdown triggers keep explicit menu semantics and accessible names.
  for (const id of ['btn-shapes', 'btn-privacy']) {
    const button = new RegExp(`<button id="${id}"[^>]*>`);
    assert.match(html, button);
    assert.match(html, new RegExp(`id="${id}"[^>]*aria-haspopup="menu"`));
    assert.match(html, new RegExp(`id="${id}"[^>]*aria-expanded="false"`));
    assert.match(html, new RegExp(`id="${id}"[^>]*aria-controls="`));
    assert.match(html, new RegExp(`id="${id}"[^>]*aria-label="`));
  }
});

test('Phase B closure M-38 fix: dropdown menus anchor to their own trigger and support arrow-key navigation', async () => {
  const [html, css, preview] = await Promise.all([
    readFile(new URL('../../src/preview/preview.html', import.meta.url), 'utf8'),
    readFile(new URL('../../src/preview/preview.css', import.meta.url), 'utf8'),
    readFile(new URL('../../src/preview/preview.js', import.meta.url), 'utf8'),
  ]);
  // Anchoring contract (regression for the M-38 owner finding): each absolute
  // menu's containing block must be the anchor wrapper that CONTAINS its own
  // trigger — trigger and menu share one position:relative boundary, so the
  // menu opens beneath ITS button rather than the next toolbar control.
  const shapesAnchor = html.indexOf('class="shapes-anchor-wrap"');
  const shapesButton = html.indexOf('id="btn-shapes"');
  const shapesMenuId = html.indexOf('id="shapes-menu"');
  const privacyAnchor = html.indexOf('class="privacy-anchor-wrap"');
  const privacyButton = html.indexOf('id="btn-privacy"');
  assert.ok(shapesAnchor > -1 && shapesAnchor < shapesButton && shapesButton < shapesMenuId && shapesMenuId < html.indexOf('</div>', shapesAnchor), 'Shapes trigger and menu must live inside one shared anchor wrapper');
  assert.ok(privacyAnchor > -1 && privacyAnchor < privacyButton && html.indexOf('id="privacy-menu"', privacyAnchor) > privacyAnchor, 'Privacy trigger and menu must share one anchor wrapper');
  assert.match(css, /\.shapes-anchor-wrap,\s*\n\.privacy-anchor-wrap\s*\{\s*position:\s*relative;/);
  assert.match(css, /\.shapes-anchor-wrap \.shapes-menu-wrap,\s*\n\.privacy-anchor-wrap \.privacy-menu-wrap\s*\{\s*position:\s*static;/);
  // Keyboard menu contract: ArrowDown/ArrowUp open + focus first/last item,
  // open menus rove with wrap-around plus Home/End, Escape restores focus.
  assert.match(preview, /function openMenuAndFocus/);
  assert.match(preview, /function handleMenuArrowKeys/);
  assert.match(preview, /ArrowDown'\)\s*\{\s*event\.preventDefault\(\);\s*openMenuAndFocus\(els\.shapesMenu,\s*shapesMenuItems\(\),\s*'first'\)/);
  assert.match(preview, /ArrowUp'\)\s*\{\s*event\.preventDefault\(\);\s*openMenuAndFocus\(els\.shapesMenu,\s*shapesMenuItems\(\),\s*'last'\)/);
  assert.match(preview, /openMenuAndFocus\(els\.privacyMenu,\s*privacyMenuItems\(\),\s*'first'\)/);
  assert.match(preview, /handleMenuArrowKeys\(event,\s*shapesMenuItems\(\)\)/);
  assert.match(preview, /handleMenuArrowKeys\(event,\s*privacyMenuItems\(\)\)/);
  // No focus trap: the menu handler must not preventDefault on Tab.
  assert.doesNotMatch(preview, /event\.key === 'Tab'/);
  // Transient-UI mutual exclusion: one opener closes every other panel.
  assert.match(preview, /function closeToolbarTransientUI/);
});
