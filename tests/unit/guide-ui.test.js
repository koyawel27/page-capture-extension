import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  autosaveStatusView,
  classifyGuideRecords,
  createAutosaveStatusPresenter,
  createGuideAutosaveChannel,
  formatUpdatedDate,
  sortGuidesByUpdatedDesc,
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
