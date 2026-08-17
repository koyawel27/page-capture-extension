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

/** The only Stage 3 object type. Future annotation types must add explicit validation. */
export const RECTANGLE_ANNOTATION_TYPE = 'rectangle';
export const DEFAULT_RECTANGLE_STYLE = Object.freeze({ strokeWidth: 4 });
export const MIN_RECTANGLE_SIZE = 8;

/**
 * Freeze and validate a Rectangle in original source-image pixels. Annotation
 * geometry never rebases when a document crop changes.
 */
export function createRectangleAnnotation({ id, x, y, width, height, style = DEFAULT_RECTANGLE_STYLE }, document) {
  if (typeof id !== 'string' || !id.trim()) throw new RangeError('annotation id must be a non-empty string');
  const geometry = freezeSourceRect({ x, y, width, height }, document, 'rectangle');
  if (geometry.width < MIN_RECTANGLE_SIZE || geometry.height < MIN_RECTANGLE_SIZE) {
    throw new RangeError(`rectangle must be at least ${MIN_RECTANGLE_SIZE}px in each dimension`);
  }
  const strokeWidth = style?.strokeWidth;
  if (!Number.isInteger(strokeWidth) || strokeWidth <= 0) {
    throw new RangeError('rectangle strokeWidth must be a positive integer');
  }
  return Object.freeze({
    id,
    type: RECTANGLE_ANNOTATION_TYPE,
    ...geometry,
    style: Object.freeze({ strokeWidth }),
  });
}

/** Return a document with one validated annotation appended. */
export function withAddedAnnotation(document, annotation) {
  if (!document) throw new TypeError('document is required');
  const next = freezeAnnotation(annotation, document);
  if (document.annotations.some((item) => item.id === next.id)) {
    throw new RangeError(`annotation id already exists: ${next.id}`);
  }
  return Object.freeze({ ...document, annotations: Object.freeze([...document.annotations, next]) });
}

/** Return a document with one annotation replaced, retaining its immutable id/type. */
export function withUpdatedAnnotation(document, id, changes) {
  if (!document) throw new TypeError('document is required');
  const current = document.annotations.find((item) => item.id === id);
  if (!current) return document;
  const next = freezeAnnotation({ ...current, ...changes, id: current.id, type: current.type }, document);
  return Object.freeze({
    ...document,
    annotations: Object.freeze(document.annotations.map((item) => (item.id === id ? next : item))),
  });
}

/** Return a document without an annotation. A missing id is a no-op. */
export function withoutAnnotation(document, id) {
  if (!document) throw new TypeError('document is required');
  const annotations = document.annotations.filter((item) => item.id !== id);
  return annotations.length === document.annotations.length
    ? document
    : Object.freeze({ ...document, annotations: Object.freeze(annotations) });
}

function freezeCropRect(cropRect, document) {
  return freezeSourceRect(cropRect, document, 'cropRect');
}

function freezeSourceRect(rect, document, name) {
  const { x, y, width, height } = rect ?? {};
  if (![x, y, width, height].every(Number.isInteger) || x < 0 || y < 0 || width <= 0 || height <= 0) {
    throw new RangeError(`${name} must contain non-negative integer origin and positive integer size`);
  }
  if (x + width > document.imageWidth || y + height > document.imageHeight) {
    throw new RangeError(`${name} must stay within the source image bounds`);
  }
  return Object.freeze({ x, y, width, height });
}

function freezeAnnotation(annotation, document) {
  if (annotation?.type !== RECTANGLE_ANNOTATION_TYPE) {
    throw new RangeError(`unsupported annotation type: ${annotation?.type}`);
  }
  return createRectangleAnnotation(annotation, document);
}

/** A crop is the first document edit; null remains the pristine export fast path. */
export function isDocumentPristine(document) {
  return Boolean(document) && document.cropRect === null && document.annotations.length === 0;
}
