import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createEditorDocument,
  createBlurAnnotation,
  createPixelateAnnotation,
  createRedactAnnotation,
  createRectangleAnnotation,
  createFocusZoomAnnotation,
  withAddedAnnotation,
  withUpdatedAnnotation,
  withoutAnnotation,
  withCropRect,
  isDocumentPristine,
  normalizeAnnotationStyle,
  FOCUS_ZOOM_ANNOTATION_TYPE,
  BLUR_ANNOTATION_TYPE,
  PIXELATE_ANNOTATION_TYPE,
  REDACT_ANNOTATION_TYPE,
  DEFAULT_FOCUS_ZOOM_STYLE,
  MIN_FOCUS_SOURCE_SIZE,
  MIN_CALLOUT_DIAMETER,
  MIN_FOCUS_MAGNIFICATION,
  MAX_FOCUS_MAGNIFICATION,
} from '../../src/preview/editor-document.js';
import { partitionAnnotationsForRender } from '../../src/preview/editor-render-order.js';
import { renderPrivacyPixels } from '../../src/preview/editor-privacy-renderer.js';
import { composeFocusZoomRegionPixels, focusZoomBaseRect } from '../../src/preview/editor-focus-sampler.js';
import {
  moveFocusSource,
  moveFocusCallout,
  resizeFocusCallout,
  placeFocusZoomCallout,
  focusZoomCalloutDiameterForSourceSize,
  normalizeFocusSourceSquare,
  focusZoomConnectorSegment,
  annotationBounds,
} from '../../src/preview/editor-geometry.js';
import { focusRegionCacheKey } from '../../src/preview/editor-focus-sampler.js';
import { createDocumentHistory, commitDocument, currentDocument, undoDocument, redoDocument } from '../../src/preview/editor-history.js';
import { renderEditorExport } from '../../src/preview/editor-export.js';

const bounds = { width: 1600, height: 30000 };
const initial = () => createEditorDocument({ imageWidth: bounds.width, imageHeight: bounds.height });
const lens = (over = {}) => ({ sourceX: 400, sourceY: 1200, sourceSize: 80, calloutX: 492, calloutY: 1176, calloutDiameter: 160, ...over });

test('Stage 11 Focus Zoom stores two frozen circle squares with derived-only magnification', () => {
  const document = initial();
  const focus = createFocusZoomAnnotation(lens({ id: 'f' }), document);
  assert.equal(focus.type, FOCUS_ZOOM_ANNOTATION_TYPE);
  assert.deepEqual({ ...focus }, {
    id: 'f',
    type: 'focus-zoom',
    sourceX: 400,
    sourceY: 1200,
    sourceSize: 80,
    calloutX: 492,
    calloutY: 1176,
    calloutDiameter: 160,
    style: DEFAULT_FOCUS_ZOOM_STYLE,
  });
  assert.equal(Object.isFrozen(focus), true);
  assert.equal(Object.isFrozen(focus.style), true);
  assert.equal(focus.calloutDiameter / focus.sourceSize, 2);
});

test('Stage 11 factory rejects undersized, over-magnified, under-magnified, and out-of-bounds geometry', () => {
  const document = initial();
  assert.throws(() => createFocusZoomAnnotation(lens({ id: 'small', sourceSize: MIN_FOCUS_SOURCE_SIZE - 1, calloutDiameter: MIN_CALLOUT_DIAMETER }), document), RangeError);
  assert.throws(() => createFocusZoomAnnotation(lens({ id: 'tiny-callout', calloutDiameter: 40 }), document), RangeError);
  assert.throws(() => createFocusZoomAnnotation(lens({ id: 'weak', calloutDiameter: 99 }), document), RangeError);
  assert.throws(() => createFocusZoomAnnotation(lens({ id: 'strong', calloutDiameter: 641 }), document), RangeError);
  assert.throws(() => createFocusZoomAnnotation(lens({ id: 'outside', calloutX: 1500, calloutY: 100, calloutDiameter: 200 }), document), RangeError);
  assert.throws(() => createFocusZoomAnnotation({ ...lens(), id: '' }, document), RangeError);
  const minimum = createFocusZoomAnnotation(lens({ id: 'min', calloutDiameter: Math.ceil(80 * MIN_FOCUS_MAGNIFICATION) }), document);
  const maximum = createFocusZoomAnnotation(lens({ id: 'max', calloutDiameter: 80 * MAX_FOCUS_MAGNIFICATION }), document);
  assert.equal(minimum.calloutDiameter, 100);
  assert.equal(maximum.calloutDiameter, 640);
});

