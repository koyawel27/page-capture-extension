// Pure helper layer for the Guide Creator views (M-G2).
//
// Everything here is DOM-free and Node-testable: list presentation helpers,
// the malformed-record classifier (Correction 3 — malformed records are never
// silently hidden or repaired), the autosave status → visible-text mapping,
// and the guide autosave channel that implements the locked send-time state
// contract (Correction 2): the title/description payload is read at the SEND
// boundary, never from a stale input-event snapshot, and the revision used is
// the view's live known revision (updated only by our own completed writes or
// explicit reloads), so rapid sequential edits in one tab cannot false-conflict
// while another tab's stale-revision write still does.

import { isGuideRecordLike, isStepRecordLike, MAX_GUIDE_TITLE_LENGTH } from './guide-domain.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function padTwo(value) {
  return String(value).padStart(2, '0');
}

/** Deterministic friendly date: "Today HH:MM", "Yesterday", or "Sep 2, 2026". */
export function formatUpdatedDate(timestamp, now = Date.now()) {
  if (!Number.isFinite(timestamp)) return '';
  const date = new Date(timestamp);
  const nowDate = new Date(now);
  if (date.toDateString() === nowDate.toDateString()) {
    return `Today ${padTwo(date.getHours())}:${padTwo(date.getMinutes())}`;
  }
  const yesterday = new Date(nowDate);
  yesterday.setDate(yesterday.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) {
    return 'Yesterday';
  }
  return `${MONTHS[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()}`;
}

