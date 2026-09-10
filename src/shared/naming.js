// Download filename construction (shared by preview page and tests).

/** Host characters that are unsafe in filenames become '_'. */
export function sanitizeHost(host) {
  const cleaned = String(host ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'page';
}

/**
 * Shared PageCapture export basename: `PageCapture-2026-08-16_14-05-33_example.com`.
 * Local time on purpose — users correlate filenames with when they took the shot.
 * Format wrappers below append only the extension, so PNG and JPEG basenames
 * can never diverge in stamp, host, or sanitization (D055).
 */
function buildExportBasename({ host, date = new Date() } = {}) {
  const pad = (n) => String(n).padStart(2, '0');
  const stamp =
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
  const hostPart = host ? `_${sanitizeHost(host)}` : '';
  return `PageCapture-${stamp}${hostPart}`;
}

/**
 * "PageCapture-2026-08-16_14-05-33_example.com.png"
 * Unchanged M-EXP1 behavior: identical shape to the pre-expansion contract.
 */
export function buildPngFilename(options) {
  return `${buildExportBasename(options)}.png`;
}

/**
 * Same basename as PNG with only the extension differing (`.jpg`, D055).
 */
export function buildJpegFilename(options) {
  return `${buildExportBasename(options)}.jpg`;
}

/** Extract a display host ("example.com") from a full URL, tolerating bad input. */
export function hostFromUrl(url) {
  try {
    return new URL(url).hostname || '';
  } catch {
    return '';
  }
}
