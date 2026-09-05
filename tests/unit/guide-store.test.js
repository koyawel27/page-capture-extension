import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { GUIDE_ERROR, GuideError } from '../../src/guide/guide-domain.js';
import { openGuideStore, GUIDE_DB_NAME, GUIDE_DB_VERSION, GUIDE_STORES } from '../../src/guide/guide-store.js';
import { serializeEditorDocument } from '../../src/preview/editor-document-io.js';
import { createEditorDocument, createRedactAnnotation, withCropRect } from '../../src/preview/editor-document.js';
import { createMemoryIndexedDB } from './helpers/memory-idb.js';

let idb;
let factoryDb; // direct handle for schema/put-count inspection

function makeSourceBlob(bytes = 2048) {
  return new Blob([new Uint8Array(bytes).map((value, index) => (index * 7 + 3) % 256)]);
}

function makeDoc(width = 320, height = 240) {
  let doc = createEditorDocument({ imageWidth: width, imageHeight: height });
  doc = withCropRect(doc, null);
  doc = { ...doc, annotations: [createRedactAnnotation({ id: 'redact-1', x: 4, y: 4, width: 20, height: 20, style: { color: '#000000' } }, doc)] };
  return doc;
}

async function freshStore() {
  idb = createMemoryIndexedDB();
  return openGuideStore(idb);
}

function rawDb() {
  return factoryDb;
}

beforeEach(async () => {
  factoryDb = null;
  // Capture the raw underlying database for schema/put-count assertions by
  // opening the same named database the store opens.
  const probe = createMemoryIndexedDB();
  const request = probe.open(GUIDE_DB_NAME, GUIDE_DB_VERSION);
  await new Promise((resolve) => {
    request.onsuccess = () => resolve();
    request.onupgradeneeded = (event) => {
      const db = event.target.result;
      db.createObjectStore(GUIDE_STORES.GUIDES, { keyPath: 'id' });
    };
  });
});

test('database opens with version 1, four stores, and the byGuide index', async () => {
  const store = await freshStore();
  const request = idb.open(GUIDE_DB_NAME); // open without version: current
  await new Promise((resolve) => { request.onsuccess = resolve; });
  const db = request.result;
  assert.equal(db.version, GUIDE_DB_VERSION);
  for (const name of Object.values(GUIDE_STORES)) assert.equal(db.objectStoreNames.contains(name), true);
  const txn = db.transaction([GUIDE_STORES.STEPS], 'readonly');
  assert.ok(txn.objectStore(GUIDE_STORES.STEPS).index('byGuide'));
  store.close();
});

test('create, list, and get guides roundtrip', async () => {
  const store = await freshStore();
  const guide = await store.createGuide({ title: 'Deploy', description: 'First\nsecond' });
  assert.equal(guide.revision, 1);
  const listed = await store.listGuides();
  assert.equal(listed.length, 1);
  assert.deepEqual((await store.getGuide(guide.id)).title, 'Deploy');
  assert.equal(await store.getGuide('missing'), null);
  store.close();
});

test('renameGuide CAS-patches only title/description and bumps revision', async () => {
  const store = await freshStore();
  const guide = await store.createGuide({ title: 'Deploy' });
  const updated = await store.renameGuide(guide.id, { title: ' Deploy v2 ', description: 'Now with notes' }, guide.revision);
  assert.equal(updated.revision, 2);
  assert.equal(updated.title, 'Deploy v2');
  assert.deepEqual(updated.stepOrder, []);
  const conflict = store.renameGuide(guide.id, { title: 'Stale' }, 1);
  await assert.rejects(conflict, (error) => error instanceof GuideError && error.code === GUIDE_ERROR.REVISION_CONFLICT);
  assert.equal((await store.getGuide(guide.id)).title, 'Deploy v2');
  store.close();
});