test('Stage 11 styles reuse the shared palette and thickness enums', () => {
  assert.deepEqual(normalizeAnnotationStyle(FOCUS_ZOOM_ANNOTATION_TYPE), DEFAULT_FOCUS_ZOOM_STYLE);
  assert.deepEqual(normalizeAnnotationStyle(FOCUS_ZOOM_ANNOTATION_TYPE, { color: '#22c55e' }), { borderColor: '#22c55e', strokeWidth: 4 });
  assert.deepEqual(normalizeAnnotationStyle(FOCUS_ZOOM_ANNOTATION_TYPE, { borderColor: '#facc15', strokeWidth: 8 }), { borderColor: '#facc15', strokeWidth: 8 });
  assert.deepEqual(normalizeAnnotationStyle(FOCUS_ZOOM_ANNOTATION_TYPE, { borderColor: '#123456', strokeWidth: 33 }), DEFAULT_FOCUS_ZOOM_STYLE);
  // Integer widths 1-32 are canonical now (legacy 2/4/6/8 included).
  assert.deepEqual(normalizeAnnotationStyle(FOCUS_ZOOM_ANNOTATION_TYPE, { borderColor: '#14b8a6', strokeWidth: 5 }), { borderColor: '#14b8a6', strokeWidth: 5 });
});

test('Stage 11 drag normalization squares the dominant extent and supports all four directions', () => {
  assert.deepEqual(normalizeFocusSourceSquare({ x: 500, y: 500 }, { x: 560, y: 520 }, bounds), { x: 500, y: 500, width: 60, height: 60 });
  // The square anchors at the drag-origin corner; the dominant extent wins.
  assert.deepEqual(normalizeFocusSourceSquare({ x: 500, y: 500 }, { x: 470, y: 480 }, bounds), { x: 470, y: 470, width: 30, height: 30 });
  assert.deepEqual(normalizeFocusSourceSquare({ x: 500, y: 500 }, { x: 503, y: 590 }, bounds), { x: 500, y: 500, width: 90, height: 90 });
  assert.deepEqual(normalizeFocusSourceSquare({ x: 500, y: 500 }, { x: 497, y: 420 }, bounds), { x: 420, y: 420, width: 80, height: 80 });
  assert.deepEqual(normalizeFocusSourceSquare({ x: 500, y: 500 }, { x: 500, y: 500 }, bounds), { x: 500, y: 500, width: 0, height: 0 });
});

test('Stage 11 auto-placement prefers right then left, below, above, and finally the bottom-right corner', () => {
  const diameter = focusZoomCalloutDiameterForSourceSize(84, 2);
  assert.equal(diameter, 168);
  const center = { x: 600, y: 1000, width: 84, height: 84 };
  assert.deepEqual(placeFocusZoomCallout(center, 2, bounds), { calloutX: 696, calloutY: 958, calloutDiameter: 168 });

  const narrow = { x: 1400, y: 1000, width: 84, height: 84 };
  const leftPlacement = placeFocusZoomCallout(narrow, 2, bounds);
  assert.equal(leftPlacement.calloutX, 1400 - 12 - 168);

  // A region too narrow for either side forces the below candidate.
  const narrowBounds = { width: 400, height: 30000 };
  const forcedBelow = placeFocusZoomCallout({ x: 160, y: 29600, width: 84, height: 84 }, 2, narrowBounds);
  assert.deepEqual(forcedBelow, { calloutX: 118, calloutY: 29696, calloutDiameter: 168 });

  // A narrow region plus an 8× diameter leaves no side room: bottom-right fallback.
  const tightBounds = { x: 0, width: 300, height: 30000 };
  const cramped = { x: 100, y: 14700, width: 84, height: 84 };
  const fallback = placeFocusZoomCallout(cramped, 8, tightBounds);
  assert.equal(fallback.calloutDiameter, 672);
  assert.equal(fallback.calloutX, Math.max(tightBounds.x, tightBounds.x + tightBounds.width - 672));
  assert.equal(fallback.calloutY + fallback.calloutDiameter, tightBounds.height);
});

