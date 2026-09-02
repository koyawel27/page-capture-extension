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
