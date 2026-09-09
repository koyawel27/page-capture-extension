// Service worker entry point: message routing only. All capture logic lives in
// capture-job.js, all pixel work in stitcher.js (see ARCHITECTURE.md).

import { MSG, MODE, isMode } from '../shared/messages.js';
import { CaptureError, ERR } from '../shared/errors.js';
import { startCaptureJob, getJobStatus } from './capture-job.js';
import { dispatchCaptureCommand } from './capture-commands.js';
import { getCapture, purgeExpired } from './capture-store.js';
import { getPendingAreaSelection, putPendingAreaSelection, clearPendingAreaSelection } from './area-selection-store.js';
import { selectionGeometryMatches } from '../shared/area-capture.js';
import { analyzePageUrl } from '../shared/pages.js';

// GET_STATUS pseudo-mode for an active Capture Area selection. Deliberately NOT
// a MODE value: isMode() must never accept it as a CAPTURE_START mode.
const AREA_SELECTION_STATUS_MODE = 'area-selection';

// Runs on every worker (re)start: drop artifacts past their TTL (D020) and
// clear any busy badge stranded by a mid-job worker termination (the job's
// finally cannot run after a kill). Harmless when no badge is present.
purgeExpired().catch((err) => console.warn('[PageCapture:handoff] startup purge failed:', err));
try {
  chrome.action.setBadgeText({ text: '' });
} catch (err) {
  console.warn('[PageCapture] startup badge clear failed:', err);
}

function errorPayload(err) {
  const ce = CaptureError.is(err) ? err : null;
  return {
    ok: false,
    code: ce ? ce.code : ERR.INTERNAL,
    message: ce ? ce.userMessage : 'Something went wrong. Please retry.',
  };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string') return false;

  switch (msg.type) {
    case MSG.CAPTURE_START: {
      if (!isMode(msg.mode)) {
        sendResponse(errorPayload(new CaptureError(ERR.INTERNAL, { detail: `invalid mode ${msg.mode}` })));
        return false;
      }
      (startCaptureRequest(msg.mode, msg.tabId))
        .then((result) => sendResponse({ ok: true, ...result }))
        .catch((err) => {
          console.error('[PageCapture] rejected capture start:', err);
          sendResponse(errorPayload(err));
        });
      return true; // async response
    }

    case MSG.GET_STATUS: {
      // A live Capture Area selection owns the capture slot even though no
      // screenshot job exists yet, so the popup must not offer competing
      // captures. The pending record itself (not worker memory) is the source
      // of truth, keeping the Stage 9 token/session architecture unchanged.
      (async () => {
        try {
          const status = getJobStatus(); // synchronous snapshot
          if (status.busy) {
            sendResponse(status);
            return;
          }
          const pending = await getPendingAreaSelection().catch(() => null);
          sendResponse(pending ? { busy: true, mode: AREA_SELECTION_STATUS_MODE } : status);
        } catch {
          sendResponse({ busy: false });
        }
      })();
      return true; // async response
    }

    case MSG.GET_CAPTURE: {
      getCapture(msg.captureId)
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, code: ERR.INTERNAL }));
      return true;
    }

    case MSG.PC_AREA_DONE: {
      completeAreaSelection({ sessionId: msg.sessionId, selection: msg.selection, geometry: msg.geometry, tabId: sender?.tab?.id })
        .then(sendResponse)
        .catch((err) => sendResponse(errorPayload(err)));
      return true;
    }

    case MSG.PC_AREA_CANCELLED: {
      clearPendingAreaSelection(msg.sessionId)
        .then(() => sendResponse({ ok: true }))
        .catch(() => sendResponse({ ok: false }));
      return true;
    }

    default:
      return false; // broadcasts (JOB_PROGRESS/JOB_DONE) are not requests
  }
});

async function startNonAreaCapture(mode, tabId) {
  if (await getPendingAreaSelection()) throw new CaptureError(ERR.CAPTURE_IN_PROGRESS, { detail: 'Capture Area selection is active' });
  return startCaptureJob({ mode, tabId });
}

// Shared start routing (Slice D): popup MSG.CAPTURE_START and
// chrome.commands.onCommand converge here. MODE.AREA opens the existing
// area-selection workflow; every other mode uses the existing non-area path.
function startCaptureRequest(mode, tabId) {
  if (mode === MODE.AREA) return beginAreaSelection(tabId);
  return startNonAreaCapture(mode, tabId);
}

