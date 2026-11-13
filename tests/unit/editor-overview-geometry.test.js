import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  thumbnailSize,
  overviewShouldShow,
  axisModel,
  drawnIndicator,
  scrollForIndicatorStart,
  indicatorStartInTrack,
  scrollForTrackClick,
  scrollForDrag,
  grabOffsetFor,
  centerGrabOffset,
  scrollForKey,
  visibleRange,
  rulerTicks,
  MIN_INDICATOR_SIZE,
} from '../../src/preview/editor-overview-geometry.js';

const near = (actual, expected, tolerance, message) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message ?? ''} expected ${expected} +/- ${tolerance}, got ${actual}`);

/** Build the scroll geometry the module would read for a stage in a viewport. */
function scene({ docW, docH, zoom, clientW = 1000, clientH = 700, pad = 16, thumbW = 80, trackH = 600 }) {
  const stageW = Math.round(docW * zoom);
  const stageH = Math.round(docH * zoom);
  const contentW = Math.max(clientW, stageW + pad * 2);
  const contentH = Math.max(clientH, stageH + pad * 2);
  // .canvas-wrap is min-width/min-height 100% with centered, padded content.
  const stageLeft = stageW + pad * 2 <= clientW ? (clientW - stageW) / 2 : pad;
  const stageTop = stageH + pad * 2 <= clientH ? (clientH - stageH) / 2 : pad;
  const thumbH = Math.round((thumbW * docH) / docW);
  return {
    stageW, stageH, stageLeft, stageTop, thumbW, thumbH, trackH, clientW, clientH,
    scrollW: contentW, scrollH: contentH,
    v: (scroll) => ({ scroll, client: clientH, scrollSize: contentH, stageStart: stageTop, stageSize: stageH, thumbSize: thumbH, trackSize: trackH }),
    h: (scroll) => ({ scroll, client: clientW, scrollSize: contentW, stageStart: stageLeft, stageSize: stageW, thumbSize: thumbW, trackSize: thumbW }),
  };
}

// ---- thumbnail sizing -----------------------------------------------------

test('thumbnailSize fits the width cap and keeps the aspect ratio', () => {
  const size = thumbnailSize({ docWidth: 1280, docHeight: 10500, maxCssWidth: 80, maxCssHeight: 6000, dpr: 1 });
  assert.equal(size.cssWidth, 80);
  near(size.cssHeight / size.cssWidth, 10500 / 1280, 0.1);
  assert.equal(size.pixelWidth, 80);
});

test('thumbnailSize applies the height cap on extreme aspect ratios', () => {
  const size = thumbnailSize({ docWidth: 400, docHeight: 65000, maxCssWidth: 80, maxCssHeight: 6000 });
  assert.ok(size.cssHeight <= 6000);
  assert.ok(size.cssWidth < 80);
  near(size.cssHeight / size.cssWidth, 65000 / 400, 5);
});

test('thumbnailSize multiplies by devicePixelRatio up to the ceiling and never exceeds source pixels', () => {
  const dpr2 = thumbnailSize({ docWidth: 1280, docHeight: 6400, maxCssWidth: 80, maxCssHeight: 6000, dpr: 2 });
  assert.equal(dpr2.pixelWidth, dpr2.cssWidth * 2);
  const dpr4 = thumbnailSize({ docWidth: 1280, docHeight: 6400, maxCssWidth: 80, maxCssHeight: 6000, dpr: 4 });
  assert.equal(dpr4.pixelWidth, dpr2.pixelWidth, 'ceiling of 2');
  const tiny = thumbnailSize({ docWidth: 40, docHeight: 900, maxCssWidth: 80, maxCssHeight: 6000, dpr: 2 });
  assert.equal(tiny.cssWidth, 40, 'never larger than the source');
  assert.equal(tiny.pixelWidth, 40, 'never more backing pixels than source pixels');
});

test('thumbnailSize enforces the absolute pixel cap', () => {
  const size = thumbnailSize({ docWidth: 1280, docHeight: 65000, maxCssWidth: 200, maxCssHeight: 60000, dpr: 2, maxPixels: 500_000 });
  assert.ok(size.pixelWidth * size.pixelHeight <= 500_000);
  assert.ok(size.pixelWidth >= 1 && size.pixelHeight >= 1);
});

test('thumbnailSize is always at least 1x1 for degenerate input', () => {
  const size = thumbnailSize({ docWidth: 0, docHeight: NaN, maxCssWidth: 0, maxCssHeight: 0 });
  assert.ok(size.cssWidth >= 1 && size.cssHeight >= 1 && size.pixelWidth >= 1 && size.pixelHeight >= 1);
});

// ---- show / hide ----------------------------------------------------------

test('overview shows only above two viewport heights', () => {
  assert.equal(overviewShouldShow({ stageHeight: 1400, clientHeight: 700 }), false, 'exactly two heights stays hidden');
  assert.equal(overviewShouldShow({ stageHeight: 1401, clientHeight: 700 }), true);
  assert.equal(overviewShouldShow({ stageHeight: 500, clientHeight: 700 }), false);
  assert.equal(overviewShouldShow({ stageHeight: 5000, clientHeight: 0 }), false);
});

test('overview hysteresis: once shown it survives the viewport narrowing at Fit zoom', () => {
  // A 1.95x page just hidden-then-shown by a 12% Fit shrink must not flip back.
  const before = { stageHeight: 2100, clientHeight: 1000 };
  assert.equal(overviewShouldShow({ ...before, shown: false }), true);
  const afterShrink = { stageHeight: Math.round(2100 * 0.88), clientHeight: 1000 };
  assert.equal(overviewShouldShow({ ...afterShrink, shown: true }), true, 'stays shown inside the band');
  assert.equal(overviewShouldShow({ ...afterShrink, shown: false }), false, 'but would not newly show there');
  assert.equal(overviewShouldShow({ stageHeight: 1400, clientHeight: 1000, shown: true }), false, 'hides below 1.5x');
});

// ---- axis model and mapping ------------------------------------------------

test('indicator fraction equals the visible fraction of the document at Fit, 100% and 200%', () => {
  for (const zoom of [0.25, 0.5, 1, 2]) {
    const s = scene({ docW: 1280, docH: 10500, zoom });
    for (const frac of [0, 0.37, 1]) {
      const scroll = Math.round((s.scrollH - s.clientH) * frac);
      const m = axisModel(s.v(scroll));
      const expectedLo = Math.min(1, Math.max(0, (scroll - s.stageTop) / s.stageH));
      const expectedHi = Math.min(1, Math.max(0, (scroll + s.clientH - s.stageTop) / s.stageH));
      near(m.lo, expectedLo, 1e-9);
      near(m.hi, expectedHi, 1e-9);
      near(m.visibleEnd - m.visibleStart, (expectedHi - expectedLo) * s.thumbH, 1e-6);
    }
  }
});

test('scroll to indicator to scroll round trips at several zooms and positions', () => {
  for (const zoom of [0.2, 0.5, 1, 1.5, 3]) {
    const s = scene({ docW: 1280, docH: 12000, zoom });
    const maxScroll = s.scrollH - s.clientH;
    for (const frac of [0, 0.1, 0.5, 0.93, 1]) {
      const scroll = Math.round(maxScroll * frac);
      const start = indicatorStartInTrack(s.v(scroll));
      const back = scrollForIndicatorStart({ ...s.v(0), desiredStart: start });
      near(back, scroll, 1e-6, `zoom ${zoom} frac ${frac}`);
    }
  }
});

test('track click centers the indicator on the pointer when there is room', () => {
  const s = scene({ docW: 1280, docH: 10000, zoom: 1, thumbW: 80, trackH: 2000 }); // thumb 625 fits the track
  const pointer = 300;
  const scroll = scrollForTrackClick({ ...s.v(0), pointer });
  const m = axisModel(s.v(scroll));
  near((m.start + m.start + m.size) / 2, pointer, 0.01);
});

test('track click centers on the pointer in the panning case too', () => {
  const s = scene({ docW: 1280, docH: 40000, zoom: 1, thumbW: 80, trackH: 500 }); // thumb 2500 pans
  const pointer = 250;
  const scroll = scrollForTrackClick({ ...s.v(0), pointer });
  const startInTrack = indicatorStartInTrack(s.v(scroll));
  near(startInTrack + centerGrabOffset(s.v(0)), pointer, 0.01);
});

test('drag preserves the grab offset', () => {
  const s = scene({ docW: 1280, docH: 40000, zoom: 0.5, thumbW: 80, trackH: 500 });
  const startScroll = 6000;
  const grabPointer = indicatorStartInTrack(s.v(startScroll)) + 7;
  const grab = grabOffsetFor({ ...s.v(startScroll), pointer: grabPointer });
  near(grab, 7, 1e-9);
  for (const dy of [-40, 0, 25, 90]) {
    const scroll = scrollForDrag({ ...s.v(0), pointer: grabPointer + dy, grabOffset: grab });
    near(indicatorStartInTrack(s.v(scroll)) + grab, grabPointer + dy, 1e-6);
  }
});

test('drag from top to bottom of the track covers the whole scroll range monotonically', () => {
  const s = scene({ docW: 1280, docH: 30000, zoom: 1, thumbW: 80, trackH: 600 });
  const m0 = axisModel(s.v(0));
  const grab = 3;
  let last = -1;
  for (let y = 0; y <= s.trackH; y += 20) {
    const scroll = scrollForDrag({ ...s.v(0), pointer: y, grabOffset: grab });
    assert.ok(scroll >= last, 'monotonic');
    last = scroll;
  }
  const end = scrollForDrag({ ...s.v(0), pointer: s.trackH + 500, grabOffset: grab });
  assert.equal(end, s.scrollH - s.clientH, 'clamped to max scroll');
  assert.equal(scrollForDrag({ ...s.v(0), pointer: -500, grabOffset: grab }), 0, 'clamped to 0');
  assert.ok(m0.panRange > 0);
});

test('with panning, the indicator moves like a scrollbar thumb on the track and stays inside it', () => {
  const s = scene({ docW: 1280, docH: 65000, zoom: 1, thumbW: 76, trackH: 560, pad: 16 });
  const maxScroll = s.scrollH - s.clientH;
  for (const frac of [0, 0.25, 0.5, 0.75, 1]) {
    const m = axisModel(s.v(Math.round(maxScroll * frac)));
    const a = m.visibleStart - m.pan;
    const b = m.visibleEnd - m.pan;
    assert.ok(a >= -0.5 && b <= s.trackH + 0.5, `frac ${frac}: [${a}, ${b}] inside track ${s.trackH}`);
  }
  const top = axisModel(s.v(0));
  const bottom = axisModel(s.v(maxScroll));
  near(top.visibleStart - top.pan, 0, 0.5);
  near(bottom.visibleEnd - bottom.pan, s.trackH, 0.5);
});

test('stage smaller than the viewport is centered: indicator spans the whole thumb on that axis', () => {
  const s = scene({ docW: 400, docH: 6000, zoom: 0.25, clientW: 1000, clientH: 700, thumbW: 60 });
  assert.ok(s.stageLeft > 16, 'centered horizontally');
  const m = axisModel(s.h(0));
  near(m.visibleStart, 0, 1e-9);
  near(m.visibleEnd, s.thumbW, 1e-9);
  assert.equal(m.maxScroll, 0);
  assert.equal(scrollForTrackClick({ ...s.h(0), pointer: 30 }), 0, 'nothing to scroll horizontally');
});

test('oversized stage in both axes maps horizontal extent too', () => {
  const s = scene({ docW: 2560, docH: 20000, zoom: 1, clientW: 1000, clientH: 700, thumbW: 76, trackH: 560 });
  const maxX = s.scrollW - s.clientW;
  const left = axisModel(s.h(0));
  const right = axisModel(s.h(maxX));
  near(left.lo, 0, 1e-9);
  near(right.hi, 1, 1e-9);
  near(left.hi - left.lo, (1000 - 16) / 2560, 1e-9, 'padding is not document');
  const x = scrollForTrackClick({ ...s.h(0), pointer: s.thumbW / 2 });
  near(x, (maxX + 0) / 2, maxX * 0.02, 'center click lands near the middle of the scroll range');
});

test('scrolled into the padding clips the indicator to the thumb', () => {
  const s = scene({ docW: 1280, docH: 9000, zoom: 1, pad: 16 });
  const m = axisModel(s.v(0));
  assert.ok(m.start < 0, 'virtual start is above the thumb');
  assert.equal(m.visibleStart, 0);
  const drawn = drawnIndicator(m, s.thumbH);
  assert.equal(drawn.start, 0);
  assert.ok(drawn.size > 0 && drawn.size <= s.thumbH);
});

test('drawn indicator honors a minimum size and stays inside the thumb', () => {
  const s = scene({ docW: 1280, docH: 65000, zoom: 1, thumbW: 20, clientH: 700 });
  for (const frac of [0, 0.5, 1]) {
    const m = axisModel(s.v(Math.round((s.scrollH - s.clientH) * frac)));
    const drawn = drawnIndicator(m, s.thumbH);
    assert.ok(drawn.size >= MIN_INDICATOR_SIZE - 1e-9);
    assert.ok(drawn.start >= 0 && drawn.start + drawn.size <= s.thumbH + 1e-9);
  }
});

test('crop-sized documents map the same way as full documents', () => {
  // A 900x7000 crop presented at 100%: thumb derived from the crop, not the capture.
  const s = scene({ docW: 900, docH: 7000, zoom: 1, thumbW: 80, trackH: 700 });
  const m = axisModel(s.v(1500));
  near(m.lo, (1500 - s.stageTop) / 7000, 1e-9);
  const range = visibleRange(m, 7000);
  assert.equal(range.from, Math.round(((1500 - 16) / 7000) * 7000));
  assert.equal(range.to - range.from, 700);
});

test('degenerate tiny track disables panning instead of dividing by ~0', () => {
  const s = scene({ docW: 1280, docH: 30000, zoom: 0.5, thumbW: 80, trackH: 40 });
  const scroll = scrollForTrackClick({ ...s.v(0), pointer: 20 });
  assert.ok(Number.isFinite(scroll) && scroll >= 0 && scroll <= s.scrollH - s.clientH);
  const m = axisModel(s.v(scroll));
  assert.equal(m.pan, 0);
});

test('no scroll range returns 0 and never NaN', () => {
  const v = { scroll: 0, client: 700, scrollSize: 700, stageStart: 100, stageSize: 500, thumbSize: 100, trackSize: 100 };
  assert.equal(scrollForIndicatorStart({ ...v, desiredStart: 50 }), 0);
  const m = axisModel(v);
  assert.ok([m.start, m.size, m.lo, m.hi, m.pan].every(Number.isFinite));
});

// ---- keyboard --------------------------------------------------------------

test('scrollbar keys clamp, handle only their axis, and ignore everything else', () => {
  const base = { scroll: 1000, client: 700, scrollSize: 5000 };
  assert.equal(scrollForKey({ ...base, key: 'Home' }), 0);
  assert.equal(scrollForKey({ ...base, key: 'End' }), 4300);
  assert.equal(scrollForKey({ ...base, key: 'PageDown' }), 1630);
  assert.equal(scrollForKey({ ...base, key: 'PageUp' }), 370);
  assert.equal(scrollForKey({ ...base, key: 'ArrowDown' }), 1070);
  assert.equal(scrollForKey({ ...base, scroll: 10, key: 'ArrowUp' }), 0);
  assert.equal(scrollForKey({ ...base, key: 'ArrowLeft' }), null, 'vertical indicator ignores horizontal arrows');
  assert.equal(scrollForKey({ ...base, horizontal: true, key: 'ArrowRight' }), 1070);
  assert.equal(scrollForKey({ ...base, horizontal: true, key: 'PageDown' }), null);
  for (const key of ['a', 'v', 's', 'p', 'c', 'Delete', 'Enter', 'Escape', ' ', 'z', '0']) {
    assert.equal(scrollForKey({ ...base, key }), null, `letter/other key ${key} is not handled`);
  }
});

// ---- cues ------------------------------------------------------------------

test('visibleRange reports source px and zoom-independent percentages', () => {
  const docH = 10000;
  const inView = (zoom) => {
    const s = scene({ docW: 1280, docH, zoom, clientH: 800 });
    // Scroll so the stage position corresponding to 30% of the document is at the top.
    const scroll = Math.round(s.stageTop + 0.3 * s.stageH);
    return visibleRange(axisModel(s.v(scroll)), docH);
  };
  for (const zoom of [0.5, 1, 2]) {
    const range = inView(zoom);
    assert.equal(range.fromPercent, 30);
    near(range.from, 3000, 2 / zoom + 1);
    near(range.to - range.from, 800 / zoom, 2 / zoom + 1);
  }
});

// ---- ruler -----------------------------------------------------------------

test('ruler ticks are ordered, bounded, aligned to the step, and spaced for labels', () => {
  for (const [docHeight, thumbHeight] of [[2600, 195], [10500, 787], [30000, 2250], [65000, 4875], [1800, 135]]) {
    const r = rulerTicks({ docHeight, thumbHeight, minLabelGap: 40 });
    assert.equal(r.ticks[0].value, 0);
    let previous = -1;
    for (const tick of r.ticks) {
      assert.ok(tick.value > previous);
      assert.ok(tick.value <= docHeight);
      assert.equal(tick.value % r.step, 0);
      near(tick.y, (tick.value / docHeight) * thumbHeight, 1e-9);
      previous = tick.value;
    }
    if (r.ticks.length > 1) assert.ok(r.ticks[1].y - r.ticks[0].y >= 40 - 1e-9);
    assert.ok(r.ticks.length <= 500);
  }
});

test('ruler picks coarser steps for taller documents at the same thumbnail scale', () => {
  const small = rulerTicks({ docHeight: 3000, thumbHeight: 225 });
  const tall = rulerTicks({ docHeight: 60000, thumbHeight: 4500 });
  assert.ok(small.step <= tall.step || small.step === tall.step);
  const dense = rulerTicks({ docHeight: 3000, thumbHeight: 3000 });
  assert.ok(dense.step < small.step, 'a larger thumbnail allows a finer step');
});

test('ruler minor marks appear only when they are far enough apart', () => {
  const r = rulerTicks({ docHeight: 10000, thumbHeight: 750, minLabelGap: 40, minMinorGap: 6 });
  if (r.minorStep) {
    assert.ok(r.minorSpacing >= 6);
    near(r.minorStep * 5, r.step, 1e-9);
  }
  const none = rulerTicks({ docHeight: 10000, thumbHeight: 750, minLabelGap: 40, minMinorGap: 1000 });
  assert.equal(none.minorStep, null);
});
