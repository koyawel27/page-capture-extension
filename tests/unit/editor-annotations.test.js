import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createEditorDocument,
  withCropRect,
  createRectangleAnnotation,
  withAddedAnnotation,
  withUpdatedAnnotation,
  withoutAnnotation,
  isDocumentPristine,
} from '../../src/preview/editor-document.js';
import { createDocumentHistory, currentDocument, commitDocument, undoDocument, redoDocument } from '../../src/preview/editor-history.js';
import { createEditorViewState, withActiveTool, withCustomZoom, withSelectionId } from '../../src/preview/editor-view-state.js';
import {
  createImageViewportTransform,
  sourcePointFromViewport,
  normalizeSourceRect,
  finalizeSourceRect,
  isSourceRectValid,
  moveSourceRect,
  resizeSourceRect,
} from '../../src/preview/editor-geometry.js';
import { renderEditorExport } from '../../src/preview/editor-export.js';

const bounds = { width: 1440, height: 30000 };

function docWithRectangle(rect = { id: 'ann-1', x: 400, y: 1200, width: 600, height: 240 }) {
  const document = createEditorDocument({ imageWidth: bounds.width, imageHeight: bounds.height });
  return withAddedAnnotation(document, createRectangleAnnotation(rect, document));
}

test('rectangle normalization supports reverse drags and source bounds', () => {
  assert.deepEqual(normalizeSourceRect({ x: 900, y: 26000 }, { x: 400, y: 1200 }, bounds), {
    x: 400, y: 1200, width: 500, height: 24800,
  });
  assert.deepEqual(normalizeSourceRect({ x: -20, y: -10 }, { x: 2000, y: 40000 }, bounds), {
    x: 0, y: 0, width: 1440, height: 30000,
  });
});

test('rectangle move and representative resize handles clamp at all source edges', () => {
  const start = { x: 20, y: 20, width: 300, height: 240 };
  assert.deepEqual(moveSourceRect(start, { x: -999, y: -999 }, bounds), { x: 0, y: 0, width: 300, height: 240 });
  assert.deepEqual(moveSourceRect(start, { x: 9999, y: 99999 }, bounds), { x: 1140, y: 29760, width: 300, height: 240 });
  assert.deepEqual(resizeSourceRect({ x: 100, y: 100, width: 300, height: 300 }, 'top-left', { x: -50, y: -30 }, bounds, 8), {
    x: 0, y: 0, width: 400, height: 400,
  });
  assert.deepEqual(resizeSourceRect({ x: 100, y: 100, width: 300, height: 300 }, 'right', { x: 9000, y: 0 }, bounds, 8), {
    x: 100, y: 100, width: 1340, height: 300,
  });
  assert.deepEqual(resizeSourceRect({ x: 100, y: 29600, width: 300, height: 300 }, 'bottom', { x: 0, y: 40000 }, bounds, 8), {
    x: 100, y: 29600, width: 300, height: 400,
  });
});

test('near-zero rectangle gestures are not valid document annotations', () => {
  const tiny = normalizeSourceRect({ x: 100, y: 100 }, { x: 106, y: 107 }, bounds);
  assert.equal(isSourceRectValid(tiny, bounds, 8), false);
  assert.throws(() => createRectangleAnnotation({ id: 'tiny', ...tiny }, createEditorDocument({ imageWidth: bounds.width, imageHeight: bounds.height })), RangeError);
});

test('identity and fractional zoom preserve stable original-source coordinates', () => {
  const identity = sourcePointFromViewport({ x: 321, y: 9876 }, createImageViewportTransform({ zoom: 1 }), bounds);
  assert.deepEqual(identity, { x: 321, y: 9876 });
  for (const zoom of [0.75, 1.25, 1.5, 2]) {
    const local = sourcePointFromViewport({ x: 100 * zoom, y: 500 * zoom }, createImageViewportTransform({ zoom }), { width: 900, height: 1600 });
    assert.deepEqual(local, { x: 100, y: 500 });
    // Crop-local display geometry is translated once at the presentation boundary.
    assert.deepEqual({ x: local.x + 200, y: local.y + 4000 }, { x: 300, y: 4500 });
  }
});

test('live move uses immutable pointer-down geometry and finalizes once to source pixels', () => {
  const start = { x: 400, y: 1200, width: 300, height: 200 };
  const crop = { x: 200, y: 1000, width: 900, height: 800 };
  const first = moveSourceRect(start, { x: 12.25, y: 7.5 }, crop, { round: false });
  const sequential = moveSourceRect(start, { x: 36.75, y: 22.5 }, crop, { round: false });
  const oneStep = moveSourceRect(start, { x: 36.75, y: 22.5 }, crop, { round: false });
  assert.deepEqual(sequential, oneStep);
  assert.notDeepEqual(moveSourceRect(first, { x: 36.75, y: 22.5 }, crop, { round: false }), oneStep);
  assert.deepEqual(finalizeSourceRect(sequential, bounds), { x: 437, y: 1223, width: 300, height: 200 });
});

