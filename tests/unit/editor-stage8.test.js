import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createEditorDocument,
  createBlurAnnotation,
  createPixelateAnnotation,
  createRedactAnnotation,
  createRectangleAnnotation,
  withAddedAnnotation,
  withUpdatedAnnotation,
  withCropRect,
  normalizeAnnotationStyle,
  BLUR_ANNOTATION_TYPE,
  PIXELATE_ANNOTATION_TYPE,
  REDACT_ANNOTATION_TYPE,
  DEFAULT_BLUR_STYLE,
  DEFAULT_PIXELATE_STYLE,
  DEFAULT_REDACT_STYLE,
  MIN_RECTANGLE_SIZE,
} from '../../src/preview/editor-document.js';
import { createToolDefaults, toolDefaultFor, withToolDefault } from '../../src/preview/editor-tool-defaults.js';
import { createDocumentHistory, commitDocument, currentDocument, undoDocument, redoDocument } from '../../src/preview/editor-history.js';
import { moveSourceRect, resizeSourceRect, finalizeSourceRect, annotationBounds } from '../../src/preview/editor-geometry.js';
import { renderEditorExport } from '../../src/preview/editor-export.js';
import { partitionAnnotationsForRender } from '../../src/preview/editor-render-order.js';
import { renderPrivacyPixels } from '../../src/preview/editor-privacy-renderer.js';

const bounds = { width: 1600, height: 30000 };
const initial = () => createEditorDocument({ imageWidth: bounds.width, imageHeight: bounds.height });

test('Stage 8 privacy annotations use immutable source rectangles and strict semantic styles', () => {
  const document = initial();
  assert.throws(() => createBlurAnnotation({ id: 'tiny', x: 1, y: 1, width: MIN_RECTANGLE_SIZE - 1, height: 20 }, document), RangeError);
  assert.throws(() => createPixelateAnnotation({ id: 'outside', x: 1590, y: 1, width: 20, height: 20 }, document), RangeError);
  const blur = createBlurAnnotation({ id: 'blur', x: 80, y: 120, width: 300, height: 180 }, document);
  const pixelate = createPixelateAnnotation({ id: 'pixelate', x: 400, y: 24000, width: 240, height: 160, style: { blockSize: 24 } }, document);
  const redact = createRedactAnnotation({ id: 'redact', x: 800, y: 900, width: 220, height: 110, style: { color: '#FFFFFF' } }, document);
  assert.deepEqual(blur.style, DEFAULT_BLUR_STYLE);
  assert.deepEqual(pixelate.style, { blockSize: 24 });
  assert.deepEqual(redact.style, { color: '#ffffff' });
  assert.equal(Object.isFrozen(redact), true);
  assert.equal(Object.isFrozen(redact.style), true);
  assert.deepEqual(normalizeAnnotationStyle(BLUR_ANNOTATION_TYPE, { strength: 5 }), DEFAULT_BLUR_STYLE);
  assert.deepEqual(normalizeAnnotationStyle(PIXELATE_ANNOTATION_TYPE, { blockSize: 3 }), DEFAULT_PIXELATE_STYLE);
  assert.deepEqual(normalizeAnnotationStyle(REDACT_ANNOTATION_TYPE, { color: 'transparent' }), DEFAULT_REDACT_STYLE);
});

test('Stage 8 privacy regions use generic full-2D move, resize, source mapping, and crop persistence', () => {
  const document = initial();
  const redact = createRedactAnnotation({ id: 'redact', x: 400, y: 24600, width: 280, height: 180 }, document);
  assert.deepEqual(annotationBounds(redact), { x: 400, y: 24600, width: 280, height: 180 });
  assert.deepEqual(moveSourceRect(redact, { x: -999, y: 999 }, bounds), { x: 0, y: 25599, width: 280, height: 180 });
  const resized = resizeSourceRect(redact, 'top-left', { x: 300, y: 24500 }, bounds);
  assert.deepEqual(resized, { x: 300, y: 24500, width: 380, height: 280 });
  const cropped = withCropRect(withAddedAnnotation(document, redact), { x: 200, y: 24000, width: 800, height: 1000 });
  assert.deepEqual(cropped.annotations[0], redact);
});