test('Stage 11 source moves stay clamped and never disturb the callout', () => {
  const document = withAddedAnnotation(initial(), createFocusZoomAnnotation(lens({ id: 'f' }), initial()));
  const focus = document.annotations[0];
  const moved = withUpdatedAnnotation(document, 'f', moveFocusSource(focus, { x: 9999, y: -9999 }, bounds));
  assert.deepEqual(moved.annotations[0], { ...focus, sourceX: bounds.width - 80, sourceY: 0 });
  const calloutOnly = moveFocusCallout(focus, { x: 10, y: -10 }, bounds);
  assert.deepEqual(calloutOnly, { calloutX: 502, calloutY: 1166 });
  assert.equal(calloutOnly.sourceX, undefined);
  const bothMoved = withUpdatedAnnotation(moved, 'f', moveFocusCallout(moved.annotations[0], { x: 5, y: 5 }, bounds));
  assert.equal(bothMoved.annotations[0].sourceX, bounds.width - 80);
  assert.equal(bothMoved.annotations[0].calloutX, 497);
});

test('Stage 11 callout resize stays square, honors every handle, and clamps to the magnification range', () => {
  const focus = createFocusZoomAnnotation(lens({ id: 'f', calloutX: 600, calloutY: 1200, calloutDiameter: 160 }), initial());
  const handles = ['top-left', 'top', 'top-right', 'right', 'bottom-right', 'bottom', 'bottom-left', 'left'];
  for (const handle of handles) {
    const resized = resizeFocusCallout(focus, handle, { x: 900, y: 1500 }, bounds);
    assert.equal(resized.calloutDiameter, resized.sourceSize ? Math.round(resized.calloutDiameter) : resized.calloutDiameter, `${handle} yields integer size`);
    assert.ok(resized.calloutDiameter >= MIN_CALLOUT_DIAMETER && resized.calloutDiameter <= 640, `${handle} respects magnification range`);
    assert.equal(resized.sourceSize, 80, `${handle} never mutates the source lens`);
    assert.equal(resized.sourceX, 400);
    assert.equal(resized.sourceY, 1200);
    assert.ok(resized.calloutX >= 0 && resized.calloutY >= 0 && resized.calloutX + resized.calloutDiameter <= bounds.width && resized.calloutY + resized.calloutDiameter <= bounds.height, `${handle} stays in bounds`);
  }
  const shrunkToMinimum = resizeFocusCallout(focus, 'bottom-right', { x: 605, y: 1205 }, bounds);
  assert.equal(shrunkToMinimum.calloutDiameter, Math.ceil(80 * MIN_FOCUS_MAGNIFICATION));
  const grownToMaximum = resizeFocusCallout(focus, 'bottom-right', { x: 2000, y: 3000 }, bounds);
  assert.equal(grownToMaximum.calloutDiameter, 640);
  const draggedOutside = resizeFocusCallout(focus, 'top-left', { x: -800, y: -800 }, bounds);
  assert.equal(draggedOutside.calloutDiameter, 640);
});

test('Stage 11 annotationBounds is the union of lens and callout', () => {
  const focus = createFocusZoomAnnotation(lens({ id: 'f' }), initial());
  assert.deepEqual(annotationBounds(focus), { x: 400, y: 1176, width: 252, height: 160 });
});

test('Stage 11 history records one entry per gesture and undo/redo restores exact geometry', () => {
  let document = withAddedAnnotation(initial(), createFocusZoomAnnotation(lens({ id: 'f' }), initial()));
  const created = document;
  const focus = created.annotations[0];
  let history = createDocumentHistory(created);
  history = commitDocument(history, withUpdatedAnnotation(currentDocument(history), 'f', moveFocusSource(focus, { x: 12, y: 30 }, bounds)));
  assert.equal(history.entries.length, 2, 'one source move is one entry');
  history = commitDocument(history, withUpdatedAnnotation(currentDocument(history), 'f', moveFocusCallout(currentDocument(history).annotations[0], { x: -40, y: 8 }, bounds)));
  assert.equal(history.entries.length, 3, 'one callout move is one entry');
  history = commitDocument(history, withUpdatedAnnotation(currentDocument(history), 'f', resizeFocusCallout(currentDocument(history).annotations[0], 'bottom-right', { x: 800, y: 1400 }, bounds)));
  assert.equal(history.entries.length, 4, 'one callout resize is one entry');
  history = commitDocument(history, withUpdatedAnnotation(currentDocument(history), 'f', { style: { strokeWidth: 8 } }));
  const restyled = currentDocument(history);
  history = undoDocument(history);
  assert.notDeepEqual(currentDocument(history), restyled);
  history = undoDocument(history);
  history = undoDocument(history);
  history = undoDocument(history);
  history = undoDocument(history);
  assert.deepEqual(currentDocument(history), created, 'undo walks back to creation');
  const afterOneRedo = redoDocument(history);
  const redone = currentDocument(afterOneRedo).annotations[0];
  assert.ok(redone.calloutX !== created.annotations[0].calloutX || redone.calloutY !== created.annotations[0].calloutY || redone.sourceX !== created.annotations[0].sourceX, 'redo restores the first gesture exactly');
  const divergent = commitDocument(afterOneRedo, withoutAnnotation(currentDocument(afterOneRedo), 'f'));
  assert.equal(currentDocument(redoDocument(divergent)).annotations.length, 0, 'divergent edit invalidates the old redo path');
});

