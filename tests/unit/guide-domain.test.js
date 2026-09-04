import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  GUIDE_ERROR,
  GuideError,
  MAX_DESCRIPTION_LENGTH,
  MAX_GUIDE_TITLE_LENGTH,
  assertRevisionMatches,
  createGuideRecord,
  createStepRecord,
  isGuideRecordLike,
  isStepRecordLike,
  normalizeDescription,
  normalizeGuideTitle,
  normalizeInstruction,
  normalizePlainText,
  validateRevision,
  validateStepOrderShape,
  withRevisionPatch,
} from '../../src/guide/guide-domain.js';

test('guide ids are collision-resistant UUIDs and records carry revision 1 and timestamps', () => {
  const a = createGuideRecord({ title: 'Deploy the service' });
  const b = createGuideRecord({ title: 'Deploy the service' });
  assert.match(a.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.notEqual(a.id, b.id);
  assert.equal(a.revision, 1);
  assert.deepEqual(a.stepOrder, []);
  assert.equal(a.createdAt, a.updatedAt);
  assert.ok(Number.isFinite(a.createdAt));
});

test('guide title is required, trimmed, and length-bounded', () => {
  assert.equal(normalizeGuideTitle('  Deploy guide  '), 'Deploy guide');
  assert.throws(() => createGuideRecord({ title: '   ' }), (error) => error.code === GUIDE_ERROR.GUIDE_TITLE_REQUIRED);
  assert.throws(() => createGuideRecord({}), (error) => error.code === GUIDE_ERROR.GUIDE_TITLE_REQUIRED);
  assert.throws(
    () => createGuideRecord({ title: 'x'.repeat(MAX_GUIDE_TITLE_LENGTH + 1) }),
    (error) => error.code === GUIDE_ERROR.TEXT_TOO_LONG,
  );
  assert.equal(normalizeGuideTitle('x'.repeat(MAX_GUIDE_TITLE_LENGTH)).length, MAX_GUIDE_TITLE_LENGTH);
});

test('plain text preserves internal whitespace and newlines and never collapses paragraphs', () => {
  const instruction = 'Step one\n\n  indented line  \n\ttabbed';
  assert.equal(normalizeInstruction(`  ${instruction}  \n`), instruction);
  assert.equal(normalizeInstruction(''), '');
  assert.equal(normalizeDescription(null), '');
  assert.throws(
    () => normalizeInstruction('y'.repeat(MAX_DESCRIPTION_LENGTH + 1)),
    (error) => error.code === GUIDE_ERROR.TEXT_TOO_LONG,
  );
  assert.equal(normalizePlainText('  spaced  ', { maxLength: 10 }), 'spaced');
  assert.throws(() => normalizePlainText(42, { label: 'x' }), (error) => error.code === GUIDE_ERROR.INVALID_INPUT);
  assert.throws(() => normalizePlainText('', { label: 'x', required: true }), (error) => error.code === GUIDE_ERROR.INVALID_INPUT);
});

test('step records denormalize guideId, default empty text, and never include browsing metadata', () => {
  const step = createStepRecord({ guideId: 'g-1', doc: { imageWidth: 10, imageHeight: 10, cropRect: null, annotations: [] }, title: ' Open app ', instruction: 'Line1\r\nLine2' });
  assert.ok(step.doc && typeof step.doc === 'object');
  assert.equal(step.title, 'Open app');
  assert.equal(step.instruction, 'Line1\r\nLine2');
  assert.equal(step.revision, 1);
  const serialized = JSON.stringify(step);
  assert.equal(serialized.includes('http'), false);
  assert.throws(() => createStepRecord({ guideId: '', doc: {} }), (error) => error.code === GUIDE_ERROR.INVALID_INPUT);
  assert.throws(() => createStepRecord({ guideId: 'g-1' }), (error) => error.code === GUIDE_ERROR.INVALID_INPUT);
});

test('revisions and stepOrder shapes are validated with typed errors', () => {
  assert.throws(() => validateRevision(0), (error) => error.code === GUIDE_ERROR.INVALID_REVISION);
  assert.throws(() => validateRevision(1.5), (error) => error.code === GUIDE_ERROR.INVALID_REVISION);
  assert.equal(validateRevision(3), 3);
  assert.deepEqual([...validateStepOrderShape(['b', 'a'])], ['b', 'a']);
  assert.throws(() => validateStepOrderShape('nope'), (error) => error.code === GUIDE_ERROR.INVALID_STEP_ORDER);
  assert.throws(() => validateStepOrderShape(['a', 'a']), (error) => error.code === GUIDE_ERROR.INVALID_STEP_ORDER);
  assert.throws(() => validateStepOrderShape([1, 2]), (error) => error.code === GUIDE_ERROR.INVALID_STEP_ORDER);
});

test('compare-and-swap guard rejects stale revisions with REVISION_CONFLICT and never mutates', () => {
  const record = createGuideRecord({ title: 'T' });
  assert.equal(assertRevisionMatches(record, 1, 'guide'), record);
  assert.throws(
    () => assertRevisionMatches(record, 2, 'guide'),
    (error) => error instanceof GuideError && error.code === GUIDE_ERROR.REVISION_CONFLICT,
  );
  assert.throws(() => assertRevisionMatches(null, 1, 'guide'), (error) => error.code === GUIDE_ERROR.REVISION_CONFLICT);
  assert.throws(() => assertRevisionMatches(record, 0, 'guide'), (error) => error.code === GUIDE_ERROR.INVALID_REVISION);
});

test('revision patches bump revision, refresh updatedAt, and cannot touch identity or revision', () => {
  const record = createGuideRecord({ title: 'T' });
  const patched = withRevisionPatch(record, { title: 'T2', revision: 99, id: 'evil', createdAt: 0 });
  assert.equal(patched.revision, 2);
  assert.equal(patched.title, 'T2');
  assert.equal(patched.id, record.id);
  assert.equal(patched.createdAt, record.createdAt);
  assert.ok(patched.updatedAt >= record.updatedAt);
  assert.equal(Object.isFrozen(patched), true);
});

test('record shape predicates accept persisted records and reject junk', () => {
  const guide = createGuideRecord({ title: 'T' });
  assert.equal(isGuideRecordLike(guide), true);
  assert.equal(isGuideRecordLike({ ...guide, revision: 0 }), false);
  assert.equal(isGuideRecordLike(null), false);
  const step = createStepRecord({ guideId: guide.id, doc: {}, title: '', instruction: '' });
  assert.equal(isStepRecordLike(step), true);
  assert.equal(isStepRecordLike({ ...step, guideId: '' }), false);
});
