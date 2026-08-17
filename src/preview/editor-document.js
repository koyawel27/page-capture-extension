// Immutable, image-pixel document state for the preview editor.
//
// This module deliberately contains no image data, canvas, or DOM references.
// The original captured PNG remains the source of truth; future tools can add
// commands here without duplicating the bitmap in undo/history state.

function positiveInteger(value, name) {
  if (!Number.isInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive integer`);
  }
  return value;
}

/**
 * Create the semantic editor document for one captured image. Coordinates for
 * future crop/annotation commands are always original image pixels.
 */
export function createEditorDocument({ imageWidth, imageHeight }) {
  return Object.freeze({
    imageWidth: positiveInteger(imageWidth, 'imageWidth'),
    imageHeight: positiveInteger(imageHeight, 'imageHeight'),
    cropRect: null,
    annotations: Object.freeze([]),
  });
}

/** Stage 1 has no editing tools, so this also defines the export fast path. */
export function isDocumentPristine(document) {
  return Boolean(document) && document.cropRect === null && document.annotations.length === 0;
}
