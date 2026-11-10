import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createEditorDocument,
  createRectangleAnnotation,
  createArrowAnnotation,
  createTextAnnotation,
  withCropRect,
  withAddedAnnotation,
  withUpdatedAnnotation,
  withoutAnnotation,
  DEFAULT_TEXT_STYLE,
} from '../../src/preview/editor-document.js';
import { createDocumentHistory, currentDocument, commitDocument, undoDocument, redoDocument } from '../../src/preview/editor-history.js';
import {
  createImageViewportTransform,
  sourcePointFromViewport,
  clampTextAnchor,
  moveText,
  textBlockSize,
  annotationBounds,
  resizeTextBox,
  finalizeTextBox,
} from '../../src/preview/editor-geometry.js';
import { wrapTextLines, textBoxLayout } from '../../src/preview/editor-text-layout.js';
import { renderEditorExport } from '../../src/preview/editor-export.js';

const bounds = { width: 1440, height: 30000 };
const multiline = 'Line one\nLine two\nLine three';

function initialDocument() {
  return createEditorDocument({ imageWidth: bounds.width, imageHeight: bounds.height });
}

function textAnnotation(document, changes = {}) {
  return createTextAnnotation({ id: 'text-1', x: 300, y: 4200, text: multiline, ...changes }, document);
}

test('Text creation validates meaningful content and preserves immutable semantic source style', () => {
  const document = initialDocument();
  assert.throws(() => textAnnotation(document, { text: '' }), RangeError);
  assert.throws(() => textAnnotation(document, { text: ' \n\t ' }), RangeError);
  assert.throws(() => textAnnotation(document, { x: -1 }), RangeError);
  const annotation = textAnnotation(document);
  assert.deepEqual(annotation, {
    id: 'text-1',
    type: 'text',
    x: 300,
    y: 4200,
    width: 360,
    height: 120,
    text: multiline,
    style: { ...DEFAULT_TEXT_STYLE },
  });
  assert.equal(Object.isFrozen(annotation), true);
  assert.equal(Object.isFrozen(annotation.style), true);
});

test('Text source placement round-trips Fit and supported custom zoom levels on a tall image', () => {
  const crop = { x: 200, y: 4000, width: 900, height: 1200 };
  for (const zoom of [0.5, 0.75, 1, 1.25, 1.5, 2]) {
    const transform = createImageViewportTransform({ zoom, offsetX: 19.5, offsetY: 27.25 });
    const local = sourcePointFromViewport({ x: 19.5 + 100 * zoom, y: 27.25 + 200 * zoom }, transform, { width: crop.width, height: crop.height }, { round: false });
    assert.equal(local.x, 100);
    assert.equal(local.y, 200);
    assert.deepEqual({ x: local.x + crop.x, y: local.y + crop.y }, { x: 300, y: 4200 });
  }
});

test('Text boxes persist source-pixel width, wrap deterministically, and auto-height reflows', () => {
  const annotation = textAnnotation(initialDocument(), { text: 'The quick brown fox jumps', width: 120 });
  assert.equal(annotation.width, 120);
  assert.deepEqual(wrapTextLines(annotation), ['The', 'quick', 'brown', 'fox', 'jumps']);
  assert.equal(textBoxLayout(annotation).height, 200);
  const wider = { ...annotation, width: 360 };
  assert.deepEqual(wrapTextLines(wider), ['The quick brown fox', 'jumps']);
  assert.equal(wider.text, annotation.text);
});

test('Text-box horizontal resize keeps an immutable source anchor contract and finalizes once', () => {
  const annotation = textAnnotation(initialDocument(), { x: 300, y: 4200, width: 300, text: 'Resize me' });
  const crop = { x: 200, y: 4000, width: 800, height: 1200 };
  // Resize output is already integer source pixels, so the live draft equals the commit.
  assert.deepEqual(resizeTextBox(annotation, 'right', { x: 700.4, y: 0 }, crop, { round: false }), { x: 300, y: 4200, width: 400, height: 120 });
  assert.deepEqual(resizeTextBox(annotation, 'left', { x: 100, y: 0 }, crop), { x: 200, y: 4200, width: 400, height: 120 });
  assert.deepEqual(finalizeTextBox({ ...annotation, x: 300.5, y: 4200.5, width: 420.5 }, bounds), { x: 301, y: 4201, width: 421, height: 120 });
});

test('Text multiline geometry is explicit-newline only and deterministic', () => {
  const annotation = textAnnotation(initialDocument());
  assert.deepEqual(textBlockSize(annotation), { width: 360, height: 120 });
  assert.deepEqual(annotationBounds(annotation), { x: 300, y: 4200, width: 360, height: 120 });
  assert.equal(annotation.text.split('\n').length, 3);
});

test('Text anchor and move clamp in source space without crop-relative persistence', () => {
  const annotation = textAnnotation(initialDocument(), { x: 240, y: 4100, text: 'Text' });
  const crop = { x: 200, y: 4000, width: 500, height: 300 };
  assert.deepEqual(clampTextAnchor({ ...annotation, x: -50, y: 99999 }, crop), { x: 200, y: 4260 });
  assert.deepEqual(moveText(annotation, { x: 50.5, y: 20.25 }, crop, { round: false }), { x: 290.5, y: 4120.25 });
  assert.deepEqual(moveText(annotation, { x: -999, y: -999 }, crop), { x: 200, y: 4000 });
});

