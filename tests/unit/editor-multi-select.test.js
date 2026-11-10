// Multi-selection slice: temporary selection state, marquee enclosure, group
// move clamped as one unit for every annotation type, multi-delete, and the
// one-Undo-step / no-op-adds-nothing history contract. Also pins the Text
// layout compatibility rule the long-word editor fix relies on.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createEditorDocument,
  createRectangleAnnotation,
  createEllipseAnnotation,
  createLineAnnotation,
  createArrowAnnotation,
  createHighlightAnnotation,
  createMarkerAnnotation,
  createTextAnnotation,
  createBlurAnnotation,
  createPixelateAnnotation,
  createRedactAnnotation,
  createFocusZoomAnnotation,
  withAddedAnnotation,
  withoutAnnotations,
  nextMarkerNumber,
} from '../../src/preview/editor-document.js';
import { createDocumentHistory, commitDocument, currentDocument, undoDocument, redoDocument } from '../../src/preview/editor-history.js';
import { createEditorViewState, withSelectionId, withSelectionIds, withToggledSelection } from '../../src/preview/editor-view-state.js';
import { annotationBounds, annotationsEnclosedBy, clampGroupDelta, groupBounds, translateAnnotationGeometry, withTranslatedAnnotations, sourceRectContains } from '../../src/preview/editor-geometry.js';
import { wrapTextLines } from '../../src/preview/editor-text-layout.js';
import { parseEditorDocument, serializeEditorDocument } from '../../src/preview/editor-document-io.js';

const W = 1200;
const H = 900;

function mixedDocument() {
  let doc = createEditorDocument({ imageWidth: W, imageHeight: H });
  const add = (create, fields) => { doc = withAddedAnnotation(doc, create(fields, doc)); };
  add(createRectangleAnnotation, { id: 'rect', x: 100, y: 100, width: 120, height: 80 });
  add(createEllipseAnnotation, { id: 'ellipse', x: 260, y: 100, width: 80, height: 60 });
  add(createLineAnnotation, { id: 'line', x1: 100, y1: 260, x2: 220, y2: 300 });
  add(createArrowAnnotation, { id: 'arrow', x1: 260, y1: 260, x2: 360, y2: 320 });
  add(createHighlightAnnotation, { id: 'highlight', x: 400, y: 100, width: 100, height: 30 });
  add(createMarkerAnnotation, { id: 'm1', x: 450, y: 250, number: 1 });
  add(createMarkerAnnotation, { id: 'm2', x: 520, y: 250, number: 2 });
  add(createTextAnnotation, { id: 'text', x: 100, y: 400, width: 200, height: 120, text: 'Group me' });
  add(createBlurAnnotation, { id: 'blur', x: 400, y: 400, width: 80, height: 60 });
  add(createPixelateAnnotation, { id: 'pixelate', x: 500, y: 400, width: 80, height: 60 });
  add(createRedactAnnotation, { id: 'redact', x: 600, y: 400, width: 80, height: 60 });
  add(createFocusZoomAnnotation, { id: 'focus', sourceX: 700, sourceY: 100, sourceSize: 60, calloutX: 800, calloutY: 80, calloutDiameter: 120 });
  return doc;
}

test('selection is temporary view state: ordered unique ids, single id only for exactly one', () => {
  let view = createEditorViewState();
  assert.deepEqual(view.selectionIds, []);
  view = withSelectionId(view, 'a');
  assert.deepEqual([view.selectionId, view.selectionIds], ['a', ['a']]);
  view = withSelectionIds(view, ['a', 'b', 'a', '', null]);
  assert.deepEqual([view.selectionId, view.selectionIds], [null, ['a', 'b']]);
  view = withToggledSelection(view, 'c');
  assert.deepEqual(view.selectionIds, ['a', 'b', 'c']);
  view = withToggledSelection(withToggledSelection(view, 'a'), 'b');
  assert.deepEqual([view.selectionId, view.selectionIds], ['c', ['c']]);
  assert.deepEqual(withSelectionId(view, null).selectionIds, []);
  assert.equal(Object.isFrozen(view.selectionIds), true);
});

