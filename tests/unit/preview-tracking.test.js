import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createPreviewTracking } from '../../src/background/preview-tracking.js';

// Stage 10 lifecycle contract (D020 close-to-release): preview-tab ownership
// lasts exactly as long as the tab; there is no arbitrary eviction window, and
// closing a tab releases exactly its own capture, never another.

function harness() {
  const released = [];
  const tracking = createPreviewTracking((captureId) => released.push(captureId));
  return { tracking, released };
}

test('closing a tracked preview tab releases exactly its capture once', () => {
  const { tracking, released } = harness();
  tracking.track(11, 'cap-a');
  tracking.handleTabRemoved(11);
  tracking.handleTabRemoved(11); // duplicate removal is a no-op
  assert.deepEqual(released, ['cap-a']);
  assert.equal(tracking.size(), 0);
});

test('removing an untracked tab never releases anything', () => {
  const { tracking, released } = harness();
  tracking.track(11, 'cap-a');
  tracking.handleTabRemoved(999);
  assert.deepEqual(released, []);
  assert.equal(tracking.captureIdFor(11), 'cap-a');
});

test('re-tracking a tab replaces the mapping without releasing the old capture', () => {
  const { tracking, released } = harness();
  tracking.track(11, 'cap-a');
  tracking.track(11, 'cap-b');
  tracking.handleTabRemoved(11);
  assert.deepEqual(released, ['cap-b']);
});

test('no eviction cap: every open preview keeps its close-to-release entitlement', () => {
  const { tracking, released } = harness();
  const ids = Array.from({ length: 12 }, (_, i) => i + 1);
  for (const [index, tabId] of ids.entries()) tracking.track(tabId, `cap-${index}`);
  assert.equal(tracking.size(), 12); // silently dropping old entries was the Stage 9 defect
  tracking.handleTabRemoved(1); // the oldest tracked tab still releases its own capture
  assert.deepEqual(released, ['cap-0']);
  assert.equal(tracking.size(), 11);
  assert.equal(tracking.captureIdFor(12), 'cap-11');
});
