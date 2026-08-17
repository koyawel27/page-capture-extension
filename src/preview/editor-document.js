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

/** Return a new document snapshot with a source-pixel crop, or no crop when null. */
export function withCropRect(document, cropRect) {
  if (!document) throw new TypeError('document is required');
  const nextCrop = cropRect === null ? null : freezeCropRect(cropRect, document);
  return Object.freeze({
    ...document,
    cropRect: nextCrop,
  });
}

function freezeCropRect(cropRect, document) {
  const { x, y, width, height } = cropRect ?? {};
  if (![x, y, width, height].every(Number.isInteger) || x < 0 || y < 0 || width <= 0 || height <= 0) {
    throw new RangeError('cropRect must contain non-negative integer origin and positive integer size');
  }
  if (x + width > document.imageWidth || y + height > document.imageHeight) {
    throw new RangeError('cropRect must stay within the source image bounds');
  }
  return Object.freeze({ x, y, width, height });
}

/** A crop is the first document edit; null remains the pristine export fast path. */
export function isDocumentPristine(document) {
  return Boolean(document) && document.cropRect === null && document.annotations.length === 0;
}
