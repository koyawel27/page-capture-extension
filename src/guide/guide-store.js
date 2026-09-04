// Guide persistence layer (DECISIONS.md D041).
//
// Production path uses REAL IndexedDB on the chrome-extension:// origin. All
// mutating operations are compare-and-swap transactions: the caller supplies
// the record revision it expects, and a mismatch aborts the whole transaction
// with a typed REVISION_CONFLICT so a second PageCapture tab can never
// silently overwrite newer state. Patches touch only their owned fields —
// the immutable source screenshot Blob (sources store) is written exactly
// once per step and is never rewritten by text, document, or thumbnail
// changes. Delete Step / Delete Guide / Delete All are atomic sweeps of the
// current database state: they never resurrect records, leave orphans, or
// silently retain blobs, and there is no automatic destructive recovery.

import {
  GUIDE_ERROR,
  GuideError,
  assertRevisionMatches,
  createGuideRecord,
  createStepRecord,
  normalizeDescription,
  normalizeGuideTitle,
  normalizeInstruction,
  normalizeStepTitle,
  validateRevision,
  validateStepOrderShape,
  withRevisionPatch,
} from './guide-domain.js';

export const GUIDE_DB_NAME = 'pagecapture-guides';
export const GUIDE_DB_VERSION = 1;

export const GUIDE_STORES = Object.freeze({
  GUIDES: 'guides',
  STEPS: 'steps',
  SOURCES: 'sources',
  THUMBNAILS: 'thumbnails',
});

const ALL_STORES = Object.freeze([GUIDE_STORES.GUIDES, GUIDE_STORES.STEPS, GUIDE_STORES.SOURCES, GUIDE_STORES.THUMBNAILS]);

/**
 * Future schema migrations live here as ordered, explicit steps. Version 1 is
 * the initial creation. Corruption is never a migration; upgrade transactions
 * that throw abort atomically and surface DB_UPGRADE_FAILED with existing data
 * preserved.
 */
const MIGRATIONS = {
  1: (upgradeDb) => {
    const guides = upgradeDb.createObjectStore(GUIDE_STORES.GUIDES, { keyPath: 'id' });
    void guides;
    const steps = upgradeDb.createObjectStore(GUIDE_STORES.STEPS, { keyPath: 'id' });
    steps.createIndex('byGuide', 'guideId', { unique: false });
    upgradeDb.createObjectStore(GUIDE_STORES.SOURCES, { keyPath: 'stepId' });
    upgradeDb.createObjectStore(GUIDE_STORES.THUMBNAILS, { keyPath: 'stepId' });
  },
};

function openDatabase(indexedDBFactory = globalThis.indexedDB) {
  if (!indexedDBFactory) {
    return Promise.reject(new GuideError(GUIDE_ERROR.DB_OPEN_FAILED, 'IndexedDB is unavailable in this context'));
  }
  return new Promise((resolve, reject) => {
    let request;
    try {
      request = indexedDBFactory.open(GUIDE_DB_NAME, GUIDE_DB_VERSION);
    } catch (error) {
      reject(new GuideError(GUIDE_ERROR.DB_OPEN_FAILED, 'could not open the guide database', { cause: error }));
      return;
    }
    request.onupgradeneeded = (event) => {
      try {
        const upgradeDb = event.target.result;
        for (let version = (event.oldVersion || 0) + 1; version <= GUIDE_DB_VERSION; version += 1) {
          MIGRATIONS[version]?.(upgradeDb);
        }
      } catch (error) {
        // Throwing inside onupgradeneeded aborts the native upgrade
        // transaction: the previous version's data is preserved untouched.
        request.transaction?.abort?.();
        reject(new GuideError(GUIDE_ERROR.DB_UPGRADE_FAILED, 'guide database upgrade failed; stored guides were not modified', { cause: error }));
      }
    };
    request.onerror = () => {
      const error = request.error;
      const newer = error?.name === 'VersionError';
      reject(new GuideError(
        newer ? GUIDE_ERROR.DB_VERSION_NEWER : GUIDE_ERROR.DB_OPEN_FAILED,
        newer
          ? 'this guide database was created by a newer version of PageCapture'
          : 'could not open the guide database',
        { cause: error },
      ));
    };
    request.onblocked = () => {
      reject(new GuideError(GUIDE_ERROR.DB_OPEN_FAILED, 'the guide database is open in another tab; close it and retry'));
    };
    request.onsuccess = () => resolve(request.result);
  });
}

