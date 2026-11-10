// Text resize slice: corner handles scale typography and box together around
// the anchored opposite corner; side handles change wrapping width only; every
// resize result is already in the committed integer source-pixel policy, so
// release retains exactly what the drag showed. Also covers the bounded
// integer font-size range shared by creation, controls, persistence, and export.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createEditorDocument,
  createTextAnnotation,
  withAddedAnnotation,
  withUpdatedAnnotation,
  normalizeAnnotationStyle,
  DEFAULT_TEXT_STYLE,
  TEXT_FONT_SIZES,
  MIN_TEXT_FONT_SIZE,
  MAX_TEXT_FONT_SIZE,
  isSupportedTextFontSize,
} from '../../src/preview/editor-document.js';
import { createDocumentHistory, commitDocument, currentDocument, undoDocument, redoDocument } from '../../src/preview/editor-history.js';
import { resizeTextBox, finalizeTextBox, TEXT_RESIZE_HANDLES } from '../../src/preview/editor-geometry.js';
import { MIN_TEXT_BOX_WIDTH, textBoxLayout, wrapTextLines, minimumTextBoxHeight } from '../../src/preview/editor-text-layout.js';
import { parseEditorDocument, serializeEditorDocument } from '../../src/preview/editor-document-io.js';
import { GuideError } from '../../src/guide/guide-domain.js';

const IMAGE = { width: 1440, height: 6000 };
const REGION = { x: 0, y: 0, width: 1440, height: 6000 };

function doc() {
  return createEditorDocument({ imageWidth: IMAGE.width, imageHeight: IMAGE.height });
}

function text(changes = {}) {
  return createTextAnnotation({ id: 't', x: 400, y: 1000, width: 360, height: 120, text: 'Resize me please', ...changes }, doc());
}

function commitResize(annotation, result) {
  const initial = withAddedAnnotation(doc(), annotation);
  let history = createDocumentHistory(initial);
  const finalized = { ...annotation, ...result, ...finalizeTextBox({ ...annotation, ...result }, IMAGE) };
  history = commitDocument(history, withUpdatedAnnotation(initial, annotation.id, finalized));
  return { initial, history };
}

test('history keeps a width-only or height-only Text change (release snap-back regression)', () => {
  const annotation = text();
  const initial = withAddedAnnotation(doc(), annotation);
  const history = createDocumentHistory(initial);
  const wider = commitDocument(history, withUpdatedAnnotation(initial, 't', { width: 480 }));
  assert.equal(wider.entries.length, 2, 'a right-edge resize keeps x/y but must still commit');
  assert.equal(currentDocument(wider).annotations[0].width, 480);
  const taller = commitDocument(history, withUpdatedAnnotation(initial, 't', { height: 200 }));
  assert.equal(taller.entries.length, 2);
  // A geometrically identical commit is still a no-op.
  assert.equal(commitDocument(history, withUpdatedAnnotation(initial, 't', { width: 360, height: 120 })), history);
});

test('Text exposes only corner and left/right resize handles', () => {
  assert.deepEqual([...TEXT_RESIZE_HANDLES].sort(), ['bottom-left', 'bottom-right', 'left', 'right', 'top-left', 'top-right']);
  for (const handle of ['top', 'bottom']) {
    assert.throws(() => resizeTextBox(text(), handle, { x: 0, y: 0 }, REGION), RangeError);
  }
});

