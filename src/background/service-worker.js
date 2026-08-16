// Service worker entry point: message routing only. All capture logic lives in
// capture-job.js, all pixel work in stitcher.js (see ARCHITECTURE.md).

import { MSG, MODE, isMode } from '../shared/messages.js';
import { CaptureError, ERR } from '../shared/errors.js';
import { startCaptureJob, getJobStatus } from './capture-job.js';
import { getCapture, purgeExpired } from './capture-store.js';

// Runs on every worker (re)start: drop artifacts past their TTL (D020).
purgeExpired().catch((err) => console.warn('[PageCapture:handoff] startup purge failed:', err));

function errorPayload(err) {
  const ce = CaptureError.is(err) ? err : null;
  return {
    ok: false,
    code: ce ? ce.code : ERR.INTERNAL,
    message: ce ? ce.userMessage : 'Something went wrong. Please retry.',
  };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string') return false;

  switch (msg.type) {
    case MSG.CAPTURE_START: {
      if (!isMode(msg.mode)) {
        sendResponse(errorPayload(new CaptureError(ERR.INTERNAL, { detail: `invalid mode ${msg.mode}` })));
        return false;
      }
      startCaptureJob({ mode: msg.mode, tabId: msg.tabId })
        .then(({ jobId, captureId }) => sendResponse({ ok: true, jobId, captureId }))
        .catch((err) => {
          console.error('[PageCapture] rejected capture start:', err);
          sendResponse(errorPayload(err));
        });
      return true; // async response
    }

    case MSG.GET_STATUS: {
      sendResponse(getJobStatus());
      return false;
    }

    case MSG.GET_CAPTURE: {
      getCapture(msg.captureId)
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, code: ERR.INTERNAL }));
      return true;
    }

    default:
      return false; // broadcasts (JOB_PROGRESS/JOB_DONE) are not requests
  }
});
