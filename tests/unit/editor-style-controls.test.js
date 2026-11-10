// Color/thickness controls slice: the expanded palette and integer width range
// are one contract across creation, strict persistence, and tool defaults; and
// a thickness gesture resolves once against its ORIGINAL target.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  ANNOTATION_COLORS,
  ANNOTATION_COLOR_VALUES,
  STROKE_WIDTHS,
  MIN_STROKE_WIDTH,
  MAX_STROKE_WIDTH,
  REDACT_COLORS,
  DEFAULT_HIGHLIGHT_STYLE,
  DEFAULT_MARKER_STYLE,
  isSupportedStrokeWidth,
  markerTextColor,
  normalizeAnnotationStyle,
  createEditorDocument,
  createRectangleAnnotation,
  createEllipseAnnotation,
  createLineAnnotation,
  createArrowAnnotation,
  createHighlightAnnotation,
  createMarkerAnnotation,
  createTextAnnotation,
  createRedactAnnotation,
  createFocusZoomAnnotation,
  withAddedAnnotation,
} from '../../src/preview/editor-document.js';
import { createDocumentHistory, commitDocument, currentDocument, undoDocument } from '../../src/preview/editor-history.js';
import { createToolDefaults, toolDefaultFor } from '../../src/preview/editor-tool-defaults.js';
import { createStyleAdjustment, resolveStyleAdjustment, RANGE_ADJUST_KEYS } from '../../src/preview/editor-style-adjustment.js';
import { parseEditorDocument, serializeEditorDocument } from '../../src/preview/editor-document-io.js';

const META = { imageWidth: 800, imageHeight: 600 };
const ORIGINAL = [
  ['Red', '#ef4444'], ['Orange', '#f97316'], ['Yellow', '#facc15'], ['Green', '#22c55e'],
  ['Blue', '#2563eb'], ['Purple', '#8b5cf6'], ['Black', '#111827'], ['White', '#ffffff'],
];

