// Popup: resolve the active tab, give fast inline feedback for unsupported pages,
// then hand the capture to the service worker and close.

import { MSG, MODE } from '../shared/messages.js';
import { analyzePageUrl } from '../shared/pages.js';

import { clearAppTab, getRegisteredAppTab } from '../guide/guide-tab-registry.js';
import { activeGuideViewModel } from '../guide/guide-ui.js';

const btnFull = document.getElementById('btn-fullpage');
const btnVisible = document.getElementById('btn-visible');
const btnArea = document.getElementById('btn-area');
const btnGuides = document.getElementById('btn-guides');
const statusEl = document.getElementById('status');

// Navigation-only entry into Guide Creator (M-G2): focus the registered
// Guide Creator tab when it still exists, otherwise create the page. The
// registry is session-only and validated here with chrome.tabs.get() before
// use, so a stale record is harmless. Focusing preserves whatever view the
// app is in (My Guides or a workspace); this control gains no guide-aware
// capture behavior in this milestone.
async function openGuides() {
  try {
    const record = await getRegisteredAppTab();
    if (record) {
      const tab = await chrome.tabs.get(record.tabId).catch(() => null);
      if (tab) {
        await chrome.tabs.update(record.tabId, { active: true }).catch(() => {});
        if (typeof tab.windowId === 'number') {
          await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
        }
        window.close();
        return;
      }
      await clearAppTab(record.tabId); // stale registration
    }
    chrome.tabs.create({ url: chrome.runtime.getURL('src/guide/guide.html') });
    window.close();
  } catch (error) {
    console.error('[PageCapture popup] could not open Guides:', error);
  }
}

btnGuides.addEventListener('click', openGuides);

// Active Guide Mode context (M-G3): informational only, FAIL-OPEN — every
// failure path leaves the capture controls fully functional. Stale/missing/
// malformed active guides are cleared here; capture labels never change and
// capture is never started automatically.
const activeGuideBlock = document.getElementById('active-guide-block');
const activeGuideTitle = document.getElementById('active-guide-title');
const btnExitGuide = document.getElementById('btn-exit-guide');

async function refreshActiveGuideBlock() {
  try {
    const { getActiveGuide } = await import('../guide/guide-session.js');
    const sessionRecord = await getActiveGuide();
    if (!sessionRecord) {
      activeGuideBlock.hidden = true;
      return;
    }
    const { openGuideStore } = await import('../guide/guide-store.js');
    const store = await openGuideStore();
    try {
      const guide = await store.getGuide(sessionRecord.guideId);
      const viewModel = activeGuideViewModel(guide);
      if (!viewModel) {
        // Slice E §6: a stale/missing/malformed Active Guide clears ONLY the
        // Active Guide session. The Guide Creator app-tab registry is a
        // separate concept (which tab to reuse) with its own validation in
        // openGuides(); it must survive a stale Active Guide.
        const { clearActiveGuide } = await import('../guide/guide-session.js');
        await clearActiveGuide(); // stale/missing/malformed active guide
        activeGuideBlock.hidden = true;
        return;
      }
      activeGuideTitle.textContent = viewModel.title;
      activeGuideBlock.hidden = false;
    } finally {
      store.close();
    }
  } catch {
    // Guide DB/session unavailable: hide the block, capture remains normal.
    activeGuideBlock.hidden = true;
  }
}

btnExitGuide.addEventListener('click', async () => {
  try {
    const { clearActiveGuide } = await import('../guide/guide-session.js');
    await clearActiveGuide();
  } catch { /* best-effort */ }
  activeGuideBlock.hidden = true;
});

function showStatus(text, { error = false } = {}) {
  statusEl.hidden = false;
  statusEl.textContent = text;
  statusEl.classList.toggle('error', error);
}

function setBusy(busy) {
  btnFull.disabled = busy;
  btnVisible.disabled = busy;
  btnArea.disabled = busy;
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

function send(message) {
  return chrome.runtime.sendMessage(message);
}

// While the popup is open, mirror capture progress coming from the service worker.
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === MSG.JOB_PROGRESS && msg.mode === MODE.FULLPAGE) {
    showStatus(`Capturing… segment ${msg.segmentsDone}/${msg.segmentsEstimated}`);
  } else if (msg?.type === MSG.JOB_DONE) {
    showStatus(msg.ok ? 'Opening preview…' : `Capture failed: ${msg.message ?? 'unknown error'}`, {
      error: !msg.ok,
    });
  }
});

async function startCapture(mode, tab) {
  setBusy(true);
  showStatus(mode === MODE.FULLPAGE ? 'Starting full-page capture…' : mode === MODE.AREA ? 'Choose an area on the page…' : 'Capturing visible area…');
  try {
    // Wait briefly for the ack so startup errors surface inline; if the job takes
    // longer, the service worker keeps running after the popup closes.
    const reply = await Promise.race([
      send({ type: MSG.CAPTURE_START, mode, tabId: tab.id }),
      new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), 2500)),
    ]);
    if (reply?.timeout) {
      window.close(); // job accepted the long way; preview will open when done
      return;
    }
    if (!reply?.ok) {
      showStatus(reply?.message ?? 'Capture could not be started.', { error: true });
      setBusy(false);
      return;
    }
    window.close(); // Capture Area now belongs to the injected page overlay.
  } catch (err) {
    showStatus('Extension error. Please reopen the popup and retry.', { error: true });
    console.error('[PageCapture popup] start failed:', err);
    setBusy(false);
  }
}

async function init() {
  let tab;
  try {
    tab = await getActiveTab();
  } catch {
    /* tabs API available in popup by default */
  }
  if (!tab?.id) {
    setBusy(true);
    showStatus('No active tab found.', { error: true });
    return;
  }

  const analysis = analyzePageUrl(tab.url);
  if (!analysis.allowed) {
    setBusy(true);
    showStatus(
      analysis.reason === 'pdf'
        ? 'PDF viewer pages cannot be captured.'
        : 'Browser-internal and store pages cannot be captured.',
      { error: true },
    );
    return;
  }
  if (analysis.needsFileAccess) {
    // Only gate when this tab is a file:// URL AND the extension really lacks
    // file-scheme access; normal http/https capture stays untouched.
    let allowed = false;
    try {
      allowed = await chrome.extension.isAllowedFileSchemeAccess();
    } catch {
      /* API unavailable: keep the capture attempt (it fails with a clear injection error) */
    }
    if (!allowed) {
      setBusy(true);
      showStatus('Local files require "Allow access to file URLs" in chrome://extensions.', { error: true });
      return;
    }
  }

  try {
    const status = await send({ type: MSG.GET_STATUS });
    if (status?.busy) {
      setBusy(true);
      if (status.mode === 'area-selection') {
        showStatus('An area selection is active on the page. Press Enter there to capture, or Esc to cancel it.');
      } else if (status.mode === MODE.FULLPAGE) {
        showStatus(`Capturing… segment ${status.segmentsDone}/${status.segmentsEstimated}`);
      } else {
        showStatus('A capture is in progress…');
      }
      return;
    }
  } catch {
    /* service worker asleep: not busy */
  }

  btnFull.addEventListener('click', () => startCapture(MODE.FULLPAGE, tab));
  btnVisible.addEventListener('click', () => startCapture(MODE.VISIBLE, tab));
  btnArea.addEventListener('click', () => startCapture(MODE.AREA, tab));
}

refreshActiveGuideBlock();
init();
