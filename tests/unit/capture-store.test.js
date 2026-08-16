// Unit tests for the capture artifact store (node --test tests/unit).
//
// The store keeps its memory Map in module closure state. To simulate a
// service-worker restart we import fresh instances of the module (distinct URL
// query -> distinct ESM instance) against the same chrome.storage.session mock.

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const MODULE = new URL('../../src/background/capture-store.js', import.meta.url);

function makeSessionMock({ quotaBytes = 10 * 1024 * 1024 } = {}) {
  const data = new Map();
  return {
    QUOTA_BYTES: quotaBytes,
    data,
    async get(keys) {
      const wanted = Array.isArray(keys) ? keys : [keys];
      const out = {};
      for (const k of wanted) if (data.has(k)) out[k] = data.get(k);
      return out;
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) data.set(k, v);
    },
    async remove(keys) {
      for (const k of Array.isArray(keys) ? keys : [keys]) data.delete(k);
    },
  };
}

function installChrome(area) {
  globalThis.chrome = { storage: { session: area } };
}

async function freshStore() {
  // Distinct query string -> Node treats it as a separate module instance
  // with its own empty memory Map (simulating a restarted service worker).
  return import(`${MODULE.href}?instance=${Math.random().toString(36).slice(2)}`);
}

beforeEach(() => {
  installChrome(makeSessionMock());
});

test('store then get returns the artifact from memory with the session mirror written', async () => {
  const store = await freshStore();
  await store.storeCapture('cap-1', 'data:image/png;base64,AAA', { width: 10, height: 10 });
  const reply = await store.getCapture('cap-1');
  assert.equal(reply.ok, true);
  assert.equal(reply.source, 'memory');
  assert.equal(reply.dataUrl, 'data:image/png;base64,AAA');
  assert.deepEqual(reply.meta, { width: 10, height: 10 });
  assert.ok(globalThis.chrome.storage.session.data.has('pending:cap-1'));
});

test('fresh module instance (simulated worker restart) rehydrates from the session mirror', async () => {
  const first = await freshStore();
  await first.storeCapture('cap-2', 'data:image/png;base64,BBB', { width: 5 });
  assert.ok(globalThis.chrome.storage.session.data.has('pending:cap-2'));

  const restarted = await freshStore(); // empty memory, same session storage
  const reply = await restarted.getCapture('cap-2');
  assert.equal(reply.ok, true);
  assert.equal(reply.source, 'session');
  assert.equal(reply.dataUrl, 'data:image/png;base64,BBB');
});

test('unknown and empty ids are unavailable', async () => {
  const store = await freshStore();
  assert.equal((await store.getCapture('cap-nope')).code, 'CAPTURE_UNAVAILABLE');
  assert.equal((await store.getCapture('')).code, 'CAPTURE_UNAVAILABLE');
  assert.equal((await store.getCapture(undefined)).code, 'CAPTURE_UNAVAILABLE');
});

test('releaseCapture drops memory and session copies', async () => {
  const store = await freshStore();
  await store.storeCapture('cap-3', 'data:image/png;base64,CCC', {});
  await store.releaseCapture('cap-3');
  assert.equal((await store.getCapture('cap-3')).ok, false);
  assert.ok(!globalThis.chrome.storage.session.data.has('pending:cap-3'));
  // idempotent
  await store.releaseCapture('cap-3');
});

test('entries expire after TTL', async () => {
  const store = await freshStore();
  await store.storeCapture('cap-4', 'data:image/png;base64,DDD', {});
  // Age the stored entry beyond the TTL, then read through a fresh instance.
  const entry = globalThis.chrome.storage.session.data.get('pending:cap-4');
  entry.storedAt = Date.now() - 11 * 60 * 1000;
  const restarted = await freshStore();
  assert.equal((await restarted.getCapture('cap-4')).ok, false);
});

test('capacity is bounded: oldest entries are evicted beyond 3', async () => {
  const store = await freshStore();
  await store.storeCapture('cap-a', 'a', {});
  await store.storeCapture('cap-b', 'b', {});
  await store.storeCapture('cap-c', 'c', {});
  await store.storeCapture('cap-d', 'd', {});
  assert.equal((await store.getCapture('cap-a')).ok, false, 'oldest should be evicted');
  assert.equal((await store.getCapture('cap-b')).ok, true);
  assert.equal((await store.getCapture('cap-d')).ok, true);
  assert.ok(!globalThis.chrome.storage.session.data.has('pending:cap-a'), 'evicted from session too');
});

test('oversized payloads skip the session mirror (memory-only, no throw)', async () => {
  installChrome(makeSessionMock({ quotaBytes: 8 }));
  const first = await freshStore();
  await first.storeCapture('cap-big', 'x'.repeat(10), {}); // 10 > quota 8
  assert.ok(!globalThis.chrome.storage.session.data.has('pending:cap-big'), 'not mirrored');
  assert.equal((await first.getCapture('cap-big')).ok, true, 'still readable from memory');

  const restarted = await freshStore();
  assert.equal((await restarted.getCapture('cap-big')).ok, false, 'lost after restart by design');
});

test('works without chrome.storage at all (memory-only degradation)', async () => {
  delete globalThis.chrome;
  const store = await freshStore();
  await store.storeCapture('cap-5', 'e', {});
  const reply = await store.getCapture('cap-5');
  assert.equal(reply.ok, true);
  await store.releaseCapture('cap-5'); // must not throw without storage
});
