// Guide Creator application page: boot, view router, and bounded error card.
//
// URL contract (guide-nav.js): guide.html → My Guides; guide.html?guide=<id>
// → Workspace; guide.html?guide=<id>&view=preview[&step=<id>] → Preview
// (the step id is return context only). Internal navigation uses pushState/popstate so browser Back
// and reload work; in-page navigation always awaits the current view's
// dispose() (autosave flush) and refuses to leave while a conflict or failed
// write is unresolved. Navigation triggered by the browser itself (Back)
// flushes best-effort, since a popstate cannot be refused.

import { openGuideStore } from './guide-store.js';
import { registerAppTab } from './guide-tab-registry.js';
import { buildMyGuidesUrl, parseGuideLocation } from './guide-nav.js';
import { renderMyGuides } from './views/my-guides.js';
import { renderPreview } from './views/preview.js';
import { renderWorkspace } from './views/workspace.js';

const els = {
  app: document.getElementById('app'),
  topbarActions: document.getElementById('topbar-actions'),
  myGuides: document.getElementById('view-my-guides'),
  workspace: document.getElementById('view-workspace'),
  preview: document.getElementById('view-preview'),
  messageView: document.getElementById('message-view'),
  messageText: document.getElementById('message-text'),
  messageDetail: document.getElementById('message-detail'),
  messageRetry: document.getElementById('message-retry'),
};

let store = null;
let current = null; // active view handle: { dispose(): Promise<boolean> }
let switching = false;
let renderChain = Promise.resolve();

function showMessage(text, { detail = '', retry = null } = {}) {
  els.messageView.hidden = false;
  els.app.hidden = true;
  els.messageText.textContent = text;
  els.messageDetail.hidden = !detail;
  els.messageDetail.textContent = detail ?? '';
  els.messageRetry.hidden = !retry;
  if (retry) {
    els.messageRetry.onclick = () => {
      els.messageView.hidden = true;
      retry();
    };
  }
}

function hideMessage() {
  els.messageView.hidden = true;
}

/** In-page navigation: awaits the current view's dispose (autosave flush);
 * a blocked navigation (conflict/failed write) changes nothing on screen. */
async function navigate(url, { replace = false } = {}) {
  if (switching) return false;
  switching = true;
  try {
    if (current) {
      const safe = await current.dispose();
      if (!safe) return false;
      current = null;
    }
    if (replace) history.replaceState({}, '', url);
    else history.pushState({}, '', url);
    await renderFromLocation();
    return true;
  } finally {
    switching = false;
  }
}

/** Serialized view render: popstate and navigate() must never interleave
 * mid-render (two overlapping chains would clobber the shared sections and
 * topbar). Each render starts only after the previous one fully settled. */
function renderFromLocation() {
  const run = renderChain.then(() => renderFromLocationInner());
  renderChain = run.catch(() => { /* the error card already owns failures */ });
  return run;
}

async function renderFromLocationInner() {
  hideMessage();
  els.topbarActions.replaceChildren();
  const location = parseGuideLocation(document.location.search);
  // View identity for view-scoped CSS (notably print rules, which must never
  // leak into Workspace/My Guides presentation).
  document.body.dataset.guideView = location.view;
  if (current) {
    await current.dispose(); // browser-initiated navigation: best-effort flush
    current = null;
  }
  if (location.view === 'workspace') {
    const guide = await store.getGuide(location.guideId);
    if (!guide) {
      // Stale/unknown guide id: redirect to My Guides with a visible notice.
      history.replaceState({}, '', buildMyGuidesUrl());
      document.body.dataset.guideView = 'my-guides'; // print scope follows the shown view, not the requested one
      current = renderMyGuides(context({ section: els.myGuides, staleNotice: 'That guide is no longer available.' }));
      els.myGuides.hidden = false;
      els.workspace.hidden = true;
      els.preview.hidden = true;
      return;
    }
    // Render BEFORE unhiding so an observed view is always fully built.
    current = renderWorkspace(context({
      section: els.workspace,
      guide,
      initialStepId: location.stepId,
      replaceLocation: (url) => history.replaceState({}, '', url),
    }));
    els.myGuides.hidden = true;
    els.workspace.hidden = false;
    els.preview.hidden = true;
    current.focus?.();
    return;
  }
  if (location.view === 'preview') {
    const guide = await store.getGuide(location.guideId);
    if (!guide) {
      // Same stale-guide contract as the Workspace: redirect with a notice.
      history.replaceState({}, '', buildMyGuidesUrl());
      document.body.dataset.guideView = 'my-guides'; // print scope follows the shown view, not the requested one
      current = renderMyGuides(context({ section: els.myGuides, staleNotice: 'That guide is no longer available.' }));
      els.myGuides.hidden = false;
      els.workspace.hidden = true;
      els.preview.hidden = true;
      return;
    }
    // Render BEFORE unhiding so an observed view is always fully built.
    // The step id is return context only (Slice C); Preview shows every step.
    current = renderPreview(context({
      section: els.preview,
      guide,
      returnStepId: location.stepId,
    }));
    els.myGuides.hidden = true;
    els.workspace.hidden = true;
    els.preview.hidden = false;
    current.focus?.();
    return;
  }
  current = renderMyGuides(context({ section: els.myGuides }));
  els.workspace.hidden = true;
  els.myGuides.hidden = false;
  els.preview.hidden = true;
}

function context(extra) {
  return {
    store,
    sections: els,
    topbarActions: els.topbarActions,
    navigate,
    showMessage,
    ...extra,
  };
}

async function registerThisTab() {
  // Register this page's own tab id so the popup can focus the app instead of
  // creating duplicates. chrome.tabs.getCurrent() is the narrow extension-page
  // API for this (no permission); it returns null outside a top-level tab
  // (e.g. when embedded for tests), where registration is simply skipped.
  // Never cleared on pagehide (reload/navigation races): consumers validate
  // the id with chrome.tabs.get() before focusing, so stale records are
  // harmless. Best-effort — boot never depends on it.
  try {
    if (window.self === window.top) {
      // An embedded (iframed) guide page must not claim its host tab.
      const tab = await new Promise((resolve) => chrome.tabs.getCurrent(resolve));
      if (tab && typeof tab.id === 'number') await registerAppTab(tab.id);
    }
  } catch {
    /* registry is optional; consumers fall back to creating the page */
  }
}

async function boot() {
  registerThisTab();
  try {
    store = await openGuideStore();
  } catch (error) {
    showMessage(
      error?.code === 'DB_VERSION_NEWER'
        ? 'This guide database was created by a newer version of PageCapture. Update the extension to open your guides.'
        : 'Guides could not be opened. Your saved guides were not modified.',
      { detail: String(error?.message ?? error), retry: boot },
    );
    return;
  }
  els.app.hidden = false;
  window.addEventListener('pagehide', () => {
    try { store?.close(); } catch { /* already closed */ }
  });
  window.addEventListener('popstate', () => {
    renderFromLocation();
  });
  await renderFromLocation();
}

boot();
