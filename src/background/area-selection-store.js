// Tiny MV3-safe selection metadata. This deliberately never contains pixels.

const KEY = 'area-selection:pending';
const TTL_MS = 5 * 60 * 1000;

function area() { return chrome.storage?.session; }

export async function getPendingAreaSelection() {
  const store = area();
  if (!store) return null;
  const pending = (await store.get(KEY))?.[KEY] ?? null;
  if (pending && pending.expiresAt <= Date.now()) {
    await store.remove(KEY);
    return null;
  }
  return pending;
}

export async function putPendingAreaSelection(record) {
  await area().set({ [KEY]: { ...record, expiresAt: Date.now() + TTL_MS } });
}

export async function clearPendingAreaSelection(sessionId = null) {
  const pending = await getPendingAreaSelection();
  if (!pending || (sessionId && pending.sessionId !== sessionId)) return false;
  await area().remove(KEY);
  return true;
}
