// CaptureError: one stable machine code per failure mode, one concise user-facing
// message, optional technical detail for the console. See ARCHITECTURE.md "Error flow".

export const ERR = {
  NO_ACTIVE_TAB: 'NO_ACTIVE_TAB',
  UNSUPPORTED_PAGE: 'UNSUPPORTED_PAGE',
  CAPTURE_IN_PROGRESS: 'CAPTURE_IN_PROGRESS',
  INJECTION_FAILED: 'INJECTION_FAILED',
  COMMS_TIMEOUT: 'COMMS_TIMEOUT',
  PAGE_UNLOADED: 'PAGE_UNLOADED',
  TAB_NOT_ACTIVE: 'TAB_NOT_ACTIVE',
  WINDOW_RESIZED: 'WINDOW_RESIZED',
  CAPTURE_PERMISSION: 'CAPTURE_PERMISSION',
  CAPTURE_FAILED: 'CAPTURE_FAILED',
  PAGE_TOO_LARGE: 'PAGE_TOO_LARGE',
  STITCH_FAILED: 'STITCH_FAILED',
  CAPTURE_UNAVAILABLE: 'CAPTURE_UNAVAILABLE',
  AREA_SELECTION_INVALIDATED: 'AREA_SELECTION_INVALIDATED',
  CLIPBOARD_FAILED: 'CLIPBOARD_FAILED',
  INTERNAL: 'INTERNAL',
};

export const USER_MESSAGES = {
  [ERR.NO_ACTIVE_TAB]: 'No active tab to capture.',
  [ERR.UNSUPPORTED_PAGE]:
    'This page cannot be captured. Browser-internal pages, extension pages, app stores and PDF viewers are restricted by the browser.',
  [ERR.CAPTURE_IN_PROGRESS]: 'A capture is already running. Please wait for it to finish.',
  [ERR.INJECTION_FAILED]:
    'Could not attach to this page. If this is a local file, enable "Allow access to file URLs" for PageCapture in chrome://extensions.',
  [ERR.COMMS_TIMEOUT]: 'The page stopped responding during capture. Please retry.',
  [ERR.PAGE_UNLOADED]: 'The page navigated away during capture. Capture was cancelled.',
  [ERR.TAB_NOT_ACTIVE]:
    'The captured tab was switched away or closed during capture. Capture was cancelled — keep the tab in the foreground until capture finishes.',
  [ERR.WINDOW_RESIZED]:
    'The browser window was resized during capture. Capture was cancelled — please keep the window size fixed and retry.',
  [ERR.CAPTURE_PERMISSION]:
    'Capture permission was not granted. Start captures by clicking the PageCapture toolbar button.',
  [ERR.CAPTURE_FAILED]: 'The browser refused the screenshot request. Please retry.',
  [ERR.PAGE_TOO_LARGE]:
    'This page is too tall to stitch into one image at full resolution. Try capturing it in parts.',
  [ERR.STITCH_FAILED]: 'Failed to assemble the screenshot segments. Please retry.',
  [ERR.CAPTURE_UNAVAILABLE]: 'The captured image is no longer available (the extension worker restarted). Please capture again.',
  [ERR.AREA_SELECTION_INVALIDATED]: 'The page viewport changed while selecting an area. Capture was cancelled — please try again.',
  [ERR.CLIPBOARD_FAILED]:
    'Could not copy to the clipboard. Click the preview page once and try again.',
  [ERR.INTERNAL]: 'Something went wrong. Please retry.',
};

export class CaptureError extends Error {
  /** Narrow an unknown thrown value to a CaptureError (same realm or plain object). */
  static is(err) {
    return err instanceof CaptureError || (err?.name === 'CaptureError' && typeof err?.code === 'string');
  }

  /**
   * @param {string} code one of ERR
   * @param {{detail?: string, cause?: unknown}} [options]
   */
  constructor(code, options = {}) {
    const detail = options.detail ? `: ${options.detail}` : '';
    super(`${code}${detail}`);
    this.name = 'CaptureError';
    this.code = code;
    this.detail = options.detail;
    if (options.cause !== undefined) this.cause = options.cause;
  }

  get userMessage() {
    return USER_MESSAGES[this.code] ?? USER_MESSAGES[ERR.INTERNAL];
  }
}

/** True when an error thrown by captureVisibleTab is the per-second quota error. */
export function isCaptureQuotaError(error) {
  const text = String(error?.message ?? error ?? '');
  return /maximum number of captureVisibleTab|quota/i.test(text);
}

/** True when captureVisibleTab failed because the capture permission is missing. */
export function isCapturePermissionError(error) {
  const text = String(error?.message ?? error ?? '');
  return /'<all_urls>'|activeTab.*permission|permission.*activeTab/i.test(text);
}

/**
 * Classify a failed content-bridge message: a closed/navigated tab is
 * PAGE_UNLOADED (accurate user message), anything else is COMMS_TIMEOUT.
 */
export function classifyCommsFailure(detail) {
  const text = String(detail ?? '');
  return /receiving end does not exist|no response \(page navigated/i.test(text)
    ? ERR.PAGE_UNLOADED
    : ERR.COMMS_TIMEOUT;
}

/** True when captureVisibleTab failed because the tab/window is not accessible. */
export function isCaptureAccessError(error) {
  const text = String(error?.message ?? error ?? '');
  return /cannot access|not visible|no capture target|window.*occluded|occluded.*window/i.test(text);
}
