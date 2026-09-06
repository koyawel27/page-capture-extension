import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildMyGuidesUrl,
  buildPreviewUrl,
  buildStepEditorUrl,
  buildWorkspaceUrl,
  isValidGuideId,
  parseGuideLocation,
} from '../../src/guide/guide-nav.js';

const UUID_A = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';
const UUID_B = 'a1b2c3d4-e5f6-4a5b-8c9d-0e1f2a3b4c5d';

test('guide ids must be UUID-shaped strings', () => {
  assert.equal(isValidGuideId(UUID_A), true);
  assert.equal(isValidGuideId(UUID_A.toUpperCase()), true);
  assert.equal(isValidGuideId('abc'), false);
  assert.equal(isValidGuideId(''), false);
  assert.equal(isValidGuideId(null), false);
  assert.equal(isValidGuideId(42), false);
  assert.equal(isValidGuideId(`${UUID_A}/../x`), false);
});

test('empty or malformed search resolves to the My Guides view', () => {
  assert.deepEqual(parseGuideLocation(''), { view: 'my-guides', guideId: null, stepId: null });
  assert.deepEqual(parseGuideLocation('?'), { view: 'my-guides', guideId: null, stepId: null });
  assert.deepEqual(parseGuideLocation('?guide='), { view: 'my-guides', guideId: null, stepId: null });
  assert.deepEqual(parseGuideLocation('?guide=not-a-uuid'), { view: 'my-guides', guideId: null, stepId: null });
  assert.deepEqual(parseGuideLocation('?guide=1e2e1e2e'), { view: 'my-guides', guideId: null, stepId: null });
  assert.deepEqual(parseGuideLocation('?other=1'), { view: 'my-guides', guideId: null, stepId: null });
});

test('a valid guide id resolves to the Workspace view with the id preserved', () => {
  assert.deepEqual(parseGuideLocation(`?guide=${UUID_A}`), { view: 'workspace', guideId: UUID_A, stepId: null });
  assert.deepEqual(parseGuideLocation(`?guide=${UUID_B}&step=${UUID_A}`), { view: 'workspace', guideId: UUID_B, stepId: UUID_A });
});

test('a reserved but malformed step id is dropped without affecting the workspace location', () => {
  assert.deepEqual(parseGuideLocation(`?guide=${UUID_A}&step=oops`), { view: 'workspace', guideId: UUID_A, stepId: null });
  assert.deepEqual(parseGuideLocation(`?guide=${UUID_A}&step=`), { view: 'workspace', guideId: UUID_A, stepId: null });
});

test('parsed locations are frozen plain objects', () => {
  const location = parseGuideLocation(`?guide=${UUID_A}`);
  assert.equal(Object.isFrozen(location), true);
});

test('URL builders roundtrip through the parser', () => {
  assert.equal(buildMyGuidesUrl(), '/src/guide/guide.html');
  const url = buildWorkspaceUrl(UUID_A);
  assert.equal(url, `/src/guide/guide.html?guide=${UUID_A}`);
  assert.deepEqual(parseGuideLocation(url.slice(url.indexOf('?'))), { view: 'workspace', guideId: UUID_A, stepId: null });
  assert.throws(() => buildWorkspaceUrl('junk'), TypeError);
  const withStep = buildWorkspaceUrl(UUID_A, UUID_B);
  assert.equal(withStep, `/src/guide/guide.html?guide=${UUID_A}&step=${UUID_B}`);
  assert.deepEqual(
    parseGuideLocation(withStep.slice(withStep.indexOf('?'))),
    { view: 'workspace', guideId: UUID_A, stepId: UUID_B },
  );
  // A malformed step id cannot be built into the canonical URL.
  assert.throws(() => buildWorkspaceUrl(UUID_A, 'not-a-uuid'), TypeError);
  // Omitting the step keeps the exact M-G2 canonical form (root-absolute).
  assert.equal(buildWorkspaceUrl(UUID_A), `/src/guide/guide.html?guide=${UUID_A}`);
});