test('corner drag enlarges font size and box proportionally around the anchored opposite corner', () => {
  const a = text();
  const cases = {
    'bottom-right': { pointer: { x: 400 + 540, y: 1000 + 180 }, anchor: (r) => [r.x, r.y], expected: [400, 1000] },
    'top-left': { pointer: { x: 760 - 540, y: 1120 - 180 }, anchor: (r) => [r.x + r.width, r.y + r.height], expected: [760, 1120] },
    'top-right': { pointer: { x: 400 + 540, y: 1120 - 180 }, anchor: (r) => [r.x, r.y + r.height], expected: [400, 1120] },
    'bottom-left': { pointer: { x: 760 - 540, y: 1000 + 180 }, anchor: (r) => [r.x + r.width, r.y], expected: [760, 1000] },
  };
  for (const [handle, { pointer, anchor, expected }] of Object.entries(cases)) {
    const r = resizeTextBox(a, handle, pointer, REGION);
    assert.equal(r.style.fontSize, 48, `${handle} scales 32px by 1.5`);
    assert.equal(r.width, 540, handle);
    assert.equal(r.height, 180, handle);
    assert.deepEqual(anchor(r), expected, `${handle} keeps the opposite corner fixed`);
    assert.deepEqual({ ...r.style, fontSize: 32 }, { ...a.style }, 'only fontSize changes');
    assert.ok([r.x, r.y, r.width, r.height, r.style.fontSize].every(Number.isInteger));
  }
});

test('corner drag shrinks proportionally and stops at the font-size and width minimums', () => {
  const a = text();
  const smaller = resizeTextBox(a, 'bottom-right', { x: 400 + 180, y: 1000 + 60 }, REGION);
  assert.equal(smaller.style.fontSize, 16);
  assert.equal(smaller.width, 180);
  assert.equal(smaller.x, 400);
  assert.equal(smaller.y, 1000);
  const tiny = resizeTextBox(a, 'bottom-right', { x: 401, y: 1001 }, REGION);
  assert.equal(tiny.style.fontSize, MIN_TEXT_FONT_SIZE, 'font-size floor wins for a wide box');
  assert.equal(tiny.width, 90);
  // For a narrow box the minimum box width is the binding floor instead.
  const narrowBox = text({ width: 100 });
  const narrowTiny = resizeTextBox(narrowBox, 'bottom-right', { x: 401, y: 1001 }, REGION);
  assert.equal(narrowTiny.style.fontSize, 26);
  assert.ok(narrowTiny.width >= MIN_TEXT_BOX_WIDTH);
  // Crossing past the anchor never flips or inverts the box.
  const crossed = resizeTextBox(a, 'bottom-right', { x: 100, y: 500 }, REGION);
  assert.deepEqual(crossed, tiny);
});

test('corner drag growth is bounded by the visible region and the maximum font size', () => {
  const a = text();
  const crop = { x: 300, y: 900, width: 700, height: 500 };
  const r = resizeTextBox(a, 'bottom-right', { x: 5000, y: 5000 }, crop);
  assert.ok(r.x + r.width <= crop.x + crop.width && r.y + r.height <= crop.y + crop.height, 'stays in the crop');
  assert.deepEqual([r.x, r.y], [400, 1000]);
  assert.ok(r.style.fontSize > 32);
  const huge = resizeTextBox(text({ x: 0, y: 0, width: 200, height: 60, style: { fontSize: 64 } }), 'bottom-right', { x: 1440, y: 6000 }, REGION);
  assert.equal(huge.style.fontSize, MAX_TEXT_FONT_SIZE);
});

test('left/right handles change wrapping width only; font size never changes', () => {
  const a = text();
  const wider = resizeTextBox(a, 'right', { x: 900.4, y: 0 }, REGION);
  assert.deepEqual(wider, { x: 400, y: 1000, width: 500, height: 120 });
  const fromLeft = resizeTextBox(a, 'left', { x: 300, y: 1200 }, REGION);
  assert.deepEqual(fromLeft, { x: 300, y: 1000, width: 460, height: 120 }, 'right edge stays anchored');
  // Narrowing wraps the text and auto-grows the box; it never shrinks below the minimum width.
  const narrow = resizeTextBox(a, 'right', { x: 400 + 120, y: 0 }, REGION);
  assert.equal(narrow.width, 120);
  assert.equal(narrow.style, undefined);
  assert.ok(narrow.height >= textBoxLayout({ ...a, width: 120 }).height);
  assert.ok(wrapTextLines({ ...a, width: 120 }).length > 1);
  const min = resizeTextBox(a, 'right', { x: 0, y: 0 }, REGION);
  assert.equal(min.width, MIN_TEXT_BOX_WIDTH);
});

