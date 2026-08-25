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

// Stage 10 fractional-scale regression: systematic scale × gutter fixtures.
// These are pure geometry checks; they do NOT validate physical HiDPI.

test('fractional CSS selections map deterministically at scales 1, 1.25, 1.5, and 2', () => {
  const selection = { x: 100.3, y: 50.2, width: 200.4, height: 100.5 };
  const expected = {
    1: { sourceX: 100, sourceY: 50, width: 201, height: 101, contentCropped: false },
    1.25: { sourceX: 125, sourceY: 62, width: 251, height: 127, contentCropped: false },
    1.5: { sourceX: 150, sourceY: 75, width: 302, height: 152, contentCropped: false },
    2: { sourceX: 200, sourceY: 100, width: 402, height: 202, contentCropped: false },
  };
  for (const scale of [1, 1.25, 1.5, 2]) {
    assert.deepEqual(
      planAreaBitmapRect({ selection, metrics: normal, bitmapWidth: Math.round(1000 * scale), bitmapHeight: Math.round(600 * scale) }),
      expected[scale],
      `scale ${scale}`,
    );
  }
});

test('full-content selections exclude left and right gutters identically at every scale', () => {
  const gutterCases = [
    { name: 'right gutter', metrics: { ...normal, contentViewportWidth: 984, contentViewportLeft: 0 } },
    { name: 'left gutter', metrics: { ...normal, contentViewportWidth: 984, contentViewportLeft: 16 } },
  ];
  for (const { name, metrics } of gutterCases) {
    for (const scale of [1, 1.25, 1.5, 2]) {
      const bitmapWidth = Math.round(1000 * scale);
      const bitmapHeight = Math.round(600 * scale);
      const rect = planAreaBitmapRect({
        selection: { x: metrics.contentViewportLeft, y: 0, width: 984, height: 600 },
        metrics,
        bitmapWidth,
        bitmapHeight,
      });
      const expectedSourceX = Math.round((metrics.contentViewportLeft / 1000) * bitmapWidth);
      const expectedWidth = Math.round((984 / 1000) * bitmapWidth);
      assert.deepEqual(
        { sourceX: rect.sourceX, sourceY: rect.sourceY, width: rect.width, height: rect.height },
        { sourceX: expectedSourceX, sourceY: 0, width: expectedWidth, height: bitmapHeight },
        `${name} at scale ${scale}`,
      );
      assert.equal(rect.contentCropped, true, `${name} at scale ${scale} should mark the gutter crop`);
    }
  }
});

test('exact proportional far edges do not expand by floating-point noise at fractional scales', () => {
  const metrics = { ...normal, contentViewportWidth: 984 };
  // 656/984 * 1476 = 984 exactly in decimal, but 656/984 evaluates to
  // 0.6666666666666666, so the naive product is 983.9999999999999: the 1e-9
  // pre-ceil tolerance must keep the far edge at 984, not 985.
  const rect = planAreaBitmapRect({ selection: { x: 0, y: 0, width: 656, height: 300 }, metrics, bitmapWidth: 1500, bitmapHeight: 900 });
  assert.deepEqual({ sourceX: rect.sourceX, width: rect.width }, { sourceX: 0, width: 984 });
});

test('mapped selections always stay inside the content bitmap rect at fractional scales', () => {
  for (const scale of [1, 1.25, 1.5, 2]) {
    for (const metrics of [normal, { ...normal, contentViewportWidth: 984 }, { ...normal, contentViewportWidth: 984, contentViewportLeft: 16 }]) {
      const bitmapWidth = Math.round(1000 * scale);
      const bitmapHeight = Math.round(600 * scale);
      for (const selection of [
        { x: 10.25, y: 20.2, width: 100.1, height: 50.05 },
        { x: 900.75, y: 500.5, width: 83.25, height: 99.5 },
        { x: 16.5, y: 0.25, width: 967.25, height: 599.75 },
      ]) {
        const rect = planAreaBitmapRect({ selection: normalizeAreaSelection({ x: selection.x, y: selection.y }, { x: selection.x + selection.width, y: selection.y + selection.height }, metrics), metrics, bitmapWidth, bitmapHeight });
        assert.ok(rect.width >= 1 && rect.height >= 1, `degenerate rect at scale ${scale}`);
        assert.ok(rect.sourceX >= 0 && rect.sourceY >= 0, `negative origin at scale ${scale}`);
        assert.ok(rect.sourceX + rect.width <= bitmapWidth, `horizontal overflow at scale ${scale}: ${JSON.stringify(rect)}`);
        assert.ok(rect.sourceY + rect.height <= bitmapHeight, `vertical overflow at scale ${scale}: ${JSON.stringify(rect)}`);
      }
    }
  }
});
