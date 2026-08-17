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
    if (annotation.type === 'arrow') {
      return annotation.x1 === other.x1 && annotation.y1 === other.y1 && annotation.x2 === other.x2 && annotation.y2 === other.y2 && annotation.style?.strokeWidth === other.style?.strokeWidth;
    }
    if (annotation.type === 'marker') {
      return annotation.x === other.x && annotation.y === other.y && annotation.number === other.number && annotation.style?.radius === other.style?.radius && annotation.style?.fill === other.style?.fill && annotation.style?.stroke === other.style?.stroke && annotation.style?.text === other.style?.text;
    }
    return annotation.x === other.x && annotation.y === other.y && annotation.width === other.width && annotation.height === other.height && annotation.style?.strokeWidth === other.style?.strokeWidth && annotation.style?.color === other.style?.color && annotation.style?.opacity === other.style?.opacity;
  });
}