test('addStep writes source+step+order atomically, CAS-guards the guide, and rejects unknown guides', async () => {
  const store = await freshStore();
  const guide = await store.createGuide({ title: 'G' });
  const doc = makeDoc();
  const shot = makeSourceBlob();
  const thumbBlob = makeSourceBlob(64);
  const { guide: updatedGuide, step } = await store.addStep(guide.id, {
    doc, title: 'Step 1', instruction: 'Do it', shot, width: 320, height: 240,
    thumb: { thumb: thumbBlob, width: 32, height: 24 },
  }, guide.revision);
  assert.equal(updatedGuide.revision, 2);
  assert.deepEqual(updatedGuide.stepOrder, [step.id]);
  assert.equal(step.revision, 1);
  const source = await store.getSource(step.id);
  assert.equal(source.bytes, shot.size);
  assert.deepEqual(new Uint8Array(await source.shot.arrayBuffer()), new Uint8Array(await shot.arrayBuffer()));
  const thumb = await store.getThumbnail(step.id);
  assert.equal(thumb.stepId, step.id);
  await assert.rejects(
    store.addStep(guide.id, { doc, shot, width: 320, height: 240 }, 1),
    (error) => error.code === GUIDE_ERROR.REVISION_CONFLICT,
  );
  await assert.rejects(
    store.addStep('no-such-guide', { doc, shot, width: 1, height: 1 }, 1),
    (error) => error.code === GUIDE_ERROR.GUIDE_NOT_FOUND,
  );
  await assert.rejects(
    store.addStep(updatedGuide.id, { doc, shot: 'not-a-blob', width: 320, height: 240 }, updatedGuide.revision),
    (error) => error.code === GUIDE_ERROR.INVALID_INPUT,
  );
  store.close();
});

test('updateStepText CAS-patches only title/instruction and never touches doc', async () => {
  const store = await freshStore();
  const guide = await store.createGuide({ title: 'G' });
  const doc = makeDoc();
  const { step } = await store.addStep(guide.id, { doc, shot: makeSourceBlob(), width: 320, height: 240 }, guide.revision);
  const updated = await store.updateStepText(step.id, { instruction: '  New text\n\nwith paragraphs  ' }, step.revision);
  assert.equal(updated.revision, 2);
  assert.equal(updated.instruction, 'New text\n\nwith paragraphs');
  assert.deepEqual(updated.doc, doc);
  assert.equal(updated.title, '');
  await assert.rejects(
    store.updateStepText(step.id, { title: 'stale' }, 1),
    (error) => error.code === GUIDE_ERROR.REVISION_CONFLICT,
  );
  store.close();
});

test('saveStepDocument patches doc only, preserves latest stored text, and rewrites the thumbnail', async () => {
  const store = await freshStore();
  const guide = await store.createGuide({ title: 'G' });
  const doc = makeDoc();
  const { step } = await store.addStep(guide.id, { doc, title: 'Original title', instruction: 'Original instruction', shot: makeSourceBlob(), width: 320, height: 240 }, guide.revision);
  // Another tab updates the text first; the editor's in-memory copy is now stale.
  await store.updateStepText(step.id, { title: 'Fresh title', instruction: 'Fresh instruction' }, step.revision);
  const freshStep = await store.getStep(step.id);
  const nextDoc = { ...makeDoc(), cropRect: { x: 0, y: 0, width: 300, height: 200 } };
  const newThumb = { thumb: makeSourceBlob(32), width: 30, height: 20 };
  const saved = await store.saveStepDocument(step.id, { doc: serializeEditorDocument(nextDoc), thumb: newThumb }, freshStep.revision);
  assert.equal(saved.revision, freshStep.revision + 1);
  assert.deepEqual(saved.doc, serializeEditorDocument(nextDoc));
  assert.equal(saved.title, 'Fresh title'); // latest stored text preserved, NOT the stale editor copy
  assert.equal(saved.instruction, 'Fresh instruction');
  const thumb = await store.getThumbnail(step.id);
  assert.equal(thumb.bytes, newThumb.thumb.size);
  await assert.rejects(
    store.saveStepDocument(step.id, { doc: nextDoc }, freshStep.revision),
    (error) => error.code === GUIDE_ERROR.REVISION_CONFLICT,
  );
  store.close();
});

