import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createEditorDocument, isDocumentPristine } from '../../src/preview/editor-document.js';
import { createEditorViewState, withCustomZoom, withFitZoom, ZOOM_MODE } from '../../src/preview/editor-view-state.js';
import {
  createImageViewportTransform,
  imageToViewportPoint,
  viewportToImagePoint,
  imageRectToViewport,
} from '../../src/preview/editor-geometry.js';
import { renderEditorExport } from '../../src/preview/editor-export.js';

test('editor document is neutral, image-pixel based, and independent from view state', () => {
  const document = createEditorDocument({ imageWidth: 1600, imageHeight: 12000 });
  const fitView = createEditorViewState();
  const zoomedView = withCustomZoom(fitView, 1.25);

  assert.deepEqual(document, { imageWidth: 1600, imageHeight: 12000, cropRect: null, annotations: [] });
  assert.ok(Object.isFrozen(document));
  assert.ok(isDocumentPristine(document));
  assert.equal(fitView.zoomMode, ZOOM_MODE.FIT);
  assert.equal(fitView.activeTool, 'select');
  assert.equal(fitView.selectionId, null);
  assert.equal(zoomedView.zoomMode, ZOOM_MODE.CUSTOM);
  assert.equal(zoomedView.customZoom, 1.25);
  assert.equal(document.cropRect, null);
  assert.deepEqual(document.annotations, []);
  assert.equal(withFitZoom(zoomedView).zoomMode, ZOOM_MODE.FIT);
});

test('coordinate transform is an identity at actual size', () => {
  const transform = createImageViewportTransform({ zoom: 1 });
  const point = { x: 321.5, y: 9876.25 };
  assert.deepEqual(imageToViewportPoint(point, transform), point);
  assert.deepEqual(viewportToImagePoint(point, transform), point);
});

test('coordinate transforms round-trip fractional zoom without changing tall-image coordinates', () => {
  const transform = createImageViewportTransform({ zoom: 0.375, offsetX: 17.5, offsetY: 32.25 });
  const original = { x: 1599.5, y: 11999.25 };
  const viewport = imageToViewportPoint(original, transform);
  const roundTrip = viewportToImagePoint(viewport, transform);

  assert.deepEqual(roundTrip, original);
  assert.deepEqual(imageRectToViewport({ x: 0, y: 10000, width: 1600, height: 2000 }, transform), {
    x: 17.5,
    y: 3782.25,
    width: 600,
    height: 750,
  });
});

test('empty editor export returns the exact original data URL without rendering', async () => {
  const originalDataUrl = 'data:image/png;base64,AAAA';
  const document = createEditorDocument({ imageWidth: 400, imageHeight: 12000 });
  let rendererCalled = false;

  const result = await renderEditorExport({
    document,
    originalDataUrl,
    renderEditedDocument: () => {
      rendererCalled = true;
    },
  });

  assert.deepEqual(result, { dataUrl: originalDataUrl, rendered: false });
  assert.equal(rendererCalled, false);
});