function requestResult(request, label) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new GuideError(GUIDE_ERROR.DB_WRITE_FAILED, `${label} failed`, { cause: request.error }));
  });
}

/**
 * Run one atomic transaction. `executor` performs the reads/writes; a thrown
 * GuideError (e.g. REVISION_CONFLICT) aborts the transaction and propagates
 * unchanged — nothing it touched is committed.
 */
function runTransaction(db, storeNames, mode, executor) {
  return new Promise((resolve, reject) => {
    let failure = null;
    let txn;
    try {
      txn = db.transaction(storeNames, mode);
    } catch (error) {
      reject(new GuideError(GUIDE_ERROR.DB_WRITE_FAILED, 'could not start a guide transaction', { cause: error }));
      return;
    }
    txn.onabort = () => reject(failure ?? new GuideError(GUIDE_ERROR.DB_WRITE_FAILED, 'guide transaction aborted', { cause: txn.error }));
    txn.onerror = () => { failure = failure ?? new GuideError(GUIDE_ERROR.DB_WRITE_FAILED, 'guide transaction failed', { cause: txn.error }); };
    txn.oncomplete = () => resolve();
    Promise.resolve(executor(txn)).catch((error) => {
      failure = failure ?? error;
      try { txn.abort(); } catch { /* already finished */ }
    });
  });
}

function write(txn, storeName, value) {
  return requestResult(txn.objectStore(storeName).put(value), `write ${storeName}`);
}

function isBlobLike(value) {
  return Boolean(value) && typeof value === 'object' && typeof value.arrayBuffer === 'function' && typeof value.size === 'number';
}

function assertSourcePayload({ shot, width, height }) {
  if (!isBlobLike(shot)) throw new GuideError(GUIDE_ERROR.INVALID_INPUT, 'step source screenshot must be a Blob');
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new GuideError(GUIDE_ERROR.INVALID_INPUT, 'step source dimensions must be positive integers');
  }
}

function normalizeThumbnailRecord(stepId, thumb) {
  if (!thumb) return null;
  assertSourcePayload({ shot: thumb.thumb, width: thumb.width, height: thumb.height });
  return {
    stepId,
    thumb: thumb.thumb,
    width: thumb.width,
    height: thumb.height,
    bytes: thumb.bytes ?? thumb.thumb.size,
  };
}

/**
 * Open the guide store. Returns an opaque handle whose methods perform one
 * atomic transaction each; close() releases the connection.
 */