test('marquee selects only annotations it FULLY encloses, in paint order, for every type', () => {
  const doc = mixedDocument();
  assert.deepEqual(annotationsEnclosedBy(doc.annotations, { x: 90, y: 90, width: 270, height: 240 }), ['rect', 'ellipse', 'line', 'arrow']);
  // Touching but not enclosing (rect extends to x=220) is not selected.
  assert.deepEqual(annotationsEnclosedBy(doc.annotations, { x: 90, y: 90, width: 100, height: 100 }), []);
  // A Focus Zoom is enclosed only when both lens and callout are.
  assert.deepEqual(annotationsEnclosedBy(doc.annotations, { x: 690, y: 70, width: 100, height: 100 }), []);
  assert.deepEqual(annotationsEnclosedBy(doc.annotations, { x: 690, y: 70, width: 240, height: 140 }), ['focus']);
  assert.ok(sourceRectContains({ x: 0, y: 0, width: W, height: H }, annotationBounds(doc.annotations[0])));
});

test('group translation moves every type as a whole and preserves relative positions', () => {
  const doc = mixedDocument();
  const ids = doc.annotations.map((a) => a.id);
  const moved = withTranslatedAnnotations(doc, ids, { x: 15, y: -20 });
  assert.deepEqual(moved.annotations.map((a) => a.id), ids, 'ids and paint order preserved');
  for (const [before, after] of doc.annotations.map((a, i) => [a, moved.annotations[i]])) {
    const b = annotationBounds(before); const a = annotationBounds(after);
    assert.deepEqual([a.x - b.x, a.y - b.y, a.width, a.height], [15, -20, b.width, b.height], `${before.id} translated whole`);
    assert.deepEqual(after.style, before.style, `${before.id} style untouched`);
  }
  const focusBefore = doc.annotations.find((a) => a.id === 'focus');
  const focusAfter = moved.annotations.find((a) => a.id === 'focus');
  assert.deepEqual([focusAfter.calloutX - focusAfter.sourceX, focusAfter.calloutY - focusAfter.sourceY, focusAfter.sourceSize, focusAfter.calloutDiameter],
    [focusBefore.calloutX - focusBefore.sourceX, focusBefore.calloutY - focusBefore.sourceY, focusBefore.sourceSize, focusBefore.calloutDiameter], 'lens/callout relationship and magnification kept');
  assert.deepEqual(moved.annotations.filter((a) => a.type === 'marker').map((a) => a.number), [1, 2], 'Numbers keep their values');
  assert.equal(moved.annotations.find((a) => a.id === 'text').text, 'Group me');
  assert.deepEqual(translateAnnotationGeometry(doc.annotations.find((a) => a.id === 'line'), { x: 1, y: 2 }), { x1: 101, y1: 262, x2: 221, y2: 302 });
  // Only listed ids move.
  const partial = withTranslatedAnnotations(doc, ['rect', 'm1'], { x: 5, y: 5 });
  assert.equal(partial.annotations.find((a) => a.id === 'ellipse'), doc.annotations.find((a) => a.id === 'ellipse'));
});

test('group delta is clamped as ONE unit at image and crop boundaries', () => {
  const doc = mixedDocument();
  const group = ['rect', 'm2', 'focus'].map((id) => doc.annotations.find((a) => a.id === id));
  const union = groupBounds(group);
  const image = { x: 0, y: 0, width: W, height: H };
  // Far left/up: the group stops when its union touches the edge; nobody overshoots.
  assert.deepEqual(clampGroupDelta(group, { x: -5000, y: -5000 }, image), { x: -union.x, y: -union.y });
  assert.deepEqual(clampGroupDelta(group, { x: 5000, y: 5000 }, image), { x: W - (union.x + union.width), y: H - (union.y + union.height) });
  const crop = { x: 50, y: 50, width: 900, height: 500 };
  const d = clampGroupDelta(group, { x: 9999, y: -9999 }, crop);
  const moved = withTranslatedAnnotations(doc, group.map((a) => a.id), d);
  const after = groupBounds(moved.annotations.filter((a) => ['rect', 'm2', 'focus'].includes(a.id)));
  assert.ok(sourceRectContains(crop, after), 'whole group stays in the crop');
  assert.equal(after.x + after.width, crop.x + crop.width);
  assert.equal(after.y, crop.y);
  assert.deepEqual(clampGroupDelta(group, { x: 3.4, y: -2.6 }, image), { x: 3, y: -3 }, 'integer deltas');
});

