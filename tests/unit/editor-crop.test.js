import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createEditorDocument, withCropRect, isDocumentPristine } from '../../src/preview/editor-document.js';
import {
  createDocumentHistory,
  currentDocument,
  commitDocument,
  undoDocument,
  redoDocument,
  canUndo,
  canRedo,
} from '../../src/preview/editor-history.js';
import { createEditorViewState, withCustomZoom, withFitZoom } from '../../src/preview/editor-view-state.js';
import {
  createImageViewportTransform,
  sourcePointFromViewport,
  normalizeCropRect,
  isCropRectValid,
  moveCropRect,
  resizeCropRect,
} from '../../src/preview/editor-geometry.js';
import { renderEditorExport } from '../../src/preview/editor-export.js';

const bounds = { width: 1440, height: 30000 };
const cropA = { x: 100, y: 500, width: 800, height: 600 };
const cropB = { x: 200, y: 4000, width: 700, height: 1200 };

test('crop drag normalization supports reverse directions and clamps source bounds', () => {
  assert.deepEqual(normalizeCropRect({ x: 10, y: 20 }, { x: 110, y: 220 }, bounds), { x: 10, y: 20, width: 100, height: 200 });
  assert.deepEqual(normalizeCropRect({ x: 110, y: 220 }, { x: 10, y: 20 }, bounds), { x: 10, y: 20, width: 100, height: 200 });
  assert.deepEqual(normalizeCropRect({ x: 110, y: 20 }, { x: 10, y: 220 }, bounds), { x: 10, y: 20, width: 100, height: 200 });
  assert.deepEqual(normalizeCropRect({ x: -50, y: -10 }, { x: 2000, y: 40000 }, bounds), { x: 0, y: 0, width: 1440, height: 30000 });
});

test('minimum crop size prevents accidental near-zero commits', () => {
  const tiny = normalizeCropRect({ x: 10, y: 10 }, { x: 17, y: 17 }, bounds);
  assert.equal(isCropRectValid(tiny, bounds, 8), false);
  assert.equal(isCropRectValid({ x: 10, y: 10, width: 8, height: 8 }, bounds, 8), true);
});

test('crop move and all resize directions remain within original source bounds', () => {
  assert.deepEqual(moveCropRect({ x: 1300, y: 29900, width: 100, height: 80 }, { x: 200, y: 200 }, bounds), {
    x: 1340,
    y: 29920,
    width: 100,
    height: 80,
  });
  const rect = { x: 100, y: 200, width: 400, height: 300 };
  for (const handle of ['top-left', 'top', 'top-right', 'right', 'bottom-right', 'bottom', 'bottom-left', 'left']) {
    const resized = resizeCropRect(rect, handle, { x: -100, y: 40000 }, bounds, 8);
    assert.ok(isCropRectValid(resized, bounds, 8), `${handle} produced an invalid crop`);
  }
});

test('source crop coordinates are stable at fit, actual size, and fractional zoom', () => {
  const sourcePoint = { x: 100, y: 29800 };
  for (const zoom of [0.75, 1, 1.25, 1.5, 2]) {
    const transform = createImageViewportTransform({ zoom, offsetX: 31.25, offsetY: 47.5 });
    const displayed = { x: sourcePoint.x * zoom + 31.25, y: sourcePoint.y * zoom + 47.5 };
    assert.deepEqual(sourcePointFromViewport(displayed, transform, bounds), sourcePoint, `zoom ${zoom}`);
  }
});

test('document history records only committed crops and supports undo, redo, and divergent edits', () => {
  const initial = createEditorDocument({ imageWidth: bounds.width, imageHeight: bounds.height });
  const cropADoc = withCropRect(initial, cropA);
  const cropBDoc = withCropRect(cropADoc, cropB);
  let history = createDocumentHistory(initial);
  history = commitDocument(history, cropADoc);
  history = commitDocument(history, cropBDoc);
  assert.deepEqual(currentDocument(history).cropRect, cropB);

  history = undoDocument(history);
  assert.deepEqual(currentDocument(history).cropRect, cropA);
  history = undoDocument(history);
  assert.equal(currentDocument(history).cropRect, null);
  history = redoDocument(history);
  assert.deepEqual(currentDocument(history).cropRect, cropA);
  history = redoDocument(history);
  assert.deepEqual(currentDocument(history).cropRect, cropB);

  history = undoDocument(history);
  const cropCDoc = withCropRect(currentDocument(history), { x: 20, y: 10000, width: 600, height: 900 });
  history = commitDocument(history, cropCDoc);
  assert.equal(canRedo(history), false);
  assert.equal(canUndo(history), true);
  assert.deepEqual(currentDocument(history).cropRect, { x: 20, y: 10000, width: 600, height: 900 });
});

test('reset crop is a document edit that remains undoable and redoable', () => {
  const initial = createEditorDocument({ imageWidth: bounds.width, imageHeight: bounds.height });
  const cropped = withCropRect(initial, cropA);
  let history = commitDocument(createDocumentHistory(initial), cropped);
  history = commitDocument(history, withCropRect(currentDocument(history), null));
  assert.equal(currentDocument(history).cropRect, null);
  history = undoDocument(history);
  assert.deepEqual(currentDocument(history).cropRect, cropA);
  history = redoDocument(history);
  assert.equal(currentDocument(history).cropRect, null);
});

test('view zoom changes do not alter document history or committed crop', () => {
  const initial = createEditorDocument({ imageWidth: bounds.width, imageHeight: bounds.height });
  const history = commitDocument(createDocumentHistory(initial), withCropRect(initial, cropA));
  const customView = withCustomZoom(createEditorViewState(), 1.5);
  const fitView = withFitZoom(customView);
  assert.equal(history.entries.length, 2);
  assert.deepEqual(currentDocument(history).cropRect, cropA);
  assert.equal(customView.customZoom, 1.5);
  assert.equal(fitView.zoomMode, 'fit');
});

test('cropped export passes the exact source-pixel region to the rendering boundary', () => {
  const initial = createEditorDocument({ imageWidth: bounds.width, imageHeight: bounds.height });
  const cropped = withCropRect(initial, cropA);
  let received = null;
  const result = renderEditorExport({
    document: cropped,
    originalDataUrl: 'data:image/png;base64,AAAA',
    renderEditedDocument: ({ document }) => {
      received = document.cropRect;
      return { dataUrl: 'data:image/png;base64,CROPPED', rendered: true };
    },
  });
  assert.deepEqual(received, cropA);
  assert.deepEqual(result, { dataUrl: 'data:image/png;base64,CROPPED', rendered: true });
  assert.equal(isDocumentPristine(cropped), false);
});
