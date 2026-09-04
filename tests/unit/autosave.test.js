import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createAutosaveCoordinator, AUTOSAVE_STATUS } from '../../src/guide/autosave.js';
import { GUIDE_ERROR, GuideError } from '../../src/guide/guide-domain.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Deterministic write backend recording every call, with per-key delays. */
function makeBackend({ failTimes = 0, conflictKeys = new Set(), delayMs = 0 } = {}) {
  const calls = [];
  let activeWrites = 0;
  let maxConcurrent = 0;
  const failuresByKey = new Map();
  let maxConcurrentValue = 0;
  return {
    calls,
    get maxConcurrent() { return maxConcurrentValue; },
    async write(key, submission) {
      calls.push({ key, value: structuredClone(submission.value), expectedRevision: submission.expectedRevision });
      activeWrites += 1;
      maxConcurrentValue = Math.max(maxConcurrentValue, activeWrites);
      try {
        if (delayMs) await sleep(delayMs);
        if (conflictKeys.has(key)) throw new GuideError(GUIDE_ERROR.REVISION_CONFLICT, 'stale');
        const failures = failuresByKey.get(key) ?? 0;
        if (failures < failTimes) {
          failuresByKey.set(key, failures + 1);
          throw new Error('transient write failure');
        }
        return { ok: true };
      } finally {
        activeWrites -= 1;
      }
    },
  };
}

test('debounce delays the write and latest value wins with a single call', async () => {
  const backend = makeBackend();
  const autosave = createAutosaveCoordinator({ write: backend.write, debounceMs: 25 });
  autosave.submit('guide-1', { value: { title: 'first' }, expectedRevision: 1 });
  autosave.submit('guide-1', { value: { title: 'second' }, expectedRevision: 1 });
  assert.equal(autosave.state('guide-1').status, AUTOSAVE_STATUS.DIRTY);
  await sleep(60);
  assert.deepEqual(backend.calls.map((call) => call.value), [{ title: 'second' }]);
  assert.equal(backend.calls[0].expectedRevision, 1);
  assert.equal(autosave.state('guide-1').status, AUTOSAVE_STATUS.CLEAN);
  autosave.dispose();
});

test('per-record serialization: a submit during an in-flight write runs after it, never concurrently', async () => {
  const backend = makeBackend({ delayMs: 30 });
  const autosave = createAutosaveCoordinator({ write: backend.write, debounceMs: 5 });
  autosave.submit('guide-1', { value: { title: 'a' }, expectedRevision: 1 });
  await sleep(20); // first write in flight
  autosave.submit('guide-1', { value: { title: 'b' }, expectedRevision: 2 });
  // Poll instead of assuming wall-clock so the assertion stays deterministic.
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline && autosave.state('guide-1').status !== AUTOSAVE_STATUS.CLEAN) {
    await sleep(20);
  }
  assert.deepEqual(backend.calls.map((call) => call.value.title), ['a', 'b']);
  assert.equal(backend.maxConcurrent, 1);
  assert.equal(autosave.state('guide-1').status, AUTOSAVE_STATUS.CLEAN);
  autosave.dispose();
});

test('stale completion is ignored: the saved status reflects the newest submission, not the first', async () => {
  const events = [];
  const backend = makeBackend({ delayMs: 20 });
  const autosave = createAutosaveCoordinator({ write: backend.write, debounceMs: 5, onStatus: (event) => events.push(event) });
  autosave.submit('guide-1', { value: { v: 1 }, expectedRevision: 1 });
  await sleep(25);
  autosave.submit('guide-1', { value: { v: 2 }, expectedRevision: 1 });
  await sleep(120);
  assert.equal(backend.calls.length, 2);
  const lastSaveIndex = events.map((event) => event.status).lastIndexOf('saved');
  assert.equal(events[events.length - 1].status, 'clean');
  assert.ok(lastSaveIndex > 0);
  autosave.dispose();
});

test('transient failure auto-retries exactly once with the same submission, then requires manual retry', async () => {
  const backend = makeBackend({ failTimes: 3 });
  const autosave = createAutosaveCoordinator({ write: backend.write, debounceMs: 5, retryDelayMs: 10 });
  autosave.submit('guide-1', { value: { v: 1 }, expectedRevision: 1 });
  await sleep(60);
  // attempt 1 fails -> auto retry -> attempt 2 fails -> stays failed
  assert.equal(backend.calls.length, 2);
  assert.equal(autosave.state('guide-1').status, AUTOSAVE_STATUS.FAILED);
  assert.ok(autosave.state('guide-1').error);
  await sleep(60);
  assert.equal(backend.calls.length, 2); // no further silent retries
  autosave.retry('guide-1');
  await sleep(40);
  assert.equal(backend.calls.length, 3); // manual retry attempt (still failing backend)
  assert.equal(autosave.state('guide-1').status, AUTOSAVE_STATUS.FAILED);
  autosave.dispose();
});

test('failure then recovery succeeds via the automatic retry', async () => {
  const backend = makeBackend({ failTimes: 1 });
  const autosave = createAutosaveCoordinator({ write: backend.write, debounceMs: 5, retryDelayMs: 10 });
  autosave.submit('guide-1', { value: { v: 1 }, expectedRevision: 1 });
  await sleep(60);
  assert.equal(autosave.state('guide-1').status, AUTOSAVE_STATUS.CLEAN);
  assert.equal(backend.calls.length, 2);
  autosave.dispose();
});