/** Display order for My Guides: most recently updated first. Stable. */
export function sortGuidesByUpdatedDesc(records) {
  return [...records].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

/**
 * Classify persisted guide records for the My Guides list (Correction 3):
 *  - renderable: passes the record-shape check → normal card
 *  - corrupt:    malformed but carries a safely identifiable non-empty string
 *                id → visible "could not be loaded" card; Delete (by id) is
 *                the only recovery action offered
 *  - unreadable: too malformed to identify safely (no usable id) → visible
 *                storage-data warning; never repaired, never silently deleted,
 *                and no id is invented
 */
export function classifyGuideRecords(records) {
  const renderable = [];
  const corrupt = [];
  const unreadable = [];
  for (const record of records ?? []) {
    if (isGuideRecordLike(record)) {
      renderable.push(record);
    } else if (record && typeof record === 'object' && typeof record.id === 'string' && record.id.trim()) {
      corrupt.push(record);
    } else {
      unreadable.push(record);
    }
  }
  return { renderable, corrupt, unreadable };
}

/** Visible autosave status text/kind for the workspace status pill. */
export function autosaveStatusView(status) {
  switch (status) {
    case 'saving':
      return { text: 'Saving…', kind: 'muted' };
    case 'saved':
      return { text: 'Saved locally ✓', kind: 'good' };
    case 'dirty':
      return { text: 'Unsaved changes', kind: 'muted' };
    case 'failed':
      return { text: 'Save failed — Retry', kind: 'error' };
    case 'conflict':
      return { text: 'Conflicting changes', kind: 'error' };
    case 'clean':
    default:
      return { text: '', kind: 'hidden' };
  }
}

/**
 * Presentation reducer for the autosave status pill (owner-defect fix).
 *
 * The coordinator emits `saved` and then IMMEDIATELY `clean` on every
 * successful write, so rendering both events verbatim makes "Saved locally ✓"
 * disappear within the same tick — the owner only ever saw "Unsaved
 * changes". This presenter keeps the visible sequence honest (it only ever
 * shows real coordinator states) while giving the terminal `saved` state its
 * accepted short dwell: a following `clean` does not clear it before the
 * flash expires, and any further user input (`dirty`), a failure, or a
 * conflict interrupts the dwell immediately. `schedule`/`cancel` are
 * injectable so the flash expiry is deterministic in unit tests.
 */
export function createAutosaveStatusPresenter({ flashMs = 1600, schedule = setTimeout, cancel = clearTimeout } = {}) {
  let visible = 'hidden';
  let flashTimer = null;

  function clearFlash() {
    if (flashTimer !== null) {
      cancel(flashTimer);
      flashTimer = null;
    }
  }

  return {
    /** Feed one real coordinator event; returns what the pill should show. */
    handle(eventStatus) {
      switch (eventStatus) {
        case 'saved':
          clearFlash();
          visible = 'saved';
          flashTimer = schedule(() => {
            flashTimer = null;
            visible = 'hidden';
          }, flashMs);
          break;
        case 'clean':
          if (visible === 'saved') return autosaveStatusView('saved'); // dwell
          visible = 'hidden';
          break;
        case 'dirty':
        case 'saving':
        case 'failed':
        case 'conflict':
          clearFlash();
          visible = eventStatus;
          break;
        default:
          clearFlash();
          visible = 'hidden';
          break;
      }
      return autosaveStatusView(visible);
    },
  };
}

/**
 * The send-boundary write channel for Guide title/description autosave
 * (Correction 2). The coordinator hands us a submission payload captured at
 * input time; this channel deliberately IGNORES it and reads the view's
 * latest combined state plus live revision at the actual send boundary.
 *
 * @param {object} options
 * @param {(text: {title: string, description: string}, expectedRevision: number) => Promise<object>} options.rename
 *   the guide-store mutation (renameGuide)
 * @param {() => {title: string, description: string}} options.getLatestText
 * @param {() => number} options.getRevision
 * @param {(record: object) => void} [options.onCommitted] receives the stored
 *   record so the caller can advance its known revision
 * @returns {{ write: (key: string, submission: object) => Promise<object> }}
 *   a coordinator-compatible write function
 */
export function createGuideAutosaveChannel({ rename, getLatestText, getRevision, onCommitted = () => {} }) {
  if (typeof rename !== 'function' || typeof getLatestText !== 'function' || typeof getRevision !== 'function') {
    throw new TypeError('rename, getLatestText, and getRevision are required');
  }
  return createRecordAutosaveChannel({ save: rename, getLatestText, getRevision, onCommitted });
}

/**
 * The generic send-boundary write channel for one record's text autosave
 * (M-G3 Slice D). The coordinator hands us a submission payload captured at
 * input time; this channel deliberately IGNORES it and reads the view's
 * latest state plus live revision at the actual send boundary, so coalesced
 * writes can never persist a stale input-event payload.
 *
 * @param {object} options
 * @param {(text: object, expectedRevision: number) => Promise<object>} options.save
 *   the store mutation (renameGuide, updateStepText, …)
 * @param {() => object} options.getLatestText
 * @param {() => number} options.getRevision
 * @param {(record: object) => void} [options.onCommitted] receives the stored
 *   record so the caller can advance its known revision
 * @returns {{ write: (key: string, submission: object) => Promise<object> }}
 *   a coordinator-compatible write function
 */
export function createRecordAutosaveChannel({ save, getLatestText, getRevision, onCommitted = () => {} }) {
  if (typeof save !== 'function' || typeof getLatestText !== 'function' || typeof getRevision !== 'function') {
    throw new TypeError('save, getLatestText, and getRevision are required');
  }
  return {
    async write(_key, _submission) {
      const record = await save(getLatestText(), getRevision());
      onCommitted(record);
      return record;
    },
  };
}

// ---- Workspace real-step helpers (M-G3 Slice A) -----------------------------
//
// Pure reconciliation/display logic for persisted steps. guide.stepOrder is
// the sole ordering authority: list results are reconciled against it, and
// every inconsistency (order reference without a record, record without an
// order reference, malformed record) stays VISIBLE — nothing is repaired,
// reinserted, or silently dropped at render time.


/**
 * Reconcile stored step records against the guide's stepOrder.
 *
 * @returns {{
 *   entries: Array<{kind:'step', step:object} | {kind:'missing', stepId:string}>,
 *   unreferenced: object[],
 *   validSteps: object[],
 * }}
 *   entries: the display sequence in stepOrder order; a `missing` entry is an
 *   order reference whose record does not exist (shown as an unavailable row).
 *   unreferenced: records stored for the guide that stepOrder does not
 *   reference (surfaced as a data-consistency warning, never auto-inserted).
 *   validSteps: well-formed records in order (the selectable sequence).
 */
export function reconcileGuideSteps(stepOrder, stepRecords) {
  if (!Array.isArray(stepOrder)) throw new TypeError('stepOrder must be an array');
  const records = Array.isArray(stepRecords) ? stepRecords : [];
  const byId = new Map();
  for (const record of records) {
    if (record && typeof record.id === 'string') byId.set(record.id, record);
  }
  const entries = [];
  const referenced = new Set();
  for (const stepId of stepOrder) {
    referenced.add(stepId);
    const record = byId.get(stepId);
    entries.push(record ? { kind: 'step', step: record } : { kind: 'missing', stepId });
  }
  const unreferenced = records.filter((record) => record?.id != null && !referenced.has(record.id));
  const validSteps = entries
    .filter((entry) => entry.kind === 'step' && isStepRecordLike(entry.step))
    .map((entry) => entry.step);
  return { entries, unreferenced, validSteps };
}

/** Sidebar/main display title: stored title or the neutral fallback. */
export function stepDisplayTitle(step) {
  const title = typeof step?.title === 'string' ? step.title.trim() : '';
  return title || 'Untitled step';
}

/** Selected-step main heading (derived/display-only, never persisted):
 * `Step N — <title>` with the Untitled fallback. */
export function stepMainHeading(number, displayTitle) {
  const title = typeof displayTitle === 'string' && displayTitle.trim() ? displayTitle.trim() : 'Untitled step';
  return `Step ${number} — ${title}`;
}

/**
 * Selected-step number cue (M-BRAND1 A5.1I-R1 §6 — presentation contract):
 * bare `Step N`, no title. The workspace heading shows ONLY the cue; the
 * live Step-title input is the single visible title presentation.
 * stepMainHeading above is retained (unit-pinned history) but no longer
 * rendered. Pure and DOM-free.
 */
export function stepNumberCue(number) {
  return `Step ${number}`;
}

/**
 * Guide Preview step heading (M-G5 Slice A — presentation contract differs
 * from the Workspace on purpose): a non-empty persisted title appends to the
 * derived number, an empty title renders the bare number. Never the
 * Workspace's "Untitled step" fallback. Pure and DOM-free.
 */
export function previewStepHeading(number, title) {
  const clean = typeof title === 'string' ? title.trim() : '';
  return clean ? `Step ${number} — ${clean}` : `Step ${number}`;
}

/**
 * Persisted Guide Preview read model (M-G5 Slice A — READ-ONLY, pure).
 *
 * The persisted stepOrder is the single sequence authority via the existing
 * reconcileGuideSteps() contract: every ordered id keeps its exact Step
 * number, a missing (or unidentifiable) ordered record becomes a bounded
 * `{ missing: true }` entry instead of collapsing numbering, and stored
 * records outside stepOrder are never inserted. A present record whose editor
 * document is absent is NOT a missing step: its text shell still renders and
 * the shot pipeline reports `missingDocument` (Slice B). No store access, no
 * writes.
 *
 * @param {{guide: object, stepRecords?: object[]}} args
 * @returns {{title: string, description: string, empty: boolean,
 *   steps: Array<{number: number, stepId: string|null, title: string,
 *   instruction: string, missing: boolean, missingDocument: boolean}>}}
 */
export function buildPreviewModel({ guide, stepRecords } = {}) {
  if (!isGuideRecordLike(guide)) throw new TypeError('preview model requires a valid guide record');
  const { entries } = reconcileGuideSteps(guide.stepOrder, stepRecords);
  const steps = entries.map((entry, index) => {
    const number = index + 1;
    const step = entry.kind === 'step' ? entry.step : null;
    if (step && typeof step.id === 'string' && step.id) {
      return {
        number,
        stepId: step.id,
        title: typeof step.title === 'string' ? step.title : '',
        instruction: typeof step.instruction === 'string' ? step.instruction : '',
        missing: false,
        missingDocument: !(step.doc && typeof step.doc === 'object'),
      };
    }
    return {
      number,
      stepId: entry.kind === 'missing' ? entry.stepId : null,
      title: '',
      instruction: '',
      missing: true,
      missingDocument: false,
    };
  });
  return {
    title: guide.title,
    description: typeof guide.description === 'string' ? guide.description : '',
    empty: steps.length === 0,
    steps,
  };
}

/**
 * Known output size of a Preview screenshot, read from the persisted step
 * document without parsing it (finish polish: the loading placeholder can
 * reserve the image box so the document does not jump as images settle).
 * The flatten seam draws exactly the crop, or the whole image when there is
 * no crop. Anything not a plain positive integer pair yields null and the
 * placeholder keeps its fixed minimum height. Pure and DOM-free.
 */
export function previewShotSize(doc) {
  if (!doc || typeof doc !== 'object') return null;
  const crop = doc.cropRect && typeof doc.cropRect === 'object' ? doc.cropRect : null;
  const width = crop ? crop.width : doc.imageWidth;
  const height = crop ? crop.height : doc.imageHeight;
  const valid = (n) => Number.isInteger(n) && n > 0 && n <= 100000;
  return valid(width) && valid(height) ? { width, height } : null;
}

/**
 * Bounded user-facing reason lines for Preview screenshot failures (M-G5
 * Slice B). Unknown reasons collapse to the generic render failure — the
 * taxonomy visible to owners stays fixed.
 */
const PREVIEW_SHOT_FAILURE_TEXT = Object.freeze({
  'missing-source': 'The saved screenshot for this step is missing.',
  'missing-document': 'This step has no saved edit data.',
  'invalid-document': "This screenshot's edit data could not be loaded.",
  'render-failed': 'This screenshot could not be rendered.',
});

export function previewShotFailureText(reason) {
  return PREVIEW_SHOT_FAILURE_TEXT[reason] ?? PREVIEW_SHOT_FAILURE_TEXT['render-failed'];
}

/**
 * Derive the Preview settled state for the render pipeline (M-G5 Slice B):
 * settled means every ordered step finished as rendered or bounded failure —
 * never pending. Pure and DOM-free so Slice D can reuse the same gate.
 */
export function derivePreviewSummary({ total = 0, settled = 0, failed = 0 } = {}) {
  const done = Math.max(0, Math.min(settled, total));
  return {
    state: done >= total ? 'settled' : 'loading',
    hasFailures: failed > 0,
    settledCount: done,
    total,
  };
}

/**
 * Preview entry eligibility (M-G5 Slice C): the persisted order authority
 * alone decides. Any ordered step enables entry — screenshot asset health is
 * Preview's own bounded-gap concern, never the button's.
 */
export function isPreviewAvailable(stepOrder) {
  return Array.isArray(stepOrder) && stepOrder.length > 0;
}

/**
 * Preview Print availability (M-G5 Slice D): enabled if and only if the
 * render pipeline settled AND the guide has at least one ordered step.
 * Loading stays disabled (never a timeout guess); zero-step stays disabled
 * (no blank document); settled-with-gaps stays enabled (gaps print honestly).
 */
export function previewPrintAvailability({ state = 'loading', empty = true } = {}) {
  return { enabled: state === 'settled' && !empty };
}

/**
 * Narrow browser-print invocation seam (M-G5 Slice D): re-verifies
 * availability at click time and guards re-entrant invocation with a
 * lightweight in-memory flag (no persisted print state). Returns whether the
 * print seam ran. The view passes `() => window.print()`; tests inject fakes.
 */
export function createPrintRequest({ isAvailable, invoke } = {}) {
  if (typeof isAvailable !== 'function' || typeof invoke !== 'function') {
    throw new TypeError('print request requires availability and invoke functions');
  }
  let busy = false;
  return () => {
    if (busy || !isAvailable()) return false;
    busy = true;
    try {
      invoke();
    } finally {
      busy = false;
    }
    return true;
  };
}

/**
 * Workspace dispose ordering (M-G5 Slice C correction): flush FIRST, and a
 * blocked (conflicted/failed) flush refuses navigation WITHOUT destructive
 * cleanup — the visible Workspace (screenshot, thumbnails, drafts, status)
 * stays exactly as it was. Only a successful flush proceeds to teardown.
 * The deleted-guide path skips the flush (nothing to persist) but still
 * tears down through the same callback so both paths share one order.
 *
 * @param {object} args
 * @param {boolean} args.deleted the guide was deleted; persist nothing
 * @param {() => Promise<Array<{ok: boolean, conflict?: boolean}>>} args.flush
 * @param {(blocked: object) => unknown} [args.onBlocked] surfaces the refusal
 * @param {() => unknown} args.teardown destructive final cleanup
 * @returns {Promise<boolean>} true when navigation may proceed
 */
export async function workspaceDisposeOrder({ deleted, flush, onBlocked, teardown } = {}) {
  if (!deleted) {
    const outcomes = await flush();
    const blocked = (outcomes ?? []).find((outcome) => outcome?.conflict || !outcome?.ok);
    if (blocked) {
      await onBlocked?.(blocked);
      return false;
    }
  }
  await teardown();
  return true;
}

/** Coordinator key for one step's text autosave (independent of 'guide'). */
export function stepAutosaveKey(stepId) {
  return `step:${stepId}`;
}

/**
 * Step-text write dispatcher (Correction 2 identity fix).
 *
 * Unlike the guide channel, a step write MUST honor the submission snapshot:
 * the snapshot carries the step id the text was typed for, so a debounced
 * write can never be attributed to whatever step is selected when it fires
 * (that misattribution once saved Step 1's title into Step 3). The revision
 * is read live at the send boundary from THAT step's own known revision, so
 * a just-committed write for the same step cannot false-conflict. A snapshot
 * that does not belong to the key is refused loudly instead of sent.
 *
 * @param {object} options
 * @param {(stepId: string, text: {title: string, instruction: string}, expectedRevision: number) => Promise<object>} options.updateStepText
 * @param {(stepId: string) => number} options.getRevision live known revision per step id
 * @param {(record: object) => void} [options.onCommitted]
 */
export function createStepAutosaveWriter({ updateStepText, getRevision, onCommitted = () => {} }) {
  if (typeof updateStepText !== 'function' || typeof getRevision !== 'function') {
    throw new TypeError('updateStepText and getRevision are required');
  }
  return {
    async write(key, submission) {
      const stepId = typeof key === 'string' && key.startsWith('step:') ? key.slice('step:'.length) : null;
      const snapshot = submission?.value;
      if (!stepId || !snapshot || snapshot.stepId !== stepId) {
        throw new Error(`stale step write suppressed for ${key}`);
      }
      const record = await updateStepText(
        stepId,
        { title: snapshot.title, instruction: snapshot.instruction },
        getRevision(stepId),
      );
      onCommitted(record);
      return record;
    },
  };
}

/**
 * Pure reorder: move stepId to targetIndex within order. Returns a NEW array;
 * the input is never mutated. Unknown ids return an unchanged copy; the
 * target clamps to the valid range. Step numbers are always derived from
 * position — never persisted.
 */
export function moveStep(order, stepId, targetIndex) {
  const list = Array.isArray(order) ? [...order] : [];
  const from = list.indexOf(stepId);
  if (from === -1 || list.length < 2) return list;
  const [moved] = list.splice(from, 1);
  const clamped = Math.max(0, Math.min(Number.isInteger(targetIndex) ? targetIndex : from, list.length));
  list.splice(clamped, 0, moved);
  return list;
}

/** Pure reorder by relative delta (keyboard Move up/down: delta -1 / +1). */
export function moveStepByDelta(order, stepId, delta) {
  const list = Array.isArray(order) ? order : [];
  const from = list.indexOf(stepId);
  if (from === -1) return [...list];
  return moveStep(list, stepId, from + delta);
}

/**
 * Click-vs-drag threshold (owner-UX correction): a press is still a plain
 * click while |clientY - startY| stays within thresholdPx; past it the
 * gesture is a reorder drag. Strictly greater — resting exactly on the
 * boundary still selects.
 */
export function pointerReorderExceeded(startY, clientY, thresholdPx) {
  if (!Number.isFinite(startY) || !Number.isFinite(clientY) || !Number.isFinite(thresholdPx)) return false;
  return Math.abs(clientY - startY) > thresholdPx;
}

/**
 * Pure drop-target computation for pointer reorder: given the vertical
 * midpoints of the rows EXCLUDING the dragged row (current DOM order),
 * return the insertion index for the dragged row. clientY above every
 * midpoint -> 0; below every midpoint -> midpoints.length (append).
 */
export function insertionIndexForPointer(clientY, midpoints) {
  if (!Number.isFinite(clientY) || !Array.isArray(midpoints)) return 0;
  for (let index = 0; index < midpoints.length; index++) {
    if (clientY < midpoints[index]) return index;
  }
  return midpoints.length;
}

/**
 * Pure sibling-displacement for handle drag (final reorder UX correction).
 *
 * The dragged row follows the pointer via transform while siblings make
 * space: given the sibling's ORIGINAL index, the dragged row's ORIGINAL
 * index, the sibling's index inside the others-only array (original order
 * minus the dragged row), and the LIVE insertion index into that array,
 * return -1 (shift up one slot), +1 (shift down one slot), or 0 (stay).
 * A sibling moves only when it ends up on the other side of the dragged
 * row versus where it started. Non-integer inputs return 0.
 */
export function dragSiblingShift(siblingOriginalIndex, draggedOriginalIndex, siblingOthersIndex, insertionIndex) {
  for (const value of [siblingOriginalIndex, draggedOriginalIndex, siblingOthersIndex, insertionIndex]) {
    if (!Number.isInteger(value)) return 0;
  }
  if (siblingOriginalIndex === draggedOriginalIndex) return 0;
  const liveBefore = siblingOthersIndex < insertionIndex;
  const wasBefore = siblingOriginalIndex < draggedOriginalIndex;
  if (liveBefore === wasBefore) return 0;
  return liveBefore ? -1 : 1;
}

/**
 * Drop composition for handle drag (final reorder UX correction).
 *
 * insertionIndex is the LIVE index into the others-only array (persisted
 * order minus the dragged step) tracked during the gesture; the committed
 * order reinserts the dragged step there. Delegates to moveStep, so a
 * same-position drop is naturally a no-op the caller skips without a store
 * mutation. Never mutates the input.
 */
export function dropOrderForHandleDrag(order, stepId, insertionIndex) {
  return moveStep(order, stepId, insertionIndex);
}

/**
 * Post-delete selection fallback (M-G3 Slice D): the step that moved into
 * the deleted position wins; otherwise the previous step; otherwise (empty
 * guide, or unknown id) there is no selection.
 */
export function resolveDeleteSelection(order, deletedId) {
  const list = Array.isArray(order) ? order : [];
  const index = list.indexOf(deletedId);
  if (index === -1) return { selectedId: null };
  const remaining = list.filter((id) => id !== deletedId);
  if (remaining.length === 0) return { selectedId: null };
  return { selectedId: remaining[Math.min(index, remaining.length - 1)] ?? null };
}

/**
 * Initial selection: the URL's step id when it maps to a valid ordered step,
 * otherwise the first valid ordered step, otherwise null (empty workspace).
 */
export function resolveInitialStepId(stepParam, entries) {
  const valid = entries.filter((entry) => entry.kind === 'step' && isStepRecordLike(entry.step));
  if (stepParam) {
    const match = valid.find((entry) => entry.step.id === stepParam);
    if (match) return match.step.id;
  }
  return valid.length ? valid[0].step.id : null;
}

/**
 * Render decision for the selected step's main panel. The raw immutable
 * source is NEVER a display outcome: any missing/corrupt input resolves to
 * `unavailable` and the caller shows the bounded placeholder.
 *
 * @returns {{kind:'flatten', document:object} | {kind:'unavailable', reason:string}}
 */
export function resolveStepRenderPlan({ sourceRecord, step, parseDocument }) {
  if (!sourceRecord || !(sourceRecord.shot && typeof sourceRecord.shot.arrayBuffer === 'function')) {
    return { kind: 'unavailable', reason: 'missing-source' };
  }
  if (!step || !step.doc || typeof step.doc !== 'object') {
    return { kind: 'unavailable', reason: 'missing-document' };
  }
  try {
    const document = parseDocument(step.doc, {
      imageWidth: sourceRecord.width,
      imageHeight: sourceRecord.height,
    });
    return { kind: 'flatten', document };
  } catch {
    return { kind: 'unavailable', reason: 'invalid-document' };
  }
}

/** My Guides cover: the first ordered step's id, or null (placeholder). */
export function coverStepId(guide) {
  const order = guide?.stepOrder;
  return Array.isArray(order) && typeof order[0] === 'string' && order[0] ? order[0] : null;
}

// ---- Active Guide / Save-as-Step helpers (M-G3 Slice B) ---------------------

/**
 * Convert an image data URL into a PNG Blob (Save as Step source; Slice C
 * reuses this). Rejects non-PNG results so the immutable source is never
 * persisted in the wrong format. Works in Node (fetch supports data: URLs)
 * and in extension pages.
 */
export async function dataUrlToPngBlob(dataUrl) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png')) {
    throw new TypeError('source data URL must be a PNG data URL');
  }
  const response = await fetch(dataUrl);
  if (!response.ok) throw new TypeError('source data URL could not be decoded');
  const blob = await response.blob();
  if (blob.type !== 'image/png') throw new TypeError('source data URL did not decode to a PNG blob');
  return blob;
}

