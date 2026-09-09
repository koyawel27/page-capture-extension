// Slice D manifest + wiring contract: exactly the three locked capture
// commands with the candidate defaults, no broad permissions, and one
// static command listener reusing the existing capture routing.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const manifestRaw = readFileSync(fileURLToPath(new URL('../../manifest.json', import.meta.url)), 'utf8');
const manifest = JSON.parse(manifestRaw);
const workerJs = readFileSync(
  fileURLToPath(new URL('../../src/background/service-worker.js', import.meta.url)),
  'utf8',
);

test('manifest declares exactly the three capture commands', () => {
  assert.deepEqual(Object.keys(manifest.commands ?? {}).sort(), [
    'capture-area',
    'capture-fullpage',
    'capture-visible',
  ]);
});

test('visible default is Alt+Shift+V and full default is Alt+Shift+F', () => {
  assert.equal(manifest.commands['capture-visible'].suggested_key?.default, 'Alt+Shift+V');
  assert.equal(manifest.commands['capture-fullpage'].suggested_key?.default, 'Alt+Shift+F');
});

test('area command is declared but initially unbound', () => {
  assert.ok(!('suggested_key' in manifest.commands['capture-area']));
});

test('command descriptions are correct', () => {
  assert.equal(manifest.commands['capture-visible'].description, 'Capture visible area');
  assert.equal(manifest.commands['capture-fullpage'].description, 'Capture full page');
  assert.equal(manifest.commands['capture-area'].description, 'Capture selected area');
});

test('no command is global and there is no _execute_action command', () => {
  assert.doesNotMatch(JSON.stringify(manifest.commands), /"global"/);
  for (const entry of Object.values(manifest.commands)) {
    assert.ok(!('global' in entry));
  }
  assert.ok(!('_execute_action' in (manifest.commands ?? {})));
  assert.doesNotMatch(manifestRaw, /_execute_action/);
});

test('minimal permission design is preserved (no broad permissions)', () => {
  assert.deepEqual(manifest.permissions, ['activeTab', 'scripting', 'clipboardWrite', 'storage']);
  assert.ok(!('host_permissions' in manifest));
  assert.doesNotMatch(manifestRaw, /<all_urls>/);
  assert.doesNotMatch(manifestRaw, /"tabs"/);
  assert.doesNotMatch(manifestRaw, /notifications/i);
});

test('service worker registers exactly one static command listener', () => {
  const listeners = workerJs.match(/chrome\.commands\.onCommand\.addListener/g) ?? [];
  assert.equal(listeners.length, 1);
});

test('command path reuses the shared capture routing (no duplicated engine)', () => {
  assert.match(workerJs, /startCaptureRequest\(mode, tabId\)/);
  assert.match(workerJs, /dispatchCaptureCommand\(command, tab/);
  assert.doesNotMatch(workerJs, /commandBusy|shortcutBusy/);
});