// Chrome-level keyboard commands reuse the existing capture lifecycle.
// One static listener, registered at module initialization. Works with the
// popup closed; preflight blocks (busy job, live Area selection, no usable
// tab, unknown command) ignore safely without touching badge state. Start
// failures log concisely; later job failures stay owned by the capture job.
async function handleCaptureCommand(command, tab) {
  try {
    await dispatchCaptureCommand(command, tab, {
      getJobStatus,
      getPendingAreaSelection,
      queryTabs: (queryInfo) => chrome.tabs.query(queryInfo),
      startCaptureRequest,
    });
  } catch (err) {
    console.error('[PageCapture] command failed:', command, err?.code ?? err);
  }
}

if (chrome.commands?.onCommand?.addListener) {
  chrome.commands.onCommand.addListener((command, tab) => {
    void handleCaptureCommand(command, tab).catch((err) => {
      console.error('[PageCapture] command failed:', command, err?.code ?? err);
    });
  });
}

async function beginAreaSelection(tabId) {
  const previous = await getPendingAreaSelection();
  if (previous) {
    // One global lightweight selection at a time. Tell a live old document to
    // clean itself first; page navigation may already have removed its overlay.
    try { await chrome.tabs.sendMessage(previous.tabId, { type: MSG.PC_AREA_CANCEL, sessionId: previous.sessionId }); } catch { /* stale page */ }
    await clearPendingAreaSelection(previous.sessionId);
  }
  let tab;
  try { tab = await chrome.tabs.get(tabId); } catch (err) {
    throw new CaptureError(ERR.NO_ACTIVE_TAB, { detail: `tabs.get(${tabId})`, cause: err });
  }
  if (!tab.active) throw new CaptureError(ERR.TAB_NOT_ACTIVE, { detail: `tab ${tab.id} not active` });
  if (!analyzePageUrl(tab.url).allowed) throw new CaptureError(ERR.UNSUPPORTED_PAGE, { detail: tab.url });
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['src/content/capture-bridge.js'] });
    const ping = await chrome.tabs.sendMessage(tab.id, { type: MSG.PC_PING });
    if (!ping?.ok) throw new Error(ping?.error || 'bridge did not respond');
    const sessionId = `area-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const record = { sessionId, tabId: tab.id, windowId: tab.windowId, url: tab.url, geometry: ping.metrics };
    await putPendingAreaSelection(record);
    const opened = await chrome.tabs.sendMessage(tab.id, { type: MSG.PC_AREA_SELECT, sessionId });
    if (!opened?.ok || !selectionGeometryMatches(record.geometry, opened.metrics)) {
      await clearPendingAreaSelection(sessionId);
      throw new CaptureError(ERR.AREA_SELECTION_INVALIDATED, { detail: opened?.error || 'geometry changed while opening selection' });
    }
    return { sessionId };
  } catch (err) {
    if (CaptureError.is(err)) throw err;
    throw new CaptureError(ERR.INJECTION_FAILED, { detail: String(err?.message ?? err), cause: err });
  }
}

async function completeAreaSelection({ sessionId, selection, geometry, tabId }) {
  const pending = await getPendingAreaSelection();
  if (!pending || pending.sessionId !== sessionId || pending.tabId !== tabId) {
    return { ok: false, ignored: true }; // stale overlay or another tab: never capture
  }
  if (!selectionGeometryMatches(pending.geometry, geometry)) {
    await clearPendingAreaSelection(sessionId);
    throw new CaptureError(ERR.AREA_SELECTION_INVALIDATED, { detail: 'completion geometry differs from selection start' });
  }
  await clearPendingAreaSelection(sessionId); // consume first: duplicate completions cannot capture twice
  const job = await startCaptureJob({ mode: MODE.AREA, tabId, area: { selection, geometry } });
  return { ok: true, jobId: job.jobId };
}

// Navigating/reloading destroys content-side listeners. Remove its small token so
// a later document can never complete a selection that started on the old page.
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status !== 'loading') return;
  getPendingAreaSelection().then((pending) => {
    if (pending?.tabId === tabId) return clearPendingAreaSelection(pending.sessionId);
    return null;
  }).catch(() => {});
});
chrome.tabs.onRemoved.addListener((tabId) => {
  getPendingAreaSelection().then((pending) => {
    if (pending?.tabId === tabId) return clearPendingAreaSelection(pending.sessionId);
    return null;
  }).catch(() => {});
});