/**
 * Decision for Capture Next Step given the currently active guide id (from
 * the session) and this workspace's guide id: 'set' (no active guide),
 * 'keep' (this guide is already active), 'confirm-switch' (another guide is
 * active — user must confirm), 'blocked' (placeholder for a failed flush —
 * never activates).
 */
export function captureNextStepDecision(currentActiveGuideId, thisGuideId) {
  if (currentActiveGuideId == null) return 'set';
  if (currentActiveGuideId === thisGuideId) return 'keep';
  return 'confirm-switch';
}

/**
 * View model for the popup's active-guide block: a valid guide record shows
 * its title; anything else (stale id, missing record, malformed record) maps
 * to `null`, which the popup renders as "no active block" after clearing the
 * stale session.
 */
export function activeGuideViewModel(guideRecord) {
  if (isGuideRecordLike(guideRecord) && guideRecord.title) {
    return { guideId: guideRecord.id, title: guideRecord.title };
  }
  return null;
}

/**
 * Editor-side active-guide decision (fail-open input): the session record
 * plus the validated guide record resolve to what the editor should offer.
 * A stale/missing/malformed mapping is 'stale' — the caller clears the
 * session and the editor stays a normal screenshot editor.
 */
export function resolveEditorGuideContext({ sessionRecord, guideRecord }) {
  if (!sessionRecord || typeof sessionRecord.guideId !== 'string' || !sessionRecord.guideId) {
    return { kind: 'none' };
  }
  if (isGuideRecordLike(guideRecord) && guideRecord.id === sessionRecord.guideId) {
    return { kind: 'active', guideId: guideRecord.id, title: guideRecord.title, revision: guideRecord.revision };
  }
  return { kind: 'stale' };
}