test('Stage 8 privacy live resize keeps an immutable fractional draft separate until one final commit', () => {
  const document = withAddedAnnotation(initial(), createBlurAnnotation({ id: 'blur', x: 400, y: 1200, width: 300, height: 200 }, initial()));
  const committed = document.annotations[0];
  const crop = { x: 200, y: 1000, width: 900, height: 800 };
  const firstMove = resizeSourceRect(committed, 'bottom-right', { x: 731.25, y: 1424.5 }, crop, MIN_RECTANGLE_SIZE, { round: false });
  const finalMove = resizeSourceRect(committed, 'bottom-right', { x: 760.5, y: 1515.25 }, crop, MIN_RECTANGLE_SIZE, { round: false });
  const accumulated = resizeSourceRect(firstMove, 'bottom-right', { x: 760.5, y: 1515.25 }, crop, MIN_RECTANGLE_SIZE, { round: false });
  assert.notDeepEqual(firstMove, committed);
  assert.deepEqual(finalMove, accumulated, 'each pointermove derives from the immutable pointerdown rect, so accumulation cannot drift');
  assert.deepEqual(document.annotations[0], committed, 'pointer moves do not mutate committed privacy geometry');

  for (const handle of ['top-left', 'top', 'top-right', 'right', 'bottom-right', 'bottom', 'bottom-left', 'left']) {
    const draft = resizeSourceRect(committed, handle, { x: -500, y: 40000 }, crop, MIN_RECTANGLE_SIZE, { round: false });
    assert.ok(draft.width >= MIN_RECTANGLE_SIZE && draft.height >= MIN_RECTANGLE_SIZE, `${handle} preserves the minimum size`);
    assert.ok(draft.x >= crop.x && draft.y >= crop.y && draft.x + draft.width <= crop.x + crop.width && draft.y + draft.height <= crop.y + crop.height, `${handle} remains crop-bounded`);
  }

  let history = createDocumentHistory(document);
  assert.deepEqual(currentDocument(history), document, 'Escape discards the draft by making no history commit');
  const finalized = finalizeSourceRect({ ...committed, ...finalMove }, bounds);
  history = commitDocument(history, withUpdatedAnnotation(document, committed.id, finalized));
  assert.equal(history.entries.length, 2, 'pointerup creates one history entry');
  assert.deepEqual(currentDocument(undoDocument(history)).annotations[0], committed);
  assert.deepEqual(currentDocument(redoDocument(undoDocument(history))).annotations[0], currentDocument(history).annotations[0]);
});

test('Stage 8 privacy defaults are session-only and selected-object styles remain semantic', () => {
  const defaults = createToolDefaults();
  const changed = withToolDefault(withToolDefault(defaults, BLUR_ANNOTATION_TYPE, { strength: 12 }), REDACT_ANNOTATION_TYPE, { color: '#ffffff' });
  assert.deepEqual(toolDefaultFor(changed, BLUR_ANNOTATION_TYPE), { strength: 12 });
  assert.deepEqual(toolDefaultFor(changed, REDACT_ANNOTATION_TYPE), { color: '#ffffff' });
  assert.deepEqual(toolDefaultFor(changed, PIXELATE_ANNOTATION_TYPE), DEFAULT_PIXELATE_STYLE);
  const document = initial();
  const edited = withAddedAnnotation(document, createRedactAnnotation({ id: 'r', x: 20, y: 20, width: 80, height: 80 }, document));
  const selectedStyle = withUpdatedAnnotation(edited, 'r', { style: { color: '#ffffff' } });
  assert.deepEqual(edited.annotations[0].style, DEFAULT_REDACT_STYLE);
  assert.deepEqual(selectedStyle.annotations[0].style, { color: '#ffffff' });
});

