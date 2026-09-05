import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parsePreviewBootContext } from '../../src/preview/preview-boot.js';
import {
  canonicalStepEditBaseline,
  createStepEditSession,
  createStepSaveController,
  decideStepEditCancel,
  disarmStepEditUnloadProtection,
  handleStepEditBeforeUnload,
  resolveSavedStepContext,
  saveStepAvailability,
  shouldReplaceStepEditNotice,
  stepEditActionsFor,
  syncStepEditUnloadProtection,
  STEP_EDIT_NOTICE_KIND,
} from '../../src/preview/preview-step-edit.js';
import { GUIDE_ERROR, GuideError } from '../../src/guide/guide-domain.js';
import {
  createEditorDocument,
  createRectangleAnnotation,
  withAddedAnnotation,
  withUpdatedAnnotation,
} from '../../src/preview/editor-document.js';
import { serializeEditorDocument } from '../../src/preview/editor-document-io.js';

const GUIDE_ID = 'aaaaaaaa-1111-4111-8111-111111111111';
const STEP_ID = 'bbbbbbbb-2222-4222-8222-222222222222';
const OTHER_ID = 'cccccccc-3333-4333-8333-333333333333';
const CAPTURE_ID = 'capture-claim-token-123';

const SOURCE_WIDTH = 640;
const SOURCE_HEIGHT = 480;

function persistedDoc() {
  const base = createEditorDocument({ imageWidth: SOURCE_WIDTH, imageHeight: SOURCE_HEIGHT });
  const annotated = withAddedAnnotation(base, createRectangleAnnotation(
    { id: 'rect-persisted-1', x: 40, y: 40, width: 160, height: 120 },
    base,
  ));
  return structuredClone(serializeEditorDocument(annotated));
}