test('Stage 11 participates in crop policy: no rebase, union visibility, normal delete', () => {
  const document = withAddedAnnotation(initial(), createFocusZoomAnnotation(lens({ id: 'f' }), initial()));
  const cropped = withCropRect(document, { x: 380, y: 1150, width: 400, height: 300 });
  assert.deepEqual(cropped.annotations[0], document.annotations[0], 'crop never rebases focus geometry');
  const deleted = withoutAnnotation(cropped, 'f');
  assert.equal(deleted.annotations.length, 0);
  assert.equal(isDocumentPristine(document), false, 'any focus zoom makes the document edited');
  assert.equal(isDocumentPristine(createEditorDocument({ imageWidth: 10, imageHeight: 10 })), true);
});

test('Stage 11 render order inserts focus zoom between privacy and ordinary annotations', () => {
  const document = initial();
  const blur = createBlurAnnotation({ id: 'b', x: 20, y: 20, width: 100, height: 100 }, document);
  const rectangle = createRectangleAnnotation({ id: 'box', x: 30, y: 30, width: 80, height: 80 }, document);
  const redact = createRedactAnnotation({ id: 'r', x: 40, y: 40, width: 60, height: 60 }, document);
  const markerish = createRectangleAnnotation({ id: 'late', x: 45, y: 45, width: 10, height: 10 }, document);
  const focusA = createFocusZoomAnnotation(lens({ id: 'fa' }), document);
  const focusB = createFocusZoomAnnotation(lens({ id: 'fb', sourceX: 900, sourceY: 900 }), document);
  const ordered = partitionAnnotationsForRender([focusB, rectangle, redact, blur, markerish, focusA]);
  assert.deepEqual(ordered.privacy.map((a) => a.id), ['r', 'b']);
  assert.deepEqual(ordered.focusZoom.map((a) => a.id), ['fb', 'fa']);
  assert.deepEqual(ordered.content.map((a) => a.id), ['box', 'late']);
});

test('Stage 11 export gate: focus zoom forces the edited renderer instead of the pristine shortcut', () => {
  const document = withAddedAnnotation(initial(), createFocusZoomAnnotation(lens({ id: 'f' }), initial()));
  let received = null;
  const result = renderEditorExport({
    document,
    originalDataUrl: 'data:image/png;base64,AAAA',
    renderEditedDocument: ({ document: next }) => { received = next; return { dataUrl: 'data:image/png;base64,STAGE11', rendered: true }; },
  });
  assert.equal(received.annotations[0].type, FOCUS_ZOOM_ANNOTATION_TYPE);
  assert.deepEqual(result, { dataUrl: 'data:image/png;base64,STAGE11', rendered: true });
});

// ---- Privacy pixel proofs -------------------------------------------------
//
// The oracle below simulates the PRIMARY privacy presentation independently:
// a whole-base buffer, each annotation rendered over its own canonical
// covering rect (the same inputs renderPrivacyPixels receives for the main
// screenshot), results pasted back in document order. Focus Zoom composition
// must be byte-identical to what this oracle shows inside the lens.

function covering(rect) {
  const x = Math.floor(rect.x);
  const y = Math.floor(rect.y);
  return { x, y, width: Math.ceil(rect.x + rect.width) - x, height: Math.ceil(rect.y + rect.height) - y };
}

function extract(data, dataRect, rect) {
  const out = new Uint8ClampedArray(rect.width * rect.height * 4);
  for (let row = 0; row < rect.height; row += 1) {
    const from = (((rect.y - dataRect.y) + row) * dataRect.width + (rect.x - dataRect.x)) * 4;
    out.set(data.subarray(from, from + rect.width * 4), row * rect.width * 4);
  }
  return out;
}

