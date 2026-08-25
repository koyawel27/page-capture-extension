import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  normalizeAreaSelection,
  moveAreaSelection,
  resizeAreaSelection,
  selectionGeometryMatches,
  AREA_MIN_SIZE_CSS,
} from '../../src/shared/area-capture.js';

// The classic content script (D003: no ES modules) duplicates the area
// selection geometry helpers that src/shared/area-capture.js owns for the
// worker. This parity test executes BOTH implementations against identical
// fixtures so the two cannot silently drift apart.
//
// The bridge is an IIFE with closure-private helpers, so the harness appends a
// one-line exposure shim before the final `})();` and evaluates the source
// with the few globals its top level touches. Test-only; the shipping file is
// untouched.

const here = dirname(fileURLToPath(import.meta.url));
const bridgePath = join(here, '../../src/content/capture-bridge.js');

async function loadBridgeHelpers() {
  const original = await readFile(bridgePath, 'utf8');
  const expose = 'window.__pcTestHelpers = { normalizeAreaSelection, moveAreaSelection, resizeAreaSelection, sameSelectionGeometry };\n})();';
  if (!/\}\)\(\);\s*$/.test(original)) throw new Error('capture-bridge.js no longer ends with the expected IIFE close');
  const shimmed = original.replace(/\}\)\(\);\s*$/, expose);
  const sandboxWindow = {};
  const sandboxChrome = { runtime: { onMessage: { addListener() {} } } };
  new Function('chrome', 'window', shimmed)(sandboxChrome, sandboxWindow); // eslint-disable-line no-new-func
  if (!sandboxWindow.__pcTestHelpers) throw new Error('bridge helper exposure failed');
  return sandboxWindow.__pcTestHelpers;
}

// Physically consistent viewport metrics only (a content rect wider than the
// viewport, or offset beyond it, cannot occur in a real browser).
const metricsCases = Object.freeze([
  { name: 'no gutter', metrics: { viewportWidth: 1000, viewportHeight: 600, contentViewportWidth: 1000, contentViewportLeft: 0 } },
  { name: 'right gutter', metrics: { viewportWidth: 1000, viewportHeight: 600, contentViewportWidth: 984, contentViewportLeft: 0 } },
  { name: 'left gutter', metrics: { viewportWidth: 1000, viewportHeight: 600, contentViewportWidth: 984, contentViewportLeft: 16 } },
]);

test('content bridge and shared module agree on normalize semantics', async () => {
  const bridge = await loadBridgeHelpers();
  for (const { metrics } of metricsCases) {
    for (const [start, end] of [
      [{ x: 100, y: 120 }, { x: 400, y: 320 }],
      [{ x: 400, y: 320 }, { x: 100, y: 120 }], // reverse
      [{ x: 12.5, y: 7.25 }, { x: 987.5, y: 592.75 }], // fractional
      [{ x: -50, y: -20 }, { x: 1200, y: 900 }], // clamped to bounds
      [{ x: 1, y: 1 }, { x: 1 + AREA_MIN_SIZE_CSS - 0.1, y: 40 }], // tiny -> null
      [{ x: NaN, y: 1 }, { x: 20, y: 20 }], // invalid -> null
    ]) {
      assert.deepEqual(bridge.normalizeAreaSelection(start, end, metrics), normalizeAreaSelection(start, end, metrics));
    }
  }
});

test('content bridge and shared module agree on move clamping', async () => {
  const bridge = await loadBridgeHelpers();
  for (const { metrics } of metricsCases) {
    const rect = normalizeAreaSelection({ x: 100, y: 120 }, { x: 400, y: 320 }, metrics);
    for (const delta of [
      { x: 0, y: 0 },
      { x: 18.5, y: -11.25 },
      { x: 5000, y: 0 }, // clamps at right/bottom
      { x: -5000, y: -5000 }, // clamps at left/top
    ]) {
      assert.deepEqual(bridge.moveAreaSelection(rect, delta, metrics), moveAreaSelection(rect, delta, metrics));
    }
  }
});

test('content bridge and shared module agree on eight-handle resize semantics', async () => {
  const bridge = await loadBridgeHelpers();
  for (const { metrics } of metricsCases) {
    const rect = normalizeAreaSelection({ x: 300, y: 200 }, { x: 700, y: 420 }, metrics);
    for (const handle of ['top-left', 'top', 'top-right', 'right', 'bottom-right', 'bottom', 'bottom-left', 'left']) {
      for (const point of [
        { x: 0, y: 0 }, // pulls to bounds, respects minimum size
        { x: 1000, y: 600 },
        { x: 500.5, y: 300.25 }, // fractional interior
        { x: 690, y: 410 }, // small same-corner adjustment
      ]) {
        assert.deepEqual(
          bridge.resizeAreaSelection(rect, handle, point, metrics),
          resizeAreaSelection(rect, handle, point, metrics),
          `${handle} @ ${JSON.stringify(point)}`,
        );
      }
    }
  }
});

test('content bridge and shared module agree on selection-geometry equality tolerance', async () => {
  const bridge = await loadBridgeHelpers();
  const base = { viewportWidth: 1000, viewportHeight: 600, contentViewportWidth: 984, contentViewportLeft: 16, scrollX: 0, scrollY: 0 };
  for (const [a, b] of [
    [base, base],
    [base, { ...base, scrollX: 0.4, viewportHeight: 600.4 }], // subpixel noise tolerated
    [base, { ...base, scrollY: 2 }],
    [base, { ...base, contentViewportWidth: 980 }],
    [base, { ...base, contentViewportLeft: 20 }],
    [base, null],
  ]) {
    assert.equal(bridge.sameSelectionGeometry(a, b), selectionGeometryMatches(a, b));
  }
});