test('a completed group move is one Undo step; a zero move adds none', () => {
  const doc = mixedDocument();
  const ids = ['rect', 'arrow', 'text', 'blur', 'focus', 'm1'];
  let history = createDocumentHistory(doc);
  assert.equal(commitDocument(history, withTranslatedAnnotations(doc, ids, { x: 0, y: 0 })), history, 'no-op group gesture');
  history = commitDocument(history, withTranslatedAnnotations(doc, ids, { x: 30, y: 12 }));
  assert.equal(history.entries.length, 2);
  assert.equal(currentDocument(undoDocument(history)), doc);
  assert.equal(currentDocument(redoDocument(undoDocument(history))).annotations.find((a) => a.id === 'rect').x, 130);
});

test('Text moving down keeps its content floor and trims only empty box space at the image bottom', () => {
  let doc = createEditorDocument({ imageWidth: 600, imageHeight: 400 });
  doc = withAddedAnnotation(doc, createTextAnnotation({ id: 't', x: 10, y: 200, width: 200, height: 160, text: 'One line' }, doc));
  doc = withAddedAnnotation(doc, createRectangleAnnotation({ id: 'r', x: 300, y: 200, width: 50, height: 50 }, doc));
  const group = doc.annotations;
  const d = clampGroupDelta(group, { x: 0, y: 1000 }, { width: 600, height: 400 });
  const moved = withTranslatedAnnotations(doc, ['t', 'r'], d);
  const t = moved.annotations.find((a) => a.id === 't');
  assert.ok(t.y + t.height <= 400 && t.height >= 40, 'valid committed Text box');
  assert.equal(moved.annotations.find((a) => a.id === 'r').y - 200, d.y, 'same delta for every member');
});

test('multi-delete is one document change and keeps survivors, order, and numbering', () => {
  const doc = mixedDocument();
  const removed = withoutAnnotations(doc, ['m1', 'text', 'focus', 'missing']);
  assert.deepEqual(removed.annotations.map((a) => a.id), doc.annotations.map((a) => a.id).filter((id) => !['m1', 'text', 'focus'].includes(id)));
  assert.equal(removed.annotations.find((a) => a.id === 'm2').number, 2);
  assert.equal(nextMarkerNumber(removed), 3);
  assert.equal(withoutAnnotations(doc, ['missing']), doc);
  let history = commitDocument(createDocumentHistory(doc), removed);
  assert.equal(history.entries.length, 2);
  history = undoDocument(history);
  assert.equal(currentDocument(history), doc);
});

test('selection never enters the saved document schema', () => {
  const doc = withTranslatedAnnotations(mixedDocument(), ['rect'], { x: 1, y: 1 });
  const serialized = serializeEditorDocument(doc);
  assert.equal(JSON.stringify(serialized).includes('selection'), false);
  assert.deepEqual(parseEditorDocument(serialized, { imageWidth: W, imageHeight: H }).annotations.map((a) => a.id), doc.annotations.map((a) => a.id));
});

test('Text layout compatibility pin: an over-wide FIRST token stays one line; later ones split', () => {
  // Exact owner/Codex reproduction: 40 x "A", 32px, box width 80. Saved and
  // exported output keep this legacy layout; the editor fix adapts the
  // editor's own height instead of re-wrapping existing documents.
  const style = { fontFamily: 'Arial', fontSize: 32, lineHeight: 1.25, fontWeight: 600 };
  assert.deepEqual(wrapTextLines({ text: 'A'.repeat(40), width: 80, style }), ['A'.repeat(40)]);
  const url = 'https://example.com/a/very/long/path';
  assert.deepEqual(wrapTextLines({ text: url, width: 120, style: { ...style, fontSize: 16 } }), [url]);
  const middle = wrapTextLines({ text: `Open ${url}`, width: 120, style: { ...style, fontSize: 16 } });
  assert.ok(middle.length > 2 && middle[0] === 'Open', 'a later over-wide token is broken by characters');
  assert.deepEqual(wrapTextLines({ text: 'One\n\nThree', width: 300, style }), ['One', '', 'Three']);
});
