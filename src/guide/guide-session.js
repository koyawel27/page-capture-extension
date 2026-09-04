// Active Guide session state (DECISIONS.md D044).
//
// Deliberately mirrors the tiny MV3-safe shape of area-selection-store.js:
// one small chrome.storage.session record, no screenshot data, no service-
// worker routing. There is NO TTL by design — the browser session itself is
// the persistence boundary (the session area is memory-backed and cleared at
// browser exit). Merely navigating My Guides / Workspace / editor / Preview
// never clears it; consumers validate stale/missing guide IDs at their own
// boundary and clear invalid state here.

const KEY = 'guide-session:active';

function sessionArea() {
  return typeof chrome !== 'undefined' && chrome.storage && chrome.storage.session
    ? chrome.storage.session
    : null;
}

/** Returns `{ guideId, openedAt }` for the active guide, or null. */
export async function getActiveGuide() {
  const store = sessionArea();
  if (!store) return null;
  const bag = await store.get(KEY);
  const record = bag?.[KEY];
  return record && typeof record.guideId === 'string' && record.guideId ? record : null;
}

/** Marks `guideId` as the active guide for this browser session. */
export async function setActiveGuide(guideId) {
  if (typeof guideId !== 'string' || !guideId) {
    throw new TypeError('active guide id must be a non-empty string');
  }
  const store = sessionArea();
  if (!store) throw new TypeError('chrome.storage.session is unavailable in this context');
  const record = { guideId, openedAt: Date.now() };
  await store.set({ [KEY]: record });
  return record;
}

/** Exits active-guide mode (explicit exit, guide switch, or guide deletion). */
export async function clearActiveGuide() {
  const store = sessionArea();
  if (!store) return;
  await store.remove(KEY);
}