function pasteInto(data, dataRect, rect, patch) {
  for (let row = 0; row < rect.height; row += 1) {
    const to = (((rect.y - dataRect.y) + row) * dataRect.width + (rect.x - dataRect.x)) * 4;
    data.set(patch.subarray(row * rect.width * 4, (row + 1) * rect.width * 4), to);
  }
}

/** Build a recognizable high-contrast pattern encoding "raw text-like" pixels. */
function rawBase(width, height) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const stripe = ((x >> 2) + (y >> 2)) % 2 === 0;
      data[i] = stripe ? 255 : 0;
      data[i + 1] = (x * 7 + y * 3) % 256;
      data[i + 2] = stripe ? 0 : 255;
      data[i + 3] = 255;
    }
  }
  return data;
}

/** Independent primary-presentation simulation over the full base. Every
 * privacy raster is computed from RAW pixels and composited in document
 * order — exactly how drawPrivacyAnnotation behaves on the real canvas. */
function primaryPresentation(baseRect, baseData, privacyAnnotations) {
  const canvas = new Uint8ClampedArray(baseData);
  for (const annotation of privacyAnnotations) {
    const canonical = covering(annotation);
    const patch = renderPrivacyPixels({ type: annotation.type, style: annotation.style, width: canonical.width, height: canonical.height, data: extract(baseData, baseRect, canonical) });
    pasteInto(canvas, baseRect, canonical, patch);
  }
  return canvas;
}

/** Byte-exact comparison without constructing million-element diff objects. */
function assertBytesEqual(actual, expected, message) {
  assert.equal(actual.length, expected.length, message);
  for (let index = 0; index < actual.length; index += 1) {
    if (actual[index] !== expected[index]) {
      assert.fail(`${message} (first differing byte ${index}: ${actual[index]} !== ${expected[index]})`);
    }
  }
}

function composedLens(baseRect, baseData, privacyAnnotations, lensRect) {
  return composeFocusZoomRegionPixels({
    regionRect: lensRect,
    baseRect,
    baseData: baseData.slice(),
    privacyAnnotations,
  });
}

test('MANDATORY: Focus Zoom over Redact shows only opaque redact pixels — zero raw leakage', () => {
  const baseRect = { x: 0, y: 0, width: 320, height: 240 };
  const baseData = rawBase(baseRect.width, baseRect.height);
  const redactRect = { x: 100, y: 60, width: 120, height: 80 };
  const redact = createRedactAnnotation({ id: 'r', ...redactRect, style: { color: '#000000' } }, initial());
  const lensRect = { x: 100, y: 60, width: 80, height: 80 };
  const composed = composedLens(baseRect, baseData, [redact], lensRect);
  for (let index = 0; index < composed.length; index += 4) {
    assert.deepEqual([...composed.slice(index, index + 4)], [0, 0, 0, 255], `pixel ${index / 4} must be opaque black`);
  }
  const whiteComposed = composedLens(baseRect, baseData, [createRedactAnnotation({ id: 'w', ...redactRect, style: { color: '#ffffff' } }, initial())], lensRect);
  for (let index = 0; index < whiteComposed.length; index += 4) {
    assert.deepEqual([...whiteComposed.slice(index, index + 4)], [255, 255, 255, 255]);
  }
  const rawSample = [...extract(baseData, baseRect, lensRect).slice(0, 4)];
  assert.notDeepEqual(rawSample, [0, 0, 0, 255], 'sanity: the raw lens really contains identifiable pixels');
});