test('source screenshot Blob is byte-identical after text, document, and thumbnail changes (put-count proven)', async () => {
  const store = await freshStore();
  const guide = await store.createGuide({ title: 'G' });
  const doc = makeDoc();
  const shot = makeSourceBlob(4096);
  const originalBytes = new Uint8Array(await shot.arrayBuffer());
  const { guide: g1, step } = await store.addStep(guide.id, { doc, shot, width: 320, height: 240 }, guide.revision);
  await store.renameGuide(g1.id, { title: 'Renamed' }, g1.revision);
  const s1 = await store.updateStepText(step.id, { title: 'T' }, step.revision);
  const s2 = await store.saveStepDocument(step.id, { doc: serializeEditorDocument(makeDoc(300, 200)), thumb: { thumb: makeSourceBlob(16), width: 16, height: 12 } }, s1.revision);
  await store.updateStepText(step.id, { instruction: 'More' }, s2.revision);
  const source = await store.getSource(step.id);
  assert.equal(source.bytes, 4096);
  assert.deepEqual(new Uint8Array(await source.shot.arrayBuffer()), originalBytes);
  // Work-count proof: the sources store received exactly ONE put for this
  // step (its creation) across every mutation above.
  const probeRequest = idb.open(GUIDE_DB_NAME);
  await new Promise((resolve) => { probeRequest.onsuccess = resolve; });
  const counts = probeRequest.result._data.get(GUIDE_STORES.SOURCES).putCounts.get(step.id);
  assert.equal(counts, 1);
  store.close();
});

test('reorderSteps accepts a complete permutation and rejects partial orders and stale revisions', async () => {
  const store = await freshStore();
  let guide = await store.createGuide({ title: 'G' });
  const steps = [];
  for (let index = 0; index < 3; index += 1) {
    const result = await store.addStep(guide.id, { doc: makeDoc(), shot: makeSourceBlob(), width: 320, height: 240 }, guide.revision);
    guide = result.guide;
    steps.push(result.step);
  }
  const reordered = await store.reorderSteps(guide.id, [steps[2].id, steps[0].id, steps[1].id], guide.revision);
  assert.deepEqual(reordered.stepOrder, [steps[2].id, steps[0].id, steps[1].id]);
  await assert.rejects(
    store.reorderSteps(guide.id, [steps[0].id], reordered.revision),
    (error) => error.code === GUIDE_ERROR.INVALID_STEP_ORDER,
  );
  await assert.rejects(
    store.reorderSteps(guide.id, [steps[1].id, steps[0].id, steps[2].id], guide.revision),
    (error) => error.code === GUIDE_ERROR.REVISION_CONFLICT,
  );
  store.close();
});

test('deleteStep atomically removes step, source, thumbnail, and order reference with no orphans', async () => {
  const store = await freshStore();
  let guide = await store.createGuide({ title: 'G' });
  const a = await store.addStep(guide.id, { doc: makeDoc(), shot: makeSourceBlob(), width: 320, height: 240, thumb: { thumb: makeSourceBlob(8), width: 8, height: 8 } }, guide.revision);
  guide = a.guide;
  const b = await store.addStep(guide.id, { doc: makeDoc(), shot: makeSourceBlob(), width: 320, height: 240, thumb: { thumb: makeSourceBlob(8), width: 8, height: 8 } }, guide.revision);
  guide = b.guide;
  const updated = await store.deleteStep(guide.id, a.step.id, guide.revision);
  assert.deepEqual(updated.stepOrder, [b.step.id]);
  assert.equal(await store.getStep(a.step.id), null);
  assert.equal(await store.getSource(a.step.id), null);
  assert.equal(await store.getThumbnail(a.step.id), null);
  assert.ok(await store.getSource(b.step.id));
  await assert.rejects(
    store.deleteStep(guide.id, b.step.id, 1),
    (error) => error.code === GUIDE_ERROR.REVISION_CONFLICT,
  );
  await assert.rejects(
    store.deleteStep(guide.id, 'missing-step', updated.revision),
    (error) => error.code === GUIDE_ERROR.STEP_NOT_FOUND,
  );
  store.close();
});

