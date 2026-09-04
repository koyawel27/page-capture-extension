// Message protocol shared by the popup, service worker, and preview page.
//
// The content bridge (src/content/capture-bridge.js) mirrors the PC_* constants
// because classic content scripts injected via chrome.scripting cannot import
// ES modules. Keep both lists in sync.

export const MSG = {
  // popup / extension pages -> service worker
  CAPTURE_START: 'CAPTURE_START', // { mode: 'visible'|'fullpage'|'area', tabId?: number }
  GET_STATUS: 'GET_STATUS', // -> { busy, mode, jobId, segmentsDone, segmentsEstimated }
  GET_CAPTURE: 'GET_CAPTURE', // { captureId } -> { ok, dataUrl?, meta? } | { ok:false, code }

  // service worker -> extension pages (broadcast)
  JOB_PROGRESS: 'JOB_PROGRESS', // { jobId, mode, segmentsDone, segmentsEstimated }
  JOB_DONE: 'JOB_DONE', // { jobId, ok, captureId?, code?, message? }

  // service worker -> content bridge (mirrored in capture-bridge.js)
  PC_PING: 'PC_PING',
  PC_PREPARE: 'PC_PREPARE',
  PC_SCROLL_TO: 'PC_SCROLL_TO', // { y }  -> { actualY, pageHeight }
  PC_RESTORE: 'PC_RESTORE',
  PC_AREA_SELECT: 'PC_AREA_SELECT', // { sessionId } -> immediate geometry acknowledgement
  PC_AREA_CANCEL: 'PC_AREA_CANCEL', // { sessionId? }
  PC_AREA_DONE: 'PC_AREA_DONE', // content -> service worker { sessionId, selection, geometry }
  PC_AREA_CANCELLED: 'PC_AREA_CANCELLED', // content -> service worker { sessionId, reason }
};

export const MODE = {
  VISIBLE: 'visible',
  FULLPAGE: 'fullpage',
  AREA: 'area',
};

export function isMode(value) {
  return value === MODE.VISIBLE || value === MODE.FULLPAGE || value === MODE.AREA;
}
