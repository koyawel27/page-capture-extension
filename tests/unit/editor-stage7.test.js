import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createEditorDocument,
  createRectangleAnnotation,
  createEllipseAnnotation,
  createLineAnnotation,
  createArrowAnnotation,
  withCropRect,
  withAddedAnnotation,
  withUpdatedAnnotation,
  withoutAnnotation,
  normalizeAnnotationStyle,
  DEFAULT_ELLIPSE_STYLE,
  DEFAULT_LINE_STYLE,
  ELLIPSE_ANNOTATION_TYPE,
  LINE_ANNOTATION_TYPE,
  MIN_ELLIPSE_SIZE,
  MIN_LINE_LENGTH,
} from '../../src/preview/editor-document.js';
import { createToolDefaults, toolDefaultFor, withToolDefault } from '../../src/preview/editor-tool-defaults.js';
import { createDocumentHistory, currentDocument, commitDocument, undoDocument, redoDocument } from '../../src/preview/editor-history.js';
import {
  createImageViewportTransform,
  sourcePointFromViewport,
  moveLine,
  moveLineEndpoint,
  finalizeLine,
  isLineValid,
  moveSourceRect,
  resizeSourceRect,
  annotationBounds,
} from '../../src/preview/editor-geometry.js';
import { renderEditorExport } from '../../src/preview/editor-export.js';

const bounds = { width: 1600, height: 30000 };

function initialDocument() {
  return createEditorDocument({ imageWidth: bounds.width, imageHeight: bounds.height });
}

test('Stage 7 Line stores immutable source endpoints and rejects accidental gestures', () => {
  const document = initialDocument();
  assert.throws(() => createLineAnnotation({ id: 'tiny', x1: 20, y1: 20, x2: 20 + MIN_LINE_LENGTH - 1, y2: 20 }, document), RangeError);
  assert.throws(() => createLineAnnotation({ id: 'outside', x1: -1, y1: 20, x2: 200, y2: 300 }, document), RangeError);
  const line = createLineAnnotation({ id: 'line-1', x1: 1400, y1: 28000, x2: 200, y2: 700 }, document);
  assert.deepEqual(line, {
    id: 'line-1', type: LINE_ANNOTATION_TYPE, x1: 1400, y1: 28000, x2: 200, y2: 700,
    style: { ...DEFAULT_LINE_STYLE },
  });
  assert.equal(Object.isFrozen(line), true);
  assert.equal(Object.isFrozen(line.style), true);
});

test('Stage 7 Line move and endpoint edits use immutable source geometry and crop bounds', () => {
  const line = { type: LINE_ANNOTATION_TYPE, x1: 200, y1: 400, x2: 700, y2: 800, style: { strokeWidth: 4 } };
  const crop = { x: 100, y: 300, width: 800, height: 900 };
  assert.deepEqual(moveLine(line, { x: 120.5, y: 80.25 }, crop, { round: false }), { x1: 320.5, y1: 480.25, x2: 820.5, y2: 880.25 });
  assert.deepEqual(moveLine(line, { x: -999, y: 9999 }, crop), { x1: 100, y1: 800, x2: 600, y2: 1200 });
  assert.deepEqual(moveLineEndpoint(line, 'start', { x: -20, y: 9999 }, crop), { x1: 100, y1: 1200, x2: 700, y2: 800 });
  assert.deepEqual(moveLineEndpoint(line, 'end', { x: 899.6, y: 301.2 }, crop, { round: false }), { x1: 200, y1: 400, x2: 899.6, y2: 301.2 });
  assert.deepEqual(finalizeLine({ ...line, x1: 200.49, y1: 400.51, x2: 700.51, y2: 799.49 }, bounds), { x1: 200, y1: 401, x2: 701, y2: 799 });
  assert.equal(isLineValid({ ...line, x1: 200, y1: 400, x2: 204, y2: 404 }, bounds), false);
});