test('live resize keeps fractional Fit/zoom movement smooth and derives every result from its initial edges', () => {
  const start = { x: 400, y: 1200, width: 300, height: 200 };
  const crop = { x: 200, y: 1000, width: 900, height: 800 };
  const transform = createImageViewportTransform({ zoom: 0.73, offsetX: 17.5, offsetY: 31.25 });
  const precise = sourcePointFromViewport({ x: 717.95, y: 1090.45 }, transform, crop, { round: false });
  assert.ok(Math.abs(precise.x - 959.5205479452055) < 1e-9);
  assert.ok(Math.abs(precise.y - 1450.958904109589) < 1e-9);
  const sequential = resizeSourceRect(start, 'bottom-right', { x: 760.5, y: 1515.25 }, crop, 8, { round: false });
  const oneStep = resizeSourceRect(start, 'bottom-right', { x: 760.5, y: 1515.25 }, crop, 8, { round: false });
  assert.deepEqual(sequential, oneStep);
  assert.deepEqual(finalizeSourceRect(sequential, bounds), { x: 400, y: 1200, width: 361, height: 315 });
});

test('crop is a visibility boundary: annotations remain source-relative and survive reset', () => {
  const withRectangle = docWithRectangle();
  const excludingCrop = withCropRect(withRectangle, { x: 0, y: 5000, width: 900, height: 1200 });
  assert.deepEqual(excludingCrop.annotations, withRectangle.annotations);
  const reset = withCropRect(excludingCrop, null);
  assert.deepEqual(reset.annotations, withRectangle.annotations);
  const insideCrop = { x: 200, y: 4000, width: 900, height: 1600 };
  const createdInside = normalizeSourceRect({ x: 300, y: 4100 }, { x: 600, y: 4400 }, insideCrop);
  assert.deepEqual(createdInside, { x: 300, y: 4100, width: 300, height: 300 });
});

test('rectangle create, move, resize, delete use one linear document history entry each', () => {
  const initial = createEditorDocument({ imageWidth: bounds.width, imageHeight: bounds.height });
  const created = withAddedAnnotation(initial, createRectangleAnnotation({ id: 'ann-1', x: 100, y: 100, width: 300, height: 200 }, initial));
  const moved = withUpdatedAnnotation(created, 'ann-1', { x: 200, y: 300 });
  const resized = withUpdatedAnnotation(moved, 'ann-1', { width: 500, height: 400 });
  const deleted = withoutAnnotation(resized, 'ann-1');
  let history = createDocumentHistory(initial);
  for (const next of [created, moved, resized, deleted]) history = commitDocument(history, next);
  assert.equal(history.entries.length, 5);
  assert.equal(currentDocument(undoDocument(history)).annotations[0].width, 500);
  assert.equal(currentDocument(undoDocument(undoDocument(history))).annotations[0].x, 200);
  assert.equal(currentDocument(redoDocument(undoDocument(history))).annotations.length, 0);
});

test('divergent annotation edit invalidates redo and view state never enters history', () => {
  const initial = docWithRectangle();
  const moved = withUpdatedAnnotation(initial, 'ann-1', { x: 500, y: 1400 });
  let history = commitDocument(createDocumentHistory(initial), moved);
  history = undoDocument(history);
  const divergent = withUpdatedAnnotation(currentDocument(history), 'ann-1', { x: 700, y: 1600 });
  history = commitDocument(history, divergent);
  assert.equal(history.entries.length, 2);
  assert.equal(history.index, 1);
  let view = createEditorViewState();
  view = withSelectionId(withActiveTool(withCustomZoom(view, 1.5), 'rectangle'), 'ann-1');
  assert.equal(view.selectionId, 'ann-1');
  assert.equal(history.entries.length, 2);
});

test('annotation document snapshots are immutable, bounded, and no longer pristine', () => {
  const document = docWithRectangle();
  assert.ok(Object.isFrozen(document));
  assert.ok(Object.isFrozen(document.annotations));
  assert.ok(Object.isFrozen(document.annotations[0]));
  assert.ok(Object.isFrozen(document.annotations[0].style));
  assert.equal(isDocumentPristine(document), false);
  assert.throws(() => createRectangleAnnotation({ id: 'bad', x: 1400, y: 1, width: 100, height: 10 }, document), RangeError);
});

test('annotation export crosses the renderer boundary while pristine export remains direct', () => {
  const originalDataUrl = 'data:image/png;base64,AAAA';
  const annotated = docWithRectangle();
  let received = null;
  const edited = renderEditorExport({
    document: annotated,
    originalDataUrl,
    renderEditedDocument: ({ document }) => {
      received = document;
      return { dataUrl: 'data:image/png;base64,EDITED', rendered: true };
    },
  });
  assert.equal(received.annotations[0].x, 400);
  assert.deepEqual(edited, { dataUrl: 'data:image/png;base64,EDITED', rendered: true });
  assert.deepEqual(renderEditorExport({ document: createEditorDocument({ imageWidth: 10, imageHeight: 10 }), originalDataUrl }), { dataUrl: originalDataUrl, rendered: false });
});
