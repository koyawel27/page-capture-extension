import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createRevealGate } from '../../src/preview/editor-overview-state.js';

test('a render for the current generation reveals', () => {
  const gate = createRevealGate();
  const token = gate.start();
  assert.equal(gate.reveal(token), true);
  assert.equal(gate.current, true);
});

test('invalidate hides at once: pixels are no longer current', () => {
  const gate = createRevealGate();
  gate.reveal(gate.start());
  assert.equal(gate.current, true);
  gate.invalidate();
  assert.equal(gate.current, false);
});

test('an in-flight render for an older generation never reveals', () => {
  const gate = createRevealGate();
  const token = gate.start();
  gate.invalidate(); // an edit arrives while the render is in flight
  assert.equal(gate.canReveal(token), false);
  assert.equal(gate.reveal(token), false);
  assert.equal(gate.current, false);
  const next = gate.start();
  assert.equal(gate.reveal(next), true);
});

test('rapid edits: every earlier token is obsolete, only the last render reveals', () => {
  const gate = createRevealGate();
  const tokens = [];
  for (let i = 0; i < 5; i += 1) { gate.invalidate(); tokens.push(gate.start()); }
  const late = tokens.slice(0, -1).map((token) => gate.reveal(token));
  assert.deepEqual(late, [false, false, false, false]);
  assert.equal(gate.current, false, 'nothing revealed by obsolete renders');
  assert.equal(gate.reveal(tokens.at(-1)), true);
});

test('a hold blocks reveals and new renders until it is released and re-rendered', () => {
  const gate = createRevealGate();
  const before = gate.start();
  assert.equal(gate.beginHold(), true);
  assert.equal(gate.start(), null, 'no render starts while held');
  assert.equal(gate.reveal(before), false, 'a render from before the hold cannot reveal');
  assert.equal(gate.current, false);
  assert.equal(gate.endHold(), true, 'release reports a refresh is due');
  assert.equal(gate.current, false, 'still nothing shown until a render completes');
  assert.equal(gate.reveal(before), false, 'the pre-hold token stays obsolete');
  assert.equal(gate.reveal(gate.start()), true);
});

test('a document change during a hold cannot reveal; release then re-renders the latest', () => {
  const gate = createRevealGate();
  gate.beginHold();
  gate.invalidate();
  assert.equal(gate.start(), null);
  gate.endHold();
  const token = gate.start();
  assert.equal(gate.reveal(token), true);
});

test('cancel recovers: begin then end without any document change re-renders the committed view', () => {
  const gate = createRevealGate();
  gate.reveal(gate.start());
  gate.beginHold();
  assert.equal(gate.current, false);
  assert.equal(gate.endHold(), true);
  assert.equal(gate.reveal(gate.start()), true);
  assert.equal(gate.current, true);
});

test('endHold and beginHold are idempotent', () => {
  const gate = createRevealGate();
  assert.equal(gate.endHold(), false, 'ending a hold that never began is a no-op');
  assert.equal(gate.beginHold(), true);
  const generation = gate.generation;
  assert.equal(gate.beginHold(), false, 'second begin reports no transition');
  assert.equal(gate.held, true);
  assert.ok(gate.generation >= generation);
  assert.equal(gate.endHold(), true);
  assert.equal(gate.endHold(), false);
});

test('a hold that starts after a render began (in flight) discards that render', () => {
  const gate = createRevealGate();
  const token = gate.start();
  gate.beginHold();
  gate.endHold();
  assert.equal(gate.reveal(token), false);
});
