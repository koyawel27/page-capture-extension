// Saved-step editor loader (M-G4 Slice A — READ-ONLY).
//
// Resolves a validated saved step into everything the existing editor needs
// to boot with the persisted semantic document as its INITIAL document:
// the guide record, the step record, the immutable source Blob plus its
// dimensions, the strictly parsed editor document, and the canonical
// serialized baseline later slices use for dirty comparison.
//
// Hard rules: zero writes on every path (success or failure); no repairs;
// no flattened-output or raw-source fallbacks; ownership
// (step.guideId === guideId) enforced. The store is injected so this module
// is Node-testable with a fake store.

import { GUIDE_ERROR, GuideError, isGuideRecordLike, isStepRecordLike } from '../guide/guide-domain.js';
import { isValidGuideId, isValidStepId } from '../guide/guide-nav.js';
import { parseEditorDocument, serializeEditorDocument } from './editor-document-io.js';

function isBlobLike(value) {
  return Boolean(value) && typeof value === 'object' && typeof value.arrayBuffer === 'function';
}

/**
 * Load and validate a saved step for editor boot. Read-only.
 *
 * @param {{guideId:string, stepId:string, store:{getGuide,getStep,getSource}}} args
 * @returns {Promise<{guide, step, sourceBlob, sourceWidth, sourceHeight, document, baselineSerialized}>}
 * @throws {GuideError} INVALID_BOOT_CONTEXT / GUIDE_NOT_FOUND / STEP_NOT_FOUND / INVALID_DOCUMENT
 */
export async function resolveSavedStepContext({ guideId, stepId, store } = {}) {
  if (!isValidGuideId(guideId) || !isValidStepId(stepId)) {
    throw new GuideError(GUIDE_ERROR.INVALID_BOOT_CONTEXT, 'invalid editor boot context: guide and step must be valid ids');
  }
  if (!store || typeof store.getGuide !== 'function' || typeof store.getStep !== 'function' || typeof store.getSource !== 'function') {
    throw new GuideError(GUIDE_ERROR.DB_OPEN_FAILED, 'guide storage is unavailable in this context');
  }
  const guide = await store.getGuide(guideId);
  if (!isGuideRecordLike(guide) || guide.id !== guideId) {
    throw new GuideError(GUIDE_ERROR.GUIDE_NOT_FOUND, 'this guide no longer exists');
  }
  const step = await store.getStep(stepId);
  if (!isStepRecordLike(step) || step.id !== stepId) {
    throw new GuideError(GUIDE_ERROR.STEP_NOT_FOUND, 'this step no longer exists');
  }
  if (step.guideId !== guideId) {
    throw new GuideError(GUIDE_ERROR.STEP_NOT_FOUND, 'this step does not belong to this guide');
  }
  const source = await store.getSource(stepId);
  if (!source || !isBlobLike(source.shot) || !Number.isInteger(source.width) || source.width <= 0 || !Number.isInteger(source.height) || source.height <= 0) {
    throw new GuideError(GUIDE_ERROR.STEP_NOT_FOUND, "this step's saved screenshot is missing");
  }
  // Strict: throws INVALID_DOCUMENT on any malformed annotation, duplicate
  // id, or dimension mismatch. Nothing is repaired or defaulted.
  const document = parseEditorDocument(step.doc, { imageWidth: source.width, imageHeight: source.height });
  return {
    guide,
    step,
    sourceBlob: source.shot,
    sourceWidth: source.width,
    sourceHeight: source.height,
    document,
    baselineSerialized: serializeEditorDocument(document),
  };
}

/**
 * Which Guide/step action groups a boot mode shows. Pure and unit-tested
 * both directions — callers branch on this instead of re-reading mode state.
 *
 * @param {'capture'|'saved-step'} bootMode
 * @returns {{captureGuideActions:boolean, stepEditActions:boolean}}
 */
export function stepEditActionsFor(bootMode) {
  if (bootMode === 'saved-step') {
    return { captureGuideActions: false, stepEditActions: true };
  }
  return { captureGuideActions: true, stepEditActions: false };
}

/**
 * Canonical baseline encoding for dirty comparison: a stable stringify that
 * sorts object keys (arrays keep their order, which is significant). One
 * encoding per side — never double-encode an already-canonical string.
 *
 * @param {unknown} value semantic document or serialized document
 * @returns {string}
 */
export function canonicalStepEditBaseline(value) {
  return JSON.stringify(sortStepEditKeys(value));
}

