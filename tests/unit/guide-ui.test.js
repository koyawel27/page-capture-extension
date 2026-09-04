import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  autosaveStatusView,
  canSubmitGuideTitle,
  classifyGuideRecords,
  createAutosaveStatusPresenter,
  createGuideAutosaveChannel,
  createRecordAutosaveChannel,
  createStepAutosaveWriter,
  coverStepId,
  dragSiblingShift,
  dropOrderForHandleDrag,
  formatUpdatedDate,
  insertionIndexForPointer,
  isStorageFullError,
  moveStep,
  moveStepByDelta,
  pointerReorderExceeded,
  reconcileGuideSteps,
  resolveDeleteSelection,
  resolveInitialStepId,
  resolveStepRenderPlan,
  saveAsStepErrorView,
  selectableChooserGuides,
  sortGuidesByUpdatedDesc,
  stepAutosaveKey,
  stepDisplayTitle,
  stepMainHeading,
} from '../../src/guide/guide-ui.js';
import { createAutosaveCoordinator } from '../../src/guide/autosave.js';
import { GUIDE_ERROR, GuideError } from '../../src/guide/guide-domain.js';

const NOW = Date.UTC(2026, 8, 2, 15, 0, 0); // Sep 2, 2026 15:00 UTC

function guideRecord(overrides = {}) {
  return {
    id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    title: 'T',
    description: '',
    stepOrder: [],
    revision: 1,
    createdAt: NOW - 5000,
    updatedAt: NOW - 1000,
    ...overrides,
  };
}

test('formatUpdatedDate renders today, yesterday, and older dates deterministically', () => {
  // Local-time fixtures so the test is timezone-independent.
  const now = new Date(2026, 8, 2, 15, 0, 0).getTime();
  const todayAt = (hours, minutes) => new Date(2026, 8, 2, hours, minutes).getTime();
  assert.equal(formatUpdatedDate(todayAt(14, 5), now), 'Today 14:05');
  assert.equal(formatUpdatedDate(new Date(2026, 8, 1, 9, 30).getTime(), now), 'Yesterday');
  assert.equal(formatUpdatedDate(new Date(2025, 0, 9, 10, 0).getTime(), now), 'Jan 9, 2025');
  assert.equal(formatUpdatedDate(Number.NaN, now), '');
});

test('guides sort by updatedAt descending and never mutate the input', () => {
  const a = guideRecord({ id: 'a', updatedAt: 100 });
  const b = guideRecord({ id: 'b', updatedAt: 300 });
  const c = guideRecord({ id: 'c', updatedAt: 200 });
  const input = [a, b, c];
  const sorted = sortGuidesByUpdatedDesc(input);
  assert.deepEqual(sorted.map((guide) => guide.id), ['b', 'c', 'a']);
  assert.deepEqual(input.map((guide) => guide.id), ['a', 'b', 'c']);
  assert.deepEqual(sortGuidesByUpdatedDesc([]), []);
});

test('malformed records are classified, never hidden: corrupt keeps its id, unreadable does not invent one', () => {
  const valid = guideRecord();
  const corruptId = { id: 'corrupt-one', revision: 'oops', stepOrder: 'not-an-array' };
  const corruptIdTwo = { id: '  ', title: 'blank id is not safely identifiable' };
  const junk = [{}, null, 42, 'a string', { noId: true }];
  const { renderable, corrupt, unreadable } = classifyGuideRecords([valid, corruptId, corruptIdTwo, ...junk]);
  assert.deepEqual(renderable, [valid]);
  assert.deepEqual(corrupt, [corruptId]); // whitespace-only id is NOT safely identifiable
  assert.equal(unreadable.length, junk.length + 1);
});

test('autosave status maps to visible text and kind', () => {
  assert.deepEqual(autosaveStatusView('saving'), { text: 'Saving…', kind: 'muted' });
  assert.deepEqual(autosaveStatusView('saved'), { text: 'Saved locally ✓', kind: 'good' });
  assert.deepEqual(autosaveStatusView('dirty'), { text: 'Unsaved changes', kind: 'muted' });
  assert.deepEqual(autosaveStatusView('failed'), { text: 'Save failed — Retry', kind: 'error' });
  assert.deepEqual(autosaveStatusView('conflict'), { text: 'Conflicting changes', kind: 'error' });
  assert.deepEqual(autosaveStatusView('clean'), { text: '', kind: 'hidden' });
  assert.deepEqual(autosaveStatusView('nonsense'), { text: '', kind: 'hidden' });
});

