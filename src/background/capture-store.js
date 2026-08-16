// Capture artifact store (DECISIONS.md D020).
//
// Primary copy: service-worker memory (a Map). Mirror: chrome.storage.session,
// which is memory-backed, never written to disk, and cleared when the browsing
// session ends — it exists so the handoff survives MV3 service-worker
// termination between "capture stored" and "preview claimed".
//
// Bounds (no screenshot history, ever):
//   - at most MAX_ENTRIES recent captures
//   - every entry expires after TTL_MS regardless of claims
//   - entries are released when their preview tab closes (see capture-job.js)
//   - the session mirror is skipped when a payload exceeds the session quota
//     (oversized captures remain memory-only and degrade to a clear error if
//     the worker died — never to an unbounded wait)

import { ERR } from '../shared/errors.js';

const MAX_ENTRIES = 3;
const TTL_MS = 10 * 60 * 1000;
const DEFAULT_SESSION_QUOTA_BYTES = 10 * 1024 * 1024;

/** @type {Map<string, {dataUrl: string, meta: object, storedAt: number}>} */
const memory = new Map();

function sessionArea() {
  return typeof chrome !== 'undefined' && chrome.storage && chrome.storage.session
    ? chrome.storage.session
    : null;
}

function sessionQuotaBytes() {
  const quota = sessionArea()?.QUOTA_BYTES;
  return typeof quota === 'number' && quota > 0 ? quota : DEFAULT_SESSION_QUOTA_BYTES;
}

const sessionKey = (id) => `pending:${id}`;

function isExpired(entry, now = Date.now()) {
  return now - entry.storedAt > TTL_MS;
}

async function writeSession(id, entry) {
  const area = sessionArea();
  if (!area) return false;
  try {
    await area.set({ [sessionKey(id)]: entry });
    return true;
  } catch (err) {
    console.warn(`[PageCapture:handoff] session mirror write failed for ${id}:`, err?.message ?? err);
    return false;
  }
}

async function readSession(id) {
  const area = sessionArea();
  if (!area) return null;
  try {
    const bag = await area.get(sessionKey(id));
    const entry = bag?.[sessionKey(id)];
    return entry && typeof entry.dataUrl === 'string' ? entry : null;
  } catch (err) {
    console.warn(`[PageCapture:handoff] session mirror read failed for ${id}:`, err?.message ?? err);
    return null;
  }
}

async function removeSession(id) {
  const area = sessionArea();
  if (!area) return;
  try {
    await area.remove(sessionKey(id));
  } catch (err) {
    console.warn(`[PageCapture:handoff] session mirror remove failed for ${id}:`, err?.message ?? err);
  }
}

/** Drop expired and over-capacity entries from memory + session mirror. */
export async function purgeExpired() {
  const now = Date.now();
  for (const [id, entry] of memory) {
    if (isExpired(entry, now)) {
      memory.delete(id);
      await removeSession(id);
      console.debug(`[PageCapture:handoff] purged expired ${id}`);
    }
  }
  // Evict oldest beyond capacity.
  while (memory.size > MAX_ENTRIES) {
    const oldestId = memory.keys().next().value;
    memory.delete(oldestId);
    await removeSession(oldestId);
    console.debug(`[PageCapture:handoff] evicted over-capacity ${oldestId}`);
  }
}

export async function storeCapture(id, dataUrl, meta) {
  const entry = { dataUrl, meta, storedAt: Date.now() };
  memory.set(id, entry);
  await purgeExpired();

  const quota = sessionQuotaBytes();
  let mirrored = false;
  if (dataUrl.length <= quota) {
    mirrored = await writeSession(id, entry);
  } else {
    console.info(
      `[PageCapture:handoff] ${id} is ${(dataUrl.length / 1024 / 1024).toFixed(1)}MB, exceeds session quota ` +
        `${(quota / 1024 / 1024).toFixed(0)}MB — memory-only (lost if the worker restarts)`,
    );
  }
  console.info(
    `[PageCapture:handoff] stored ${id} (${(dataUrl.length / 1024 / 1024).toFixed(2)}MB, ` +
      `${mirrored ? 'memory+session' : 'memory-only'})`,
  );
}

/**
 * Peek (does not delete): a capture stays claimable until its preview tab closes
 * or it expires, so accidental preview reloads keep working.
 * @returns {Promise<{ok: true, dataUrl: string, meta: object, source: 'memory'|'session'}|
 *                   {ok: false, code: string}>}
 */
export async function getCapture(id) {
  if (!id) return { ok: false, code: ERR.CAPTURE_UNAVAILABLE };

  const memEntry = memory.get(id);
  if (memEntry && !isExpired(memEntry)) {
    return { ok: true, dataUrl: memEntry.dataUrl, meta: memEntry.meta, source: 'memory' };
  }

  const sessEntry = await readSession(id);
  if (sessEntry && !isExpired(sessEntry)) {
    // Worker restarted since the capture (memory empty) — rehydrate.
    if (memEntry) memory.delete(id);
    memory.set(id, sessEntry);
    console.info(`[PageCapture:handoff] ${id} rehydrated from session mirror`);
    return { ok: true, dataUrl: sessEntry.dataUrl, meta: sessEntry.meta, source: 'session' };
  }

  console.warn(`[PageCapture:handoff] ${id} not available (expired, released, or never stored)`);
  return { ok: false, code: ERR.CAPTURE_UNAVAILABLE };
}

/** Drop a capture entirely (preview tab closed). Safe to call repeatedly. */
export async function releaseCapture(id) {
  if (!id) return;
  const had = memory.delete(id);
  await removeSession(id);
  if (had) console.info(`[PageCapture:handoff] released ${id}`);
}
