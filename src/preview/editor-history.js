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
  const cropsEqual = ac === bc || (ac && bc && ac.x === bc.x && ac.y === bc.y && ac.width === bc.width && ac.height === bc.height);
  return cropsEqual && annotationsEqual(a.annotations, b.annotations);
}

function annotationsEqual(a, b) {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  return a.every((annotation, index) => {
    const other = b[index];
    if (!other || annotation.id !== other.id || annotation.type !== other.type) return false;
    if (annotation.type === 'arrow' || annotation.type === 'line') {
      return annotation.x1 === other.x1 && annotation.y1 === other.y1 && annotation.x2 === other.x2 && annotation.y2 === other.y2 && stylesEqual(annotation.style, other.style);
    }
    if (annotation.type === 'marker') {
      return annotation.x === other.x && annotation.y === other.y && annotation.number === other.number && stylesEqual(annotation.style, other.style);
    }
    if (annotation.type === 'text') {
      // Width and height are semantic Text-box geometry: a right/bottom-edge
      // resize keeps x/y, so omitting them silently discarded that commit.
      return annotation.x === other.x && annotation.y === other.y && annotation.width === other.width && annotation.height === other.height
        && annotation.text === other.text && stylesEqual(annotation.style, other.style);
    }
    if (annotation.type === 'focus-zoom') {
      return annotation.sourceX === other.sourceX && annotation.sourceY === other.sourceY && annotation.sourceSize === other.sourceSize
        && annotation.calloutX === other.calloutX && annotation.calloutY === other.calloutY && annotation.calloutDiameter === other.calloutDiameter
        && stylesEqual(annotation.style, other.style);
    }
    return annotation.x === other.x && annotation.y === other.y && annotation.width === other.width && annotation.height === other.height && stylesEqual(annotation.style, other.style);
  });
}

function stylesEqual(a, b) {
  const aEntries = Object.entries(a ?? {}).sort(([keyA], [keyB]) => keyA.localeCompare(keyB));
  const bEntries = Object.entries(b ?? {}).sort(([keyA], [keyB]) => keyA.localeCompare(keyB));
  return aEntries.length === bEntries.length && aEntries.every(([key, value], index) => key === bEntries[index][0] && value === bEntries[index][1]);
}
