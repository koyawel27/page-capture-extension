import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const MODULE = new URL('../../src/guide/guide-session.js', import.meta.url);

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

test('active guide record is small, session-persisted, and has no TTL field', async () => {
  const session = await fresh();
  const record = await session.setActiveGuide('gd-1');
  assert.equal(record.guideId, 'gd-1');
  assert.ok(Number.isFinite(record.openedAt));
  assert.equal((await session.getActiveGuide()).guideId, 'gd-1');
  // No TTL: an arbitrarily old openedAt must still be returned — the browser
  // session is the only lifetime boundary (DECISIONS.md D044).
  globalThis.chrome.storage.session.data.get('guide-session:active').openedAt = 0;
  assert.equal((await session.getActiveGuide()).guideId, 'gd-1');
});

test('a fresh page module sees the same session state (storage-backed, not worker memory)', async () => {
  const one = await fresh();
  await one.setActiveGuide('gd-2');
  const two = await fresh();
  assert.equal((await two.getActiveGuide()).guideId, 'gd-2');
});

test('explicit clear exits active-guide mode; clearing twice is harmless', async () => {
  const session = await fresh();
  await session.setActiveGuide('gd-3');
  await session.clearActiveGuide();
  assert.equal(await session.getActiveGuide(), null);
  await session.clearActiveGuide();
  assert.equal(await session.getActiveGuide(), null);
});

test('invalid ids are rejected and missing session area degrades harmlessly', async () => {
  const session = await fresh();
  await assert.rejects(session.setActiveGuide(''), TypeError);
  await assert.rejects(session.setActiveGuide(42), TypeError);
  globalThis.chrome = undefined;
  assert.equal(await session.getActiveGuide(), null);
  await session.clearActiveGuide(); // no-op without the area
  assert.rejects(session.setActiveGuide('gd-4'), TypeError);
});
