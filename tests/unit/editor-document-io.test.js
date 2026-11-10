import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createArrowAnnotation,
  createBlurAnnotation,
  createEditorDocument,
  createEllipseAnnotation,
  createFocusZoomAnnotation,
  createHighlightAnnotation,
  createLineAnnotation,
  createMarkerAnnotation,
  createPixelateAnnotation,
  createRectangleAnnotation,
  createRedactAnnotation,
  createTextAnnotation,
  withCropRect,
} from '../../src/preview/editor-document.js';
import { parseEditorDocument, serializeEditorDocument } from '../../src/preview/editor-document-io.js';
import { GUIDE_ERROR, GuideError } from '../../src/guide/guide-domain.js';

const WIDTH = 800;
const HEIGHT = 600;
const METADATA = { imageWidth: WIDTH, imageHeight: HEIGHT };

/** Build a document containing every Phase B annotation type exactly as the
 * editor commits them (through the real creators). */
function fullDocument() {
  let doc = createEditorDocument({ imageWidth: WIDTH, imageHeight: HEIGHT });
  doc = withCropRect(doc, { x: 0, y: 0, width: WIDTH, height: HEIGHT });
  const add = (annotation) => { doc = { ...doc, annotations: [...doc.annotations, annotation] }; };
  add(createRectangleAnnotation({ id: 'r1', x: 10, y: 10, width: 60, height: 50, style: { strokeColor: '#ef4444', fillMode: 'solid', fillColor: '#2563eb', strokeWidth: 4 } }, doc));
  add(createEllipseAnnotation({ id: 'e1', x: 90, y: 10, width: 60, height: 40, style: { strokeColor: '#22c55e', fillMode: 'none', fillColor: '#ef4444', strokeWidth: 2 } }, doc));
  add(createLineAnnotation({ id: 'l1', x1: 100, y1: 100, x2: 160, y2: 140, style: { color: '#f97316', strokeWidth: 6 } }, doc));
  add(createArrowAnnotation({ id: 'a1', x1: 10, y1: 200, x2: 90, y2: 260, style: { color: '#8b5cf6', strokeWidth: 4 } }, doc));
  add(createHighlightAnnotation({ id: 'h1', x: 120, y: 300, width: 80, height: 30, style: { color: '#facc15', opacity: 0.36 } }, doc));
  add(createMarkerAnnotation({ id: 'm1', x: 60, y: 400, number: 2, style: { color: '#111827' } }, doc));
  add(createTextAnnotation({ id: 't1', x: 200, y: 50, width: 120, height: 60, text: 'Hello guide', style: { ...JSON.parse(JSON.stringify({ lineHeight: 1.25, fontWeight: 600 })), fontFamily: 'Arial', fontSize: 16, color: '#111827' } }, doc));
  add(createBlurAnnotation({ id: 'b1', x: 0, y: 480, width: 30, height: 30, style: { strength: 12 } }, doc));
  add(createPixelateAnnotation({ id: 'p1', x: 40, y: 480, width: 24, height: 24, style: { blockSize: 8 } }, doc));
  add(createRedactAnnotation({ id: 'x1', x: 400, y: 400, width: 20, height: 20, style: { color: '#000000' } }, doc));
  add(createFocusZoomAnnotation({ id: 'f1', sourceX: 500, sourceY: 100, sourceSize: 40, calloutX: 600, calloutY: 100, calloutDiameter: 80, style: { borderColor: '#2563eb', strokeWidth: 4 } }, doc));
  return doc;
}

function expectCorrupt(fn, detail) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof GuideError);
    assert.equal(error.code, GUIDE_ERROR.INVALID_DOCUMENT);
    if (detail) assert.match(error.message, new RegExp(detail));
    return true;
  });
}

test('serialize → parse roundtrips a document containing every annotation type exactly', () => {
  const doc = fullDocument();
  const serialized = serializeEditorDocument(doc);
  const parsed = parseEditorDocument(serialized, METADATA);
  assert.deepEqual(serializeEditorDocument(parsed), serialized);
  assert.equal(parsed.imageWidth, WIDTH);
  assert.equal(parsed.imageHeight, HEIGHT);
  assert.deepEqual(parsed.cropRect, { x: 0, y: 0, width: WIDTH, height: HEIGHT });
  assert.equal(parsed.annotations.length, doc.annotations.length);
  for (const [index, annotation] of parsed.annotations.entries()) {
    assert.deepEqual({ ...annotation, style: { ...annotation.style } }, { ...doc.annotations[index], style: { ...doc.annotations[index].style } });
    assert.equal(Object.isFrozen(annotation), true);
  }
  assert.equal(Object.isFrozen(parsed), true);
  assert.equal(Object.isFrozen(parsed.annotations), true);
});

