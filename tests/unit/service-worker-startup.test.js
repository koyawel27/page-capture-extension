import { test } from 'node:test';
import assert from 'node:assert/strict';

// Stage 10: a killed MV3 worker cannot run a job's finally block, so the next
// worker startup must clear any stranded busy badge before handling messages.
const MODULE = new URL('../../src/background/service-worker.js', import.meta.url);

function installChromeStub(badgeCalls) {
  globalThis.chrome = {
    action: {
      setBadgeText: (details) => badgeCalls.push(details),
      setBadgeBackgroundColor() {},
    },
    runtime: {
      onMessage: { addListener() {} },
      sendMessage: () => Promise.resolve(),
    },
    tabs: {
      onRemoved: { addListener() {} },
      onUpdated: { addListener() {} },
    },
  };
}

test('service-worker startup clears a stale capture badge', async () => {
  const badgeCalls = [];
  installChromeStub(badgeCalls);
  await import(`${MODULE.href}?startup=${Math.random().toString(36).slice(2)}`);
  assert.deepEqual(badgeCalls, [{ text: '' }]);
});