test('Stage 8 privacy creation, move, resize, restyle, delete history, and divergent redo stay exact', () => {
  const document = initial();
  const blur = withAddedAnnotation(document, createBlurAnnotation({ id: 'b', x: 100, y: 100, width: 200, height: 100 }, document));
  const pixelate = withAddedAnnotation(blur, createPixelateAnnotation({ id: 'p', x: 400, y: 400, width: 180, height: 120 }, blur));
  const moved = withUpdatedAnnotation(pixelate, 'p', moveSourceRect(pixelate.annotations[1], { x: 50, y: 20 }, bounds));
  const resized = withUpdatedAnnotation(moved, 'b', resizeSourceRect(moved.annotations[0], 'bottom-right', { x: 360, y: 260 }, bounds));
  const styled = withUpdatedAnnotation(resized, 'p', { style: { blockSize: 24 } });
  let history = createDocumentHistory(document);
  for (const snapshot of [blur, pixelate, moved, resized, styled]) history = commitDocument(history, snapshot);
  history = undoDocument(history);
  assert.deepEqual(currentDocument(history).annotations.find((annotation) => annotation.id === 'p').style, DEFAULT_PIXELATE_STYLE);
  history = redoDocument(history);
  assert.equal(currentDocument(history).annotations.find((annotation) => annotation.id === 'p').style.blockSize, 24);
  history = commitDocument(history, withUpdatedAnnotation(currentDocument(history), 'b', { style: { strength: 4 } }));
  assert.equal(currentDocument(redoDocument(history)).annotations.find((annotation) => annotation.id === 'b').style.strength, 4);
});

test('Stage 8 render order preserves privacy insertion order below normal annotations', () => {
  const document = initial();
  const blur = createBlurAnnotation({ id: 'b', x: 20, y: 20, width: 100, height: 100 }, document);
  const rectangle = createRectangleAnnotation({ id: 'box', x: 30, y: 30, width: 80, height: 80 }, document);
  const redact = createRedactAnnotation({ id: 'r', x: 40, y: 40, width: 60, height: 60 }, document);
  const ordered = partitionAnnotationsForRender([blur, rectangle, redact]);
  assert.deepEqual(ordered.privacy.map((annotation) => annotation.id), ['b', 'r']);
  assert.deepEqual(ordered.content.map((annotation) => annotation.id), ['box']);
});

test('Stage 8 Redact produces fully opaque replacement pixels and never mutates source data', () => {
  const source = new Uint8ClampedArray([12, 34, 56, 90, 78, 90, 12, 120]);
  const black = renderPrivacyPixels({ type: REDACT_ANNOTATION_TYPE, style: { color: '#000000' }, width: 2, height: 1, data: source });
  const white = renderPrivacyPixels({ type: REDACT_ANNOTATION_TYPE, style: { color: '#ffffff' }, width: 2, height: 1, data: source });
  assert.deepEqual([...black], [0, 0, 0, 255, 0, 0, 0, 255]);
  assert.deepEqual([...white], [255, 255, 255, 255, 255, 255, 255, 255]);
  assert.deepEqual([...source], [12, 34, 56, 90, 78, 90, 12, 120]);
});

test('Stage 8 Blur and Pixelate transform only their local supplied raster deterministically', () => {
  const source = new Uint8ClampedArray([
    0, 0, 0, 255, 100, 0, 0, 255, 200, 0, 0, 255, 255, 0, 0, 255,
    0, 100, 0, 255, 100, 100, 0, 255, 200, 100, 0, 255, 255, 100, 0, 255,
  ]);
  const blurred = renderPrivacyPixels({ type: BLUR_ANNOTATION_TYPE, style: { strength: 1 }, width: 4, height: 2, data: source });
  const pixelated = renderPrivacyPixels({ type: PIXELATE_ANNOTATION_TYPE, style: { blockSize: 2 }, width: 4, height: 2, data: source });
  assert.notDeepEqual([...blurred], [...source]);
  assert.deepEqual([...pixelated.slice(0, 4)], [...pixelated.slice(4, 8)]);
  assert.deepEqual([...pixelated.slice(16, 20)], [...pixelated.slice(20, 24)]);
  assert.deepEqual([...source.slice(0, 4)], [0, 0, 0, 255]);
});

test('Stage 8 privacy annotations take the shared edited-export path', () => {
  const document = initial();
  const edited = withAddedAnnotation(document, createRedactAnnotation({ id: 'r', x: 40, y: 40, width: 100, height: 80 }, document));
  let received = null;
  const result = renderEditorExport({ document: edited, originalDataUrl: 'data:image/png;base64,AAAA', renderEditedDocument: ({ document: next }) => { received = next; return { dataUrl: 'data:image/png;base64,STAGE8', rendered: true }; } });
  assert.equal(received.annotations[0].type, REDACT_ANNOTATION_TYPE);
  assert.deepEqual(result, { dataUrl: 'data:image/png;base64,STAGE8', rendered: true });
});