function sortStepEditKeys(value) {
  if (Array.isArray(value)) return value.map(sortStepEditKeys);
  if (value && typeof value === 'object') {
    const sorted = {};
    for (const key of Object.keys(value).sort()) sorted[key] = sortStepEditKeys(value[key]);
    return sorted;
  }
  return value;
}

/**
 * Dirty-tracking session for one saved-Step editor boot. The baseline is the
 * canonical encoding of the strictly loaded document; view state never
 * touches it.
 *
 * @param {{baseline:string, saveStep?: null, expectedRevision?: number|null}} args
 * saveStep stays null until Slice C wires persistence — Save Step renders
 * disabled while unavailable. expectedRevision is the load-time Step
 * revision used for CAS; adoptSavedStep advances it after persistence.
 */
export function createStepEditSession({ baseline, saveStep = null, expectedRevision = null } = {}) {
  if (typeof baseline !== 'string' || !baseline) {
    throw new GuideError(GUIDE_ERROR.INVALID_INPUT, 'a canonical dirty baseline is required');
  }
  let currentBaseline = baseline;
  let currentRevision = expectedRevision;
  return {
    get baseline() {
      return currentBaseline;
    },
    get expectedRevision() {
      return currentRevision;
    },
    get saveAvailable() {
      return typeof saveStep === 'function';
    },
    /** Canonical comparison: current document encoding vs saved baseline. */
    isDirty(currentDocument) {
      return canonicalStepEditBaseline(currentDocument) !== currentBaseline;
    },
    /** Slice C seam: advance the baseline only after persistence succeeds. */
    markSaved(nextBaseline) {
      if (typeof nextBaseline !== 'string' || !nextBaseline) {
        throw new GuideError(GUIDE_ERROR.INVALID_INPUT, 'a canonical dirty baseline is required');
      }
      currentBaseline = nextBaseline;
    },
    /**
     * Post-save advancement (locked §10 order): adopt the returned revision
     * AND the persisted canonical document together, so the session is
     * immediately clean with the new CAS revision.
     */
    adoptSavedStep({ revision, document } = {}) {
      if (!Number.isInteger(revision) || revision < 1) {
        throw new GuideError(GUIDE_ERROR.INVALID_INPUT, 'a persisted step revision is required');
      }
      currentRevision = revision;
      this.markSaved(canonicalStepEditBaseline(document));
    },
  };
}

/**
 * Cancel decision contract (Slice B): clean proceeds without confirmation;
 * dirty requires the native discard confirm. The confirm function is injected
 * so the logic is testable without browser navigation; production passes
 * `() => confirm('Discard screenshot changes?')`. Actual Workspace return is
 * Slice C — this returns the decision only.
 *
 * @param {{dirty:boolean, confirmDiscard: () => boolean}} args
 * @returns {'proceed'|'stay'}
 */
export function decideStepEditCancel({ dirty, confirmDiscard } = {}) {
  if (!dirty) return 'proceed';
  if (typeof confirmDiscard !== 'function') {
    throw new GuideError(GUIDE_ERROR.INVALID_INPUT, 'a discard confirmation is required for dirty cancel');
  }
  return confirmDiscard() ? 'proceed' : 'stay';
}

/** Dirty-only beforeunload guard: warns only while unsaved edits exist. */
export function handleStepEditBeforeUnload(event) {
  event.preventDefault();
  event.returnValue = true;
}

const armedUnloadTargets = new Set();

/**
 * Idempotently arm/disarm the beforeunload guard for a window-like target.
 * Returns whether protection is currently armed. Bounded lifecycle: callers
 * disarm on clean transitions; `disarmStepEditUnloadProtection` for teardown.
 */
export function syncStepEditUnloadProtection(target, dirty) {
  if (!target || typeof target.addEventListener !== 'function' || typeof target.removeEventListener !== 'function') {
    return false;
  }
  if (dirty && !armedUnloadTargets.has(target)) {
    target.addEventListener('beforeunload', handleStepEditBeforeUnload);
    armedUnloadTargets.add(target);
  } else if (!dirty && armedUnloadTargets.has(target)) {
    target.removeEventListener('beforeunload', handleStepEditBeforeUnload);
    armedUnloadTargets.delete(target);
  }
  return armedUnloadTargets.has(target);
}

/** Remove the guard unconditionally (teardown). */
export function disarmStepEditUnloadProtection(target) {
  if (target && typeof target.removeEventListener === 'function' && armedUnloadTargets.has(target)) {
    target.removeEventListener('beforeunload', handleStepEditBeforeUnload);
    armedUnloadTargets.delete(target);
  }
  return false;
}

