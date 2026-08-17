// Linear, document-only history. Documents are tiny immutable snapshots; image
// pixels, view state, and temporary crop interaction state never enter this list.

export function createDocumentHistory(initialDocument) {
  if (!initialDocument) throw new TypeError('initialDocument is required');
  return Object.freeze({ entries: Object.freeze([initialDocument]), index: 0 });
}

export function currentDocument(history) {
  return history.entries[history.index];
}

export function canUndo(history) {
  return history.index > 0;
}

export function canRedo(history) {
  return history.index < history.entries.length - 1;
}

export function commitDocument(history, nextDocument) {
  if (!nextDocument) throw new TypeError('nextDocument is required');
  const current = currentDocument(history);
  if (sameDocument(current, nextDocument)) return history;
  return Object.freeze({
    entries: Object.freeze([...history.entries.slice(0, history.index + 1), nextDocument]),
    index: history.index + 1,
  });
}

export function undoDocument(history) {
  return canUndo(history) ? Object.freeze({ ...history, index: history.index - 1 }) : history;
}

export function redoDocument(history) {
  return canRedo(history) ? Object.freeze({ ...history, index: history.index + 1 }) : history;
}

function sameDocument(a, b) {
  if (a === b) return true;
  if (!a || !b || a.imageWidth !== b.imageWidth || a.imageHeight !== b.imageHeight) return false;
  const ac = a.cropRect;
  const bc = b.cropRect;
  return ac === bc || (ac && bc && ac.x === bc.x && ac.y === bc.y && ac.width === bc.width && ac.height === bc.height);
}