test('REVISION_CONFLICT stops the write path: pending dropped, no auto-retry, distinct status', async () => {
  const backend = makeBackend({ conflictKeys: new Set(['guide-1']) });
  const autosave = createAutosaveCoordinator({ write: backend.write, debounceMs: 5, retryDelayMs: 5 });
  autosave.submit('guide-1', { value: { v: 1 }, expectedRevision: 1 });
  await sleep(40);
  assert.equal(backend.calls.length, 1);
  const state = autosave.state('guide-1');
  assert.equal(state.status, AUTOSAVE_STATUS.CONFLICT);
  assert.equal(state.error.code, GUIDE_ERROR.REVISION_CONFLICT);
  assert.equal(state.hasPending, false);
  await sleep(30);
  assert.equal(backend.calls.length, 1); // no retry would overwrite newer data
  // A fresh submit (caller reloaded) re-arms normally with the new revision.
  autosave.submit('guide-1', { value: { v: 2 }, expectedRevision: 7 });
  assert.equal(autosave.state('guide-1').status, AUTOSAVE_STATUS.DIRTY);
  autosave.dispose();
});

test('flush runs pending writes immediately and reports per-key outcomes', async () => {
  const backend = makeBackend({ conflictKeys: new Set(['conflicted']) });
  const autosave = createAutosaveCoordinator({ write: backend.write, debounceMs: 60000 });
  autosave.submit('ok-1', { value: { v: 1 }, expectedRevision: 1 });
  autosave.submit('conflicted', { value: { v: 2 }, expectedRevision: 1 });
  const outcomes = await autosave.flush();
  assert.deepEqual(outcomes.find((outcome) => outcome.key === 'ok-1'), { key: 'ok-1', ok: true, conflict: false, error: null });
  const conflictOutcome = outcomes.find((outcome) => outcome.key === 'conflicted');
  assert.equal(conflictOutcome.ok, false);
  assert.equal(conflictOutcome.conflict, true);
  assert.equal(backend.calls.length, 2);
  autosave.dispose();
});

test('distinct records are independent; dispose cancels pending timers', async () => {
  const backend = makeBackend();
  const autosave = createAutosaveCoordinator({ write: backend.write, debounceMs: 30 });
  autosave.submit('guide-1', { value: { v: 1 }, expectedRevision: 1 });
  autosave.submit('guide-2', { value: { v: 2 }, expectedRevision: 1 });
  await sleep(70);
  assert.equal(backend.calls.length, 2);
  assert.equal(backend.maxConcurrent, 1);
  autosave.dispose();
  assert.equal(autosave.state('guide-1').status, AUTOSAVE_STATUS.CLEAN);
});

test('flush(key) settles only that record; other keys are untouched', async () => {
  const backend = makeBackend();
  const autosave = createAutosaveCoordinator({ write: backend.write, debounceMs: 60000 });
  autosave.submit('step:a', { value: { v: 1 }, expectedRevision: 1 });
  autosave.submit('guide', { value: { v: 9 }, expectedRevision: 4 });
  const outcomes = await autosave.flush('step:a');
  assert.equal(outcomes.length, 1);
  assert.deepEqual(outcomes[0], { key: 'step:a', ok: true, conflict: false, error: null });
  assert.deepEqual(backend.calls.map((call) => call.key), ['step:a']);
  assert.equal(autosave.state('guide').status, AUTOSAVE_STATUS.DIRTY);
  assert.equal(autosave.state('guide').hasPending, true);
  autosave.dispose();
});

test('flush of an unknown key is a clean no-op', async () => {
  const backend = makeBackend();
  const autosave = createAutosaveCoordinator({ write: backend.write });
  assert.deepEqual(await autosave.flush('step:missing'), []);
  assert.equal(backend.calls.length, 0);
  autosave.dispose();
});

test('cancel drops the queued write without sending; a later submit re-arms', async () => {
  const backend = makeBackend();
  const autosave = createAutosaveCoordinator({ write: backend.write, debounceMs: 5 });
  autosave.submit('step:a', { value: { v: 1 }, expectedRevision: 1 });
  const result = autosave.cancel('step:a');
  assert.deepEqual(result, { hadInflight: false, hadPending: true });
  await sleep(30);
  assert.equal(backend.calls.length, 0); // nothing was saved merely to be deleted
  assert.equal(autosave.state('step:a').status, AUTOSAVE_STATUS.CLEAN);
  // Failed deletes re-arm from the still-visible draft.
  autosave.submit('step:a', { value: { v: 1 }, expectedRevision: 1 });
  await sleep(30);
  assert.equal(backend.calls.length, 1);
  autosave.dispose();
});

test('cancel reports an in-flight write and never clears a conflict', async () => {
  const backend = makeBackend({ conflictKeys: new Set(['step:a']), delayMs: 20 });
  const autosave = createAutosaveCoordinator({ write: backend.write, debounceMs: 5 });
  autosave.submit('step:a', { value: { v: 1 }, expectedRevision: 1 });
  await sleep(12); // write in flight
  const during = autosave.cancel('step:a');
  assert.equal(during.hadInflight, true);
  await sleep(40); // the in-flight write settles on its own
  assert.equal(autosave.state('step:a').status, AUTOSAVE_STATUS.CONFLICT);
  const after = autosave.cancel('step:a');
  assert.deepEqual(after, { hadInflight: false, hadPending: false });
  assert.equal(autosave.state('step:a').status, AUTOSAVE_STATUS.CONFLICT);
  assert.equal(backend.calls.length, 1);
  autosave.dispose();
});