test('serialize output is plain JSON-safe data with no live references', () => {
  const doc = fullDocument();
  const serialized = serializeEditorDocument(doc);
  assert.equal(JSON.parse(JSON.stringify(serialized)).annotations.length, doc.annotations.length);
  serialized.annotations[0].x = -999;
  assert.equal(doc.annotations[0].x, 10);
});

test('parse rejects unknown shapes, extra fields, and non-integer geometry without repair', () => {
  const serialized = serializeEditorDocument(fullDocument());
  expectCorrupt(() => parseEditorDocument({ ...serialized, unexpected: 1 }, METADATA), 'canonical schema');
  expectCorrupt(() => parseEditorDocument({ ...serialized, imageWidth: 799 }, METADATA), 'do not match the saved screenshot');
  expectCorrupt(() => parseEditorDocument({ ...serialized, imageWidth: 800.5 }, METADATA), 'positive integers');
  const missingField = structuredClone(serialized);
  delete missingField.annotations[0].width;
  expectCorrupt(() => parseEditorDocument(missingField), 'do not match the canonical schema');
  const extraField = structuredClone(serialized);
  extraField.annotations[0].note = 'sneaky';
  expectCorrupt(() => parseEditorDocument(extraField), 'canonical schema');
  const fractional = structuredClone(serialized);
  fractional.annotations[0].x = 10.5;
  expectCorrupt(() => parseEditorDocument(fractional), 'integer');
  const outside = structuredClone(serialized);
  outside.annotations[0].x = WIDTH - 5;
  expectCorrupt(() => parseEditorDocument(outside), 'escapes the source image bounds');
  const tooSmall = structuredClone(serialized);
  tooSmall.annotations[0].width = 4;
  expectCorrupt(() => parseEditorDocument(tooSmall), 'minimum');
});

test('parse rejects non-canonical style values instead of silently falling back', () => {
  const serialized = serializeEditorDocument(fullDocument());
  const byId = (index) => structuredClone(serialized).annotations[index];
  const patchAndReject = (index, changes, detail) => {
    const broken = structuredClone(serialized);
    Object.assign(broken.annotations[index].style, changes);
    expectCorrupt(() => parseEditorDocument(broken), detail);
  };
  // rectangle style: off-palette color must NOT fall back to a default.
  patchAndReject(0, { strokeColor: '#ff0000' }, 'canonical palette');
  patchAndReject(0, { strokeWidth: 0 }, 'canonical stroke width');
  patchAndReject(0, { strokeWidth: 33 }, 'canonical stroke width');
  patchAndReject(0, { strokeWidth: 2.5 }, 'canonical stroke width');
  patchAndReject(0, { fillMode: 'stripes' }, 'fillMode');
  // line color off-palette.
  patchAndReject(2, { color: 'red' }, 'canonical palette');
  // highlight opacity deviates from the fixed alpha.
  patchAndReject(4, { opacity: 0.5 }, 'fixed canonical alpha');
  // marker text/contrast mismatch and radius tampering.
  patchAndReject(5, { text: '#111827' }, 'deterministic contrast rule');
  patchAndReject(5, { radius: 24 }, 'fixed canonical radius');
  // text typography off the canonical sets.
  patchAndReject(6, { fontFamily: 'Comic Sans MS' }, 'canonical');
  patchAndReject(6, { fontSize: 33.5 }, 'canonical');
  patchAndReject(6, { fontSize: 7 }, 'canonical');
  patchAndReject(6, { fontSize: 257 }, 'canonical');
  patchAndReject(6, { lineHeight: 1.4 }, 'fixed canonical');
  patchAndReject(6, { fontWeight: 700 }, 'fixed canonical');
  // privacy styles.
  patchAndReject(7, { strength: 7 }, 'canonical');
  patchAndReject(8, { blockSize: 10 }, 'canonical');
  patchAndReject(9, { color: '#123456' }, 'canonical');
  // focus zoom style.
  patchAndReject(10, { borderColor: '#00ff00' }, 'canonical palette');
  // an unsupported style value in a never-persisted position is still caught
  const byIdDirect = byId(0);
  assert.equal(byIdDirect.style.strokeColor, '#ef4444');
});

