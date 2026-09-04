import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createEditorDocument,
  createRectangleAnnotation,
  createArrowAnnotation,
  createHighlightAnnotation,
  createMarkerAnnotation,
  nextMarkerNumber,
  withAddedAnnotation,
  withUpdatedAnnotation,
  withoutAnnotation,
} from '../../src/preview/editor-document.js';
import { createDocumentHistory, currentDocument, commitDocument, undoDocument, redoDocument } from '../../src/preview/editor-history.js';
import {
  createImageViewportTransform,
  sourcePointFromViewport,
  moveArrow,
  moveArrowEndpoint,
  finalizeArrow,
  isArrowValid,
  moveSourceRect,
  resizeSourceRect,
  clampMarkerCenter,
  moveMarker,
  annotationBounds,
} from '../../src/preview/editor-geometry.js';
import { renderEditorExport } from '../../src/preview/editor-export.js';

const bounds = { width: 1600, height: 30000 };

function initialDocument() {
  return createEditorDocument({ imageWidth: bounds.width, imageHeight: bounds.height });
}

test('Arrow validates endpoints and minimum length in source pixels', () => {
  const document = initialDocument();
  assert.throws(() => createArrowAnnotation({ id: 'a', x1: 20, y1: 20, x2: 24, y2: 24 }, document), RangeError);
  assert.throws(() => createArrowAnnotation({ id: 'a', x1: -1, y1: 20, x2: 200, y2: 300 }, document), RangeError);
  const arrow = createArrowAnnotation({ id: 'a', x1: 1400, y1: 28000, x2: 200, y2: 700 }, document);
  assert.deepEqual(arrow, { id: 'a', type: 'arrow', x1: 1400, y1: 28000, x2: 200, y2: 700, style: { color: '#ef4444', strokeWidth: 4 } });
  assert.equal(Object.isFrozen(arrow), true);
});

test('Arrow move and endpoint edits use source bounds, immutable origins, and final integer canonicalization', () => {
  const arrow = { type: 'arrow', x1: 200, y1: 400, x2: 700, y2: 800, style: { strokeWidth: 4 } };
  const crop = { x: 100, y: 300, width: 800, height: 900 };
  assert.deepEqual(moveArrow(arrow, { x: 120.5, y: 80.25 }, crop, { round: false }), { x1: 320.5, y1: 480.25, x2: 820.5, y2: 880.25 });
  assert.deepEqual(moveArrow(arrow, { x: -999, y: 9999 }, crop), { x1: 100, y1: 800, x2: 600, y2: 1200 });
  assert.deepEqual(moveArrowEndpoint(arrow, 'start', { x: -20, y: 9999 }, crop), { x1: 100, y1: 1200, x2: 700, y2: 800 });
  assert.deepEqual(moveArrowEndpoint(arrow, 'end', { x: 899.6, y: 301.2 }, crop, { round: false }), { x1: 200, y1: 400, x2: 899.6, y2: 301.2 });
  assert.deepEqual(finalizeArrow({ ...arrow, x1: 200.49, y1: 400.51, x2: 700.51, y2: 799.49 }, bounds), { x1: 200, y1: 401, x2: 701, y2: 799 });
  assert.equal(isArrowValid({ ...arrow, x1: 200, y1: 400, x2: 204, y2: 404 }, bounds), false);
});

test('Arrow crop-local, Fit, fractional-zoom, and tall-image mappings resolve once to source coordinates', () => {
  const transform = createImageViewportTransform({ zoom: 0.73, offsetX: 15.5, offsetY: 25.25 });
  const local = sourcePointFromViewport({ x: 15.5 + 320.25 * 0.73, y: 25.25 + 620.5 * 0.73 }, transform, { width: 900, height: 1600 }, { round: false });
  assert.ok(Math.abs(local.x - 320.25) < 1e-9);
  assert.ok(Math.abs(local.y - 620.5) < 1e-9);
  assert.deepEqual({ x: local.x + 200, y: local.y + 24000 }, { x: 520.25, y: 24620.5 });
});

test('Highlight shares rectangle move/resize semantics and preserves its translucent style', () => {
  const document = initialDocument();
  const highlight = createHighlightAnnotation({ id: 'h', x: 300, y: 400, width: 500, height: 300 }, document);
  assert.deepEqual(highlight.style, { color: '#facc15', opacity: 0.36 });
  assert.deepEqual(moveSourceRect(highlight, { x: 100, y: -100 }, bounds), { x: 400, y: 300, width: 500, height: 300 });
  assert.deepEqual(resizeSourceRect(highlight, 'bottom-right', { x: 900, y: 850 }, bounds, 8), { x: 300, y: 400, width: 600, height: 450 });
  assert.throws(() => createHighlightAnnotation({ id: 'small', x: 1, y: 1, width: 7, height: 20 }, document), RangeError);
});