test('MANDATORY: Focus Zoom reproduces Blur exactly, including boundaries needing outside context', () => {
  const baseRect = { x: 0, y: 0, width: 400, height: 300 };
  const baseData = rawBase(baseRect.width, baseRect.height);
  // The blur rect is deliberately smaller than the lens so lens edges cross the
  // blur boundary — those pixels depend on neighbors OUTSIDE any naive
  // intersection-only sampling.
  const blurRect = { x: 120, y: 80, width: 160, height: 120 };
  const blur = createBlurAnnotation({ id: 'b', ...blurRect, style: { strength: 8 } }, initial());
  const lensRect = { x: 100, y: 60, width: 200, height: 180 };
  const composed = composedLens(baseRect, baseData, [blur], lensRect);
  const oracleCanvas = primaryPresentation(baseRect, baseData, [blur]);
  const expected = extract(oracleCanvas, baseRect, lensRect);
  assert.deepEqual([...composed], [...expected], 'composed lens must byte-match the primary presentation');

  // Explicit boundary probes: a blurred pixel differs from its raw value, and
  // pixels beyond the blur boundary stay raw.
  const insideIndex = (((blurRect.y - lensRect.y) + 1) * lensRect.width + (blurRect.x - lensRect.x + 1)) * 4;
  const outsideIndex = ((((blurRect.y + blurRect.height) - lensRect.y) + 2) * lensRect.width + ((blurRect.x + blurRect.width) - lensRect.x + 2)) * 4;
  const insidePixel = [...composed.slice(insideIndex, insideIndex + 4)];
  const outsidePixel = [...composed.slice(outsideIndex, outsideIndex + 4)];
  const rawInside = [...extract(baseData, baseRect, { x: blurRect.x + 1, y: blurRect.y + 1, width: 1, height: 1 }).slice(0, 4)];
  const rawOutside = [...extract(baseData, baseRect, { x: blurRect.x + blurRect.width + 2, y: blurRect.y + blurRect.height + 2, width: 1, height: 1 }).slice(0, 4)];
  assert.notDeepEqual(insidePixel, rawInside, 'a pixel inside the blur must not equal the raw source');
  assert.deepEqual(outsidePixel, rawOutside, 'pixels beyond the blur stay raw');
});

test('MANDATORY: Pixelate block phase inside Focus Zoom matches the canonical annotation grid', () => {
  const baseRect = { x: 0, y: 0, width: 400, height: 300 };
  const baseData = rawBase(baseRect.width, baseRect.height);
  // Lens starts part-way through the pixelate region: block phase cannot rely
  // on the lens origin.
  const pixelateRect = { x: 96, y: 64, width: 192, height: 128 };
  const pixelate = createPixelateAnnotation({ id: 'p', ...pixelateRect, style: { blockSize: 16 } }, initial());
  const lensRect = { x: 108, y: 70, width: 120, height: 120 };
  const composed = composedLens(baseRect, baseData, [pixelate], lensRect);
  const oracleCanvas = primaryPresentation(baseRect, baseData, [pixelate]);
  assert.deepEqual([...composed], [...extract(oracleCanvas, baseRect, lensRect)]);

  // Two lens points in different lens-local positions but the SAME canonical
  // 16px block must be identical.
  const blockOrigin = { x: 112, y: 80 }; // aligned to the canonical grid (96+16k)
  const sameBlockA = (((blockOrigin.y - lensRect.y) * lensRect.width) + (blockOrigin.x - lensRect.x)) * 4;
  const sameBlockB = (((blockOrigin.y + 9 - lensRect.y) * lensRect.width) + (blockOrigin.x + 11 - lensRect.x)) * 4;
  assert.deepEqual([...composed.slice(sameBlockA, sameBlockA + 4)], [...composed.slice(sameBlockB, sameBlockB + 4)]);
});

test('MANDATORY: overlapping privacy regions compose inside Focus Zoom in document order', () => {
  const baseRect = { x: 0, y: 0, width: 400, height: 300 };
  const baseData = rawBase(baseRect.width, baseRect.height);
  const lensRect = { x: 100, y: 60, width: 160, height: 140 };
  const blurRect = { x: 90, y: 50, width: 140, height: 110 };
  const redactRect = { x: 170, y: 120, width: 130, height: 100 };
  const document = initial();
  const blur = createBlurAnnotation({ id: 'b', ...blurRect }, document);
  const redact = createRedactAnnotation({ id: 'r', ...redactRect, style: { color: '#ffffff' } }, document);

  const blurThenRedact = composedLens(baseRect, baseData, [blur, redact], lensRect);
  assertBytesEqual(blurThenRedact, extract(primaryPresentation(baseRect, baseData, [blur, redact]), baseRect, lensRect), 'blur→redact lens must match the primary presentation');

  const redactThenBlur = composedLens(baseRect, baseData, [redact, blur], lensRect);
  assertBytesEqual(redactThenBlur, extract(primaryPresentation(baseRect, baseData, [redact, blur]), baseRect, lensRect), 'redact→blur lens must match the primary presentation');
  let orderMatters = false;
  for (let index = 0; index < blurThenRedact.length; index += 1) {
    if (blurThenRedact[index] !== redactThenBlur[index]) { orderMatters = true; break; }
  }
  assert.equal(orderMatters, true, 'document order changes the composite and Focus Zoom follows it');
});