test('correction 2: the channel reads latest title+description+revision at the SEND boundary, ignoring stale payloads', async () => {
  const calls = [];
  let knownRevision = 7;
  const latest = { title: 'stale-should-not-be-used', description: '' };
  const channel = createGuideAutosaveChannel({
    rename: async (text, expectedRevision) => {
      calls.push({ text: { ...text }, expectedRevision });
      knownRevision += 1;
      return guideRecord({ revision: knownRevision });
    },
    getLatestText: () => ({ ...latest }),
    getRevision: () => knownRevision,
    onCommitted: (record) => { knownRevision = record.revision; },
  });
  // The submission payload is deliberately stale; the channel must not use it.
  latest.title = 'fresh-title';
  latest.description = 'fresh-description';
  await channel.write('guide', { value: { title: 'stale-captured-payload' }, expectedRevision: 1 });
  assert.deepEqual(calls, [{ text: { title: 'fresh-title', description: 'fresh-description' }, expectedRevision: 7 }]);
});

test('correction 2: rapid title → description → title edits coalesce to one send with the latest combined state and no false conflict', async () => {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let storedRevision = 1;
  let storedRecord = guideRecord({ title: '', description: '', revision: 1 });
  const renameCalls = [];
  const rename = async (text, expectedRevision) => {
    renameCalls.push({ text: { ...text }, expectedRevision });
    if (expectedRevision !== storedRevision) {
      throw new GuideError(GUIDE_ERROR.REVISION_CONFLICT, 'stale');
    }
    storedRevision += 1;
    storedRecord = guideRecord({ ...text, revision: storedRevision });
    return storedRecord;
  };
  // Simulate the workspace: inputs hold the latest text; knownRevision advances on commit.
  const inputs = { title: '', description: '' };
  let knownRevision = storedRevision;
  const channel = createGuideAutosaveChannel({
    rename,
    getLatestText: () => ({ ...inputs }),
    getRevision: () => knownRevision,
    onCommitted: (record) => { knownRevision = record.revision; },
  });
  const autosave = createAutosaveCoordinator({ write: channel.write, debounceMs: 15, retryDelayMs: 5 });
  autosave.submit('guide', { value: null, expectedRevision: knownRevision });
  inputs.title = 'Step by step';
  await sleep(5);
  autosave.submit('guide', { value: null, expectedRevision: knownRevision });
  inputs.description = 'How to deploy';
  await sleep(5);
  autosave.submit('guide', { value: null, expectedRevision: knownRevision });
  inputs.title = 'Step by step guide';
  await sleep(80);
  // One coalesced write carrying the latest combined state; revision advanced
  // exactly once; no same-tab false conflict.
  assert.equal(renameCalls.length, 1);
  assert.deepEqual(renameCalls[0].text, { title: 'Step by step guide', description: 'How to deploy' });
  assert.equal(renameCalls[0].expectedRevision, 1);
  assert.equal(knownRevision, 2);
  assert.deepEqual(storedRecord.title, 'Step by step guide');
  assert.deepEqual(storedRecord.description, 'How to deploy');
  assert.equal(autosave.state('guide').status, 'clean');
  autosave.dispose();
});