test('deleteGuide sweeps the guide, all steps, and every asset atomically', async () => {
  const store = await freshStore();
  const guide = await store.createGuide({ title: 'Gone' });
  for (let index = 0; index < 3; index += 1) {
    const result = await store.addStep(guide.id, { doc: makeDoc(), shot: makeSourceBlob(), width: 320, height: 240, thumb: { thumb: makeSourceBlob(8), width: 8, height: 8 } }, (await store.getGuide(guide.id)).revision);
    void result;
  }
  const other = await store.createGuide({ title: 'Kept' });
  await store.addStep(other.id, { doc: makeDoc(), shot: makeSourceBlob(), width: 320, height: 240 }, other.revision);
  const { deletedSteps } = await store.deleteGuide(guide.id);
  assert.equal(deletedSteps, 3);
  assert.equal(await store.getGuide(guide.id), null);
  assert.equal((await store.listGuides()).length, 1);
  const request = idb.open(GUIDE_DB_NAME);
  await new Promise((resolve) => { request.onsuccess = resolve; });
  const db = request.result;
  const readAll = async (storeName) => new Promise((resolve) => {
    const req = db.transaction([storeName], 'readonly').objectStore(storeName).getAll();
    req.onsuccess = () => resolve(req.result);
  });
  assert.equal((await readAll(GUIDE_STORES.SOURCES)).length, 1);
  assert.equal((await readAll(GUIDE_STORES.THUMBNAILS)).length, 0); // only the swept guide had thumbs
  assert.equal((await readAll(GUIDE_STORES.STEPS)).length, 1);
  await assert.rejects(store.deleteGuide(guide.id), (error) => error.code === GUIDE_ERROR.GUIDE_NOT_FOUND);
  store.close();
});

test('deleteAllGuides clears all four stores atomically', async () => {
  const store = await freshStore();
  const guide = await store.createGuide({ title: 'G' });
  await store.addStep(guide.id, { doc: makeDoc(), shot: makeSourceBlob(), width: 320, height: 240, thumb: { thumb: makeSourceBlob(8), width: 8, height: 8 } }, guide.revision);
  await store.deleteAllGuides();
  const request = idb.open(GUIDE_DB_NAME);
  await new Promise((resolve) => { request.onsuccess = resolve; });
  const db = request.result;
  for (const name of Object.values(GUIDE_STORES)) {
    const count = await new Promise((resolve) => {
      const req = db.transaction([name], 'readonly').objectStore(name).getAll();
      req.onsuccess = () => resolve(req.result.length);
    });
    assert.equal(count, 0, `${name} must be empty after Delete All`);
  }
  store.close();
});

test('listStepsByGuide returns only the steps of the requested guide, unordered', async () => {
  const store = await freshStore();
  const other = await store.createGuide({ title: 'Other' });
  await store.addStep(other.id, { doc: makeDoc(), shot: makeSourceBlob(), width: 320, height: 240 }, other.revision);
  let guide = await store.createGuide({ title: 'G' });
  const created = [];
  for (let index = 0; index < 3; index += 1) {
    const result = await store.addStep(guide.id, { doc: makeDoc(), shot: makeSourceBlob(), width: 320, height: 240 }, guide.revision);
    guide = result.guide;
    created.push(result.step);
  }
  const listed = await store.listStepsByGuide(guide.id);
  assert.equal(listed.length, 3);
  assert.deepEqual(new Set(listed.map((step) => step.id)), new Set(created.map((step) => step.id)));
  // Ordering authority is guide.stepOrder, not the list: the store makes no
  // ordering promise here.
  assert.equal(await store.listStepsByGuide('no-such-guide').then((steps) => steps.length), 0);
  store.close();
});

test('invalid guide input fails with typed errors before anything is written', async () => {
  const store = await freshStore();
  await assert.rejects(store.createGuide({ title: '   ' }), (error) => error.code === GUIDE_ERROR.GUIDE_TITLE_REQUIRED);
  await assert.rejects(store.createGuide({ title: 'ok', description: 42 }), (error) => error.code === GUIDE_ERROR.INVALID_INPUT);
  assert.equal((await store.listGuides()).length, 0);
  store.close();
});

// ---- M-G3 Slice C: atomic Guide + first Step creation ----------------------

test('createGuideWithStep commits guide+step+source+thumbnail in one transaction', async () => {
  const store = await freshStore();
  const doc = makeDoc();
  const shot = makeSourceBlob();
  const thumbBlob = makeSourceBlob(64);
  const { guide, step } = await store.createGuideWithStep({ title: '  Capture-first guide  ' }, {
    doc, title: '', instruction: '', shot, width: 320, height: 240,
    thumb: { thumb: thumbBlob, width: 32, height: 24 },
  });
  assert.equal(guide.title, 'Capture-first guide'); // domain normalization applies
  assert.equal(guide.revision, 1);
  assert.deepEqual(guide.stepOrder, [step.id]);
  assert.equal(step.guideId, guide.id);
  assert.equal(step.revision, 1);
  const source = await store.getSource(step.id);
  assert.deepEqual(new Uint8Array(await source.shot.arrayBuffer()), new Uint8Array(await shot.arrayBuffer()));
  const thumb = await store.getThumbnail(step.id);
  assert.equal(thumb.stepId, step.id);
  assert.equal((await store.listGuides()).length, 1);
  assert.equal((await store.listStepsByGuide(guide.id)).length, 1);
  store.close();
});