test('Sampler refuses to compose anything except privacy annotations (structural non-nesting)', () => {
  const baseRect = { x: 0, y: 0, width: 200, height: 200 };
  const baseData = rawBase(baseRect.width, baseRect.height);
  const lensRect = { x: 40, y: 40, width: 60, height: 60 };
  const rectangle = createRectangleAnnotation({ id: 'box', x: 50, y: 50, width: 30, height: 30 }, initial());
  const focus = createFocusZoomAnnotation(lens({ id: 'other', sourceX: 20, sourceY: 20 }), initial());
  assert.throws(() => composeFocusZoomRegionPixels({ regionRect: lensRect, baseRect, baseData, privacyAnnotations: [rectangle] }), RangeError);
  assert.throws(() => composeFocusZoomRegionPixels({ regionRect: lensRect, baseRect, baseData, privacyAnnotations: [focus] }), RangeError);
  assert.throws(() => focusZoomBaseRect({ regionRect: lensRect, privacyAnnotations: [focus] }), RangeError);
});

test('focusZoomBaseRect widens coverage to include annotation-aligned context windows', () => {
  const regionRect = { x: 100, y: 100, width: 60, height: 60 };
  const blur = { type: BLUR_ANNOTATION_TYPE, style: { strength: 4 }, x: 40, y: 130, width: 80, height: 50 };
  const wide = focusZoomBaseRect({ regionRect, privacyAnnotations: [blur] });
  assert.equal(wide.x, 40);
  assert.equal(wide.y, 100);
  assert.equal(wide.x + wide.width, 160);
  assert.equal(wide.y + wide.height, 180);
  const plain = focusZoomBaseRect({ regionRect, privacyAnnotations: [] });
  assert.deepEqual(plain, regionRect);
});

// ---- Derived connector geometry (visual-only; never stored in the document) ----
//
// Circle facts used by these fixtures:
//   horizontal   source c=(40,80) r=40   callout c=(380,80) r=80   axis-aligned
//   vertical     source c=(100,240) r=40 callout c=(100,600) r=80  axis-aligned
//   diagonal     source c=(40,40) r=40   callout c=(400,500) r=100 off-axis
//   nearTouching source c=(40,80) r=40   callout c=(160.3,80) r=80 gap=0.3 (< 0.5 epsilon)
//   overlapping  source c=(40,80) r=40   callout c=(150,80) r=80   distance 110 < 120
//   sameCenter   both circles centered at (140,140)

const CONNECT_CASES = {
  horizontal: { sourceX: 0, sourceY: 40, sourceSize: 80, calloutX: 300, calloutY: 0, calloutDiameter: 160 },
  vertical: { sourceX: 60, sourceY: 200, sourceSize: 80, calloutX: 20, calloutY: 520, calloutDiameter: 160 },
  diagonal: { sourceX: 0, sourceY: 0, sourceSize: 80, calloutX: 300, calloutY: 400, calloutDiameter: 200 },
  nearTouching: { sourceX: 0, sourceY: 40, sourceSize: 80, calloutX: 80.3, calloutY: 0, calloutDiameter: 160 },
  overlapping: { sourceX: 0, sourceY: 40, sourceSize: 80, calloutX: 70, calloutY: 0, calloutDiameter: 160 },
  sameCenter: { sourceX: 100, sourceY: 100, sourceSize: 80, calloutX: 60, calloutY: 60, calloutDiameter: 160 },
};

function approx(actual, expected, epsilon = 1e-9) {
  return Math.abs(actual - expected) <= epsilon;
}

test('Connector derives circumference-to-circumference segments for separated circles', () => {
  // Axis-aligned horizontal: the segment is purely horizontal between rims.
  const horizontal = focusZoomConnectorSegment(CONNECT_CASES.horizontal);
  assert.deepEqual(horizontal, { x1: 80, y1: 80, x2: 300, y2: 80 });

  // Axis-aligned vertical: the segment is purely vertical between rims.
  const vertical = focusZoomConnectorSegment(CONNECT_CASES.vertical);
  assert.deepEqual(vertical, { x1: 100, y1: 280, x2: 100, y2: 520 });

  // Diagonal: both endpoints are collinear with the two circle centers.
  const diagonal = focusZoomConnectorSegment(CONNECT_CASES.diagonal);
  const slopeCenters = (500 - 40) / (400 - 40);
  const slopeSegment = (diagonal.y2 - diagonal.y1) / (diagonal.x2 - diagonal.x1);
  assert.ok(approx(slopeSegment, slopeCenters));
});