export async function openGuideStore(indexedDBFactory = globalThis.indexedDB) {
  const db = await openDatabase(indexedDBFactory);

  async function mutate(storeNames, executor) {
    await runTransaction(db, storeNames, 'readwrite', executor);
  }

  return {
    async createGuide({ title, description } = {}) {
      const record = createGuideRecord({ title, description });
      await mutate([GUIDE_STORES.GUIDES], (txn) => write(txn, GUIDE_STORES.GUIDES, record));
      return record;
    },

    async listGuides() {
      return requestResult(db.transaction([GUIDE_STORES.GUIDES], 'readonly').objectStore(GUIDE_STORES.GUIDES).getAll(), 'list guides');
    },

    async getGuide(id) {
      return (await requestResult(db.transaction([GUIDE_STORES.GUIDES], 'readonly').objectStore(GUIDE_STORES.GUIDES).get(id), 'get guide')) ?? null;
    },

    async getStep(id) {
      return (await requestResult(db.transaction([GUIDE_STORES.STEPS], 'readonly').objectStore(GUIDE_STORES.STEPS).get(id), 'get step')) ?? null;
    },

    async getSource(stepId) {
      return (await requestResult(db.transaction([GUIDE_STORES.SOURCES], 'readonly').objectStore(GUIDE_STORES.SOURCES).get(stepId), 'get source')) ?? null;
    },

    async getThumbnail(stepId) {
      return (await requestResult(db.transaction([GUIDE_STORES.THUMBNAILS], 'readonly').objectStore(GUIDE_STORES.THUMBNAILS).get(stepId), 'get thumbnail')) ?? null;
    },

    /**
     * All step records stored for one guide (byGuide index). Ordering is
     * deliberately NOT applied here — guide.stepOrder remains the sole
     * ordering authority; callers reconcile list results against it and
     * surface inconsistencies visibly instead of repairing them.
     */
    async listStepsByGuide(guideId) {
      return requestResult(
        db.transaction([GUIDE_STORES.STEPS], 'readonly').objectStore(GUIDE_STORES.STEPS).index('byGuide').getAll(guideId),
        'list steps by guide',
      );
    },

    /** CAS patch of guide-owned text fields only. */
    async renameGuide(id, { title, description } = {}, expectedRevision) {
      validateRevision(expectedRevision, 'expected guide revision');
      let updated = null;
      await mutate([GUIDE_STORES.GUIDES], async (txn) => {
        const store = txn.objectStore(GUIDE_STORES.GUIDES);
        const current = await requestResult(store.get(id), 'get guide');
        assertRevisionMatches(current, expectedRevision, 'guide');
        const patch = {};
        if (title !== undefined) patch.title = normalizeGuideTitle(title);
        if (description !== undefined) patch.description = normalizeDescription(description);
        updated = withRevisionPatch(current, patch);
        await requestResult(store.put(updated), 'put guide');
      });
      return updated;
    },

    /**
     * One atomic add: source + step + guide stepOrder append (guide CAS).
     * The source Blob is written here exactly once; `thumb` is optional and
     * lands in its own store in the same transaction.
     */
    async addStep(guideId, { doc, title, instruction, shot, width, height, thumb } = {}, expectedGuideRevision) {
      validateRevision(expectedGuideRevision, 'expected guide revision');
      assertSourcePayload({ shot, width, height });
      const thumbnailRecord = normalizeThumbnailRecord(null, thumb); // stepId filled below
      let result = null;
      await mutate(ALL_STORES, async (txn) => {
        const guides = txn.objectStore(GUIDE_STORES.GUIDES);
        const guide = await requestResult(guides.get(guideId), 'get guide');
        if (!guide) throw new GuideError(GUIDE_ERROR.GUIDE_NOT_FOUND, 'guide does not exist');
        assertRevisionMatches(guide, expectedGuideRevision, 'guide');
        const step = createStepRecord({ guideId, doc, title, instruction });
        const sourceRecord = { stepId: step.id, shot, width, height, bytes: shot.size };
        const nextGuide = withRevisionPatch(guide, {
          stepOrder: validateStepOrderShape([...guide.stepOrder, step.id]),
        });
        await requestResult(txn.objectStore(GUIDE_STORES.SOURCES).put({ ...sourceRecord }), 'put source');
        await requestResult(txn.objectStore(GUIDE_STORES.STEPS).put(step), 'put step');
        if (thumbnailRecord) {
          await requestResult(txn.objectStore(GUIDE_STORES.THUMBNAILS).put({ ...thumbnailRecord, stepId: step.id }), 'put thumbnail');
        }
        await requestResult(guides.put(nextGuide), 'put guide');
        result = { guide: nextGuide, step };
      });
      return result;
    },

    /**
     * Atomic Guide + first Step creation (M-G3 Slice C, capture-first New
     * Guide path). ONE transaction across all four stores: the guide record
     * (stepOrder preset to the new step id), the step record, the immutable
     * source, and the thumbnail commit together or not at all — a step
     * failure can never leave a useless empty guide, so no compensating
     * delete exists. Title rules reuse createGuideRecord (required, bounded;
     * duplicates allowed — no uniqueness check by design).
     */
    async createGuideWithStep({ title } = {}, { doc, title: stepTitle, instruction, shot, width, height, thumb } = {}) {
      const guide = createGuideRecord({ title });
      assertSourcePayload({ shot, width, height });
      const thumbnailRecord = normalizeThumbnailRecord(null, thumb); // stepId filled below
      let result = null;
      await mutate(ALL_STORES, async (txn) => {
        const step = createStepRecord({ guideId: guide.id, doc, title: stepTitle, instruction });
        const sourceRecord = { stepId: step.id, shot, width, height, bytes: shot.size };
        const guideWithStep = { ...guide, stepOrder: validateStepOrderShape([step.id]) };
        await requestResult(txn.objectStore(GUIDE_STORES.SOURCES).put({ ...sourceRecord }), 'put source');
        await requestResult(txn.objectStore(GUIDE_STORES.STEPS).put(step), 'put step');
        if (thumbnailRecord) {
          await requestResult(txn.objectStore(GUIDE_STORES.THUMBNAILS).put({ ...thumbnailRecord, stepId: step.id }), 'put thumbnail');
        }
        await requestResult(txn.objectStore(GUIDE_STORES.GUIDES).put(guideWithStep), 'put guide');
        result = { guide: guideWithStep, step };
      });
      return result;
    },

    /** CAS patch of step-owned text fields only. */
    async updateStepText(stepId, { title, instruction } = {}, expectedRevision) {
      validateRevision(expectedRevision, 'expected step revision');
      let updated = null;
      await mutate([GUIDE_STORES.STEPS], async (txn) => {
        const store = txn.objectStore(GUIDE_STORES.STEPS);
        const current = await requestResult(store.get(stepId), 'get step');
        assertRevisionMatches(current, expectedRevision, 'step');
        const patch = {};
        if (title !== undefined) patch.title = normalizeStepTitle(title);
        if (instruction !== undefined) patch.instruction = normalizeInstruction(instruction);
        updated = withRevisionPatch(current, patch);
        await requestResult(store.put(updated), 'put step');
      });
      return updated;
    },

    /**
     * CAS patch of the step's semantic document only: the latest stored
     * title/instruction are preserved (a stale editor session can never write
     * back old text), and the regenerated thumbnail is written in the same
     * transaction so document and thumbnail can never diverge. The source
     * screenshot is untouched.
     */
    async saveStepDocument(stepId, { doc, thumb } = {}, expectedRevision) {
      validateRevision(expectedRevision, 'expected step revision');
      if (!doc || typeof doc !== 'object') throw new GuideError(GUIDE_ERROR.INVALID_DOCUMENT, 'step document is required');
      const thumbnailRecord = normalizeThumbnailRecord(stepId, thumb);
      let updated = null;
      await mutate(thumbnailRecord ? [GUIDE_STORES.STEPS, GUIDE_STORES.THUMBNAILS] : [GUIDE_STORES.STEPS], async (txn) => {
        const store = txn.objectStore(GUIDE_STORES.STEPS);
        const current = await requestResult(store.get(stepId), 'get step');
        assertRevisionMatches(current, expectedRevision, 'step');
        updated = withRevisionPatch(current, { doc });
        await requestResult(store.put(updated), 'put step');
        if (thumbnailRecord) {
          await requestResult(txn.objectStore(GUIDE_STORES.THUMBNAILS).put(thumbnailRecord), 'put thumbnail');
        }
      });
      return updated;
    },

    /** CAS patch of stepOrder only; the order must be a complete permutation. */
    async reorderSteps(guideId, stepOrder, expectedRevision) {
      validateRevision(expectedRevision, 'expected guide revision');
      const ordered = validateStepOrderShape(stepOrder);
      let updated = null;
      await mutate([GUIDE_STORES.GUIDES, GUIDE_STORES.STEPS], async (txn) => {
        const guides = txn.objectStore(GUIDE_STORES.GUIDES);
        const guide = await requestResult(guides.get(guideId), 'get guide');
        assertRevisionMatches(guide, expectedRevision, 'guide');
        const stepIds = new Set((await requestResult(txn.objectStore(GUIDE_STORES.STEPS).index('byGuide').getAll(guideId), 'list steps')).map((step) => step.id));
        if (ordered.length !== stepIds.size || ordered.some((id) => !stepIds.has(id))) {
          throw new GuideError(GUIDE_ERROR.INVALID_STEP_ORDER, 'stepOrder must be a complete permutation of the guide steps');
        }
        updated = withRevisionPatch(guide, { stepOrder: ordered });
        await requestResult(guides.put(updated), 'put guide');
      });
      return updated;
    },

    /** Atomic remove of step + source + thumbnail + stepOrder reference (guide CAS). */
    async deleteStep(guideId, stepId, expectedGuideRevision) {
      validateRevision(expectedGuideRevision, 'expected guide revision');
      let updated = null;
      await mutate(ALL_STORES, async (txn) => {
        const guides = txn.objectStore(GUIDE_STORES.GUIDES);
        const guide = await requestResult(guides.get(guideId), 'get guide');
        assertRevisionMatches(guide, expectedGuideRevision, 'guide');
        const step = await requestResult(txn.objectStore(GUIDE_STORES.STEPS).get(stepId), 'get step');
        if (!step || step.guideId !== guideId) throw new GuideError(GUIDE_ERROR.STEP_NOT_FOUND, 'step does not belong to this guide');
        txn.objectStore(GUIDE_STORES.STEPS).delete(stepId);
        // Orphan-proof by construction: asset records are removed even if a
        // previous crash had left them without the step record.
        txn.objectStore(GUIDE_STORES.SOURCES).delete(stepId);
        txn.objectStore(GUIDE_STORES.THUMBNAILS).delete(stepId);
        updated = withRevisionPatch(guide, {
          stepOrder: validateStepOrderShape(guide.stepOrder.filter((id) => id !== stepId)),
        });
        await requestResult(guides.put(updated), 'put guide');
      });
      return updated;
    },

    /**
     * Confirmed destructive intent on CURRENT database state (no CAS): one
     * atomic sweep of the guide, every step by guideId, and every associated
     * source/thumbnail. Never leaves orphans or retained blobs.
     */
    async deleteGuide(id) {
      let deletedSteps = 0;
      await mutate(ALL_STORES, async (txn) => {
        const guides = txn.objectStore(GUIDE_STORES.GUIDES);
        const guide = await requestResult(guides.get(id), 'get guide');
        if (!guide) throw new GuideError(GUIDE_ERROR.GUIDE_NOT_FOUND, 'guide does not exist');
        const steps = await requestResult(txn.objectStore(GUIDE_STORES.STEPS).index('byGuide').getAll(id), 'list steps');
        const stepStore = txn.objectStore(GUIDE_STORES.STEPS);
        const sourceStore = txn.objectStore(GUIDE_STORES.SOURCES);
        const thumbnailStore = txn.objectStore(GUIDE_STORES.THUMBNAILS);
        for (const step of steps) {
          stepStore.delete(step.id);
          sourceStore.delete(step.id);
          thumbnailStore.delete(step.id);
        }
        deletedSteps = steps.length;
        guides.delete(id);
      });
      return { deletedSteps };
    },

    /** Confirmed destructive intent on CURRENT database state: clear everything. */
    async deleteAllGuides() {
      await mutate(ALL_STORES, (txn) => {
        for (const storeName of ALL_STORES) txn.objectStore(storeName).clear();
      });
    },

    close() {
      db.close();
    },
  };
}
