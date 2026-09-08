// Slice D: Chrome-level capture commands reuse the existing capture
// lifecycle. Pure mapping + tab-resolution + dispatch preflight tests.
// Chrome/DOM independent: the helper takes injected seams, so no fake
// Chrome beyond tiny stub functions.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { MODE } from '../../src/shared/messages.js';
import {
  CAPTURE_COMMANDS,
  mapCommandToMode,
  isValidCommandTabId,
  resolveCommandTabId,
  dispatchCaptureCommand,
} from '../../src/background/capture-commands.js';

// ------------------------------------------------------------ mapping

test('capture-visible maps to MODE.VISIBLE', () => {
  assert.equal(mapCommandToMode('capture-visible'), MODE.VISIBLE);
});

test('capture-fullpage maps to MODE.FULLPAGE', () => {
  assert.equal(mapCommandToMode('capture-fullpage'), MODE.FULLPAGE);
});

test('capture-area maps to MODE.AREA', () => {
  assert.equal(mapCommandToMode('capture-area'), MODE.AREA);
});

test('unknown command maps to null', () => {
  assert.equal(mapCommandToMode('capture-something-else'), null);
  assert.equal(mapCommandToMode('_execute_action'), null);
});

test('null and malformed commands map to null (no inference)', () => {
  for (const bad of [null, undefined, 0, 42, '', ' ', 'visible', 'CAPTURE-VISIBLE', 'capture-', 'capture-visible ', ' capture-visible', 'capture-visiblex', 'prefix-capture-visible']) {
    assert.equal(mapCommandToMode(bad), null, `must be null for ${String(bad)}`);
  }
});

test('command ids are the three locked values', () => {
  assert.deepEqual(
    [CAPTURE_COMMANDS.VISIBLE, CAPTURE_COMMANDS.FULLPAGE, CAPTURE_COMMANDS.AREA].sort(),
    ['capture-area', 'capture-fullpage', 'capture-visible'],
  );
});

// ------------------------------------------------------------ tab ids

test('valid command tab ids are non-negative integers', () => {
  assert.equal(isValidCommandTabId(0), true);
  assert.equal(isValidCommandTabId(7), true);
  for (const bad of [null, undefined, -1, 1.5, '3', NaN, {}, []]) {
    assert.equal(isValidCommandTabId(bad), false, `must be invalid for ${String(bad)}`);
  }
});

test('callback tab.id present uses the provided id without querying', async () => {
  let queried = 0;
  const id = await resolveCommandTabId({ id: 12 }, () => { queried += 1; return Promise.resolve([]); });
  assert.equal(id, 12);
  assert.equal(queried, 0);
});

test('tab absent falls back to the active tab of the current window', async () => {
  const seen = [];
  const id = await resolveCommandTabId(undefined, (q) => {
    seen.push(q);
    return Promise.resolve([{ id: 34 }]);
  });
  assert.deepEqual(seen, [{ active: true, currentWindow: true }]);
  assert.equal(id, 34);
});

test('invalid provided id falls back instead of using a stale tab', async () => {
  const id = await resolveCommandTabId({ id: 'x' }, () => Promise.resolve([{ id: 9 }]));
  assert.equal(id, 9);
});

test('no active tab is a safe null failure', async () => {
  assert.equal(await resolveCommandTabId(undefined, () => Promise.resolve([])), null);
  assert.equal(await resolveCommandTabId(undefined, () => Promise.resolve([{}])), null);
  assert.equal(await resolveCommandTabId(undefined, () => Promise.resolve(null)), null);
});

test('query failure is a safe null failure', async () => {
  const id = await resolveCommandTabId(undefined, () => Promise.reject(new Error('gone')));
  assert.equal(id, null);
});

// ------------------------------------------------------------ dispatch

function makeDeps({ busy = false, pending = null, tabs = [{ id: 5 }], startImpl = null } = {}) {
  const calls = { starts: [], queries: [] };
  return {
    calls,
    deps: {
      getJobStatus: () => ({ busy }),
      getPendingAreaSelection: () => Promise.resolve(pending),
      queryTabs: (q) => {
        calls.queries.push(q);
        return Promise.resolve(tabs);
      },
      startCaptureRequest: startImpl ?? ((mode, tabId) => {
        calls.starts.push([mode, tabId]);
        return Promise.resolve({ ok: true });
      }),
    },
  };
}