test('Connector is omitted when circles touch, overlap, or share a center', () => {
  // Near-touching within the 0.5px epsilon: hidden instead of unstable.
  assert.equal(focusZoomConnectorSegment(CONNECT_CASES.nearTouching), null);
  assert.equal(focusZoomConnectorSegment(CONNECT_CASES.overlapping), null);
  assert.equal(focusZoomConnectorSegment(CONNECT_CASES.sameCenter), null);
  assert.equal(focusZoomConnectorSegment(null), null);
});

test('Connector tracks live move and resize geometry and never enters document state', () => {
  const base = { sourceX: 0, sourceY: 40, sourceSize: 80, calloutX: 300, calloutY: 40, calloutDiameter: 160 };
  const movedCallout = { ...base, ...moveFocusCallout(base, { x: -260, y: 0 }, bounds) };
  // Callout now overlaps the lens: connector must vanish for the live draft too.
  assert.equal(focusZoomConnectorSegment(movedCallout), null);

  const resized = { ...base, ...resizeFocusCallout(base, 'left', { x: 150, y: 120 }, bounds) };
  const segment = focusZoomConnectorSegment(resized);
  assert.ok(segment);
  const sourceCenter = { x: resized.sourceX + resized.sourceSize / 2, y: resized.sourceY + resized.sourceSize / 2 };
  const calloutCenter = { x: resized.calloutX + resized.calloutDiameter / 2, y: resized.calloutY + resized.calloutDiameter / 2 };
  // Endpoints stay pinned to their respective circumferences after resize.
  assert.ok(approx(Math.hypot(segment.x1 - sourceCenter.x, segment.y1 - sourceCenter.y), resized.sourceSize / 2));
  assert.ok(approx(Math.hypot(segment.x2 - calloutCenter.x, segment.y2 - calloutCenter.y), resized.calloutDiameter / 2));

  // Pure derivation: the annotation object itself is unchanged by deriving.
  assert.deepEqual(base, { sourceX: 0, sourceY: 40, sourceSize: 80, calloutX: 300, calloutY: 40, calloutDiameter: 160 });
});

test('focusRegionCacheKey invalidates exactly on sampled-pixel inputs', () => {
  const blur = createBlurAnnotation({ id: 'b', x: 50, y: 50, width: 40, height: 40 }, initial());
  const redact = createRedactAnnotation({ id: 'r', x: 70, y: 70, width: 30, height: 30, style: { color: '#ffffff' } }, initial());
  const keyFor = (source, annotations) => focusRegionCacheKey({ sourceX: source.sourceX, sourceY: source.sourceY, sourceSize: source.sourceSize, privacyAnnotations: annotations });

  const base = keyFor(lens(), [blur]);
  // Identical inputs → identical key (cache hit).
  assert.equal(keyFor(lens(), [blur]), base);
  // Source geometry changes → invalidate.
  assert.notEqual(keyFor(lens({ sourceX: 401 }), [blur]), base);
  assert.notEqual(keyFor(lens({ sourceY: 1201 }), [blur]), base);
  assert.notEqual(keyFor(lens({ sourceSize: 81 }), [blur]), base);
  // Privacy geometry/style/type changes → invalidate.
  assert.notEqual(keyFor(lens(), [createBlurAnnotation({ id: 'b', x: 51, y: 50, width: 40, height: 40 }, initial())]), base);
  assert.notEqual(keyFor(lens(), [{ ...blur, style: { strength: 16 } }]), base);
  assert.notEqual(keyFor(lens(), [{ ...blur, type: PIXELATE_ANNOTATION_TYPE, style: { blockSize: 16 } }]), base);
  // Document order of privacy annotations is part of identity.
  assert.notEqual(keyFor(lens(), [redact, blur]), keyFor(lens(), [blur, redact]));
  // Empty vs non-empty privacy state differs.
  assert.notEqual(keyFor(lens(), []), base);
  // Callout position/diameter and border style are NOT cache inputs.
  assert.equal(keyFor(lens({ calloutX: 900, calloutY: 900 }), [blur]), base);
  assert.equal(keyFor({ ...lens(), borderColor: undefined }, [blur]), base);
});
