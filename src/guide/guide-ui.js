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

import { isGuideRecordLike } from './guide-domain.js';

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
  return {
    async write(_key, _submission) {
      // Correction 2: send-time state only. The submission payload from the
      // input event is intentionally unused — it can be stale when writes are
      // coalesced behind an in-flight write.
      const record = await rename(getLatestText(), getRevision());
      onCommitted(record);
      return record;
    },
  };
}
