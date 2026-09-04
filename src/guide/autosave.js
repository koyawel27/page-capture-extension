// Autosave coordinator primitives (DECISIONS.md D041).
//
// Pure, UI-free coordinator for guide/step text autosave. Two distinct layers
// with clearly divided roles:
//
//   - IN-PAGE OPTIMIZATION: per-record debounce, latest-write coalescing, and
//     generation counters. These keep typing cheap and ordered but are NOT a
//     correctness mechanism.
//   - CORRECTNESS: the persistence layer's revision compare-and-swap. Every
//     submission carries the expected revision it was read at; a
//     REVISION_CONFLICT propagates as a distinct conflict state and is never
//     auto-retried (retrying blindly would mean overwriting newer data).
//
// Per-record serialization: at most one in-flight write per record key; a
// submit during a write is coalesced and runs immediately after it completes.
// One automatic retry follows a transient failure; further attempts require an
// explicit retry(). No UI wiring exists in this milestone.

import { GUIDE_ERROR } from './guide-domain.js';

const DEFAULT_DEBOUNCE_MS = 600;
const DEFAULT_RETRY_DELAY_MS = 2000;

export const AUTOSAVE_STATUS = Object.freeze({
  CLEAN: 'clean',
  DIRTY: 'dirty',
  SAVING: 'saving',
  FAILED: 'failed',
  CONFLICT: 'conflict',
});

/**
 * @param {object} options
 * @param {(key: string, submission: {value: object, expectedRevision: number}) => Promise<object>} options.write
 *   performs one persisted write; resolves with the stored result or rejects
 *   (a GuideError REVISION_CONFLICT is treated specially).
 * @param {number} [options.debounceMs]
 * @param {number} [options.retryDelayMs]
 * @param {(fn: Function, ms: number) => unknown} [options.schedule] injectable timer
 * @param {(handle: unknown) => void} [options.cancel] injectable timer cancel
 * @param {(event: {key: string, status: string, error?: Error}) => void} [options.onStatus]
 */
