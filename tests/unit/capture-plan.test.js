// Unit tests for the pure capture-planning math (node --test tests/unit/).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  clamp,
  scrollTargetsForPage,
  estimateSegmentCount,
  planCanvasSize,
  planContentBitmapRect,
  checkCanvasSize,
  MAX_SEGMENTS,
  MAX_CANVAS_SIDE,
  MAX_CANVAS_AREA,
} from '../../src/shared/capture-plan.js';

test('clamp', () => {
  assert.equal(clamp(5, 0, 10), 5);
  assert.equal(clamp(-1, 0, 10), 0);
  assert.equal(clamp(11, 0, 10), 10);
});

test('scrollTargetsForPage: page shorter than viewport -> single segment at 0', () => {
  assert.deepEqual(scrollTargetsForPage(400, 800), [0]);
});

test('scrollTargetsForPage: page exactly one viewport tall -> single segment', () => {
  assert.deepEqual(scrollTargetsForPage(800, 800), [0]);
});

test('scrollTargetsForPage: page slightly taller -> full step + final at maxScroll', () => {
  // viewport 800, page 1000: segment at 0 covers [0,800), final at 200 covers [200,1000)
  assert.deepEqual(scrollTargetsForPage(1000, 800), [0, 200]);
});

test('scrollTargetsForPage: page an exact multiple of the viewport -> no final segment', () => {
  assert.deepEqual(scrollTargetsForPage(1600, 800), [0, 800]);
  assert.deepEqual(scrollTargetsForPage(2400, 800), [0, 800, 1600]);
});

test('scrollTargetsForPage: remainder of 1px -> final segment at maxScroll', () => {
  // 1601: [0,800) + [800,1600) leaves 1px; final at 801 covers [801,1601)
  assert.deepEqual(scrollTargetsForPage(1601, 800), [0, 800, 801]);
});

test('scrollTargetsForPage: 10,000px page with 800px viewport (acceptance scenario)', () => {
  const targets = scrollTargetsForPage(10000, 800);
  // exact multiple: 10000/800 = 12.5 -> 12 full steps cover 9600, remainder 400
  // wait: 0..9200 step 800 covers [0,10000)? 9200+800=10000 -> exact fit
  assert.deepEqual(targets, [0, 800, 1600, 2400, 3200, 4000, 4800, 5600, 6400, 7200, 8000, 8800, 9200]);
});

test('scrollTargetsForPage: coverage is contiguous and complete', () => {
  for (const [page, vh] of [
    [1000, 800],
    [1601, 800],
    [10000, 800],
    [12345, 667],
    [99999, 500],
  ]) {
    const targets = scrollTargetsForPage(page, vh);
    assert.ok(targets.length <= Math.ceil(page / vh) + 1);
    let coveredTo = 0;
    for (const y of targets) {
      assert.ok(y <= coveredTo + 0.5, `segment at ${y} starts after coverage ended at ${coveredTo}`);
      coveredTo = y + vh;
    }
    assert.ok(coveredTo >= page - 0.5, `coverage ${coveredTo} < page height ${page}`);
  }
});

test('scrollTargetsForPage: rejects invalid inputs', () => {
  assert.throws(() => scrollTargetsForPage(0, 800), RangeError);
  assert.throws(() => scrollTargetsForPage(1000, 0), RangeError);
  assert.throws(() => scrollTargetsForPage(-5, 800), RangeError);
});

test('estimateSegmentCount', () => {
  assert.equal(estimateSegmentCount(400, 800), 1);
  assert.equal(estimateSegmentCount(800, 800), 1);
  assert.equal(estimateSegmentCount(801, 800), 2);
  assert.equal(estimateSegmentCount(10000, 800), 13);
  assert.equal(estimateSegmentCount(1000, 0), 1); // defensive
});

test('planCanvasSize maps CSS through the derived scale', () => {
  assert.deepEqual(planCanvasSize({ coveredHeightCss: 1000, scale: 2, bitmapWidth: 600 }), {
    width: 600,
    height: 2000,
  });
  // fractional DPR rounds instead of truncating
  assert.deepEqual(planCanvasSize({ coveredHeightCss: 999, scale: 1.25, bitmapWidth: 500 }), {
    width: 500,
    height: 1249, // 1248.75 -> 1249
  });
  assert.throws(() => planCanvasSize({ coveredHeightCss: 100, scale: 0, bitmapWidth: 10 }), RangeError);
});

test('planContentBitmapRect trims a normal right-side classic scrollbar from the actual bitmap width', () => {
  // 17 CSS px classic gutter at a fractional effective scale. The source crop
  // comes from the bitmap/viewport ratio, not a hard-coded device-pixel width.
  assert.deepEqual(
    planContentBitmapRect({
      bitmapWidth: 1471,
      scale: 1.25,
      captureViewportWidthCss: 1177,
      contentViewportWidthCss: 1160,
    }),
    { sourceX: 0, width: 1450, cropped: true },
  );
});

test('planContentBitmapRect leaves a zero-width overlay scrollbar viewport untouched', () => {
  assert.deepEqual(
    planContentBitmapRect({
      bitmapWidth: 1764,
      scale: 1.5,
      captureViewportWidthCss: 1176,
      contentViewportWidthCss: 1176,
    }),
    { sourceX: 0, width: 1764, cropped: false },
  );
});

test('planContentBitmapRect handles a left-side root scrollbar without dropping the right content edge', () => {
  assert.deepEqual(
    planContentBitmapRect({
      bitmapWidth: 1280,
      scale: 1,
      captureViewportWidthCss: 1280,
      contentViewportWidthCss: 1263,
      contentViewportLeftCss: 17,
    }),
    { sourceX: 17, width: 1263, cropped: true },
  );
});

test('planContentBitmapRect does not crop a bitmap API that already excludes the scrollbar gutter', () => {
  assert.deepEqual(
    planContentBitmapRect({
      bitmapWidth: 1450,
      scale: 1.25,
      captureViewportWidthCss: 1177,
      contentViewportWidthCss: 1160,
    }),
    { sourceX: 0, width: 1450, cropped: false },
  );
});

test('planContentBitmapRect rejects invalid geometry', () => {
  assert.throws(
    () => planContentBitmapRect({ bitmapWidth: 100, scale: 1, captureViewportWidthCss: 0, contentViewportWidthCss: 100 }),
    RangeError,
  );
  assert.throws(
    () => planContentBitmapRect({ bitmapWidth: 100, scale: 0, captureViewportWidthCss: 100, contentViewportWidthCss: 100 }),
    RangeError,
  );
});

test('checkCanvasSize accepts normal sizes', () => {
  assert.deepEqual(checkCanvasSize({ width: 1000, height: 20000 }), { ok: true });
});

test('checkCanvasSize rejects sides beyond the Chromium limit', () => {
  const res = checkCanvasSize({ width: 1000, height: MAX_CANVAS_SIDE + 1 });
  assert.equal(res.ok, false);
  assert.match(res.reason, /side/);
});

test('checkCanvasSize rejects areas beyond the Chromium limit', () => {
  const res = checkCanvasSize({ width: 40000, height: 10000 }); // 4e8 > 2^28
  assert.equal(res.ok, false);
  assert.match(res.reason, /area/);
});

test('MAX_SEGMENTS guard exists', () => {
  assert.ok(MAX_SEGMENTS >= 20 && MAX_SEGMENTS <= 100);
  assert.ok(MAX_CANVAS_AREA > 0 && MAX_CANVAS_SIDE > 0);
});
