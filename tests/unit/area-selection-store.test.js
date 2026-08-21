import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const MODULE = new URL('../../src/background/area-selection-store.js', import.meta.url);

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

test('area selection record is small, survives a fresh worker module, and is consumed by matching token only', async () => {
  const one = await fresh();
  await one.putPendingAreaSelection({ sessionId: 'area-a', tabId: 7, geometry: { viewportWidth: 100 } });
  const two = await fresh();
  assert.equal((await two.getPendingAreaSelection()).sessionId, 'area-a');
  assert.equal(await two.clearPendingAreaSelection('stale'), false);
  assert.equal((await two.getPendingAreaSelection()).tabId, 7);
  assert.equal(await two.clearPendingAreaSelection('area-a'), true);
  assert.equal(await two.getPendingAreaSelection(), null);
});

test('expired area selection is cleared without retaining stale coordinates', async () => {
  const store = await fresh();
  await store.putPendingAreaSelection({ sessionId: 'area-old', tabId: 8 });
  const entry = globalThis.chrome.storage.session.data.get('area-selection:pending');
  entry.expiresAt = Date.now() - 1;
  assert.equal(await store.getPendingAreaSelection(), null);
  assert.equal(globalThis.chrome.storage.session.data.has('area-selection:pending'), false);
});