test('defect fix: navigation cycles never accumulate /src/guide path segments', () => {
  // pushState/replaceState resolve their argument exactly like
  // `new URL(path, currentUrl)` — this test replays the browser's own
  // resolution over many navigations. Starting from the canonical page,
  // alternating workspace <-> My Guides MUST stay on the canonical pathname;
  // a relative builder would reproduce /src/guide/src/guide/... here.
  const base = `chrome-extension://example-id${buildMyGuidesUrl()}`;
  let current = base;
  for (let cycle = 0; cycle < 25; cycle += 1) {
    current = new URL(buildWorkspaceUrl(UUID_A), current).href;
    assert.equal(new URL(current).pathname, '/src/guide/guide.html', `cycle ${cycle}: workspace path accumulated`);
    assert.equal(new URL(current).search, `?guide=${UUID_A}`);
    current = new URL(buildMyGuidesUrl(), current).href;
    assert.equal(new URL(current).pathname, '/src/guide/guide.html', `cycle ${cycle}: My Guides path accumulated`);
    assert.equal(new URL(current).search, '');
  }
  // Demonstrates WHY the builder must be root-absolute: a relative form
  // reproduces the owner-reported accumulation under the same resolution.
  const relativeResult = new URL('src/guide/guide.html', base).pathname;
  assert.equal(relativeResult, '/src/guide/src/guide/guide.html');
});

test('step editor URL builder produces the canonical saved-Step route', () => {
  assert.equal(
    buildStepEditorUrl(UUID_A, UUID_B),
    `/src/preview/preview.html?guide=${UUID_A}&step=${UUID_B}`,
  );
  assert.throws(() => buildStepEditorUrl('junk', UUID_B), TypeError);
  assert.throws(() => buildStepEditorUrl(UUID_A, 'junk'), TypeError);
  assert.throws(() => buildStepEditorUrl(UUID_A), TypeError);
});

test('preview URL builder produces the canonical Preview route', () => {
  assert.equal(buildPreviewUrl(UUID_A), `/src/guide/guide.html?guide=${UUID_A}&view=preview`);
  assert.equal(
    buildPreviewUrl(UUID_A, UUID_B),
    `/src/guide/guide.html?guide=${UUID_A}&view=preview&step=${UUID_B}`,
  );
  assert.throws(() => buildPreviewUrl('junk'), TypeError);
  assert.throws(() => buildPreviewUrl(UUID_A, 'not-a-uuid'), TypeError);
  assert.throws(() => buildPreviewUrl(), TypeError);
});

test('valid preview routes parse with the step id as return context only', () => {
  assert.deepEqual(parseGuideLocation(`?guide=${UUID_A}&view=preview`), {
    view: 'preview', guideId: UUID_A, stepId: null,
  });
  assert.deepEqual(parseGuideLocation(`?guide=${UUID_A}&view=preview&step=${UUID_B}`), {
    view: 'preview', guideId: UUID_A, stepId: UUID_B,
  });
});

test('preview parsing keeps every existing convention', () => {
  // Malformed step drops to null, exactly like the Workspace.
  assert.deepEqual(parseGuideLocation(`?guide=${UUID_A}&view=preview&step=oops`), {
    view: 'preview', guideId: UUID_A, stepId: null,
  });
  // Unknown view values never enter Preview.
  assert.deepEqual(parseGuideLocation(`?guide=${UUID_A}&view=print`), {
    view: 'workspace', guideId: UUID_A, stepId: null,
  });
  assert.deepEqual(parseGuideLocation(`?guide=${UUID_A}&view=`), {
    view: 'workspace', guideId: UUID_A, stepId: null,
  });
  // Malformed guide still falls back to My Guides, even with view=preview.
  assert.deepEqual(parseGuideLocation('?guide=junk&view=preview'), {
    view: 'my-guides', guideId: null, stepId: null,
  });
  assert.deepEqual(parseGuideLocation('?view=preview'), {
    view: 'my-guides', guideId: null, stepId: null,
  });
  // A built preview URL roundtrips through the parser.
  const built = buildPreviewUrl(UUID_A, UUID_B);
  assert.deepEqual(
    parseGuideLocation(built.slice(built.indexOf('?'))),
    { view: 'preview', guideId: UUID_A, stepId: UUID_B },
  );
  // Preview URLs stay root-absolute under navigation resolution.
  const resolved = new URL(buildPreviewUrl(UUID_A), 'chrome-extension://example-id/src/guide/guide.html');
  assert.equal(resolved.pathname, '/src/guide/guide.html');
});