test('palette: 32 named swatches; the eight original canonical colors are unchanged and first', () => {
  assert.equal(ANNOTATION_COLORS.length, 32);
  assert.deepEqual(ANNOTATION_COLORS.slice(0, 8).map((c) => [c.name, c.value]), ORIGINAL);
  assert.equal(new Set(ANNOTATION_COLOR_VALUES).size, 32, 'unique values');
  assert.equal(new Set(ANNOTATION_COLORS.map((c) => c.name)).size, 32, 'unique accessible names');
  for (const { name, value } of ANNOTATION_COLORS) {
    assert.match(value, /^#[0-9a-f]{6}$/, `${name} is canonical lowercase hex`);
    assert.ok(['#111827', '#ffffff'].includes(markerTextColor(value)), `${name} has a deterministic Numbers contrast`);
  }
  assert.ok(ANNOTATION_COLORS.some((c) => /gray|silver|charcoal/i.test(c.name)), 'neutrals included');
  assert.ok(ANNOTATION_COLORS.some((c) => /^Light /.test(c.name)) && ANNOTATION_COLORS.some((c) => /^Dark /.test(c.name)), 'light and dark shades included');
  assert.equal(Object.isFrozen(ANNOTATION_COLORS), true);
  assert.equal(Object.isFrozen(ANNOTATION_COLORS[9]), true);
});

test('stroke width: integers 1-32; legacy 2/4/6/8 stay valid; everything else is unsupported', () => {
  assert.deepEqual([MIN_STROKE_WIDTH, MAX_STROKE_WIDTH], [1, 32]);
  assert.ok(STROKE_WIDTHS.every(isSupportedStrokeWidth));
  for (const width of [1, 3, 17, 32]) assert.equal(isSupportedStrokeWidth(width), true);
  for (const width of [0, 33, 2.5, -4, '6', null, undefined, NaN]) assert.equal(isSupportedStrokeWidth(width), false, String(width));
});

test('creation keeps expanded colors and widths for every type that uses them; fixed semantics stay fixed', () => {
  assert.deepEqual(normalizeAnnotationStyle('rectangle', { strokeColor: '#1e3a8a', fillMode: 'solid', fillColor: '#fde68a', strokeWidth: 32 }), { strokeColor: '#1e3a8a', fillMode: 'solid', fillColor: '#fde68a', strokeWidth: 32 });
  assert.deepEqual(normalizeAnnotationStyle('ellipse', { strokeColor: '#14b8a6', fillMode: 'none', fillColor: '#ef4444', strokeWidth: 1 }), { strokeColor: '#14b8a6', fillMode: 'none', fillColor: '#ef4444', strokeWidth: 1 });
  assert.deepEqual(normalizeAnnotationStyle('line', { color: '#6b7280', strokeWidth: 13 }), { color: '#6b7280', strokeWidth: 13 });
  assert.deepEqual(normalizeAnnotationStyle('arrow', { color: '#ec4899', strokeWidth: 27 }), { color: '#ec4899', strokeWidth: 27 });
  assert.deepEqual(normalizeAnnotationStyle('focus-zoom', { borderColor: '#4f46e5', strokeWidth: 11 }), { borderColor: '#4f46e5', strokeWidth: 11 });
  assert.deepEqual(normalizeAnnotationStyle('text', { color: '#92400e' }).color, '#92400e');
  // Highlight keeps its established opacity; Numbers keep fixed size + automatic contrast.
  assert.deepEqual(normalizeAnnotationStyle('highlight', { color: '#86efac', opacity: 1 }), { color: '#86efac', opacity: DEFAULT_HIGHLIGHT_STYLE.opacity });
  assert.deepEqual(normalizeAnnotationStyle('marker', { color: '#fde68a' }), { radius: DEFAULT_MARKER_STYLE.radius, color: '#fde68a', text: '#111827' });
  assert.deepEqual(normalizeAnnotationStyle('marker', { color: '#1e3a8a' }), { radius: DEFAULT_MARKER_STYLE.radius, color: '#1e3a8a', text: '#ffffff' });
  // Redact stays opaque Black/White only; the expanded palette does not apply.
  assert.deepEqual([...REDACT_COLORS], ['#000000', '#ffffff']);
  assert.equal(normalizeAnnotationStyle('redact', { color: '#2563eb' }).color, '#000000');
  // Tool defaults (session-only) accept the same contract.
  const defaults = createToolDefaults();
  assert.equal(toolDefaultFor(defaults, 'arrow').strokeWidth, 4);
});

function fullDocument() {
  let doc = createEditorDocument(META);
  const add = (create, fields) => { doc = withAddedAnnotation(doc, create(fields, doc)); };
  add(createRectangleAnnotation, { id: 'r', x: 10, y: 10, width: 80, height: 60, style: { strokeColor: '#b91c1c', fillMode: 'solid', fillColor: '#f3f4f6', strokeWidth: 1 } });
  add(createEllipseAnnotation, { id: 'e', x: 100, y: 10, width: 80, height: 60, style: { strokeColor: '#0ea5e9', fillMode: 'none', fillColor: '#ef4444', strokeWidth: 32 } });
  add(createLineAnnotation, { id: 'l', x1: 10, y1: 100, x2: 120, y2: 140, style: { color: '#374151', strokeWidth: 9 } });
  add(createArrowAnnotation, { id: 'a', x1: 150, y1: 100, x2: 260, y2: 160, style: { color: '#f43f5e', strokeWidth: 15 } });
  add(createHighlightAnnotation, { id: 'h', x: 300, y: 10, width: 100, height: 30, style: { color: '#c4b5fd' } });
  add(createMarkerAnnotation, { id: 'm', x: 330, y: 120, number: 1, style: { color: '#fdba74' } });
  add(createTextAnnotation, { id: 't', x: 10, y: 220, width: 200, height: 40, text: 'Palette text', style: { color: '#15803d' } });
  add(createRedactAnnotation, { id: 'x', x: 400, y: 220, width: 40, height: 40, style: { color: '#ffffff' } });
  add(createFocusZoomAnnotation, { id: 'f', sourceX: 500, sourceY: 300, sourceSize: 60, calloutX: 600, calloutY: 280, calloutDiameter: 120, style: { borderColor: '#a16207', strokeWidth: 21 } });
  return doc;
}

test('expanded colors and widths survive strict save/reopen unchanged', () => {
  const doc = fullDocument();
  const parsed = parseEditorDocument(JSON.parse(JSON.stringify(serializeEditorDocument(doc))), META);
  assert.deepEqual(parsed.annotations.map((a) => a.style), doc.annotations.map((a) => a.style));
});

test('legacy documents with only the original colors and 2/4/6/8 widths reopen unchanged', () => {
  let doc = createEditorDocument(META);
  doc = withAddedAnnotation(doc, createRectangleAnnotation({ id: 'r', x: 10, y: 10, width: 80, height: 60, style: { strokeColor: '#2563eb', fillMode: 'none', fillColor: '#ef4444', strokeWidth: 6 } }, doc));
  doc = withAddedAnnotation(doc, createArrowAnnotation({ id: 'a', x1: 150, y1: 100, x2: 260, y2: 160, style: { color: '#111827', strokeWidth: 2 } }, doc));
  const serialized = serializeEditorDocument(doc);
  assert.deepEqual(parseEditorDocument(serialized, META), doc);
});

test('strict parsing still rejects off-palette colors and out-of-range widths (no fallback)', () => {
  const base = serializeEditorDocument(fullDocument());
  const reject = (index, patch) => {
    const broken = structuredClone(base);
    Object.assign(broken.annotations[index].style, patch);
    assert.throws(() => parseEditorDocument(broken, META), /canonical/);
  };
  reject(0, { strokeColor: '#ff0000' });
  reject(1, { strokeWidth: 33 });
  reject(2, { strokeWidth: 0 });
  reject(3, { color: '#2563EB' }); // canonical values are lowercase
  reject(7, { color: '#ef4444' }); // Redact stays Black/White
  reject(8, { strokeWidth: 4.5 });
});

test('a thickness gesture resolves once against its ORIGINAL annotation, never the current selection', () => {
  const doc = fullDocument();
  const adjustment = createStyleAdjustment({ kind: 'annotation', id: 'l', type: 'line' }, 'strokeWidth', 9);
  // Many previews (drag/held key) then one resolution => one history entry.
  let history = createDocumentHistory(doc);
  const resolved = resolveStyleAdjustment(adjustment, 24, { document: doc, toolDefaults: createToolDefaults() });
  assert.equal(resolved.changed, true);
  history = commitDocument(history, resolved.document);
  assert.equal(history.entries.length, 2);
  assert.equal(currentDocument(history).annotations.find((a) => a.id === 'l').style.strokeWidth, 24);
  assert.equal(currentDocument(history).annotations.find((a) => a.id === 'a').style.strokeWidth, 15, 'another (e.g. newly selected) object is untouched');
  assert.equal(currentDocument(undoDocument(history)), doc);
});

test('no-op, missing target, type mismatch, and unsupported values resolve to no change', () => {
  const doc = fullDocument();
  const defaults = createToolDefaults();
  const none = (adjustment, value) => {
    const r = resolveStyleAdjustment(adjustment, value, { document: doc, toolDefaults: defaults });
    assert.equal(r.changed, false); assert.equal(r.document, doc); assert.equal(r.toolDefaults, defaults);
  };
  none(createStyleAdjustment({ kind: 'annotation', id: 'l', type: 'line' }, 'strokeWidth', 9), 9);
  none(createStyleAdjustment({ kind: 'annotation', id: 'deleted', type: 'line' }, 'strokeWidth', 9), 12);
  none(createStyleAdjustment({ kind: 'annotation', id: 'l', type: 'arrow' }, 'strokeWidth', 9), 12);
  none(createStyleAdjustment({ kind: 'annotation', id: 'l', type: 'line' }, 'strokeWidth', 9), 40);
  assert.throws(() => createStyleAdjustment({ kind: 'selection', type: 'line' }, 'strokeWidth', 9), RangeError);
});

test('a next-object default adjustment changes only session tool defaults (no document change)', () => {
  const doc = fullDocument();
  const defaults = createToolDefaults();
  const adjustment = createStyleAdjustment({ kind: 'default', type: 'arrow' }, 'strokeWidth', 4);
  const r = resolveStyleAdjustment(adjustment, 32, { document: doc, toolDefaults: defaults });
  assert.equal(r.document, doc);
  assert.equal(toolDefaultFor(r.toolDefaults, 'arrow').strokeWidth, 32);
  assert.equal(toolDefaultFor(r.toolDefaults, 'line').strokeWidth, 4, 'other tools unaffected');
  assert.ok(RANGE_ADJUST_KEYS.includes('ArrowRight') && RANGE_ADJUST_KEYS.includes('End'));
});
