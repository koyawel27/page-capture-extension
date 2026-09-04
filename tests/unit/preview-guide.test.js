import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  activeGuideViewModel,
  captureNextStepDecision,
  dataUrlToPngBlob,
  resolveEditorGuideContext,
  saveAsStepErrorView,
} from '../../src/guide/guide-ui.js';
import { GUIDE_ERROR, GuideError, isGuideRecordLike } from '../../src/guide/guide-domain.js';

const GUIDE_ID = 'aaaaaaaa-1111-4111-8111-111111111111';
const OTHER_ID = 'bbbbbbbb-2222-4222-8222-222222222222';

function guideRecord(overrides = {}) {
  return {
    id: GUIDE_ID,
    title: 'Deploy guide',
    description: '',
    stepOrder: [],
    revision: 3,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

// A minimal valid 1x1 PNG data URL (red pixel), built without dependencies.
const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('captureNextStepDecision: set / keep / confirm-switch, never automatic switching', () => {
  assert.equal(captureNextStepDecision(null, GUIDE_ID), 'set');
  assert.equal(captureNextStepDecision(undefined, GUIDE_ID), 'set');
  assert.equal(captureNextStepDecision(GUIDE_ID, GUIDE_ID), 'keep');
  assert.equal(captureNextStepDecision(OTHER_ID, GUIDE_ID), 'confirm-switch');
});

test('resolveEditorGuideContext: active / none / stale, with revision from the fresh guide record', () => {
  const sessionRecord = { guideId: GUIDE_ID, openedAt: 1 };
  assert.deepEqual(resolveEditorGuideContext({ sessionRecord, guideRecord: guideRecord() }), {
    kind: 'active', guideId: GUIDE_ID, title: 'Deploy guide', revision: 3,
  });
  assert.equal(resolveEditorGuideContext({ sessionRecord: null, guideRecord: guideRecord() }).kind, 'none');
  assert.equal(resolveEditorGuideContext({ sessionRecord, guideRecord: null }).kind, 'stale');
  assert.equal(resolveEditorGuideContext({ sessionRecord, guideRecord: guideRecord({ id: OTHER_ID }) }).kind, 'stale');
  assert.equal(resolveEditorGuideContext({ sessionRecord: { guideId: '' }, guideRecord: guideRecord() }).kind, 'none');
});

test('activeGuideViewModel: valid guide shows the title; stale/malformed map to null', () => {
  assert.deepEqual(activeGuideViewModel(guideRecord()), { guideId: GUIDE_ID, title: 'Deploy guide' });
  assert.equal(activeGuideViewModel(null), null);
  assert.equal(activeGuideViewModel({ id: GUIDE_ID }), null);
  assert.equal(activeGuideViewModel(guideRecord({ revision: 'x' })), null);
});

test('dataUrlToPngBlob: converts the ORIGINAL capture data URL to an identical PNG Blob', async () => {
  const blob = await dataUrlToPngBlob(PNG_DATA_URL);
  assert.equal(blob.type, 'image/png');
  const originalBytes = Buffer.from(PNG_DATA_URL.split(',')[1], 'base64');
  const converted = new Uint8Array(await blob.arrayBuffer());
  assert.equal(converted.length, originalBytes.length);
  assert.deepEqual([...converted], [...originalBytes]);
  await assert.rejects(dataUrlToPngBlob('data:text/html;base64,AAAA'), TypeError);
  await assert.rejects(dataUrlToPngBlob('not-a-data-url'), TypeError);
});

test('saveAsStepErrorView: conflict / missing / fallback are distinct and bounded', () => {
  const conflict = saveAsStepErrorView(new GuideError(GUIDE_ERROR.REVISION_CONFLICT, 'changed'));
  assert.equal(conflict.kind, 'conflict');
  assert.equal(conflict.message, 'This guide changed while saving.');
  const missing = saveAsStepErrorView(new GuideError(GUIDE_ERROR.GUIDE_NOT_FOUND, 'gone'));
  assert.equal(missing.kind, 'missing');
  assert.equal(missing.message, 'The active guide no longer exists.');
  const generic = saveAsStepErrorView(new Error('quota'));
  assert.equal(generic.kind, 'error');
  assert.match(generic.message, /could not be saved/);
  assert.match(generic.message, /unchanged/);
});

test('guide record shape contract still holds for save-target validation', () => {
  assert.equal(isGuideRecordLike(guideRecord()), true);
  assert.equal(isGuideRecordLike(guideRecord({ stepOrder: 'nope' })), false);
});