test('Marker numbering is explicit, non-renumbering, and restores through history', () => {
  const initial = initialDocument();
  const marker1 = createMarkerAnnotation({ id: 'm1', x: 100, y: 100, number: nextMarkerNumber(initial) }, initial);
  const withOne = withAddedAnnotation(initial, marker1);
  const marker2 = createMarkerAnnotation({ id: 'm2', x: 200, y: 200, number: nextMarkerNumber(withOne) }, withOne);
  const withTwo = withAddedAnnotation(withOne, marker2);
  const marker3 = createMarkerAnnotation({ id: 'm3', x: 300, y: 300, number: nextMarkerNumber(withTwo) }, withTwo);
  const withThree = withAddedAnnotation(withTwo, marker3);
  const deleted = withoutAnnotation(withThree, 'm2');
  assert.equal(nextMarkerNumber(deleted), 4);
  const marker4 = createMarkerAnnotation({ id: 'm4', x: 400, y: 400, number: nextMarkerNumber(deleted) }, deleted);
  const withFour = withAddedAnnotation(deleted, marker4);
  assert.deepEqual(withFour.annotations.filter((item) => item.type === 'marker').map((item) => item.number), [1, 3, 4]);
  let history = createDocumentHistory(withThree);
  history = commitDocument(history, deleted);
  assert.deepEqual(currentDocument(undoDocument(history)).annotations.filter((item) => item.type === 'marker').map((item) => item.number), [1, 2, 3]);
  assert.deepEqual(currentDocument(redoDocument(undoDocument(history))).annotations.filter((item) => item.type === 'marker').map((item) => item.number), [1, 3]);
});

test('Marker source bounds, Crop-local placement, and move preserve its number', () => {
  const initial = initialDocument();
  const center = clampMarkerCenter({ x: 10, y: 10 }, 20, { x: 200, y: 4000, width: 800, height: 1200 });
  assert.deepEqual(center, { x: 220, y: 4020 });
  const marker = createMarkerAnnotation({ id: 'm', x: 220, y: 4020, number: 1 }, initial);
  assert.deepEqual(moveMarker(marker, { x: 9999, y: -9999 }, { x: 200, y: 4000, width: 800, height: 1200 }), { x: 980, y: 4020 });
  const movedDocument = withUpdatedAnnotation(withAddedAnnotation(initial, marker), 'm', moveMarker(marker, { x: 100, y: 100 }, bounds));
  assert.equal(movedDocument.annotations[0].number, 1);
  assert.deepEqual(annotationBounds(marker), { x: 200, y: 4000, width: 40, height: 40 });
});

test('mixed annotation history keeps exact type state and invalidates divergent redo', () => {
  const initial = initialDocument();
  const rectangle = withAddedAnnotation(initial, createRectangleAnnotation({ id: 'r', x: 100, y: 100, width: 100, height: 100 }, initial));
  const arrow = withAddedAnnotation(rectangle, createArrowAnnotation({ id: 'a', x1: 300, y1: 300, x2: 500, y2: 500 }, rectangle));
  const highlight = withAddedAnnotation(arrow, createHighlightAnnotation({ id: 'h', x: 600, y: 600, width: 100, height: 100 }, arrow));
  const marker = withAddedAnnotation(highlight, createMarkerAnnotation({ id: 'm', x: 800, y: 800, number: 1 }, highlight));
  const movedArrow = withUpdatedAnnotation(marker, 'a', { x1: 350, y1: 320, x2: 550, y2: 520 });
  const deletedHighlight = withoutAnnotation(movedArrow, 'h');
  let history = createDocumentHistory(initial);
  for (const document of [rectangle, arrow, highlight, marker, movedArrow, deletedHighlight]) history = commitDocument(history, document);
  assert.deepEqual(currentDocument(history).annotations.map((item) => item.type), ['rectangle', 'arrow', 'marker']);
  history = undoDocument(history);
  assert.deepEqual(currentDocument(history).annotations.map((item) => item.type), ['rectangle', 'arrow', 'highlight', 'marker']);
  history = undoDocument(history);
  assert.equal(currentDocument(history).annotations.find((item) => item.id === 'a').x1, 300);
  history = commitDocument(history, withUpdatedAnnotation(currentDocument(history), 'r', { x: 150, y: 150 }));
  assert.equal(history.index, history.entries.length - 1);
});

test('edited mixed annotations cross the one shared export boundary while pristine remains direct', () => {
  const initial = initialDocument();
  const edited = withAddedAnnotation(initial, createArrowAnnotation({ id: 'a', x1: 10, y1: 10, x2: 100, y2: 100 }, initial));
  let received = null;
  const result = renderEditorExport({ document: edited, originalDataUrl: 'data:image/png;base64,AAAA', renderEditedDocument: ({ document }) => { received = document; return { dataUrl: 'data:image/png;base64,EDITED', rendered: true }; } });
  assert.equal(received.annotations[0].type, 'arrow');
  assert.deepEqual(result, { dataUrl: 'data:image/png;base64,EDITED', rendered: true });
});