test('Stage 7 Line source mapping remains stable at Fit, 100%, 125%, and tall crop offsets', () => {
  const transform = createImageViewportTransform({ zoom: 1.25, offsetX: 15.5, offsetY: 25.25 });
  const local = sourcePointFromViewport({ x: 15.5 + 320.25 * 1.25, y: 25.25 + 620.5 * 1.25 }, transform, { width: 900, height: 1600 }, { round: false });
  assert.ok(Math.abs(local.x - 320.25) < 1e-9);
  assert.ok(Math.abs(local.y - 620.5) < 1e-9);
  assert.deepEqual({ x: local.x + 200, y: local.y + 24000 }, { x: 520.25, y: 24620.5 });
});

test('Stage 7 Ellipse reuses the source-pixel bounding-box model in every drag direction', () => {
  const document = initialDocument();
  assert.throws(() => createEllipseAnnotation({ id: 'tiny', x: 20, y: 20, width: MIN_ELLIPSE_SIZE - 1, height: 40 }, document), RangeError);
  assert.throws(() => createEllipseAnnotation({ id: 'outside', x: 1590, y: 20, width: 40, height: 40 }, document), RangeError);
  const ellipse = createEllipseAnnotation({ id: 'ellipse-1', x: 400, y: 1200, width: 600, height: 240 }, document);
  assert.equal(ellipse.type, ELLIPSE_ANNOTATION_TYPE);
  assert.deepEqual(ellipse.style, DEFAULT_ELLIPSE_STYLE);
  assert.deepEqual(annotationBounds(ellipse), { x: 400, y: 1200, width: 600, height: 240 });
  assert.deepEqual(resizeSourceRect(ellipse, 'top-left', { x: 200, y: 900 }, bounds), { x: 200, y: 900, width: 800, height: 540 });
  assert.deepEqual(resizeSourceRect(ellipse, 'right', { x: 1400, y: 0 }, bounds), { x: 400, y: 1200, width: 1000, height: 240 });
  assert.deepEqual(moveSourceRect(ellipse, { x: -9999, y: 99999 }, bounds), { x: 0, y: 29760, width: 600, height: 240 });
});

test('Stage 7 Line and Ellipse styles/defaults are independent and canonical', () => {
  assert.deepEqual(normalizeAnnotationStyle(LINE_ANNOTATION_TYPE, { color: '#2563EB', strokeWidth: 6 }), { color: '#2563eb', strokeWidth: 6 });
  assert.deepEqual(normalizeAnnotationStyle(ELLIPSE_ANNOTATION_TYPE, { strokeColor: '#8B5CF6', fillMode: 'solid', fillColor: '#facc15', strokeWidth: 8 }), { strokeColor: '#8b5cf6', fillMode: 'solid', fillColor: '#facc15', strokeWidth: 8 });
  assert.deepEqual(normalizeAnnotationStyle(LINE_ANNOTATION_TYPE, { color: 'pink', strokeWidth: 0 }), { ...DEFAULT_LINE_STYLE });
  assert.deepEqual(normalizeAnnotationStyle(LINE_ANNOTATION_TYPE, { color: '#1e3a8a', strokeWidth: 3 }), { color: '#1e3a8a', strokeWidth: 3 });
  assert.deepEqual(normalizeAnnotationStyle(ELLIPSE_ANNOTATION_TYPE, { fillMode: 'gradient' }), { ...DEFAULT_ELLIPSE_STYLE });
  const defaults = createToolDefaults();
  const lineDefaults = withToolDefault(defaults, LINE_ANNOTATION_TYPE, { color: '#2563eb', strokeWidth: 6 });
  const ellipseDefaults = withToolDefault(lineDefaults, ELLIPSE_ANNOTATION_TYPE, { strokeColor: '#22c55e', fillMode: 'solid', fillColor: '#facc15', strokeWidth: 8 });
  assert.deepEqual(toolDefaultFor(ellipseDefaults, LINE_ANNOTATION_TYPE), { color: '#2563eb', strokeWidth: 6 });
  assert.deepEqual(toolDefaultFor(ellipseDefaults, ELLIPSE_ANNOTATION_TYPE), { strokeColor: '#22c55e', fillMode: 'solid', fillColor: '#facc15', strokeWidth: 8 });
  assert.deepEqual(toolDefaultFor(ellipseDefaults, 'arrow'), { color: '#ef4444', strokeWidth: 4 });
});

