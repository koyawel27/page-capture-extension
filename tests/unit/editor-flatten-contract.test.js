import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const previewSource = readFileSync(fileURLToPath(new URL('../../src/preview/preview.js', import.meta.url)), 'utf8');
const flattenSource = readFileSync(fileURLToPath(new URL('../../src/preview/editor-flatten.js', import.meta.url)), 'utf8');
const orderSource = readFileSync(fileURLToPath(new URL('../../src/preview/editor-render-order.js', import.meta.url)), 'utf8');

test('preview.js delegates flattened export rendering to the single shared renderer', () => {
  assert.match(previewSource, /import \{[^}]*flattenEditorDocument[^}]*\} from '\.\/editor-flatten\.js'/);
  const delegate = previewSource.slice(previewSource.indexOf('function renderEditedDocument'), previewSource.indexOf('function updateImageInfo'));
  assert.match(delegate, /flattenEditorDocument\(\{ image: els\.shot, document: doc \}\)/);
  assert.match(delegate, /canvas\.toDataURL\('image\/png'\)/);
  // No second flattened-render implementation may remain in preview.js.
  assert.doesNotMatch(previewSource, /function draw(FocusZoom|Privacy|Rectangle|Ellipse|Line|Highlight|Arrow|Marker|Text)Annotation?\(/);
  assert.equal(flattenSource.match(/function drawFocusZoomAnnotation\(/g)?.length, 1);
});

test('the shared renderer keeps the canonical order: base, privacy, Focus Zoom, ordinary annotations', () => {
  const orderPrivacy = flattenSource.indexOf('for (const annotation of ordered.privacy)');
  const orderFocus = flattenSource.indexOf('for (const annotation of ordered.focusZoom)');
  const orderContent = flattenSource.indexOf('for (const annotation of ordered.content)');
  assert.ok(orderPrivacy > 0 && orderFocus > orderPrivacy && orderContent > orderFocus);
  assert.match(flattenSource, /partitionAnnotationsForRender/);
  // Focus Zoom composes through the privacy-safe sampler only — never from
  // its own output canvas or another callout.
  assert.match(flattenSource, /composeFocusZoomRegionPixels/);
  assert.match(orderSource, /privacy:[\s\S]*focusZoom:[\s\S]*content:/);
});

test('live privacy rasters and lens composition share the extracted module', () => {
  assert.match(previewSource, /renderPrivacyRaster\(annotation, els\.shot\)/);
  assert.match(previewSource, /composeFocusRegionPixels\(annotation, els\.shot, currentEditorDocument\(\)\)/);
  assert.equal(flattenSource.match(/function renderPrivacyRaster\(/g)?.length, 1);
  assert.equal(flattenSource.match(/export function composeFocusRegionPixels\(/g)?.length, 1);
  // The pure sampler stays the only privacy transform consumer on this path.
  assert.match(flattenSource, /from '\.\/editor-privacy-renderer\.js'/);
});