/**
 * Storage-full detection across the Guide save boundaries (Slice E §16).
 * IndexedDB surfaces quota exhaustion as a DOMException named
 * QuotaExceededError, wrapped as the `cause` of a DB_WRITE_FAILED GuideError
 * (one or more levels deep). No storage meter is added; this only maps the
 * failure to a useful non-destructive message. Never dumps raw errors.
 */
export function isStorageFullError(error) {
  let current = error;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    if (current?.name === 'QuotaExceededError') return true;
    current = current?.cause;
  }
  return false;
}

export const STEP_STORAGE_FULL_TEXT = 'Could not save this step because local storage is full. Free space and try again — nothing was deleted.';

/**
 * Map a Save-as-Step failure to its bounded visible message and kind. The
 * caller keeps the editor fully usable in every case.
 */
export function saveAsStepErrorView(error) {
  if (error?.code === 'REVISION_CONFLICT') {
    return { kind: 'conflict', message: 'This guide changed while saving.' };
  }
  if (error?.code === 'GUIDE_NOT_FOUND') {
    return { kind: 'missing', message: 'The active guide no longer exists.' };
  }
  if (error?.code === 'TEXT_TOO_LONG' || error?.code === 'GUIDE_TITLE_REQUIRED') {
    return { kind: 'error', message: error.message };
  }
  if (isStorageFullError(error)) {
    return { kind: 'error', message: STEP_STORAGE_FULL_TEXT };
  }
  return { kind: 'error', message: 'The step could not be saved. Your screenshot is unchanged — please try again.' };
}

// ---- Add to Guide chooser helpers (M-G3 Slice C) ---------------------------

/**
 * Chooser target model from a raw listGuides() result: renderable guides
 * sorted most-recently-updated-first are selectable; corrupt/unreadable
 * records are counted (shown as a restrained note) but never offered and
 * never repaired.
 */
export function selectableChooserGuides(records) {
  const { renderable, corrupt, unreadable } = classifyGuideRecords(records);
  return {
    targets: sortGuidesByUpdatedDesc(renderable),
    unusableCount: corrupt.length + unreadable.length,
  };
}

/**
 * New-Guide title gating for the chooser form (mirrors the store rule without
 * throwing): non-blank after trim and within the domain length bound. The
 * store's normalizeGuideTitle remains the enforcing validator at submit.
 */
export function canSubmitGuideTitle(value) {
  if (typeof value !== 'string') return false;
  const title = value.trim();
  return title.length > 0 && title.length <= MAX_GUIDE_TITLE_LENGTH;
}