test('side narrowing never pushes wrapped lines out of the visible region', () => {
  const a = text({ y: 5860, height: 120 });
  const crop = { x: 0, y: 5000, width: 1440, height: 1000 };
  const r = resizeTextBox(a, 'right', { x: 400 + MIN_TEXT_BOX_WIDTH, y: 0 }, crop);
  assert.ok(r.y + r.height <= crop.y + crop.height);
  assert.ok(r.width <= 360);
});

test('resize output is already final, so release retains exactly the live result', () => {
  const a = text({ text: 'First line\nSecond line that wraps' });
  for (const [handle, pointer] of [['bottom-right', { x: 1003.7, y: 1301.2 }], ['top-left', { x: 211.2, y: 870.9 }], ['left', { x: 333.3, y: 0 }], ['right', { x: 611.6, y: 0 }]]) {
    const live = resizeTextBox(a, handle, pointer, REGION, { round: false });
    const merged = { ...a, ...live };
    assert.deepEqual({ ...merged, ...finalizeTextBox(merged, IMAGE) }, merged, `${handle} finalize is identity`);
    const { history } = commitResize(a, live);
    const committed = currentDocument(history).annotations[0];
    assert.deepEqual({ x: committed.x, y: committed.y, width: committed.width, height: committed.height, fontSize: committed.style.fontSize },
      { x: merged.x, y: merged.y, width: merged.width, height: merged.height, fontSize: merged.style.fontSize }, `${handle} commit keeps the live geometry`);
  }
});

test('a completed resize is one Undo step; a no-op drag adds none', () => {
  const a = text();
  const { initial, history } = commitResize(a, resizeTextBox(a, 'bottom-right', { x: 940, y: 1180 }, REGION));
  assert.equal(history.entries.length, 2);
  assert.equal(currentDocument(history).annotations[0].style.fontSize, 48);
  const undone = undoDocument(history);
  assert.equal(currentDocument(undone), initial);
  assert.equal(currentDocument(redoDocument(undone)).annotations[0].style.fontSize, 48);
  // Releasing on the original handle position changes nothing.
  for (const [handle, pointer] of [['bottom-right', { x: 760, y: 1120 }], ['right', { x: 760, y: 0 }], ['left', { x: 400, y: 0 }]]) {
    const noop = commitResize(a, resizeTextBox(a, handle, pointer, REGION));
    assert.equal(noop.history.entries.length, 1, `${handle} no-op`);
  }
});

test('with a pointer-down origin, resize is a delta from the exact corner: pressing a handle off-corner is a no-op', () => {
  const a = text();
  // Handle centers sit a few source px inside the geometric corner/edge.
  for (const [handle, origin] of [['bottom-right', { x: 753.6, y: 1116.2 }], ['top-left', { x: 405.1, y: 1003.9 }], ['left', { x: 406, y: 1061 }], ['right', { x: 754.4, y: 1059 }]]) {
    const pressed = resizeTextBox(a, handle, origin, REGION, { origin });
    assert.deepEqual({ ...pressed, style: pressed.style ?? a.style }, { x: a.x, y: a.y, width: a.width, height: a.height, style: a.style }, `${handle} press without movement`);
    const { history } = commitResize(a, pressed);
    assert.equal(history.entries.length, 1, `${handle} press-release adds no Undo step`);
  }
  // The same +180/+60 source delta scales by 1.5 regardless of where on the handle it started.
  const moved = resizeTextBox(a, 'bottom-right', { x: 753.6 + 180, y: 1116.2 + 60 }, REGION, { origin: { x: 753.6, y: 1116.2 } });
  assert.equal(moved.style.fontSize, 48);
  const widened = resizeTextBox(a, 'right', { x: 754.4 + 100, y: 1059 }, REGION, { origin: { x: 754.4, y: 1059 } });
  assert.equal(widened.width, 460);
});