test('correction 2: a sequential edit after a committed write sends the advanced revision (no false conflict)', async () => {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let storedRevision = 1;
  const renameCalls = [];
  const rename = async (text, expectedRevision) => {
    renameCalls.push(expectedRevision);
    if (expectedRevision !== storedRevision) throw new GuideError(GUIDE_ERROR.REVISION_CONFLICT, 'stale');
    storedRevision += 1;
    return guideRecord({ ...text, revision: storedRevision });
  };
  const inputs = { title: '', description: '' };
  let knownRevision = storedRevision;
  const channel = createGuideAutosaveChannel({
    rename,
    getLatestText: () => ({ ...inputs }),
    getRevision: () => knownRevision,
    onCommitted: (record) => { knownRevision = record.revision; },
  });
  const autosave = createAutosaveCoordinator({ write: channel.write, debounceMs: 10, retryDelayMs: 5 });
  autosave.submit('guide', { value: null, expectedRevision: knownRevision });
  inputs.title = 'first';
  await sleep(60); // first write commits (revision 2)
  autosave.submit('guide', { value: null, expectedRevision: knownRevision });
  inputs.description = 'second field';
  await sleep(60); // second write must use revision 2, not the submit-time 1
  assert.deepEqual(renameCalls, [1, 2]);
  assert.equal(knownRevision, 3);
  assert.equal(autosave.state('guide').status, 'clean');
  autosave.dispose();
});

test('correction 2: a cross-tab stale revision still propagates REVISION_CONFLICT through the channel', async () => {
  const rename = async () => {
    throw new GuideError(GUIDE_ERROR.REVISION_CONFLICT, 'another tab wrote first');
  };
  let knownRevision = 1;
  const channel = createGuideAutosaveChannel({
    rename,
    getLatestText: () => ({ title: 't', description: '' }),
    getRevision: () => knownRevision,
    onCommitted: () => { knownRevision += 1; },
  });
  await assert.rejects(
    channel.write('guide', { value: null, expectedRevision: 1 }),
    (error) => error instanceof GuideError && error.code === GUIDE_ERROR.REVISION_CONFLICT,
  );
  assert.equal(knownRevision, 1); // onCommitted never ran: no silent revision bump
});

test('autosave status presenter shows the real dirty -> saving -> saved progression and dwells on saved through clean', () => {
  let flashCallback = null;
  const presenter = createAutosaveStatusPresenter({
    flashMs: 1600,
    schedule: (fn) => { flashCallback = fn; return 'timer'; },
    cancel: () => { flashCallback = null; },
  });
  // Real coordinator event order around one successful write:
  assert.deepEqual(presenter.handle('dirty'), { text: 'Unsaved changes', kind: 'muted' });
  assert.deepEqual(presenter.handle('saving'), { text: 'Saving…', kind: 'muted' });
  assert.deepEqual(presenter.handle('saved'), { text: 'Saved locally ✓', kind: 'good' });
  // The coordinator emits `clean` immediately after `saved`: the pill must
  // KEEP showing the saved state for the accepted dwell (owner defect).
  assert.deepEqual(presenter.handle('clean'), { text: 'Saved locally ✓', kind: 'good' });
  assert.deepEqual(presenter.handle('clean'), { text: 'Saved locally ✓', kind: 'good' });
  // Flash expiry returns the pill to its quiet state.
  assert.ok(flashCallback);
  flashCallback();
  assert.deepEqual(presenter.handle('clean'), { text: '', kind: 'hidden' });
});

test('autosave status presenter: new input interrupts the dwell; failure and conflict are immediate', () => {
  let flashCallback = null;
  const presenter = createAutosaveStatusPresenter({
    schedule: (fn) => { flashCallback = fn; return 'timer'; },
    cancel: () => { flashCallback = null; },
  });
  presenter.handle('saved');
  assert.deepEqual(presenter.handle('dirty'), { text: 'Unsaved changes', kind: 'muted' });
  // The stale flash timer must have been cancelled: firing it must not hide
  // the newer live state.
  assert.equal(flashCallback, null);
  assert.deepEqual(presenter.handle('failed'), { text: 'Save failed — Retry', kind: 'error' });
  assert.deepEqual(presenter.handle('conflict'), { text: 'Conflicting changes', kind: 'error' });
  // The coordinator never emits `clean` after a conflict (the pending write
  // was dropped and nothing retried); if one ever did, the pill quiets while
  // the conflict banner remains the durable signal.
  assert.deepEqual(presenter.handle('clean'), { text: '', kind: 'hidden' });
});

// ---- M-G3 Slice A: real-step reading helpers --------------------------------

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const UUID_3 = '33333333-3333-4333-8333-333333333333';