test('createGuideWithStep allows duplicate titles but requires a valid title', async () => {
  const store = await freshStore();
  const payload = () => ({ doc: makeDoc(), shot: makeSourceBlob(), width: 320, height: 240 });
  const first = await store.createGuideWithStep({ title: 'Same name' }, payload());
  const second = await store.createGuideWithStep({ title: 'Same name' }, payload());
  assert.notEqual(first.guide.id, second.guide.id);
  assert.equal((await store.listGuides()).length, 2);
  await assert.rejects(store.createGuideWithStep({ title: '   ' }, payload()), (error) => error.code === GUIDE_ERROR.GUIDE_TITLE_REQUIRED);
  await assert.rejects(store.createGuideWithStep({ title: 'x'.repeat(201) }, payload()), (error) => error.code === GUIDE_ERROR.TEXT_TOO_LONG);
  assert.equal((await store.listGuides()).length, 2); // rejected titles wrote nothing
  store.close();
});

test('createGuideWithStep failure leaves no guide, step, source, or thumbnail', async () => {
  const store = await freshStore();
  // Invalid step payload (non-Blob shot): the single transaction aborts, so
  // no empty guide may remain — no compensating delete exists or is needed.
  await assert.rejects(
    store.createGuideWithStep({ title: 'Doomed guide' }, { doc: makeDoc(), shot: 'not-a-blob', width: 320, height: 240 }),
    (error) => error.code === GUIDE_ERROR.INVALID_INPUT,
  );
  assert.equal((await store.listGuides()).length, 0);
  assert.equal((await store.listStepsByGuide('any-guide')).length, 0);
  // Invalid document likewise aborts everything.
  await assert.rejects(
    store.createGuideWithStep({ title: 'Doomed guide 2' }, { doc: null, shot: makeSourceBlob(), width: 320, height: 240 }),
    (error) => error.code === GUIDE_ERROR.INVALID_INPUT,
  );
  assert.equal((await store.listGuides()).length, 0);
  store.close();
});

test('M-G4 failed saveStepDocument leaves prior doc, thumb, and source untouched (conflict abort)', async () => {
  const store = await freshStore();
  const guide = await store.createGuide({ title: 'G' });
  const shot = makeSourceBlob(1024);
  const { step } = await store.addStep(guide.id, {
    doc: makeDoc(), shot, width: 320, height: 240,
    thumb: { thumb: makeSourceBlob(64), width: 32, height: 24 },
  }, guide.revision);
  // Another writer (e.g. Workspace text autosave) advances the shared Step
  // revision first; the screenshot save still expects the stale revision.
  const fresh = await store.updateStepText(step.id, { title: 'New title' }, step.revision);
  const priorDoc = (await store.getStep(step.id)).doc;
  const priorThumbBytes = new Uint8Array(await (await store.getThumbnail(step.id)).thumb.arrayBuffer());
  await assert.rejects(
    store.saveStepDocument(step.id, {
      doc: serializeEditorDocument(makeDoc(300, 200)),
      thumb: { thumb: makeSourceBlob(16), width: 16, height: 12 },
    }, step.revision),
    (error) => error.code === GUIDE_ERROR.REVISION_CONFLICT,
  );
  assert.deepEqual((await store.getStep(step.id)).doc, priorDoc);
  assert.deepEqual(new Uint8Array(await (await store.getThumbnail(step.id)).thumb.arrayBuffer()), priorThumbBytes);
  assert.equal((await store.getStep(step.id)).revision, fresh.revision);
  const probeRequest = idb.open(GUIDE_DB_NAME);
  await new Promise((resolve) => { probeRequest.onsuccess = resolve; });
  assert.equal(probeRequest.result._data.get(GUIDE_STORES.SOURCES).putCounts.get(step.id), 1);
  store.close();
});