test('a box whose empty space extends past the crop bottom still resizes, and stays inside the crop', () => {
  // One 40px line in a 120px box, moved (content-clamped) to the crop bottom.
  const a = text({ y: 1450, height: 120 });
  const crop = { x: 0, y: 1000, width: 1440, height: 500 };
  assert.ok(a.y + a.height > crop.y + crop.height, 'fixture box overflows the crop');
  for (const [handle, origin, delta] of [['bottom-right', { x: 760, y: 1500 }, { x: 60, y: 0 }], ['top-left', { x: 400, y: 1450 }, { x: -60, y: -20 }], ['right', { x: 760, y: 1475 }, { x: 80, y: 0 }], ['left', { x: 400, y: 1475 }, { x: -80, y: 0 }]]) {
    const r = resizeTextBox(a, handle, { x: origin.x + delta.x, y: origin.y + delta.y }, crop, { origin });
    assert.ok(r.width > a.width, `${handle} grows`);
    assert.ok(r.y >= crop.y && r.y + r.height <= crop.y + crop.height, `${handle} stays inside the crop`);
    // Pressing without movement is still a strict no-op on the stored box.
    const pressed = resizeTextBox(a, handle, origin, crop, { origin });
    assert.deepEqual({ x: pressed.x, y: pressed.y, width: pressed.width, height: pressed.height }, { x: a.x, y: a.y, width: a.width, height: a.height }, `${handle} no-op`);
  }
});

test('a supplied measure raises the height floor so preview metrics and the document floor agree', () => {
  const a = text({ width: 200, text: 'wide wide wide wide' });
  const wideMeasure = (value, style) => [...value].length * style.fontSize * 0.9;
  const floor = minimumTextBoxHeight(a, wideMeasure);
  assert.ok(floor >= Math.ceil(textBoxLayout(a, wideMeasure).height));
  assert.ok(floor >= Math.ceil(textBoxLayout(a).height));
  const r = resizeTextBox(a, 'right', { x: 800, y: 0 }, REGION, { measure: wideMeasure });
  assert.equal(r.width, 400);
  assert.ok(r.height >= Math.ceil(textBoxLayout({ ...a, ...r }, wideMeasure).height));
});

test('font size is a bounded integer range; presets stay valid and unsupported sizes fail loudly', () => {
  assert.ok(TEXT_FONT_SIZES.every(isSupportedTextFontSize), 'every legacy preset is in range');
  assert.equal(MIN_TEXT_FONT_SIZE, 8);
  assert.equal(MAX_TEXT_FONT_SIZE, 256);
  for (const size of [8, 31, 37, 256]) assert.equal(normalizeAnnotationStyle('text', { fontSize: size }).fontSize, size);
  assert.equal(normalizeAnnotationStyle('text', {}).fontSize, DEFAULT_TEXT_STYLE.fontSize, 'an absent size uses the default');
  for (const size of [7, 257, 31.5, '32', NaN, null]) {
    assert.throws(() => normalizeAnnotationStyle('text', { fontSize: size }), RangeError, `fontSize ${String(size)} must not fall back`);
  }
  const created = text({ style: { fontSize: 37 } });
  assert.equal(created.style.fontSize, 37);
});

test('resized font sizes persist strictly; legacy preset documents still parse unchanged', () => {
  let d = doc();
  d = withAddedAnnotation(d, text({ id: 'legacy', style: { fontSize: 24 } }));
  d = withAddedAnnotation(d, text({ id: 'resized', y: 2000, style: { fontSize: 37 } }));
  const parsed = parseEditorDocument(serializeEditorDocument(d), { imageWidth: IMAGE.width, imageHeight: IMAGE.height });
  assert.deepEqual(parsed.annotations.map((a) => a.style.fontSize), [24, 37]);
  for (const bad of [7, 257, 33.5]) {
    const broken = structuredClone(serializeEditorDocument(d));
    broken.annotations[1].style.fontSize = bad;
    assert.throws(() => parseEditorDocument(broken, { imageWidth: IMAGE.width, imageHeight: IMAGE.height }), (error) => error instanceof GuideError && /fontSize/.test(error.message));
  }
});
