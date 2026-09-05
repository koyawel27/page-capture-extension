import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const MODULE = new URL('../../src/guide/guide-tab-registry.js', import.meta.url);

function makeArea() {
  const data = new Map();
  return {
    data,
    async get(key) { return data.has(key) ? { [key]: data.get(key) } : {}; },
    async set(items) { for (const [key, value] of Object.entries(items)) data.set(key, value); },
    async remove(key) { for (const value of Array.isArray(key) ? key : [key]) data.delete(value); },
  };
}

async function fresh() { return import(`${MODULE.href}?instance=${Math.random()}`); }

beforeEach(() => { globalThis.chrome = { storage: { session: makeArea() } }; });

test('register/get roundtrip stores a session-scoped tab record', async () => {
  const registry = await fresh();
  const record = await registry.registerAppTab(1234);
  assert.equal(record.tabId, 1234);
  assert.ok(Number.isFinite(record.registeredAt));
  assert.equal((await registry.getRegisteredAppTab()).tabId, 1234);
  // Session-only: a fresh page module sees the same record (storage-backed).
  const second = await fresh();
  assert.equal((await second.getRegisteredAppTab()).tabId, 1234);
});

test('clearAppTab without an expected id clears unconditionally; with one it is compare-and-clear', async () => {
  const registry = await fresh();
  await registry.registerAppTab(7);
  await registry.clearAppTab(999); // mismatch: a newer registration survives
  assert.equal((await registry.getRegisteredAppTab()).tabId, 7);
  await registry.clearAppTab(7);
  assert.equal(await registry.getRegisteredAppTab(), null);
  await registry.clearAppTab(); // no-op when already empty
  assert.equal(await registry.getRegisteredAppTab(), null);
});

test('invalid tab ids and a missing session area are handled harmlessly', async () => {
  const registry = await fresh();
  await assert.rejects(registry.registerAppTab(0), TypeError);
  await assert.rejects(registry.registerAppTab('7'), TypeError);
  assert.equal(await registry.getRegisteredAppTab(), null);
  globalThis.chrome = undefined;
  assert.equal(await registry.getRegisteredAppTab(), null);
  await registry.clearAppTab(); // no-op without the area
  assert.rejects(registry.registerAppTab(7), TypeError);
});

// ---------- Slice C: Workspace return routing ----------

const RETURN_GUIDE = 'aaaaaaaa-1111-4111-8111-111111111111';
const RETURN_STEP = 'bbbbbbbb-2222-4222-8222-222222222222';

function fakeReturnDeps({ record = null, tab = null } = {}) {
  const calls = { update: [], create: [], cleared: [], windowFocus: [] };
  return {
    calls,
    deps: {
      tabs: {
        async get() {
          if (!tab) throw new Error('no such tab');
          return tab;
        },
        async update(tabId, props) {
          calls.update.push({ tabId, props });
        },
        async create(props) {
          calls.create.push(props);
          return { id: 99 };
        },
      },
      windows: {
        async update(windowId, props) {
          calls.windowFocus.push({ windowId, props });
        },
      },
      registry: {
        async getRegisteredAppTab() {
          return record;
        },
        async clearAppTab(tabId) {
          calls.cleared.push(tabId);
        },
      },
      resolveUrl: (path) => `chrome-extension://test${path}`,
    },
  };
}

test('return reuses the live registered tab at the exact canonical route', async () => {
  const registry = await fresh();
  const { calls, deps } = fakeReturnDeps({ record: { tabId: 7 }, tab: { id: 7, windowId: 3 } });
  const result = await registry.returnToWorkspace(RETURN_GUIDE, RETURN_STEP, deps);
  assert.deepEqual(result, {
    returned: true,
    reused: true,
    url: `chrome-extension://test/src/guide/guide.html?guide=${RETURN_GUIDE}&step=${RETURN_STEP}`,
  });
  assert.equal(calls.update.length, 1);
  assert.equal(calls.update[0].tabId, 7);
  assert.ok(calls.update[0].props.url.includes(`step=${RETURN_STEP}`));
  assert.equal(calls.update[0].props.active, true);
  assert.equal(calls.create.length, 0);
  assert.deepEqual(calls.windowFocus, [{ windowId: 3, props: { focused: true } }]);
});

test('return falls back to creating the canonical tab on stale registration', async () => {
  const registry = await fresh();
  const { calls, deps } = fakeReturnDeps({ record: { tabId: 7 }, tab: null });
  const result = await registry.returnToWorkspace(RETURN_GUIDE, RETURN_STEP, deps);
  assert.equal(result.returned, true);
  assert.equal(result.reused, false);
  assert.ok(result.url.includes(`/src/guide/guide.html?guide=${RETURN_GUIDE}&step=${RETURN_STEP}`));
  assert.deepEqual(calls.cleared, [7]);
  assert.equal(calls.update.length, 0);
  assert.equal(calls.create.length, 1);
  assert.equal(calls.create[0].url, result.url);
});

test('return creates the canonical tab when nothing is registered', async () => {
  const registry = await fresh();
  const { calls, deps } = fakeReturnDeps();
  const result = await registry.returnToWorkspace(RETURN_GUIDE, RETURN_STEP, deps);
  assert.equal(result.returned, true);
  assert.equal(result.reused, false);
  assert.equal(calls.create.length, 1);
});

test('return rejects invalid ids before touching tabs', async () => {
  const registry = await fresh();
  const { calls, deps } = fakeReturnDeps({ record: { tabId: 7 }, tab: { id: 7 } });
  await assert.rejects(registry.returnToWorkspace('junk', RETURN_STEP, deps), TypeError);
  await assert.rejects(registry.returnToWorkspace(RETURN_GUIDE, 'junk', deps), TypeError);
  assert.equal(calls.update.length, 0);
  assert.equal(calls.create.length, 0);
});
