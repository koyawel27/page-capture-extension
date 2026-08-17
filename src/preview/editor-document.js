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

/** Supported Stage 3–4 annotation types. All geometry is in source-image pixels. */
export const RECTANGLE_ANNOTATION_TYPE = 'rectangle';
export const ARROW_ANNOTATION_TYPE = 'arrow';
export const HIGHLIGHT_ANNOTATION_TYPE = 'highlight';
export const MARKER_ANNOTATION_TYPE = 'marker';
export const DEFAULT_RECTANGLE_STYLE = Object.freeze({ strokeWidth: 4 });
export const DEFAULT_ARROW_STYLE = Object.freeze({ strokeWidth: 4 });
export const DEFAULT_HIGHLIGHT_STYLE = Object.freeze({ color: '#facc15', opacity: 0.36 });
export const DEFAULT_MARKER_STYLE = Object.freeze({ radius: 20, fill: '#2563eb', stroke: '#ffffff', text: '#ffffff' });
export const MIN_RECTANGLE_SIZE = 8;
export const MIN_ARROW_LENGTH = 8;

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

/** Highlight reuses source rectangles but carries a fixed translucent semantic style. */
export function createHighlightAnnotation({ id, x, y, width, height, style = DEFAULT_HIGHLIGHT_STYLE }, document) {
  const geometry = freezeSourceRect({ x, y, width, height }, document, 'highlight');
  if (geometry.width < MIN_RECTANGLE_SIZE || geometry.height < MIN_RECTANGLE_SIZE) {
    throw new RangeError(`highlight must be at least ${MIN_RECTANGLE_SIZE}px in each dimension`);
  }
  const nextStyle = freezeHighlightStyle(style);
  return Object.freeze({ id: annotationId(id), type: HIGHLIGHT_ANNOTATION_TYPE, ...geometry, style: nextStyle });
}

/** Arrow endpoints are independent source points so endpoint editing never rebases it. */
export function createArrowAnnotation({ id, x1, y1, x2, y2, style = DEFAULT_ARROW_STYLE }, document) {
  const endpoints = freezeArrowEndpoints({ x1, y1, x2, y2 }, document);
  const length = Math.hypot(endpoints.x2 - endpoints.x1, endpoints.y2 - endpoints.y1);
  if (length < MIN_ARROW_LENGTH) throw new RangeError(`arrow must be at least ${MIN_ARROW_LENGTH}px long`);
  const strokeWidth = style?.strokeWidth;
  if (!Number.isInteger(strokeWidth) || strokeWidth <= 0) throw new RangeError('arrow strokeWidth must be a positive integer');
  return Object.freeze({ id: annotationId(id), type: ARROW_ANNOTATION_TYPE, ...endpoints, style: Object.freeze({ strokeWidth }) });
}

/** A marker's x/y is its source-pixel center and its number is explicit document state. */
export function createMarkerAnnotation({ id, x, y, number, style = DEFAULT_MARKER_STYLE }, document) {
  const nextStyle = freezeMarkerStyle(style);
  if (!Number.isInteger(number) || number < 1) throw new RangeError('marker number must be a positive integer');
  const point = freezeMarkerCenter({ x, y }, nextStyle.radius, document);
  return Object.freeze({ id: annotationId(id), type: MARKER_ANNOTATION_TYPE, ...point, number, style: nextStyle });
}

/** The next marker number never renumbers existing document objects. */
export function nextMarkerNumber(document) {
  if (!document) throw new TypeError('document is required');
  return document.annotations.reduce((maximum, annotation) => (
    annotation.type === MARKER_ANNOTATION_TYPE ? Math.max(maximum, annotation.number) : maximum
  ), 0) + 1;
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

function annotationId(id) {
  if (typeof id !== 'string' || !id.trim()) throw new RangeError('annotation id must be a non-empty string');
  return id;
}

function freezeArrowEndpoints({ x1, y1, x2, y2 } = {}, document) {
  if (![x1, y1, x2, y2].every(Number.isInteger)) throw new RangeError('arrow endpoints must be integer source pixels');
  if (x1 < 0 || y1 < 0 || x2 < 0 || y2 < 0 || x1 > document.imageWidth || x2 > document.imageWidth || y1 > document.imageHeight || y2 > document.imageHeight) {
    throw new RangeError('arrow endpoints must stay within the source image bounds');
  }
  return Object.freeze({ x1, y1, x2, y2 });
}

function freezeMarkerCenter({ x, y } = {}, radius, document) {
  if (![x, y].every(Number.isInteger)) throw new RangeError('marker center must use integer source pixels');
  if (x - radius < 0 || y - radius < 0 || x + radius > document.imageWidth || y + radius > document.imageHeight) {
    throw new RangeError('marker must stay within the source image bounds');
  }
  return Object.freeze({ x, y });
}

function freezeHighlightStyle(style) {
  const { color, opacity } = style ?? {};
  if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) throw new RangeError('highlight color must be a six-digit hex string');
  if (!(opacity > 0 && opacity <= 1) || !Number.isFinite(opacity)) throw new RangeError('highlight opacity must be in (0, 1]');
  return Object.freeze({ color, opacity });
}

function freezeMarkerStyle(style) {
  const { radius, fill, stroke, text } = style ?? {};
  if (!Number.isInteger(radius) || radius < 8) throw new RangeError('marker radius must be an integer >= 8');
  for (const [name, value] of Object.entries({ fill, stroke, text })) {
    if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) throw new RangeError(`marker ${name} must be a six-digit hex string`);
  }
  return Object.freeze({ radius, fill, stroke, text });
}

function freezeAnnotation(annotation, document) {
  switch (annotation?.type) {
    case RECTANGLE_ANNOTATION_TYPE: return createRectangleAnnotation(annotation, document);
    case HIGHLIGHT_ANNOTATION_TYPE: return createHighlightAnnotation(annotation, document);
    case ARROW_ANNOTATION_TYPE: return createArrowAnnotation(annotation, document);
    case MARKER_ANNOTATION_TYPE: return createMarkerAnnotation(annotation, document);
    default: throw new RangeError(`unsupported annotation type: ${annotation?.type}`);
  }
}

/** A crop is the first document edit; null remains the pristine export fast path. */
export function isDocumentPristine(document) {
  return Boolean(document) && document.cropRect === null && document.annotations.length === 0;
}