function stepRecord(id, overrides = {}) {
  return {
    id,
    guideId: 'guide-1',
    doc: { imageWidth: 10, imageHeight: 10, cropRect: null, annotations: [] },
    title: '',
    instruction: '',
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

test('reconcileGuideSteps keeps stepOrder authoritative and surfaces inconsistencies visibly', () => {
  const s1 = stepRecord(UUID_1);
  const s2 = stepRecord(UUID_2);
  const records = [s2, s1, stepRecord(UUID_3)]; // unordered list, unreferenced third
  const order = [UUID_1, 'ghost-id', UUID_2];
  const { entries, unreferenced, validSteps } = reconcileGuideSteps(order, records);
  assert.deepEqual(entries, [
    { kind: 'step', step: s1 },
    { kind: 'missing', stepId: 'ghost-id' }, // order reference without a record: visible
    { kind: 'step', step: s2 },
  ]);
  assert.deepEqual(unreferenced.map((step) => step.id), [UUID_3]); // never auto-inserted
  assert.deepEqual(validSteps.map((step) => step.id), [UUID_1, UUID_2]);
  // A malformed record with an order reference stays a visible 'step' entry
  // (the caller renders it as unavailable); it is not dropped or repaired.
  const malformed = stepRecord(UUID_2, { revision: 'corrupt', doc: null });
  const withMalformed = reconcileGuideSteps([UUID_2], [malformed]);
  assert.equal(withMalformed.entries.length, 1);
  assert.equal(withMalformed.entries[0].kind, 'step');
  assert.equal(withMalformed.validSteps.length, 0); // excluded from selectable set
});

test('stepDisplayTitle falls back to the neutral untitled label', () => {
  assert.equal(stepDisplayTitle(stepRecord(UUID_1, { title: 'Open the app' })), 'Open the app');
  assert.equal(stepDisplayTitle(stepRecord(UUID_1, { title: '   ' })), 'Untitled step');
  assert.equal(stepDisplayTitle(stepRecord(UUID_1, { title: null })), 'Untitled step');
  assert.equal(stepDisplayTitle(null), 'Untitled step');
});

test('resolveInitialStepId prefers the URL step, falls back to first valid, then null', () => {
  const entries = reconcileGuideSteps([UUID_1, UUID_2], [stepRecord(UUID_1), stepRecord(UUID_2)]).entries;
  assert.equal(resolveInitialStepId(UUID_2, entries), UUID_2);
  assert.equal(resolveInitialStepId(null, entries), UUID_1);
  assert.equal(resolveInitialStepId('ghost-id', entries), UUID_1); // missing/deleted step param
  assert.equal(resolveInitialStepId(UUID_2, reconcileGuideSteps([], []).entries), null);
});

test('resolveStepRenderPlan never offers the raw source as a display outcome', () => {
  const source = { shot: { arrayBuffer() {} }, width: 10, height: 10 };
  const step = stepRecord(UUID_1);
  const parse = (doc, metadata) => {
    assert.deepEqual(metadata, { imageWidth: 10, imageHeight: 10 }); // source dims bind the document
    return { parsed: true };
  };
  assert.deepEqual(resolveStepRenderPlan({ sourceRecord: source, step, parseDocument: parse }), {
    kind: 'flatten',
    document: { parsed: true },
  });
  // Every failure resolves to the bounded unavailable state — never raw.
  assert.equal(resolveStepRenderPlan({ sourceRecord: null, step, parseDocument: parse }).kind, 'unavailable');
  assert.equal(resolveStepRenderPlan({ sourceRecord: {}, step, parseDocument: parse }).kind, 'unavailable');
  assert.equal(resolveStepRenderPlan({ sourceRecord: source, step: null, parseDocument: parse }).reason, 'missing-document');
  const corrupt = resolveStepRenderPlan({ sourceRecord: source, step: stepRecord(UUID_1, { doc: { junk: true } }), parseDocument: () => { throw new Error('corrupt'); } });
  assert.equal(corrupt.kind, 'unavailable');
  assert.equal(corrupt.reason, 'invalid-document');
});

test('coverStepId picks the first ordered step id, tolerating junk guides', () => {
  assert.equal(coverStepId({ stepOrder: [UUID_1, UUID_2] }), UUID_1);
  assert.equal(coverStepId({ stepOrder: [] }), null);
  assert.equal(coverStepId({}), null);
  assert.equal(coverStepId(null), null);
  assert.equal(coverStepId({ stepOrder: [42] }), null);
});

// ---- M-G3 Slice C: Add to Guide chooser helpers ----------------------------

test('selectableChooserGuides offers renderable guides sorted by recency, counts the rest', () => {
  const older = { id: UUID_1, title: 'Older', description: '', stepOrder: [], revision: 1, createdAt: 1, updatedAt: 100 };
  const newer = { id: UUID_2, title: 'Newer', description: '', stepOrder: [], revision: 2, createdAt: 1, updatedAt: 200 };
  const corrupt = { id: 'corrupt-id', title: 42 };
  const unreadable = null;
  const { targets, unusableCount } = selectableChooserGuides([older, corrupt, newer, unreadable]);
  assert.deepEqual(targets.map((guide) => guide.id), [UUID_2, UUID_1]);
  assert.equal(unusableCount, 2);
  assert.deepEqual(selectableChooserGuides([]), { targets: [], unusableCount: 0 });
});

test('canSubmitGuideTitle gates blank/overlong titles without throwing', () => {
  assert.equal(canSubmitGuideTitle('Deploy'), true);
  assert.equal(canSubmitGuideTitle('  Deploy  '), true);
  assert.equal(canSubmitGuideTitle(''), false);
  assert.equal(canSubmitGuideTitle('   '), false);
  assert.equal(canSubmitGuideTitle(null), false);
  assert.equal(canSubmitGuideTitle(42), false);
  assert.equal(canSubmitGuideTitle('x'.repeat(200)), true);
  assert.equal(canSubmitGuideTitle('x'.repeat(201)), false);
});

test('stepAutosaveKey namespaces step text away from the guide channel', () => {
  assert.equal(stepAutosaveKey('abc'), 'step:abc');
  assert.notEqual(stepAutosaveKey('guide'), 'guide');
});

test('moveStep returns a new order without mutating the input', () => {
  const order = ['a', 'b', 'c'];
  assert.deepEqual(moveStep(order, 'c', 0), ['c', 'a', 'b']);
  assert.deepEqual(moveStep(order, 'a', 2), ['b', 'c', 'a']);
  assert.deepEqual(moveStep(order, 'b', 1), ['a', 'b', 'c']); // no-op move
  assert.deepEqual(order, ['a', 'b', 'c']); // input untouched
  assert.deepEqual(moveStep(order, 'a', 99), ['b', 'c', 'a']); // clamps
  assert.deepEqual(moveStep(order, 'c', -5), ['c', 'a', 'b']); // clamps
  assert.deepEqual(moveStep(order, 'missing', 0), ['a', 'b', 'c']); // unknown id
  assert.deepEqual(moveStep(['solo'], 'solo', 0), ['solo']);
  assert.deepEqual(moveStep(null, 'a', 0), []);
});

test('moveStepByDelta moves relatively with boundary clamping', () => {
  assert.deepEqual(moveStepByDelta(['a', 'b', 'c'], 'b', -1), ['b', 'a', 'c']);
  assert.deepEqual(moveStepByDelta(['a', 'b', 'c'], 'b', 1), ['a', 'c', 'b']);
  assert.deepEqual(moveStepByDelta(['a', 'b', 'c'], 'a', -1), ['a', 'b', 'c']); // first stays
  assert.deepEqual(moveStepByDelta(['a', 'b', 'c'], 'c', 1), ['a', 'b', 'c']); // last stays
  assert.deepEqual(moveStepByDelta(['a', 'b', 'c'], 'missing', 1), ['a', 'b', 'c']);
});

test('resolveDeleteSelection prefers next, then previous, then none', () => {
  assert.deepEqual(resolveDeleteSelection(['a', 'b', 'c'], 'b'), { selectedId: 'c' });
  assert.deepEqual(resolveDeleteSelection(['a', 'b', 'c'], 'c'), { selectedId: 'b' });
  assert.deepEqual(resolveDeleteSelection(['a', 'b', 'c'], 'a'), { selectedId: 'b' });
  assert.deepEqual(resolveDeleteSelection(['solo'], 'solo'), { selectedId: null });
  assert.deepEqual(resolveDeleteSelection(['a', 'b'], 'missing'), { selectedId: null });
});

test('createRecordAutosaveChannel reads latest state at send time, not the stale payload', async () => {
  let latest = { title: 'first' };
  let revision = 1;
  const seen = [];
  const channel = createRecordAutosaveChannel({
    save: async (text, expectedRevision) => {
      seen.push({ text: { ...text }, expectedRevision });
      return { revision: revision + 1 };
    },
    getLatestText: () => latest,
    getRevision: () => revision,
    onCommitted: (record) => { revision = record.revision; },
  });
  latest = { title: 'second' }; // input moved on before the debounced send
  await channel.write('step:x', { value: { title: 'first' }, expectedRevision: 1 });
  assert.deepEqual(seen, [{ text: { title: 'second' }, expectedRevision: 1 }]);
  assert.equal(revision, 2);
});

test('pointerReorderExceeded: sub-threshold presses stay clicks, past-threshold drags', () => {
  assert.equal(pointerReorderExceeded(100, 100, 4), false); // no movement: click
  assert.equal(pointerReorderExceeded(100, 104, 4), false); // exactly 4px: still click
  assert.equal(pointerReorderExceeded(100, 105, 4), true); // past threshold: drag
  assert.equal(pointerReorderExceeded(100, 95, 4), true); // upward drag counts too
  assert.equal(pointerReorderExceeded(100, 102, 4), false);
  assert.equal(pointerReorderExceeded(NaN, 105, 4), false); // malformed input never arms
  assert.equal(pointerReorderExceeded(100, 105, NaN), false);
});

test('insertionIndexForPointer: drop target from row midpoints', () => {
  const midpoints = [50, 110, 170]; // three rows excluding the dragged one
  assert.equal(insertionIndexForPointer(10, midpoints), 0); // above all -> first
  assert.equal(insertionIndexForPointer(49, midpoints), 0);
  assert.equal(insertionIndexForPointer(80, midpoints), 1); // between row 1 and 2
  assert.equal(insertionIndexForPointer(110, midpoints), 2); // exactly on a midpoint -> after it
  assert.equal(insertionIndexForPointer(200, midpoints), 3); // below all -> append
  assert.equal(insertionIndexForPointer(200, []), 0); // degenerate: single remaining row
  assert.equal(insertionIndexForPointer(NaN, midpoints), 0);
});

test('dragSiblingShift: only crossed siblings move one slot toward the gap', () => {
  // Order [A,B,C], dragging B (original index 1); others are [A(0), C(1)].
  assert.equal(dragSiblingShift(0, 1, 0, 0), 1); // B to top: A shifts down
  assert.equal(dragSiblingShift(2, 1, 1, 0), 0); // C unaffected
  assert.equal(dragSiblingShift(0, 1, 0, 2), 0); // B to bottom: A unaffected
  assert.equal(dragSiblingShift(2, 1, 1, 2), -1); // C shifts up into the gap
  assert.equal(dragSiblingShift(0, 1, 0, 1), 0); // B home: nobody moves
  assert.equal(dragSiblingShift(2, 1, 1, 1), 0);
  // Dragging A (index 0) to the bottom: every sibling shifts up one slot.
  assert.equal(dragSiblingShift(1, 0, 0, 2), -1);
  assert.equal(dragSiblingShift(2, 0, 1, 2), -1);
  // Dragging C (index 2) to the top: every sibling shifts down one slot.
  assert.equal(dragSiblingShift(0, 2, 0, 0), 1);
  assert.equal(dragSiblingShift(1, 2, 1, 0), 1);
  // Degenerate input never moves anything.
  assert.equal(dragSiblingShift(1, 1, 0, 0), 0); // the dragged row itself
  assert.equal(dragSiblingShift(NaN, 1, 0, 0), 0);
  assert.equal(dragSiblingShift(0, 1, 0, 1.5), 0);
});

test('dropOrderForHandleDrag: live insertion composes the committed order', () => {
  const order = ['a', 'b', 'c'];
  assert.deepEqual(dropOrderForHandleDrag(order, 'a', 2), ['b', 'c', 'a']); // Alpha past Gamma
  assert.deepEqual(dropOrderForHandleDrag(order, 'c', 0), ['c', 'a', 'b']); // Gamma to top
  assert.deepEqual(dropOrderForHandleDrag(order, 'b', 1), ['a', 'b', 'c']); // home: no-op copy
  assert.deepEqual(dropOrderForHandleDrag(order, 'missing', 0), ['a', 'b', 'c']); // unknown: untouched
  assert.deepEqual(order, ['a', 'b', 'c']); // input never mutated
});

test('stepMainHeading: derived Step N — title identity (Correction 2)', () => {
  assert.equal(stepMainHeading(1, 'Alpha'), 'Step 1 — Alpha');
  assert.equal(stepMainHeading(3, 'Alpha'), 'Step 3 — Alpha'); // number derives, title follows the id
  assert.equal(stepMainHeading(1, 'Untitled step'), 'Step 1 — Untitled step');
  assert.equal(stepMainHeading(2, ''), 'Step 2 — Untitled step'); // empty falls back, never blank
  assert.equal(stepMainHeading(2, '   '), 'Step 2 — Untitled step');
});

test('createStepAutosaveWriter: snapshot identity wins over the live editor (Correction 2)', async () => {
  const calls = [];
  const writer = createStepAutosaveWriter({
    updateStepText: async (stepId, text, revision) => {
      calls.push({ stepId, text: { ...text }, revision });
      return { id: stepId, revision: revision + 1 };
    },
    getRevision: (stepId) => (stepId === 's1' ? 4 : 9),
    onCommitted: () => {},
  });
  // A snapshot typed for step s1 must be written for s1 with s1's revision —
  // this was the Step 1-title-into-Step 3 bug. Extra snapshot fields (the
  // live-editor fallback shape) must not leak into the store payload.
  await writer.write('step:s1', { value: { stepId: 's1', title: 'Alpha', instruction: 'do A' } });
  assert.deepEqual(calls, [{ stepId: 's1', text: { title: 'Alpha', instruction: 'do A' }, revision: 4 }]);
  // A snapshot that does not belong to the key is refused, never sent.
  await assert.rejects(() => writer.write('step:s3', { value: { stepId: 's1', title: 'Alpha' } }), /stale step write suppressed/);
  await assert.rejects(() => writer.write('step:s3', { value: null }), /stale step write suppressed/);
  assert.equal(calls.length, 1);
});

test('isStorageFullError detects quota exhaustion through the GuideError cause chain', () => {
  const quota = new Error('quota');
  quota.name = 'QuotaExceededError';
  assert.equal(isStorageFullError({ code: 'DB_WRITE_FAILED', cause: quota }), true);
  assert.equal(isStorageFullError({ code: 'DB_WRITE_FAILED', cause: { cause: quota } }), true);
  assert.equal(isStorageFullError(quota), true);
  assert.equal(isStorageFullError({ code: 'DB_WRITE_FAILED', message: 'nope' }), false);
  assert.equal(isStorageFullError(null), false);
  assert.equal(isStorageFullError(undefined), false);
});

test('saveAsStepErrorView maps quota exhaustion to the storage-full message, never a raw dump', () => {
  const quota = new Error('quota');
  quota.name = 'QuotaExceededError';
  const view = saveAsStepErrorView({ code: 'DB_WRITE_FAILED', message: 'QuotaExceededError: ...', cause: quota });
  assert.equal(view.kind, 'error');
  assert.match(view.message, /local storage is full/);
  assert.doesNotMatch(view.message, /QuotaExceededError: \.\.\./);
  // Non-quota failures keep the generic bounded message.
  assert.equal(saveAsStepErrorView({ code: 'DB_WRITE_FAILED' }).message, 'The step could not be saved. Your screenshot is unchanged — please try again.');
});