test('Stage 7 mixed shape history records Line move/endpoint, Ellipse resize/style, and divergent redo exactly', () => {
  const initial = initialDocument();
  const rectangle = withAddedAnnotation(initial, createRectangleAnnotation({ id: 'r', x: 40, y: 40, width: 160, height: 120 }, initial));
  const ellipse = withAddedAnnotation(rectangle, createEllipseAnnotation({ id: 'e', x: 300, y: 300, width: 220, height: 140 }, rectangle));
  const line = withAddedAnnotation(ellipse, createLineAnnotation({ id: 'l', x1: 600, y1: 500, x2: 900, y2: 700 }, ellipse));
  const movedLine = withUpdatedAnnotation(line, 'l', moveLine(line.annotations[2], { x: 50, y: 75 }, bounds));
  const resizedEllipse = withUpdatedAnnotation(movedLine, 'e', resizeSourceRect(movedLine.annotations[1], 'bottom-right', { x: 600, y: 600 }, bounds));
  const styledLine = withUpdatedAnnotation(resizedEllipse, 'l', { style: { color: '#2563eb' } });
  const deletedRectangle = withoutAnnotation(styledLine, 'r');
  let history = createDocumentHistory(initial);
  for (const snapshot of [rectangle, ellipse, line, movedLine, resizedEllipse, styledLine, deletedRectangle]) history = commitDocument(history, snapshot);
  assert.deepEqual(currentDocument(history).annotations.map((annotation) => annotation.type), [ELLIPSE_ANNOTATION_TYPE, LINE_ANNOTATION_TYPE]);
  history = undoDocument(history);
  assert.equal(currentDocument(history).annotations.find((annotation) => annotation.id === 'r').type, 'rectangle');
  history = undoDocument(history);
  assert.equal(currentDocument(history).annotations.find((annotation) => annotation.id === 'l').style.color, '#ef4444');
  history = redoDocument(history);
  assert.equal(currentDocument(history).annotations.find((annotation) => annotation.id === 'l').style.color, '#2563eb');
  const divergent = withUpdatedAnnotation(currentDocument(history), 'e', { style: { fillMode: 'solid', fillColor: '#facc15' } });
  history = commitDocument(history, divergent);
  assert.equal(history.index, history.entries.length - 1);
  assert.equal(currentDocument(redoDocument(history)).annotations.find((annotation) => annotation.id === 'e').style.fillMode, 'solid');
});

test('Stage 7 Crop preserves Line and Ellipse source geometry and shared export boundary', () => {
  const initial = initialDocument();
  const withEllipse = withAddedAnnotation(initial, createEllipseAnnotation({ id: 'e', x: 400, y: 4000, width: 500, height: 300, style: { fillMode: 'solid', fillColor: '#facc15' } }, initial));
  const mixed = withAddedAnnotation(withEllipse, createLineAnnotation({ id: 'l', x1: 300, y1: 4200, x2: 900, y2: 4400, style: { color: '#2563eb', strokeWidth: 6 } }, withEllipse));
  const cropped = withCropRect(mixed, { x: 200, y: 3900, width: 900, height: 800 });
  assert.deepEqual(cropped.annotations, mixed.annotations);
  let received = null;
  const result = renderEditorExport({ document: cropped, originalDataUrl: 'data:image/png;base64,AAAA', renderEditedDocument: ({ document }) => { received = document; return { dataUrl: 'data:image/png;base64,STAGE7', rendered: true }; } });
  assert.deepEqual(received.annotations.map((annotation) => annotation.type), [ELLIPSE_ANNOTATION_TYPE, LINE_ANNOTATION_TYPE]);
  assert.deepEqual(result, { dataUrl: 'data:image/png;base64,STAGE7', rendered: true });
});
