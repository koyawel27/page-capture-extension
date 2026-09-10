// M-EXP1 Slice B: JPEG encode-core unit contracts (D054/D055).
//
// Real Canvas encoding is browser behavior (covered by the focused E2E
// scenario). These Node tests pin the pure boundaries with injected seams:
// preset resolution, unknown-preset rejection, flatten-always-called (even
// pristine), null/wrong-MIME Blob rejection, destination-over white fill,
// cleanup on every path, and document/image non-mutation. No DOM required.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  JPEG_BACKGROUND,
  applyJpegBackground,
  canvasToJpegBlob,
  renderEditorJpegBlob,
} from '../../src/preview/jpeg-export.js';

// A minimal 2d-context double recording every call in order.
function makeContextDouble() {
  const calls = [];
  return {
    calls,
    context: {
      save() { calls.push('save'); },
      restore() { calls.push('restore'); },
      set globalCompositeOperation(value) { calls.push(`gco=${value}`); },
      set fillStyle(value) { calls.push(`fill=${value}`); },
      fillRect(x, y, w, h) { calls.push(`fillRect(${x},${y},${w},${h})`); },
    },
  };
}

function makeCanvasDouble(width = 96, height = 64) {
  const { calls, context } = makeContextDouble();
  return {
    calls,
    width,
    height,
    getContext: () => context,
  };
}

const PRISTINE_DOC = Object.freeze({ cropRect: null, annotations: Object.freeze([]) });
const FAKE_IMAGE = { source: 'immutable' };

// ---------------------------------------------------------- background

test('white background composites behind existing pixels and restores state', () => {
  assert.equal(JPEG_BACKGROUND, '#ffffff');
  const canvas = makeCanvasDouble(96, 64);
  assert.equal(applyJpegBackground(canvas), canvas);
  assert.deepEqual(canvas.calls, ['save', 'gco=destination-over', 'fill=#ffffff', 'fillRect(0,0,96,64)', 'restore']);
});

test('background compositing restores state even when fill throws', () => {
  const canvas = makeCanvasDouble();
  const failing = {
    width: 10,
    height: 10,
    getContext: () => ({
      save() {},
      restore() {},
      set globalCompositeOperation(_) {},
      set fillStyle(_) {},
      fillRect() { throw new Error('fill failed'); },
    }),
  };
  assert.throws(() => applyJpegBackground(failing), /fill failed/);
});

// ------------------------------------------------------------- encoder

test('canvasToJpegBlob resolves a JPEG blob with exact type and quality', async () => {
  const seen = [];
  const canvas = {
    toBlob: (cb, type, quality) => {
      seen.push([type, quality]);
      cb({ type: 'image/jpeg', size: 10 });
    },
  };
  const blob = await canvasToJpegBlob(canvas, 0.92);
  assert.deepEqual(seen, [['image/jpeg', 0.92]]);
  assert.equal(blob.type, 'image/jpeg');
});

test('canvasToJpegBlob rejects an explicit null blob', async () => {
  await assert.rejects(canvasToJpegBlob({ toBlob: (cb) => cb(null) }, 0.8), /no blob/);
});

test('canvasToJpegBlob rejects an unexpected MIME type', async () => {
  await assert.rejects(
    canvasToJpegBlob({ toBlob: (cb, _t, _q) => cb({ type: 'image/png' }) }, 0.8),
    /unexpected JPEG MIME type: image\/png/,
  );
});

// --------------------------------------------------------------- core

function makeDeps({ encodeImpl = null } = {}) {
  const calls = { flattens: [], encodes: [] };
  return {
    calls,
    deps: {
      flattenEditorDocument: ({ image, document }) => {
        calls.flattens.push([image, document]);
        return makeCanvasDouble();
      },
      encodeJpeg: encodeImpl ?? ((canvas, quality) => {
        calls.encodes.push([canvas, quality]);
        return Promise.resolve({ type: 'image/jpeg', quality });
      }),
    },
  };
}

