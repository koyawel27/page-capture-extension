import { test } from 'node:test';
import assert from 'node:assert/strict';

// Stage 10 reservation contract: startCaptureJob reserves its slot
// synchronously (phase 'starting') before the first await, an interleaved
// second start fails fast, and every failure path clears the reservation so
// the extension can never wedge in a permanent busy state.
//
// capture-job.js touches chrome.tabs/action at module top level, so the stubs
// exist before the dynamic import and are re-pointed per test.

const badgeCalls = [];

function installChromeStub({ tabsGet }) {
  badgeCalls.length = 0;
  globalThis.chrome = {
    tabs: {
      onRemoved: { addListener() {} },
      get: tabsGet,
    },
    action: {
      setBadgeText: (details) => badgeCalls.push(details),
      setBadgeBackgroundColor() {},
    },
  };
}

async function importJobModule() {
  return import('../../src/background/capture-job.js');
}

const isCaptureError = (err) => Boolean(err && typeof err.code === 'string');
const codeOf = (err) => err?.code ?? '(none)';

test('a failed start clears its synchronous reservation (no stuck busy state)', async () => {
  installChromeStub({ tabsGet: async () => { throw new Error('tab gone'); } });
  const jobs = await importJobModule();
  await assert.rejects(jobs.startCaptureJob({ mode: 'visible', tabId: 1 }), (err) => isCaptureError(err) && codeOf(err) === 'NO_ACTIVE_TAB');
  assert.equal(jobs.getJobStatus().busy, false, 'reservation must be released after a rejected start');
  assert.deepEqual(badgeCalls, [], 'no busy badge may be set by a start that never runs');
});

test('an interleaved second start observes the reservation before the first await resolves', async () => {
  let rejectTabsGet;
  installChromeStub({
    tabsGet: () => new Promise((_, reject) => { rejectTabsGet = reject; }),
  });
  const jobs = await importJobModule();

  const first = jobs.startCaptureJob({ mode: 'visible', tabId: 5 }); // reserves synchronously
  const starting = jobs.getJobStatus();
  assert.equal(starting.busy, true, 'status is coherent during STARTING');
  assert.equal(starting.starting, true);

  await assert.rejects(jobs.startCaptureJob({ mode: 'fullpage', tabId: 6 }), (err) => isCaptureError(err) && codeOf(err) === 'CAPTURE_IN_PROGRESS');

  rejectTabsGet(new Error('gone')); // let the first start finish failing
  await assert.rejects(first, (err) => isCaptureError(err) && codeOf(err) === 'NO_ACTIVE_TAB');
  assert.equal(jobs.getJobStatus().busy, false, 'reservation cleared after the original start failed');
  assert.deepEqual(badgeCalls, [], 'no badge was set because the job never ran');
});

test('a rejected page also clears the reservation', async () => {
  installChromeStub({ tabsGet: async () => ({ id: 2, windowId: 1, url: 'chrome://settings/', title: '' }) });
  const jobs = await importJobModule();
  await assert.rejects(jobs.startCaptureJob({ mode: 'visible', tabId: 2 }), (err) => isCaptureError(err) && codeOf(err) === 'UNSUPPORTED_PAGE');
  assert.equal(jobs.getJobStatus().busy, false);
});