test('parse rejects corrupt privacy and Focus Zoom geometry without reinterpretation', () => {
  const serialized = serializeEditorDocument(fullDocument());
  const patchAndReject = (index, changes, detail) => {
    const broken = structuredClone(serialized);
    Object.assign(broken.annotations[index], changes);
    expectCorrupt(() => parseEditorDocument(broken), detail);
  };
  // Redact shifted so it escapes the image: must fail, never be clamped back.
  patchAndReject(9, { x: WIDTH - 10, width: 20 }, 'escapes the source image bounds');
  // Blur replaced by a Focus Zoom type swap for an id that stays.
  const swapped = structuredClone(serialized);
  swapped.annotations[7] = { ...swapped.annotations[7], type: 'focus-zoom' };
  expectCorrupt(() => parseEditorDocument(swapped), 'canonical schema');
  // Focus Zoom lens below the committed minimum size.
  patchAndReject(10, { sourceSize: 10 }, 'minimum size');
  // Focus Zoom magnification outside the derived range.
  patchAndReject(10, { sourceSize: 200, calloutDiameter: 48 }, 'canonical range');
  // Marker pushed so its radius would leave the image.
  patchAndReject(5, { x: WIDTH - 5 }, 'escapes the source image bounds');
  // Marker number invalid.
  patchAndReject(5, { number: 0 }, 'positive integer');
  // Text content emptied.
  patchAndReject(6, { text: '   ' }, 'non-whitespace');
  // Text width below the committed minimum.
  patchAndReject(6, { width: 40 }, 'minimum width');
  // Crop outside bounds and non-integer crop.
  const badCrop = structuredClone(serialized);
  badCrop.cropRect = { x: 0, y: 0, width: WIDTH + 1, height: HEIGHT };
  expectCorrupt(() => parseEditorDocument(badCrop), 'bounds');
  const fractionalCrop = structuredClone(serialized);
  fractionalCrop.cropRect = { x: 0.5, y: 0, width: 10, height: 10 };
  expectCorrupt(() => parseEditorDocument(fractionalCrop), 'integer');
});

test('parse never performs the metric-dependent Text height repair and rejects duplicate ids', () => {
  const doc = fullDocument();
  const serialized = serializeEditorDocument(doc);
  // The stored Text height (60) is far above any computed minimum; more
  // importantly an arbitrary positive height within bounds must be preserved
  // verbatim — the parser must not up-clamp or down-clamp it.
  const smallHeight = structuredClone(serialized);
  smallHeight.annotations[6].height = 21;
  const parsed = parseEditorDocument(smallHeight, METADATA);
  const text = parsed.annotations.find((annotation) => annotation.id === 't1');
  assert.equal(text.height, 21);
  const duplicates = structuredClone(serialized);
  duplicates.annotations[1].id = duplicates.annotations[0].id;
  expectCorrupt(() => parseEditorDocument(duplicates), 'duplicate annotation id');
});

test('malformed containers fail with the typed corruption error', () => {
  expectCorrupt(() => parseEditorDocument(null), 'must be an object');
  expectCorrupt(() => parseEditorDocument('nonsense'), 'must be an object');
  expectCorrupt(() => parseEditorDocument({ imageWidth: 10, imageHeight: 10, cropRect: null, annotations: 'nope' }), 'must be an array');
  expectCorrupt(() => parseEditorDocument({ imageWidth: 10, imageHeight: 10, cropRect: {}, annotations: [] }), 'canonical schema');
  expectCorrupt(() => parseEditorDocument({ imageWidth: 10, imageHeight: 10, cropRect: null, annotations: [null] }), 'must be an object');
  expectCorrupt(() => serializeEditorDocument(null), 'required');
  expectCorrupt(() => serializeEditorDocument({ imageWidth: 10, imageHeight: 10 }), 'canonical schema');
});

test('a pristine serialized document parses back pristine', () => {
  const doc = createEditorDocument({ imageWidth: 320, imageHeight: 240 });
  const parsed = parseEditorDocument(serializeEditorDocument(doc), { imageWidth: 320, imageHeight: 240 });
  assert.equal(parsed.cropRect, null);
  assert.equal(parsed.annotations.length, 0);
});
