import { test } from 'node:test';
import assert from 'node:assert/strict';

import { AREA_MIN_SIZE_CSS, AREA_SELECTION_STATE, contentViewportRect, normalizeAreaSelection, nextAreaSelectionState, moveAreaSelection, resizeAreaSelection, planAreaBitmapRect, selectionGeometryMatches } from '../../src/shared/area-capture.js';

const normal = Object.freeze({ viewportWidth: 1000, viewportHeight: 600, contentViewportWidth: 1000, contentViewportLeft: 0, scrollX: 0, scrollY: 0 });

test('Capture Area normalizes every drag direction and clamps to content viewport bounds', () => {
  const expected = { x: 100, y: 120, width: 300, height: 200 };
  for (const [start, end] of [
    [{ x: 100, y: 120 }, { x: 400, y: 320 }],
    [{ x: 400, y: 320 }, { x: 100, y: 120 }],
    [{ x: 400, y: 120 }, { x: 100, y: 320 }],
    [{ x: 100, y: 320 }, { x: 400, y: 120 }],
  ]) assert.deepEqual(normalizeAreaSelection(start, end, normal), expected);
  assert.deepEqual(normalizeAreaSelection({ x: -50, y: -20 }, { x: 1200, y: 900 }, normal), { x: 0, y: 0, width: 1000, height: 600 });
});

test('Capture Area rejects tiny, invalid, and outside-only gestures', () => {
  assert.equal(normalizeAreaSelection({ x: 1, y: 1 }, { x: 1 + AREA_MIN_SIZE_CSS - 0.1, y: 40 }, normal), null);
  assert.equal(normalizeAreaSelection({ x: NaN, y: 1 }, { x: 20, y: 20 }, normal), null);
  assert.equal(normalizeAreaSelection({ x: -30, y: 20 }, { x: -2, y: 80 }, normal), null);
});

test('CSS selections map using actual bitmap scales and include fractional boundary pixels', () => {
  const rect = planAreaBitmapRect({
    selection: { x: 10.25, y: 20.2, width: 100.1, height: 50.05 }, metrics: normal, bitmapWidth: 1250, bitmapHeight: 750,
  });
  assert.deepEqual(rect, { sourceX: 12, sourceY: 25, width: 126, height: 63, contentCropped: false });
  // 125% browser-like bitmap scale and 2x physical scale both map from actual pixels.
  assert.deepEqual(planAreaBitmapRect({ selection: { x: 100, y: 100, width: 200, height: 100 }, metrics: normal, bitmapWidth: 1250, bitmapHeight: 750 }), { sourceX: 125, sourceY: 125, width: 250, height: 125, contentCropped: false });
  assert.deepEqual(planAreaBitmapRect({ selection: { x: 100, y: 100, width: 200, height: 100 }, metrics: normal, bitmapWidth: 2000, bitmapHeight: 1200 }), { sourceX: 200, sourceY: 200, width: 400, height: 200, contentCropped: false });
});

test('native root scrollbars are excluded for right, left, overlay, and already-clean bitmap cases', () => {
  const right = { ...normal, contentViewportWidth: 984 };
  const left = { ...right, contentViewportLeft: 16 };
  const selection = { x: 900, y: 20, width: 84, height: 100 };
  assert.deepEqual(planAreaBitmapRect({ selection, metrics: right, bitmapWidth: 1250, bitmapHeight: 750 }), { sourceX: 1125, sourceY: 25, width: 105, height: 125, contentCropped: true });
  assert.deepEqual(planAreaBitmapRect({ selection: { x: 16, y: 20, width: 84, height: 100 }, metrics: left, bitmapWidth: 1250, bitmapHeight: 750 }), { sourceX: 20, sourceY: 25, width: 105, height: 125, contentCropped: true });
  assert.deepEqual(planAreaBitmapRect({ selection, metrics: right, bitmapWidth: 1230, bitmapHeight: 750 }), { sourceX: 1125, sourceY: 25, width: 105, height: 125, contentCropped: false });
  assert.deepEqual(contentViewportRect({ ...normal, contentViewportWidth: 1000 }), { x: 0, y: 0, width: 1000, height: 600 });
});

test('geometry equality catches scroll and resize but tolerates subpixel noise', () => {
  assert.equal(selectionGeometryMatches(normal, { ...normal, viewportWidth: 1000.4 }), true);
  assert.equal(selectionGeometryMatches(normal, { ...normal, scrollY: 2 }), false);
  assert.equal(selectionGeometryMatches(normal, { ...normal, viewportHeight: 599 }), false);
});

test('Capture Area uses an explicit draw, adjust, confirm state model', () => {
  let state = AREA_SELECTION_STATE.IDLE;
  state = nextAreaSelectionState(state, 'start');
  assert.equal(state, AREA_SELECTION_STATE.DRAWING);
  state = nextAreaSelectionState(state, 'valid-draw');
  assert.equal(state, AREA_SELECTION_STATE.ADJUSTING);
  assert.equal(nextAreaSelectionState(state, 'cancel'), AREA_SELECTION_STATE.CANCELLED);
  assert.equal(nextAreaSelectionState(state, 'confirm'), AREA_SELECTION_STATE.CONFIRMING);
  assert.equal(nextAreaSelectionState(AREA_SELECTION_STATE.CONFIRMING, 'cancel'), AREA_SELECTION_STATE.CONFIRMING);
});

test('Capture Area adjustment move and eight-handle resize stay contained and preserve a minimum size', () => {
  const rect = { x: 100, y: 120, width: 300, height: 200 };
  assert.deepEqual(moveAreaSelection(rect, { x: -999, y: 999 }, normal), { x: 0, y: 400, width: 300, height: 200 });
  const cases = {
    'top-left': { x: 10, y: 20 }, top: { x: 0, y: 20 }, 'top-right': { x: 900, y: 20 },
    right: { x: 900, y: 0 }, 'bottom-right': { x: 900, y: 590 }, bottom: { x: 0, y: 590 },
    'bottom-left': { x: 10, y: 590 }, left: { x: 10, y: 0 },
  };
  for (const [handle, point] of Object.entries(cases)) {
    const adjusted = resizeAreaSelection(rect, handle, point, normal);
    assert.ok(adjusted.x >= 0 && adjusted.y >= 0, handle);
    assert.ok(adjusted.x + adjusted.width <= normal.viewportWidth && adjusted.y + adjusted.height <= normal.viewportHeight, handle);
    assert.ok(adjusted.width >= AREA_MIN_SIZE_CSS && adjusted.height >= AREA_MIN_SIZE_CSS, handle);
  }
  const crossed = resizeAreaSelection(rect, 'left', { x: 3999, y: 0 }, normal);
  assert.equal(crossed.width, AREA_MIN_SIZE_CSS);
});

test('final Capture Area bitmap mapping is based on the adjusted rectangle, not the initial drag', () => {
  const initial = { x: 100, y: 100, width: 400, height: 300 };
  const adjusted = resizeAreaSelection(moveAreaSelection(initial, { x: 50, y: 25 }, normal), 'right', { x: 650, y: 0 }, normal);
  assert.deepEqual(adjusted, { x: 150, y: 125, width: 500, height: 300 });
  const mapped = planAreaBitmapRect({ selection: adjusted, metrics: normal, bitmapWidth: 1250, bitmapHeight: 750 });
  assert.deepEqual(mapped, { sourceX: 187, sourceY: 156, width: 626, height: 376, contentCropped: false });
});
