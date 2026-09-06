import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  renderPreviewShot,
  renderPreviewShotsSequentially,
} from '../../src/guide/preview-render.js';

function fakeBitmap(log) {
  return {
    closed: false,
    close() {
      this.closed = true;
      log.push('bitmap.close');
    },
  };
}

function fakeCanvas(log) {
  return {
    width: 64,
    height: 48,
    __log: log,
  };
}

function prodDeps(overrides = {}, log = []) {
  return {
    stepId: 'step-1',
    step: { id: 'step-1', doc: { annotations: [] } },
    getSource: async () => ({ shot: { arrayBuffer() {}, fakeBlob: true }, width: 64, height: 48 }),
    parseDocument: (doc) => {
      if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('bad doc');
      return { parsed: true };
    },
    createBitmap: async () => fakeBitmap(log),
    flattenDocument: () => fakeCanvas(log),
    encodePng: async () => ({ pngBlob: true }),
    createUrl: (blob) => {
      log.push('createUrl');
      assert.ok(blob && blob.pngBlob);
      return 'blob:preview-1';
    },
    isCurrent: () => true,
    ...overrides,
  };
}

test('ok path returns the flattened URL and releases heavy resources', async () => {
  const log = [];
  let bitmapRef = null;
  let canvasRef = null;
  const deps = prodDeps({
    createBitmap: async () => {
      bitmapRef = fakeBitmap(log);
      return bitmapRef;
    },
    flattenDocument: () => {
      canvasRef = fakeCanvas(log);
      return canvasRef;
    },
  }, log);
  const result = await renderPreviewShot(deps);
  assert.deepEqual(result, { status: 'ok', blob: { pngBlob: true }, url: 'blob:preview-1' });
  assert.equal(bitmapRef.closed, true);
  assert.equal(canvasRef.width, 0);
  assert.equal(canvasRef.height, 0);
  assert.deepEqual(log, ['createUrl', 'bitmap.close']);
});

test('missing source never reaches the bitmap', async () => {
  let bitmapCalls = 0;
  const result = await renderPreviewShot(prodDeps({
    getSource: async () => null,
    createBitmap: async () => {
      bitmapCalls += 1;
      return fakeBitmap([]);
    },
  }));
  assert.deepEqual(result, { status: 'failed', reason: 'missing-source' });
  assert.equal(bitmapCalls, 0);
});

test('source-read throw maps to render-failed, not missing-source', async () => {
  const result = await renderPreviewShot(prodDeps({
    getSource: async () => {
      throw new Error('db gone');
    },
  }));
  assert.deepEqual(result, { status: 'failed', reason: 'render-failed' });
});

test('unparsable document maps to invalid-document without a bitmap', async () => {
  let bitmapCalls = 0;
  const result = await renderPreviewShot(prodDeps({
    step: { id: 'step-1', doc: { junk: true } },
    parseDocument: () => {
      throw new Error('strict reject');
    },
    createBitmap: async () => {
      bitmapCalls += 1;
      return fakeBitmap([]);
    },
  }));
  assert.deepEqual(result, { status: 'failed', reason: 'invalid-document' });
  assert.equal(bitmapCalls, 0);
});

test('absent document maps to missing-document', async () => {
  const result = await renderPreviewShot(prodDeps({ step: { id: 'step-1', doc: null } }));
  assert.deepEqual(result, { status: 'failed', reason: 'missing-document' });
});

test('bitmap, flatten, and encode failures all map to render-failed with cleanup', async () => {
  const log = [];
  let bitmapRef = null;
  const closing = prodDeps({
    createBitmap: async () => {
      bitmapRef = fakeBitmap(log);
      return bitmapRef;
    },
  }, log);
  assert.deepEqual(
    await renderPreviewShot({ ...closing, createBitmap: async () => { throw new Error('decode'); } }),
    { status: 'failed', reason: 'render-failed' },
  );
  assert.deepEqual(
    await renderPreviewShot({ ...closing, flattenDocument: () => { throw new Error('flatten'); } }),
    { status: 'failed', reason: 'render-failed' },
  );
  assert.equal(bitmapRef.closed, true);
  const log2 = [];
  let canvasRef = null;
  const encoding = prodDeps({
    flattenDocument: () => {
      canvasRef = fakeCanvas(log2);
      return canvasRef;
    },
  }, log2);
  assert.deepEqual(
    await renderPreviewShot({ ...encoding, encodePng: async () => null }),
    { status: 'failed', reason: 'render-failed' },
  );
  assert.deepEqual(
    await renderPreviewShot({ ...encoding, encodePng: async () => { throw new Error('toBlob'); } }),
    { status: 'failed', reason: 'render-failed' },
  );
  assert.equal(canvasRef.width, 0);
  assert.equal(canvasRef.height, 0);
  assert.ok(!log2.includes('createUrl'));
});

test('stale guard aborts without URL creation and still cleans up', async () => {
  const log = [];
  let bitmapRef = null;
  // Current for the source read + bitmap, stale right after.
  const calls = [];
  const result = await renderPreviewShot(prodDeps({
    createBitmap: async () => {
      bitmapRef = fakeBitmap(log);
      return bitmapRef;
    },
    isCurrent: () => {
      calls.push('check');
      return calls.length < 2;
    },
  }, log));
  assert.deepEqual(result, { status: 'aborted' });
  assert.equal(bitmapRef.closed, true);
  assert.ok(!log.includes('createUrl'));
});

test('sequential runner keeps max concurrency at one and preserves order', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const seen = [];
  const results = await renderPreviewShotsSequentially(['a', 'b', 'c'], async (item) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    seen.push(item);
    await new Promise((resolve) => setTimeout(resolve, 1));
    inFlight -= 1;
    return `${item}-done`;
  });
  assert.deepEqual(results, ['a-done', 'b-done', 'c-done']);
  assert.deepEqual(seen, ['a', 'b', 'c']);
  assert.equal(maxInFlight, 1);
});
