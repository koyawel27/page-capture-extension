import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createEditorDocument,
  createRectangleAnnotation,
  createArrowAnnotation,
  createHighlightAnnotation,
  createMarkerAnnotation,
  createTextAnnotation,
  withAddedAnnotation,
  withUpdatedAnnotation,
  normalizeAnnotationStyle,
  markerTextColor,
} from '../../src/preview/editor-document.js';
import { createToolDefaults, toolDefaultFor, withToolDefault } from '../../src/preview/editor-tool-defaults.js';
import { createDocumentHistory, commitDocument, currentDocument, undoDocument, redoDocument } from '../../src/preview/editor-history.js';

function doc() {
  return createEditorDocument({ imageWidth: 1200, imageHeight: 900 });
}

test('Stage 6 style canonicalization provides safe defaults and deterministic invalid fallback', () => {
  assert.deepEqual(normalizeAnnotationStyle('rectangle', {}), { strokeColor: '#ef4444', fillMode: 'none', fillColor: '#ef4444', strokeWidth: 4 });
  assert.deepEqual(normalizeAnnotationStyle('rectangle', { strokeColor: '#2563EB', fillMode: 'solid', fillColor: '#ffffff', strokeWidth: 8 }), { strokeColor: '#2563eb', fillMode: 'solid', fillColor: '#ffffff', strokeWidth: 8 });
  assert.deepEqual(normalizeAnnotationStyle('rectangle', { strokeColor: 'pink', fillMode: 'gradient', strokeWidth: 33 }), { strokeColor: '#ef4444', fillMode: 'none', fillColor: '#ef4444', strokeWidth: 4 });
  assert.deepEqual(normalizeAnnotationStyle('rectangle', { strokeWidth: 2.5 }).strokeWidth, 4, 'fractional widths fall back');
  assert.deepEqual(normalizeAnnotationStyle('rectangle', { strokeColor: '#5b21b6', strokeWidth: 1 }), { strokeColor: '#5b21b6', fillMode: 'none', fillColor: '#ef4444', strokeWidth: 1 }, 'range endpoint 1 and an expanded color are kept');
  assert.deepEqual(normalizeAnnotationStyle('rectangle', { strokeWidth: 32 }).strokeWidth, 32, 'range endpoint 32 is kept');
  assert.deepEqual(normalizeAnnotationStyle('arrow', { color: '#8B5CF6', strokeWidth: 6 }), { color: '#8b5cf6', strokeWidth: 6 });
  assert.deepEqual(normalizeAnnotationStyle('highlight', { color: '#22c55e', opacity: 0.9 }), { color: '#22c55e', opacity: 0.36 });
  assert.deepEqual(normalizeAnnotationStyle('text', { fontFamily: 'Georgia', fontSize: 48, color: '#2563eb' }), { fontFamily: 'Georgia', fontSize: 48, lineHeight: 1.25, fontWeight: 600, color: '#2563eb' });
  // Family/color keep their deterministic fallback; a non-preset integer size
  // inside the supported range (e.g. from corner scaling) is stored exactly.
  assert.deepEqual(normalizeAnnotationStyle('text', { fontFamily: 'Comic Sans MS', fontSize: 31, color: 'red' }), { fontFamily: 'Arial', fontSize: 31, lineHeight: 1.25, fontWeight: 600, color: '#111827' });
  assert.throws(() => normalizeAnnotationStyle('text', { fontSize: 300 }), RangeError, 'an out-of-range size is never snapped to the default');
});

test('all existing annotation types store independent normalized Stage 6 styles', () => {
  const initial = doc();
  const rectangle = createRectangleAnnotation({ id: 'r', x: 20, y: 20, width: 180, height: 120, style: { strokeColor: '#2563eb', fillMode: 'solid', fillColor: '#facc15', strokeWidth: 6 } }, initial);
  const arrow = createArrowAnnotation({ id: 'a', x1: 50, y1: 200, x2: 300, y2: 400, style: { color: '#8b5cf6', strokeWidth: 8 } }, initial);
  const highlight = createHighlightAnnotation({ id: 'h', x: 20, y: 500, width: 180, height: 120, style: { color: '#22c55e' } }, initial);
  const marker = createMarkerAnnotation({ id: 'm', x: 500, y: 200, number: 1, style: { color: '#facc15' } }, initial);
  const text = createTextAnnotation({ id: 't', x: 600, y: 500, text: 'Styled', style: { fontFamily: 'Georgia', fontSize: 48, color: '#8b5cf6' } }, initial);
  assert.deepEqual(rectangle.style, { strokeColor: '#2563eb', fillMode: 'solid', fillColor: '#facc15', strokeWidth: 6 });
  assert.deepEqual(arrow.style, { color: '#8b5cf6', strokeWidth: 8 });
  assert.deepEqual(highlight.style, { color: '#22c55e', opacity: 0.36 });
  assert.deepEqual(marker.style, { radius: 20, color: '#facc15', text: '#111827' });
  assert.deepEqual(text.style, { fontFamily: 'Georgia', fontSize: 48, lineHeight: 1.25, fontWeight: 600, color: '#8b5cf6' });
  assert.notEqual(rectangle.style, normalizeAnnotationStyle('rectangle', rectangle.style));
});

