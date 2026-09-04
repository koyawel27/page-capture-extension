// Preview tab → capture id ownership (DECISIONS.md D020 close-to-release
// contract). Tracking lives exactly as long as each preview tab; it is bounded
// by the number of preview tabs the user keeps open, so it needs no eviction
// cap. Artifact lifetime itself stays governed by the capture store's TTL and
// capacity bounds — an open preview never loses F5/session recovery to a
// tracking cap, and closing a tab always releases its artifact.

/**
 * @param {(captureId: string) => void} release called exactly once, when the
 *        tracked preview tab is removed.
 */
export function createPreviewTracking(release) {
  /** @type {Map<number, string>} */
  const tabs = new Map();
  return {
    track(previewTabId, captureId) {
      tabs.set(previewTabId, captureId);
    },
    handleTabRemoved(tabId) {
      const captureId = tabs.get(tabId);
      if (captureId === undefined) return;
      tabs.delete(tabId);
      release(captureId);
    },
    captureIdFor(tabId) {
      return tabs.get(tabId) ?? null;
    },
    size() {
      return tabs.size;
    },
  };
}