/**
 * Convert a Blob into a data URL for the editor image element (browser-only:
 * FileReader). Narrowly scoped; rejects on any read failure.
 *
 * @param {Blob} blob
 * @returns {Promise<string>}
 */
export function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    try {
      if (!isBlobLike(blob)) {
        reject(new TypeError('source Blob is required'));
        return;
      }
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('saved screenshot could not be read'));
      reader.onload = () => {
        if (typeof reader.result === 'string') resolve(reader.result);
        else reject(new Error('saved screenshot could not be read'));
      };
      reader.readAsDataURL(blob);
    } catch (error) {
      reject(error);
    }
  });
}

/**
 * Save Step enablement rule (pure): enabled only when the session can save,
 * the document is dirty, and no save is in flight. preview.js mirrors this
 * rule in its button wiring; units pin it here.
 */
export function saveStepAvailability({ dirty, saving, saveAvailable } = {}) {
  return Boolean(saveAvailable && dirty && !saving);
}

/**
 * Screenshot-document save controller (M-G4 Slice C). Owns the persistence
 * sequence and nothing else: strict serialize of the CURRENT document,
 * privacy-safe thumbnail from the immutable source + current document, then
 * the existing atomic `saveStepDocument` CAS. The write payload carries only
 * screenshot-owned fields — title/instruction/order/guide-revision/source can
 * never leak through because they are never read here.
 *
 * No silent retry (conflicts propagate), in-flight calls dedupe, and any
 * failure leaves stored state untouched (the store transaction aborts).
 *
 * @param {{store:{saveStepDocument}, buildThumbnail:(blob,doc)=>Promise}} deps
 * store is the opened Guide store; buildThumbnail is injected so the core is
 * Node-testable (production passes generateThumbnail via dynamic import).
 */
export function createStepSaveController({ store, buildThumbnail } = {}) {
  if (!store || typeof store.saveStepDocument !== 'function') {
    throw new GuideError(GUIDE_ERROR.INVALID_INPUT, 'a guide store with saveStepDocument is required');
  }
  if (typeof buildThumbnail !== 'function') {
    throw new GuideError(GUIDE_ERROR.INVALID_INPUT, 'a thumbnail builder is required');
  }
  let inFlight = false;
  return {
    get saving() {
      return inFlight;
    },
    async save({ stepId, currentDocument, expectedRevision, sourceBlob } = {}) {
      if (inFlight) return { deduped: true };
      if (!isValidStepId(stepId)) {
        throw new GuideError(GUIDE_ERROR.INVALID_BOOT_CONTEXT, 'a valid step id is required to save');
      }
      if (!isBlobLike(sourceBlob)) {
        throw new GuideError(GUIDE_ERROR.INVALID_DOCUMENT, 'the immutable step source is required to save');
      }
      inFlight = true;
      try {
        // Strict: throws INVALID_DOCUMENT on any malformed content — nothing
        // is repaired, nothing partial is written.
        const serialized = serializeEditorDocument(currentDocument);
        const thumbnail = await buildThumbnail(sourceBlob, serialized);
        const step = await store.saveStepDocument(
          stepId,
          { doc: serialized, thumb: { thumb: thumbnail.thumb, width: thumbnail.width, height: thumbnail.height } },
          expectedRevision,
        );
        return { step, serialized };
      } finally {
        inFlight = false;
      }
    },
  };
}

/**
 * Saved-Step transient notice kinds (M-G4 Slice D). Exactly one notice shows
 * at a time in a slim non-covering bar — conflict/error/saved states must
 * never hide the unsaved edits behind a full-screen card.
 */
export const STEP_EDIT_NOTICE_KIND = Object.freeze({
  CONFLICT: 'conflict',
  ERROR: 'error',
  SAVED: 'saved',
  RETURN_FAILED: 'return-failed',
});

// Higher wins when two states race; equal replaces (fresh copy wins).
const STEP_EDIT_NOTICE_PRECEDENCE = Object.freeze({
  conflict: 3,
  error: 2,
  saved: 1,
  'return-failed': 1,
});

/**
 * Deterministic banner precedence: should `next` replace `current`
 * (null = no banner)? Dirty refreshes never call this — only explicit
 * save/conflict/return transitions do.
 */
export function shouldReplaceStepEditNotice(current, next) {
  if (!next) return false;
  if (!current) return true;
  const currentRank = STEP_EDIT_NOTICE_PRECEDENCE[current] ?? 0;
  const nextRank = STEP_EDIT_NOTICE_PRECEDENCE[next] ?? 0;
  return nextRank >= currentRank;
}