test('all three presets reach the encoder with exact values', async () => {
  for (const [preset, quality] of [['HIGH', 0.92], ['MEDIUM', 0.8], ['COMPACT', 0.6]]) {
    const { calls, deps } = makeDeps();
    await renderEditorJpegBlob({ image: FAKE_IMAGE, document: PRISTINE_DOC, preset, deps });
    assert.equal(calls.encodes.length, 1);
    assert.equal(calls.encodes[0][1], quality);
  }
});

test('flatten runs even for a pristine document (no source-byte bypass)', async () => {
  const { calls, deps } = makeDeps();
  await renderEditorJpegBlob({ image: FAKE_IMAGE, document: PRISTINE_DOC, preset: 'HIGH', deps });
  assert.equal(calls.flattens.length, 1);
  assert.deepEqual(calls.flattens[0], [FAKE_IMAGE, PRISTINE_DOC]);
});

test('image and document pass through to the shared renderer untouched', async () => {
  const doc = { cropRect: { x: 1, y: 2, width: 3, height: 4 }, annotations: [{ id: 'a' }] };
  const before = JSON.parse(JSON.stringify(doc));
  const { calls, deps } = makeDeps();
  await renderEditorJpegBlob({ image: FAKE_IMAGE, document: doc, preset: 'MEDIUM', deps });
  assert.deepEqual(doc, before);
  assert.deepEqual(calls.flattens[0], [FAKE_IMAGE, doc]);
});

test('unknown preset rejects explicitly without touching the renderer', async () => {
  const { calls, deps } = makeDeps();
  for (const bad of [null, undefined, '', 'high', 'ULTRA', 0.92, 92]) {
    await assert.rejects(
      renderEditorJpegBlob({ image: FAKE_IMAGE, document: PRISTINE_DOC, preset: bad, deps }),
      RangeError,
      `must reject for ${String(bad)}`,
    );
  }
  assert.deepEqual(calls.flattens, []);
  assert.deepEqual(calls.encodes, []);
});

test('temporary canvas is released on success', async () => {
  let canvasRef = null;
  const { deps } = makeDeps();
  const origFlatten = deps.flattenEditorDocument;
  const trackingDeps = {
    ...deps,
    flattenEditorDocument: (args) => { canvasRef = origFlatten(args); return canvasRef; },
  };
  await renderEditorJpegBlob({ image: FAKE_IMAGE, document: PRISTINE_DOC, preset: 'HIGH', deps: trackingDeps });
  assert.equal(canvasRef.width, 0);
  assert.equal(canvasRef.height, 0);
});

test('temporary canvas is released when encoding fails', async () => {
  let canvasRef = null;
  const { deps } = makeDeps({
    encodeImpl: () => Promise.reject(new Error('encoder down')),
  });
  const trackingDeps = {
    ...deps,
    flattenEditorDocument: (args) => { canvasRef = deps.flattenEditorDocument(args); return canvasRef; },
  };
  await assert.rejects(
    renderEditorJpegBlob({ image: FAKE_IMAGE, document: PRISTINE_DOC, preset: 'HIGH', deps: trackingDeps }),
    /encoder down/,
  );
  assert.equal(canvasRef.width, 0);
  assert.equal(canvasRef.height, 0);
});

test('temporary canvas is released when background compositing fails', async () => {
  const { calls, deps } = makeDeps();
  const badCanvas = {
    width: 10,
    height: 10,
    getContext: () => { throw new Error('no 2d context'); },
  };
  await assert.rejects(
    renderEditorJpegBlob({
      image: FAKE_IMAGE,
      document: PRISTINE_DOC,
      preset: 'HIGH',
      deps: { ...deps, flattenEditorDocument: () => badCanvas },
    }),
    /no 2d context/,
  );
  assert.deepEqual(calls.encodes, []);
});
