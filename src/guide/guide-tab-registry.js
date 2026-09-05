// Guide Creator tab registry (M-G2 popup entry; reusable seam for M-G3's
// return-to-workspace navigation later).
//
// A tiny chrome.storage.session record remembering the tab id of the Guide
// Creator application page so the popup can FOCUS the existing app instead of
// creating duplicates. Session-only like D044 (memory-backed, cleared at
// browser exit); no TTL — staleness is handled by consumers: a registered id
// is always validated with chrome.tabs.get() before use, so a stale record is
// harmless and simply falls back to creating the page. Registration is
// deliberately NOT cleared on pagehide (it also fires on reload/navigation
// and would race); the registry intentionally never contains pixels or
// guide data — only one tab id.

import { buildWorkspaceUrl } from './guide-nav.js';

const KEY = 'guide-registry:app-tab';

function sessionArea() {
  return typeof chrome !== 'undefined' && chrome.storage && chrome.storage.session
    ? chrome.storage.session
    : null;
}

/** Records `tabId` (a positive integer) as the Guide Creator application tab. */
export async function registerAppTab(tabId) {
  if (!Number.isInteger(tabId) || tabId <= 0) {
    throw new TypeError('app tab id must be a positive integer');
  }
  const store = sessionArea();
  if (!store) throw new TypeError('chrome.storage.session is unavailable in this context');
  const record = { tabId, registeredAt: Date.now() };
  await store.set({ [KEY]: record });
  return record;
}

/** Returns `{ tabId, registeredAt }` for the registered app tab, or null. */
export async function getRegisteredAppTab() {
  const store = sessionArea();
  if (!store) return null;
  const bag = await store.get(KEY);
  const record = bag?.[KEY];
  return record && Number.isInteger(record.tabId) && record.tabId > 0 ? record : null;
}

/**
 * Clears the registry. When `expectedTabId` is given, the record is cleared
 * only if it still points at that exact tab — a newer registration from
 * another Guide Creator page is never discarded by an older consumer.
 */
export async function clearAppTab(expectedTabId = null) {
  const store = sessionArea();
  if (!store) return;
  if (expectedTabId == null) {
    await store.remove(KEY);
    return;
  }
  const record = await getRegisteredAppTab();
  if (record?.tabId === expectedTabId) await store.remove(KEY);
}

/**
 * Workspace return (M-G3 capture + M-G4 saved-Step flows): reuse/focus the
 * registered Guide tab, else create the canonical Workspace route in a new
 * tab. Resolves `{ returned, reused, url }`. Deps default to the live
 * browser APIs; units inject fakes. Navigation failure rejects — callers
 * show the saved-success fallback and never roll back persisted data.
 */
export async function returnToWorkspace(guideId, stepId, deps = {}) {
  const {
    tabs = chrome.tabs,
    windows = chrome.windows,
    registry = { getRegisteredAppTab, clearAppTab },
    resolveUrl = (path) => chrome.runtime.getURL(path.replace(/^\//, '')),
  } = deps;
  const tabUrl = resolveUrl(buildWorkspaceUrl(guideId, stepId));
  const record = await registry.getRegisteredAppTab().catch(() => null);
  if (record) {
    const tab = await tabs.get(record.tabId).catch(() => null);
    if (tab) {
      await tabs.update(record.tabId, { url: tabUrl, active: true });
      if (typeof tab.windowId === 'number') {
        await windows.update(tab.windowId, { focused: true }).catch(() => {});
      }
      return { returned: true, reused: true, url: tabUrl };
    }
    await registry.clearAppTab(record.tabId); // stale registration
  }
  await tabs.create({ url: tabUrl });
  return { returned: true, reused: false, url: tabUrl };
}
