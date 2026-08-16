// Which pages the capture pipeline is allowed to run on, and why not otherwise.
// Shared by popup (fast inline feedback) and service worker (authoritative check).

const RESTRICTED_URL_PREFIXES = [
  'chrome:',
  'chrome-extension:',
  'edge:',
  'extension:',
  'about:',
  'devtools:',
  'view-source:',
  'devtools-proxy:',
  'moz-extension:',
];

const RESTRICTED_URL_HOSTS = [
  'chrome.google.com/webstore',
  'chromewebstore.google.com',
  'microsoftedge.microsoft.com/addons',
];

/**
 * @param {string|undefined} url tab URL (readable because activeTab is granted)
 * @returns {{ allowed: boolean, reason?: 'restricted'|'pdf'|'unknown', needsFileAccess?: boolean }}
 */
export function analyzePageUrl(url) {
  if (!url) return { allowed: false, reason: 'unknown' };

  const lower = url.toLowerCase();
  if (RESTRICTED_URL_PREFIXES.some((p) => lower.startsWith(p))) {
    return { allowed: false, reason: 'restricted' };
  }
  if (lower.startsWith('file:')) {
    return { allowed: true, needsFileAccess: true };
  }
  if (RESTRICTED_URL_HOSTS.some((h) => lower.startsWith('https://' + h) || lower.startsWith('http://' + h))) {
    return { allowed: false, reason: 'restricted' };
  }
  // The browser's built-in PDF viewer is a restricted context for content scripts.
  if (lower.endsWith('.pdf') || lower.includes('.pdf?') || lower.includes('.pdf#')) {
    return { allowed: false, reason: 'pdf' };
  }
  return { allowed: true };
}