export function createAutosaveCoordinator({
  write,
  debounceMs = DEFAULT_DEBOUNCE_MS,
  retryDelayMs = DEFAULT_RETRY_DELAY_MS,
  schedule = (fn, ms) => setTimeout(fn, ms),
  cancel = (handle) => clearTimeout(handle),
  onStatus = () => {},
} = {}) {
  if (typeof write !== 'function') throw new TypeError('write function is required');
  /** @type {Map<string, entry>} */
  const entries = new Map();

  function entryFor(key) {
    let entry = entries.get(key);
    if (!entry) {
      entry = { generation: 0, pending: null, timer: null, inflight: null, status: AUTOSAVE_STATUS.CLEAN, error: null, autoRetriesLeft: 0 };
      entries.set(key, entry);
    }
    return entry;
  }

  function setStatus(key, entry, status, error = undefined) {
    entry.status = status;
    entry.error = error ?? null;
    onStatus({ key, status, ...(error ? { error } : {}) });
  }

  function cancelTimer(entry) {
    if (entry.timer !== null) {
      cancel(entry.timer);
      entry.timer = null;
    }
  }

  async function run(key) {
    const entry = entryFor(key);
    if (entry.inflight || !entry.pending) return;
    const submission = entry.pending;
    entry.pending = null;
    cancelTimer(entry);
    entry.inflight = { generation: submission.generation };
    setStatus(key, entry, AUTOSAVE_STATUS.SAVING);
    try {
      await write(key, { value: submission.value, expectedRevision: submission.expectedRevision });
      entry.inflight = null;
      entry.autoRetriesLeft = 0;
      onStatus({ key, status: 'saved' });
      if (entry.pending) {
        setStatus(key, entry, AUTOSAVE_STATUS.DIRTY);
        entry.timer = schedule(() => { entry.timer = null; run(key); }, 0);
      } else {
        setStatus(key, entry, AUTOSAVE_STATUS.CLEAN);
      }
    } catch (error) {
      entry.inflight = null;
      if (error?.code === GUIDE_ERROR.REVISION_CONFLICT) {
        // Never auto-retry a conflict: the stored record is NEWER than the
        // caller's view, and resubmitting the same value would overwrite it.
        entry.pending = null;
        cancelTimer(entry);
        setStatus(key, entry, AUTOSAVE_STATUS.CONFLICT, error);
        return;
      }
      if (entry.autoRetriesLeft > 0) {
        entry.autoRetriesLeft -= 1;
        entry.pending = submission; // same latest value, retried verbatim
        setStatus(key, entry, AUTOSAVE_STATUS.FAILED, error);
        entry.timer = schedule(() => { entry.timer = null; run(key); }, retryDelayMs);
      } else {
        entry.pending = submission;
        setStatus(key, entry, AUTOSAVE_STATUS.FAILED, error);
      }
    }
  }

  function enqueue(key, entry, { value, expectedRevision }) {
    entry.generation += 1;
    entry.pending = { value, expectedRevision, generation: entry.generation };
    entry.autoRetriesLeft = 1;
    if (!entry.inflight) {
      cancelTimer(entry);
      entry.timer = schedule(() => { entry.timer = null; run(key); }, debounceMs);
      if (entry.status !== AUTOSAVE_STATUS.DIRTY) setStatus(key, entry, AUTOSAVE_STATUS.DIRTY);
    } else if (entry.status !== AUTOSAVE_STATUS.DIRTY && entry.status !== AUTOSAVE_STATUS.SAVING) {
      setStatus(key, entry, AUTOSAVE_STATUS.DIRTY);
    }
  }

  return {
    /** Mark a record dirty with the latest value; coalesces per key. */
    submit(key, { value, expectedRevision }) {
      const entry = entryFor(key);
      // A fresh submit is the caller's statement that it holds a current view
      // (typically after reloading following a conflict), so it clears the
      // blocked state and re-arms normally with the new expected revision.
      if (entry.status === AUTOSAVE_STATUS.CONFLICT) {
        entry.status = AUTOSAVE_STATUS.CLEAN;
        entry.error = null;
      }
      enqueue(key, entry, { value, expectedRevision });
    },

    /** Explicit user-directed retry after a failure or conflict. */
    retry(key) {
      const entry = entryFor(key);
      if (entry.status === AUTOSAVE_STATUS.CONFLICT || entry.status === AUTOSAVE_STATUS.FAILED) {
        entry.status = AUTOSAVE_STATUS.CLEAN;
        entry.error = null;
        // A manual retry is itself the explicit user action; a further
        // failure requires another explicit retry, never another silent one.
        entry.autoRetriesLeft = 0;
      }
      if (entry.pending && !entry.inflight) {
        cancelTimer(entry);
        entry.timer = schedule(() => { entry.timer = null; run(key); }, 0);
      }
    },

    /**
     * Drop the QUEUED (debounced, not yet sent) write for a key without
     * sending anything. An in-flight write is never recalled — it settles on
     * its own and the return value says whether one exists so the caller can
     * await it. Used before destructive mutations (step delete): a pending
     * draft must not be saved merely to be deleted, while the visible draft
     * stays in the inputs so a failed delete loses nothing.
     *
     * A conflict state is never cleared here: the stored record is newer and
     * hiding that would be a lie. Dirty/failed states return to clean.
     */
    cancel(key) {
      const entry = entries.get(key);
      if (!entry) return { hadInflight: false, hadPending: false };
      cancelTimer(entry);
      const hadPending = Boolean(entry.pending);
      entry.pending = null;
      if (entry.inflight) return { hadInflight: true, hadPending };
      if (entry.status === AUTOSAVE_STATUS.DIRTY || entry.status === AUTOSAVE_STATUS.FAILED) {
        setStatus(key, entry, AUTOSAVE_STATUS.CLEAN);
      }
      return { hadInflight: false, hadPending };
    },

    /**
     * Run pending writes now and await in-flight writes. With a key, only
     * that record is flushed (step switching must not wait on — or be
     * blocked by — an unrelated guide write); without a key every touched
     * record is flushed (navigation boundaries). Returns one outcome per
     * flushed key.
     */
    async flush(key = null) {
      const keys = key === null ? [...entries.keys()] : entries.has(key) ? [key] : [];
      const runs = keys.map(async (key) => {
        const entry = entryFor(key);
        if (entry.pending && !entry.inflight) {
          cancelTimer(entry);
          await run(key);
        }
        if (entry.inflight) {
          await new Promise((resolve) => {
            const check = () => (entry.inflight ? schedule(check, 0) : resolve());
            check();
          });
        }
        const final = entryFor(key);
        return {
          key,
          ok: final.status === AUTOSAVE_STATUS.CLEAN,
          conflict: final.status === AUTOSAVE_STATUS.CONFLICT,
          error: final.error,
        };
      });
      return Promise.all(runs);
    },

    state(key) {
      const entry = entries.get(key);
      return entry
        ? { key, status: entry.status, error: entry.error, hasPending: Boolean(entry.pending) }
        : { key, status: AUTOSAVE_STATUS.CLEAN, error: null, hasPending: false };
    },

    dispose() {
      for (const entry of entries.values()) cancelTimer(entry);
      entries.clear();
    },
  };
}

function errorOf(entry) {
  return entry.error ?? new Error(`autosave is blocked in status ${entry.status}`);
}