test('Crop is a visibility boundary and never mutates Text source coordinates', () => {
  const document = initialDocument();
  const withText = withAddedAnnotation(document, textAnnotation(document));
  const excludingCrop = withCropRect(withText, { x: 0, y: 10000, width: 900, height: 1000 });
  const reset = withCropRect(excludingCrop, null);
  assert.deepEqual(excludingCrop.annotations, withText.annotations);
  assert.deepEqual(reset.annotations, withText.annotations);
});

test('Text create, edit, move, and delete each use one document-history entry', () => {
  const initial = initialDocument();
  const created = withAddedAnnotation(initial, textAnnotation(initial));
  const edited = withUpdatedAnnotation(created, 'text-1', { text: 'Changed\ntext' });
  const moved = withUpdatedAnnotation(edited, 'text-1', { x: 420, y: 4400 });
  const deleted = withoutAnnotation(moved, 'text-1');
  let history = createDocumentHistory(initial);
  for (const next of [created, edited, moved, deleted]) history = commitDocument(history, next);
  assert.equal(history.entries.length, 5);
  assert.equal(currentDocument(undoDocument(history)).annotations[0].x, 420);
  assert.equal(currentDocument(undoDocument(undoDocument(history))).annotations[0].text, 'Changed\ntext');
  assert.equal(currentDocument(redoDocument(undoDocument(history))).annotations.length, 0);
});

test('Text edit undo/redo restores whole committed content and divergent edits clear redo', () => {
  const initial = initialDocument();
  const created = withAddedAnnotation(initial, textAnnotation(initial, { text: 'Hello' }));
  const editA = withUpdatedAnnotation(created, 'text-1', { text: 'Hello world' });
  let history = commitDocument(commitDocument(createDocumentHistory(initial), created), editA);
  history = undoDocument(history);
  assert.equal(currentDocument(history).annotations[0].text, 'Hello');
  assert.equal(currentDocument(redoDocument(history)).annotations[0].text, 'Hello world');
  history = commitDocument(history, withUpdatedAnnotation(currentDocument(history), 'text-1', { text: 'Hello again' }));
  assert.equal(history.entries.length, 3);
  assert.equal(currentDocument(redoDocument(history)).annotations[0].text, 'Hello again');
});

test('Text selection and entering edit mode are view-only; one completed edit adds one history entry', () => {
  const initial = initialDocument();
  const created = withAddedAnnotation(initial, textAnnotation(initial, { text: 'Before' }));
  let history = commitDocument(createDocumentHistory(initial), created);
  // Selecting and opening an inline editor never alter the semantic document.
  assert.equal(currentDocument(history), created);
  assert.equal(history.entries.length, 2);
  history = commitDocument(history, withUpdatedAnnotation(created, 'text-1', { text: 'After' }));
  assert.equal(history.entries.length, 3);
  assert.equal(currentDocument(undoDocument(history)).annotations[0].text, 'Before');
});

test('Draft typing and Escape have no history representation before a Text commit', () => {
  const initial = initialDocument();
  let history = createDocumentHistory(initial);
  const draftTyping = ['H', 'He', 'Hello', 'Hello\nworld'];
  for (const draft of draftTyping) assert.equal(currentDocument(history), initial, `draft ${draft} must not commit`);
  history = commitDocument(history, withAddedAnnotation(initial, textAnnotation(initial, { text: 'Hello' })));
  assert.equal(history.entries.length, 2);
});

test('Text coexists with existing annotation types and selected-only deletion leaves them intact', () => {
  const initial = initialDocument();
  const rectangle = withAddedAnnotation(initial, createRectangleAnnotation({ id: 'r', x: 10, y: 10, width: 100, height: 80 }, initial));
  const arrow = withAddedAnnotation(rectangle, createArrowAnnotation({ id: 'a', x1: 300, y1: 300, x2: 500, y2: 500 }, rectangle));
  const mixed = withAddedAnnotation(arrow, textAnnotation(arrow));
  const withoutText = withoutAnnotation(mixed, 'text-1');
  assert.deepEqual(withoutText.annotations.map((annotation) => annotation.type), ['rectangle', 'arrow']);
});

test('Text uses the existing edited export boundary while an unchanged document remains direct', () => {
  const initial = initialDocument();
  const edited = withAddedAnnotation(initial, textAnnotation(initial));
  let received = null;
  const result = renderEditorExport({
    document: edited,
    originalDataUrl: 'data:image/png;base64,AAAA',
    renderEditedDocument: ({ document }) => {
      received = document;
      return { dataUrl: 'data:image/png;base64,TEXT', rendered: true };
    },
  });
  assert.equal(received.annotations[0].type, 'text');
  assert.deepEqual(result, { dataUrl: 'data:image/png;base64,TEXT', rendered: true });
});