test('marker foreground contrast is shared deterministic document style', () => {
  assert.equal(markerTextColor('#facc15'), '#111827');
  assert.equal(markerTextColor('#2563eb'), '#ffffff');
  assert.equal(markerTextColor('#111827'), '#ffffff');
  assert.equal(markerTextColor('#ffffff'), '#111827');
});

test('per-tool creation defaults are isolated, immutable, and do not enter document history', () => {
  const initial = doc();
  const history = createDocumentHistory(initial);
  const defaults = createToolDefaults();
  const rectangleDefaults = withToolDefault(defaults, 'rectangle', { strokeColor: '#2563eb', strokeWidth: 6 });
  const arrowDefaults = withToolDefault(rectangleDefaults, 'arrow', { color: '#8b5cf6', strokeWidth: 8 });
  const textDefaults = withToolDefault(arrowDefaults, 'text', { fontFamily: 'Georgia', fontSize: 48, color: '#22c55e' });
  assert.equal(history.entries.length, 1);
  assert.deepEqual(toolDefaultFor(textDefaults, 'rectangle'), { strokeColor: '#2563eb', fillMode: 'none', fillColor: '#ef4444', strokeWidth: 6 });
  assert.deepEqual(toolDefaultFor(textDefaults, 'arrow'), { color: '#8b5cf6', strokeWidth: 8 });
  assert.deepEqual(toolDefaultFor(textDefaults, 'text'), { fontFamily: 'Georgia', fontSize: 48, lineHeight: 1.25, fontWeight: 600, color: '#22c55e' });
  const first = createRectangleAnnotation({ id: 'r1', x: 10, y: 10, width: 100, height: 80, style: toolDefaultFor(textDefaults, 'rectangle') }, initial);
  const second = createRectangleAnnotation({ id: 'r2', x: 200, y: 10, width: 100, height: 80, style: toolDefaultFor(textDefaults, 'rectangle') }, initial);
  assert.deepEqual(first.style, second.style);
  assert.notEqual(first.style, second.style);
});

test('committed style edits are one-step history actions with exact undo, redo, and divergent redo clearing', () => {
  const initial = doc();
  const created = withAddedAnnotation(initial, createRectangleAnnotation({ id: 'r', x: 20, y: 20, width: 200, height: 100 }, initial));
  const blue = withUpdatedAnnotation(created, 'r', { style: { strokeColor: '#2563eb' } });
  const thick = withUpdatedAnnotation(blue, 'r', { style: { strokeWidth: 6 } });
  let history = createDocumentHistory(initial);
  for (const state of [created, blue, thick]) history = commitDocument(history, state);
  assert.equal(history.entries.length, 4);
  history = undoDocument(history);
  assert.deepEqual(currentDocument(history).annotations[0].style, { strokeColor: '#2563eb', fillMode: 'none', fillColor: '#ef4444', strokeWidth: 4 });
  history = undoDocument(history);
  assert.equal(currentDocument(history).annotations[0].style.strokeColor, '#ef4444');
  history = redoDocument(history);
  assert.equal(currentDocument(history).annotations[0].style.strokeColor, '#2563eb');
  history = commitDocument(history, withUpdatedAnnotation(currentDocument(history), 'r', { style: { fillMode: 'solid', fillColor: '#facc15' } }));
  assert.equal(history.entries.length, 4);
  assert.equal(currentDocument(redoDocument(history)).annotations[0].style.fillMode, 'solid');
});

test('text style edits retain content and restore exact semantic style through undo and redo', () => {
  const initial = doc();
  const created = withAddedAnnotation(initial, createTextAnnotation({ id: 't', x: 50, y: 50, text: 'Hello' }, initial));
  const font = withUpdatedAnnotation(created, 't', { style: { fontFamily: 'Georgia' } });
  const size = withUpdatedAnnotation(font, 't', { style: { fontSize: 48 } });
  const color = withUpdatedAnnotation(size, 't', { style: { color: '#2563eb' } });
  let history = createDocumentHistory(initial);
  for (const state of [created, font, size, color]) history = commitDocument(history, state);
  history = undoDocument(history);
  assert.deepEqual(currentDocument(history).annotations[0].style, { fontFamily: 'Georgia', fontSize: 48, lineHeight: 1.25, fontWeight: 600, color: '#111827' });
  history = redoDocument(history);
  assert.deepEqual(currentDocument(history).annotations[0].style, { fontFamily: 'Georgia', fontSize: 48, lineHeight: 1.25, fontWeight: 600, color: '#2563eb' });
});