function guideRecord(overrides = {}) {
  return {
    id: GUIDE_ID,
    title: 'Deploy guide',
    description: '',
    stepOrder: [STEP_ID],
    revision: 2,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function stepRecord(overrides = {}) {
  return {
    id: STEP_ID,
    guideId: GUIDE_ID,
    title: 'Step 1',
    instruction: '',
    doc: persistedDoc(),
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function sourceRecord(overrides = {}) {
  return {
    stepId: STEP_ID,
    shot: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
    width: SOURCE_WIDTH,
    height: SOURCE_HEIGHT,
    mime: 'image/png',
    ...overrides,
  };
}

function fakeStore({ guide = guideRecord(), step = stepRecord(), source = sourceRecord() } = {}) {
  const calls = { getGuide: 0, getStep: 0, getSource: 0 };
  return {
    calls,
    async getGuide() { calls.getGuide += 1; return guide; },
    async getStep() { calls.getStep += 1; return step; },
    async getSource() { calls.getSource += 1; return source; },
  };
}

async function rejectsGuideError(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof GuideError, `expected GuideError, got ${error}`);
    assert.equal(error.code, code);
    return true;
  });
}

test('boot parser accepts a capture id', () => {
  assert.deepEqual(parsePreviewBootContext(`?id=${CAPTURE_ID}`), { kind: 'capture', captureId: CAPTURE_ID });
});

test('boot parser accepts guide+step', () => {
  assert.deepEqual(parsePreviewBootContext(`?guide=${GUIDE_ID}&step=${STEP_ID}`), {
    kind: 'saved-step',
    guideId: GUIDE_ID,
    stepId: STEP_ID,
  });
});

test('boot parser rejects mixed, partial, malformed, and empty contexts', () => {
  const invalid = [
    `?id=${CAPTURE_ID}&guide=${GUIDE_ID}&step=${STEP_ID}`,
    `?id=${CAPTURE_ID}&guide=${GUIDE_ID}`,
    `?guide=${GUIDE_ID}`,
    `?step=${STEP_ID}`,
    '?guide=not-a-uuid&step=also-not-a-uuid',
    `?guide=${GUIDE_ID}&step=nope`,
    `?guide=&step=${STEP_ID}`,
    '?id=',
    '',
  ];
  for (const search of invalid) {
    assert.throws(
      () => parsePreviewBootContext(search),
      (error) => error instanceof GuideError && error.code === GUIDE_ERROR.INVALID_BOOT_CONTEXT,
      `expected INVALID_BOOT_CONTEXT for ${JSON.stringify(search)}`,
    );
  }
});

test('saved-step loader returns source, parsed document, and canonical baseline without writing', async () => {
  const store = fakeStore();
  const resolved = await resolveSavedStepContext({ guideId: GUIDE_ID, stepId: STEP_ID, store });
  assert.equal(resolved.guide.id, GUIDE_ID);
  assert.equal(resolved.step.id, STEP_ID);
  assert.equal(resolved.step.revision, 1);
  assert.ok(resolved.sourceBlob instanceof Blob);
  assert.equal(resolved.sourceWidth, SOURCE_WIDTH);
  assert.equal(resolved.sourceHeight, SOURCE_HEIGHT);
  // Persisted annotation survives the strict roundtrip.
  assert.deepEqual(resolved.document.annotations.map((entry) => entry.id), ['rect-persisted-1']);
  assert.deepEqual(resolved.baselineSerialized, serializeEditorDocument(resolved.document));
  // Read contract: one read per record, zero writes (fake store has no writers).
  assert.deepEqual(store.calls, { getGuide: 1, getStep: 1, getSource: 1 });
});

test('saved-step loader rejects invalid ids before touching storage', async () => {
  const store = fakeStore();
  await rejectsGuideError(
    resolveSavedStepContext({ guideId: 'nope', stepId: STEP_ID, store }),
    GUIDE_ERROR.INVALID_BOOT_CONTEXT,
  );
  await rejectsGuideError(
    resolveSavedStepContext({ guideId: GUIDE_ID, stepId: '', store }),
    GUIDE_ERROR.INVALID_BOOT_CONTEXT,
  );
  assert.deepEqual(store.calls, { getGuide: 0, getStep: 0, getSource: 0 });
});

test('saved-step loader maps missing records and ownership mismatches', async () => {
  await rejectsGuideError(
    resolveSavedStepContext({ guideId: GUIDE_ID, stepId: STEP_ID, store: fakeStore({ guide: null }) }),
    GUIDE_ERROR.GUIDE_NOT_FOUND,
  );
  await rejectsGuideError(
    resolveSavedStepContext({ guideId: GUIDE_ID, stepId: STEP_ID, store: fakeStore({ step: null }) }),
    GUIDE_ERROR.STEP_NOT_FOUND,
  );
  await rejectsGuideError(
    resolveSavedStepContext({
      guideId: GUIDE_ID,
      stepId: STEP_ID,
      store: fakeStore({ step: stepRecord({ guideId: OTHER_ID }) }),
    }),
    GUIDE_ERROR.STEP_NOT_FOUND,
  );
});

test('saved-step loader rejects missing source, malformed doc, and dimension mismatch', async () => {
  await rejectsGuideError(
    resolveSavedStepContext({ guideId: GUIDE_ID, stepId: STEP_ID, store: fakeStore({ source: null }) }),
    GUIDE_ERROR.STEP_NOT_FOUND,
  );
  await rejectsGuideError(
    resolveSavedStepContext({
      guideId: GUIDE_ID,
      stepId: STEP_ID,
      store: fakeStore({ step: stepRecord({ doc: { nope: true } }) }),
    }),
    GUIDE_ERROR.INVALID_DOCUMENT,
  );
  // Source claims different dimensions than the doc was validated against.
  await rejectsGuideError(
    resolveSavedStepContext({
      guideId: GUIDE_ID,
      stepId: STEP_ID,
      store: fakeStore({ source: sourceRecord({ width: 320, height: 240 }) }),
    }),
    GUIDE_ERROR.INVALID_DOCUMENT,
  );
});

// ---------- Slice B: mode action matrix ----------

test('mode actions: capture shows capture Guide actions, never step editing', () => {
  assert.deepEqual(stepEditActionsFor('capture'), { captureGuideActions: true, stepEditActions: false });
  assert.deepEqual(stepEditActionsFor(undefined), { captureGuideActions: true, stepEditActions: false });
});

test('mode actions: saved-step shows step editing, never capture Guide actions', () => {
  assert.deepEqual(stepEditActionsFor('saved-step'), { captureGuideActions: false, stepEditActions: true });
});

// ---------- Slice B: canonical dirty baseline ----------

function annotatedDoc() {
  const base = createEditorDocument({ imageWidth: SOURCE_WIDTH, imageHeight: SOURCE_HEIGHT });
  return withAddedAnnotation(base, createRectangleAnnotation(
    { id: 'rect-dirty-1', x: 40, y: 40, width: 160, height: 120 },
    base,
  ));
}

test('canonical baseline is stable across serialize/parse roundtrips', () => {
  const doc = annotatedDoc();
  const once = canonicalStepEditBaseline(serializeEditorDocument(doc));
  const roundtripped = canonicalStepEditBaseline(JSON.parse(JSON.stringify(serializeEditorDocument(doc))));
  assert.equal(once, roundtripped);
  // A semantic mutation changes the encoding.
  const moved = withUpdatedAnnotation(doc, 'rect-dirty-1', { x: 41 });
  assert.notEqual(canonicalStepEditBaseline(moved), once);
});

test('dirty session: clean at load, dirty on mutation, clean on exact undo, dirty on redo', () => {
  const pristine = annotatedDoc();
  const session = createStepEditSession({ baseline: canonicalStepEditBaseline(pristine) });
  assert.equal(session.saveAvailable, false);
  assert.equal(session.isDirty(pristine), false);
  const mutated = withUpdatedAnnotation(pristine, 'rect-dirty-1', { x: 41 });
  assert.equal(session.isDirty(mutated), true);
  // Undo exactly back to baseline content (new object identity, same content).
  const undone = structuredClone(pristine);
  assert.equal(session.isDirty(undone), false);
  assert.equal(session.isDirty(mutated), true);
});

test('dirty session: view-only wrappers do not affect the baseline', () => {
  const pristine = annotatedDoc();
  const session = createStepEditSession({ baseline: canonicalStepEditBaseline(pristine) });
  // Extra envelope keys around the document are not part of persisted state;
  // the session compares document content only at the caller's granularity.
  assert.equal(session.isDirty(structuredClone(pristine)), false);
});

test('dirty session requires a canonical baseline and rejects empty rebaselines', () => {
  assert.throws(() => createStepEditSession({}), (error) => error instanceof GuideError);
  assert.throws(() => createStepEditSession({ baseline: '' }), (error) => error instanceof GuideError);
  const session = createStepEditSession({ baseline: canonicalStepEditBaseline(annotatedDoc()) });
  assert.throws(() => session.markSaved(''), (error) => error instanceof GuideError);
});

// ---------- Slice B: cancel decision contract ----------

test('cancel decision: clean proceeds without asking', () => {
  let asked = 0;
  const decision = decideStepEditCancel({ dirty: false, confirmDiscard: () => { asked += 1; return false; } });
  assert.equal(decision, 'proceed');
  assert.equal(asked, 0);
});

test('cancel decision: dirty confirm permits return, reject stays', () => {
  assert.equal(decideStepEditCancel({ dirty: true, confirmDiscard: () => true }), 'proceed');
  assert.equal(decideStepEditCancel({ dirty: true, confirmDiscard: () => false }), 'stay');
});

test('cancel decision: dirty without a confirm function fails closed', () => {
  assert.throws(() => decideStepEditCancel({ dirty: true }), (error) => error instanceof GuideError);
});

// ---------- Slice B: dirty-only beforeunload ----------

function fakeUnloadTarget() {
  const listeners = new Map();
  return {
    listeners,
    addEventListener(type, fn) {
      listeners.set(type, [...(listeners.get(type) ?? []), fn]);
    },
    removeEventListener(type, fn) {
      listeners.set(type, (listeners.get(type) ?? []).filter((entry) => entry !== fn));
    },
    dispatchUnload() {
      const event = {
        type: 'beforeunload',
        cancelable: true,
        defaultPrevented: false,
        returnValue: undefined,
        preventDefault() {
          this.defaultPrevented = true;
        },
      };
      for (const fn of listeners.get('beforeunload') ?? []) fn(event);
      return event;
    },
  };
}

test('beforeunload: clean never arms, dirty arms, clean again disarms', () => {
  const target = fakeUnloadTarget();
  assert.equal(syncStepEditUnloadProtection(target, false), false);
  assert.equal(target.listeners.get('beforeunload')?.length ?? 0, 0);
  assert.equal(syncStepEditUnloadProtection(target, true), true);
  assert.equal(syncStepEditUnloadProtection(target, true), true);
  assert.equal(target.listeners.get('beforeunload')?.length ?? 0, 1);
  const guarded = target.dispatchUnload();
  assert.equal(guarded.defaultPrevented, true);
  assert.equal(guarded.returnValue, true);
  assert.equal(syncStepEditUnloadProtection(target, false), false);
  assert.equal(target.listeners.get('beforeunload')?.length ?? 0, 0);
  const unguarded = target.dispatchUnload();
  assert.equal(unguarded.defaultPrevented, false);
});

test('beforeunload: dispose removes the listener', () => {
  const target = fakeUnloadTarget();
  syncStepEditUnloadProtection(target, true);
  assert.equal(disarmStepEditUnloadProtection(target), false);
  assert.equal(target.listeners.get('beforeunload')?.length ?? 0, 0);
});

test('beforeunload guard handler warns unconditionally when invoked', () => {
  const event = { preventDefault() { this.defaultPrevented = true; } };
  handleStepEditBeforeUnload(event);
  assert.equal(event.defaultPrevented, true);
  assert.equal(event.returnValue, true);
});

// ---------- Slice B: zero writes ----------

test('step-edit module exposes no persistence writers', async () => {
  const module = await import('../../src/preview/preview-step-edit.js');
  const names = Object.keys(module);
  for (const banned of ['saveStepDocument', 'updateStepText', 'reorderSteps', 'deleteStep', 'addStep', 'createGuideWithStep', 'persistStep', 'writeStep']) {
    assert.ok(!names.includes(banned), `must not export ${banned}`);
  }
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../../src/preview/preview-step-edit.js', import.meta.url), 'utf8');
  assert.ok(!source.includes('guide-store'), 'loader module must not touch the persistence layer directly');
});

// ---------- Slice C: save availability ----------

test('save availability: dirty + idle + available enables, everything else disables', () => {
  assert.equal(saveStepAvailability({ dirty: true, saving: false, saveAvailable: true }), true);
  assert.equal(saveStepAvailability({ dirty: false, saving: false, saveAvailable: true }), false);
  assert.equal(saveStepAvailability({ dirty: true, saving: true, saveAvailable: true }), false);
  assert.equal(saveStepAvailability({ dirty: true, saving: false, saveAvailable: false }), false);
  assert.equal(saveStepAvailability({}), false);
});

// ---------- Slice C: save controller ----------

function fakeSaveStore({ fail = null } = {}) {
  const calls = [];
  return {
    calls,
    async saveStepDocument(stepId, payload, expectedRevision) {
      calls.push({ stepId, payload, expectedRevision });
      if (fail) throw fail;
      return stepRecord({ revision: expectedRevision + 1, doc: payload.doc });
    },
  };
}

function fakeThumbnailBuilder(seen = null) {
  return async (blob, doc) => {
    seen?.push({ blob, doc });
    return { thumb: new Blob(['thumb-bytes']), width: 32, height: 24 };
  };
}

test('save controller requires a store and a thumbnail builder', () => {
  assert.throws(() => createStepSaveController({}), (error) => error instanceof GuideError);
  assert.throws(
    () => createStepSaveController({ store: fakeSaveStore() }),
    (error) => error instanceof GuideError,
  );
});

test('save persists canonical doc + thumbnail with the expected revision, nothing else', async () => {
  const store = fakeSaveStore();
  const seen = [];
  const controller = createStepSaveController({ store, buildThumbnail: fakeThumbnailBuilder(seen) });
  const current = withUpdatedAnnotation(annotatedDoc(), 'rect-dirty-1', { x: 77 });
  const source = sourceRecord();
  const result = await controller.save({
    stepId: STEP_ID,
    currentDocument: current,
    expectedRevision: 4,
    sourceBlob: source.shot,
  });
  assert.equal(result.step.revision, 5);
  assert.equal(store.calls.length, 1);
  const call = store.calls[0];
  assert.equal(call.stepId, STEP_ID);
  assert.equal(call.expectedRevision, 4);
  // Payload carries screenshot-owned fields only — no title/instruction,
  // order, guide revision, or source bytes can leak through this call.
  assert.deepEqual(Object.keys(call.payload).sort(), ['doc', 'thumb']);
  assert.deepEqual(Object.keys(call.payload.thumb).sort(), ['height', 'thumb', 'width']);
  // Thumbnail is built from the immutable source and the CURRENT document.
  assert.equal(seen.length, 1);
  assert.equal(seen[0].blob, source.shot);
  assert.deepEqual(seen[0].doc, result.serialized);
});

test('save rejects invalid step ids and missing sources before touching storage', async () => {
  const store = fakeSaveStore();
  const controller = createStepSaveController({ store, buildThumbnail: fakeThumbnailBuilder() });
  await rejectsGuideError(
    controller.save({ stepId: 'junk', currentDocument: annotatedDoc(), expectedRevision: 1, sourceBlob: sourceRecord().shot }),
    GUIDE_ERROR.INVALID_BOOT_CONTEXT,
  );
  await rejectsGuideError(
    controller.save({ stepId: STEP_ID, currentDocument: annotatedDoc(), expectedRevision: 1, sourceBlob: null }),
    GUIDE_ERROR.INVALID_DOCUMENT,
  );
  assert.equal(store.calls.length, 0);
});

test('save strict-serializes: malformed documents never reach the store', async () => {
  const store = fakeSaveStore();
  const controller = createStepSaveController({ store, buildThumbnail: fakeThumbnailBuilder() });
  await rejectsGuideError(
    controller.save({ stepId: STEP_ID, currentDocument: { junk: true }, expectedRevision: 1, sourceBlob: sourceRecord().shot }),
    GUIDE_ERROR.INVALID_DOCUMENT,
  );
  assert.equal(store.calls.length, 0);
});

test('save dedupes in-flight attempts to a single persistence call', async () => {
  const store = fakeSaveStore();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const controller = createStepSaveController({
    store,
    buildThumbnail: async () => {
      await gate;
      return { thumb: new Blob(['t']), width: 32, height: 24 };
    },
  });
  const args = { stepId: STEP_ID, currentDocument: annotatedDoc(), expectedRevision: 1, sourceBlob: sourceRecord().shot };
  const first = controller.save(args);
  assert.equal(controller.saving, true);
  const second = await controller.save(args);
  assert.deepEqual(second, { deduped: true });
  release();
  const result = await first;
  assert.equal(result.step.revision, 2);
  assert.equal(store.calls.length, 1);
  assert.equal(controller.saving, false);
});

test('save failures propagate without retry and keep the store call count at one', async () => {
  const conflict = new GuideError(GUIDE_ERROR.REVISION_CONFLICT, 'stale writer');
  const store = fakeSaveStore({ fail: conflict });
  const controller = createStepSaveController({ store, buildThumbnail: fakeThumbnailBuilder() });
  await rejectsGuideError(
    controller.save({ stepId: STEP_ID, currentDocument: annotatedDoc(), expectedRevision: 1, sourceBlob: sourceRecord().shot }),
    GUIDE_ERROR.REVISION_CONFLICT,
  );
  assert.equal(store.calls.length, 1);
  assert.equal(controller.saving, false);
});

test('thumbnail generation failure produces zero persistence', async () => {
  const store = fakeSaveStore();
  const controller = createStepSaveController({
    store,
    buildThumbnail: async () => { throw new Error('flatten failed'); },
  });
  await assert.rejects(controller.save({
    stepId: STEP_ID,
    currentDocument: annotatedDoc(),
    expectedRevision: 1,
    sourceBlob: sourceRecord().shot,
  }));
  assert.equal(store.calls.length, 0);
});

// ---------- Slice C: post-save session advancement ----------

test('adoptSavedStep advances revision + baseline together, session turns clean', () => {
  const pristine = annotatedDoc();
  const session = createStepEditSession({ baseline: canonicalStepEditBaseline(pristine), expectedRevision: 2 });
  assert.equal(session.expectedRevision, 2);
  const edited = withUpdatedAnnotation(pristine, 'rect-dirty-1', { x: 90 });
  assert.equal(session.isDirty(edited), true);
  session.adoptSavedStep({ revision: 3, document: edited });
  assert.equal(session.expectedRevision, 3);
  assert.equal(session.isDirty(edited), false);
  assert.equal(session.isDirty(structuredClone(edited)), false);
  const further = withUpdatedAnnotation(edited, 'rect-dirty-1', { x: 91 });
  assert.equal(session.isDirty(further), true);
});

test('adoptSavedStep rejects missing revisions', () => {
  const session = createStepEditSession({ baseline: canonicalStepEditBaseline(annotatedDoc()), expectedRevision: 1 });
  assert.throws(() => session.adoptSavedStep({ revision: 0, document: annotatedDoc() }), (error) => error instanceof GuideError);
  assert.throws(() => session.adoptSavedStep({ document: annotatedDoc() }), (error) => error instanceof GuideError);
});

// ---------- Slice D: notice precedence ----------

test('notice kinds are frozen and precedence is deterministic', () => {
  assert.ok(Object.isFrozen(STEP_EDIT_NOTICE_KIND));
  assert.equal(STEP_EDIT_NOTICE_KIND.CONFLICT, 'conflict');
  // Empty bar accepts anything; nothing replaces nothing.
  assert.equal(shouldReplaceStepEditNotice(null, 'conflict'), true);
  assert.equal(shouldReplaceStepEditNotice(null, null), false);
  assert.equal(shouldReplaceStepEditNotice('conflict', null), false);
  // Conflict outranks errors and saved states; errors outrank saved.
  assert.equal(shouldReplaceStepEditNotice('error', 'conflict'), true);
  assert.equal(shouldReplaceStepEditNotice('saved', 'error'), true);
  assert.equal(shouldReplaceStepEditNotice('saved', 'conflict'), true);
  assert.equal(shouldReplaceStepEditNotice('conflict', 'error'), false);
  assert.equal(shouldReplaceStepEditNotice('conflict', 'saved'), false);
  assert.equal(shouldReplaceStepEditNotice('error', 'saved'), false);
  // Equal kinds replace (fresh copy wins, e.g. second stale conflict).
  assert.equal(shouldReplaceStepEditNotice('conflict', 'conflict'), true);
  assert.equal(shouldReplaceStepEditNotice('error', 'error'), true);
  // Unknown kinds never outrank a real banner.
  assert.equal(shouldReplaceStepEditNotice('conflict', 'mystery'), false);
});