test('known command starts the correct MODE', async () => {
  for (const [command, mode] of [
    ['capture-visible', MODE.VISIBLE],
    ['capture-fullpage', MODE.FULLPAGE],
    ['capture-area', MODE.AREA],
  ]) {
    const { calls, deps } = makeDeps({ tabs: [{ id: 21 }] });
    const result = await dispatchCaptureCommand(command, undefined, deps);
    assert.deepEqual(result, { handled: true, mode, tabId: 21 });
    assert.deepEqual(calls.starts, [[mode, 21]]);
  }
});

test('unknown command never starts', async () => {
  const { calls, deps } = makeDeps();
  const result = await dispatchCaptureCommand('capture-nope', { id: 1 }, deps);
  assert.deepEqual(result, { handled: false, reason: 'unknown-command' });
  assert.deepEqual(calls.starts, []);
});

test('callback tab.id present uses the provided id', async () => {
  const { calls, deps } = makeDeps();
  const result = await dispatchCaptureCommand('capture-visible', { id: 77 }, deps);
  assert.equal(result.tabId, 77);
  assert.deepEqual(calls.starts, [[MODE.VISIBLE, 77]]);
  assert.deepEqual(calls.queries, []);
});

test('tab absent uses the active/currentWindow fallback', async () => {
  const { calls, deps } = makeDeps({ tabs: [{ id: 44 }] });
  const result = await dispatchCaptureCommand('capture-fullpage', undefined, deps);
  assert.deepEqual(result, { handled: true, mode: MODE.FULLPAGE, tabId: 44 });
  assert.deepEqual(calls.queries, [{ active: true, currentWindow: true }]);
});

test('no active tab fails safely without starting', async () => {
  const { calls, deps } = makeDeps({ tabs: [] });
  const result = await dispatchCaptureCommand('capture-visible', undefined, deps);
  assert.deepEqual(result, { handled: false, reason: 'no-tab' });
  assert.deepEqual(calls.starts, []);
});

test('busy capture blocks a second start', async () => {
  const { calls, deps } = makeDeps({ busy: true, tabs: [{ id: 8 }] });
  const result = await dispatchCaptureCommand('capture-visible', undefined, deps);
  assert.deepEqual(result, { handled: false, reason: 'busy', mode: MODE.VISIBLE, tabId: 8 });
  assert.deepEqual(calls.starts, []);
});

test('pending Area selection blocks a competing Visible start', async () => {
  const { calls, deps } = makeDeps({ pending: { sessionId: 'area-1', tabId: 8 }, tabs: [{ id: 8 }] });
  const result = await dispatchCaptureCommand('capture-visible', { id: 8 }, deps);
  assert.deepEqual(result, { handled: false, reason: 'area-active', mode: MODE.VISIBLE, tabId: 8 });
  assert.deepEqual(calls.starts, []);
});

test('pending Area selection blocks a competing Full-page start', async () => {
  const { calls, deps } = makeDeps({ pending: { sessionId: 'area-1', tabId: 8 }, tabs: [{ id: 8 }] });
  const result = await dispatchCaptureCommand('capture-fullpage', { id: 8 }, deps);
  assert.deepEqual(result, { handled: false, reason: 'area-active', mode: MODE.FULLPAGE, tabId: 8 });
  assert.deepEqual(calls.starts, []);
});

test('pending Area selection is never replaced by an Area command', async () => {
  const { calls, deps } = makeDeps({ pending: { sessionId: 'area-1', tabId: 8 }, tabs: [{ id: 8 }] });
  const result = await dispatchCaptureCommand('capture-area', { id: 8 }, deps);
  assert.deepEqual(result, { handled: false, reason: 'area-active', mode: MODE.AREA, tabId: 8 });
  assert.deepEqual(calls.starts, []);
});

test('start failures propagate for concise logging without badge writes', async () => {
  const failure = Object.assign(new Error('unsupported'), { code: 'UNSUPPORTED_PAGE' });
  const { calls, deps } = makeDeps({ startImpl: () => Promise.reject(failure) });
  await assert.rejects(dispatchCaptureCommand('capture-visible', { id: 3 }, deps), (err) => err === failure);
  assert.deepEqual(calls.starts, []);
});
