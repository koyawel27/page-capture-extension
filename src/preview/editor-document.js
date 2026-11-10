// Immutable, image-pixel document state for the preview editor.
//
// This module deliberately contains no image data, canvas, or DOM references.
// The original captured PNG remains the source of truth; future tools can add
// commands here without duplicating the bitmap in undo/history state.

import { DEFAULT_TEXT_BOX_WIDTH, DEFAULT_TEXT_BOX_HEIGHT, MIN_TEXT_BOX_WIDTH, textBoxLayout } from './editor-text-layout.js';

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

/** Supported Stage 3–8 annotation types. All geometry is in source-image pixels. */
export const RECTANGLE_ANNOTATION_TYPE = 'rectangle';
export const ELLIPSE_ANNOTATION_TYPE = 'ellipse';
export const LINE_ANNOTATION_TYPE = 'line';
export const ARROW_ANNOTATION_TYPE = 'arrow';
export const HIGHLIGHT_ANNOTATION_TYPE = 'highlight';
export const MARKER_ANNOTATION_TYPE = 'marker';
export const TEXT_ANNOTATION_TYPE = 'text';
export const BLUR_ANNOTATION_TYPE = 'blur';
export const PIXELATE_ANNOTATION_TYPE = 'pixelate';
export const REDACT_ANNOTATION_TYPE = 'redact';
export const FOCUS_ZOOM_ANNOTATION_TYPE = 'focus-zoom';
export const PRIVACY_ANNOTATION_TYPES = Object.freeze([
  BLUR_ANNOTATION_TYPE,
  PIXELATE_ANNOTATION_TYPE,
  REDACT_ANNOTATION_TYPE,
]);
/**
 * Shared screenshot-annotation palette. Values are canonical lowercase hex.
 * The first eight are the original canonical colors, unchanged in name, value,
 * and order, so every existing saved document stays valid. The rest add light
 * and dark shades, extra hues, and neutrals (32 named swatches, 8 per row).
 */
const ORIGINAL_ANNOTATION_COLORS = [
  { name: 'Red', value: '#ef4444' },
  { name: 'Orange', value: '#f97316' },
  { name: 'Yellow', value: '#facc15' },
  { name: 'Green', value: '#22c55e' },
  { name: 'Blue', value: '#2563eb' },
  { name: 'Purple', value: '#8b5cf6' },
  { name: 'Black', value: '#111827' },
  { name: 'White', value: '#ffffff' },
];
const EXPANDED_ANNOTATION_COLORS = [
  { name: 'Light red', value: '#fca5a5' },
  { name: 'Light orange', value: '#fdba74' },
  { name: 'Light yellow', value: '#fde68a' },
  { name: 'Light green', value: '#86efac' },
  { name: 'Light blue', value: '#93c5fd' },
  { name: 'Light purple', value: '#c4b5fd' },
  { name: 'Light gray', value: '#d1d5db' },
  { name: 'Pale gray', value: '#f3f4f6' },
  { name: 'Dark red', value: '#b91c1c' },
  { name: 'Dark orange', value: '#c2410c' },
  { name: 'Dark yellow', value: '#a16207' },
  { name: 'Dark green', value: '#15803d' },
  { name: 'Navy', value: '#1e3a8a' },
  { name: 'Dark purple', value: '#5b21b6' },
  { name: 'Gray', value: '#6b7280' },
  { name: 'Silver', value: '#9ca3af' },
  { name: 'Pink', value: '#ec4899' },
  { name: 'Rose', value: '#f43f5e' },
  { name: 'Brown', value: '#92400e' },
  { name: 'Teal', value: '#14b8a6' },
  { name: 'Cyan', value: '#06b6d4' },
  { name: 'Sky', value: '#0ea5e9' },
  { name: 'Indigo', value: '#4f46e5' },
  { name: 'Charcoal', value: '#374151' },
];
export const ANNOTATION_COLORS = Object.freeze([...ORIGINAL_ANNOTATION_COLORS, ...EXPANDED_ANNOTATION_COLORS].map((color) => Object.freeze(color)));
export const ANNOTATION_COLOR_VALUES = Object.freeze(ANNOTATION_COLORS.map((color) => color.value));
/** Legacy stroke-width presets; all remain valid inside the integer range below. */
export const STROKE_WIDTHS = Object.freeze([2, 4, 6, 8]);
export const MIN_STROKE_WIDTH = 1;
export const MAX_STROKE_WIDTH = 32;

/** Stroke widths are integer source pixels from 1 to 32. */
export function isSupportedStrokeWidth(value) {
  return Number.isInteger(value) && value >= MIN_STROKE_WIDTH && value <= MAX_STROKE_WIDTH;
}
export const RECTANGLE_FILL_MODES = Object.freeze(['none', 'solid']);
export const TEXT_FONT_FAMILIES = Object.freeze(['Arial', 'Verdana', 'Georgia', 'Courier New']);
// Font-size presets offered by the Text controls. Stored sizes are any integer
// in the bounded range below (corner-handle scaling produces in-between sizes);
// every preset is inside that range, so legacy saved Text stays valid.
export const TEXT_FONT_SIZES = Object.freeze([16, 20, 24, 32, 40, 48, 64]);
export const MIN_TEXT_FONT_SIZE = 8;
export const MAX_TEXT_FONT_SIZE = 256;

export function isSupportedTextFontSize(value) {
  return Number.isInteger(value) && value >= MIN_TEXT_FONT_SIZE && value <= MAX_TEXT_FONT_SIZE;
}
export const BLUR_STRENGTHS = Object.freeze([4, 8, 12]);
export const PIXELATE_BLOCK_SIZES = Object.freeze([8, 16, 24]);
export const REDACT_COLORS = Object.freeze(['#000000', '#ffffff']);

export const DEFAULT_RECTANGLE_STYLE = Object.freeze({ strokeColor: '#ef4444', fillMode: 'none', fillColor: '#ef4444', strokeWidth: 4 });
export const DEFAULT_ELLIPSE_STYLE = Object.freeze({ strokeColor: '#ef4444', fillMode: 'none', fillColor: '#ef4444', strokeWidth: 4 });
export const DEFAULT_LINE_STYLE = Object.freeze({ color: '#ef4444', strokeWidth: 4 });
export const DEFAULT_ARROW_STYLE = Object.freeze({ color: '#ef4444', strokeWidth: 4 });
export const DEFAULT_HIGHLIGHT_STYLE = Object.freeze({ color: '#facc15', opacity: 0.36 });
export const DEFAULT_MARKER_STYLE = Object.freeze({ radius: 20, color: '#2563eb', text: '#ffffff' });
// The curated families are installed-system-safe choices. They remain semantic
// source-pixel document data, shared by the DOM preview and Canvas export.
export const DEFAULT_TEXT_STYLE = Object.freeze({
  fontFamily: 'Arial',
  fontSize: 32,
  lineHeight: 1.25,
  fontWeight: 600,
  color: '#111827',
});
export const DEFAULT_BLUR_STYLE = Object.freeze({ strength: 8 });
export const DEFAULT_PIXELATE_STYLE = Object.freeze({ blockSize: 16 });
export const DEFAULT_REDACT_STYLE = Object.freeze({ color: '#000000' });
/** Focus Zoom magnification is derived geometry: calloutDiameter / sourceSize. No zoom is stored. */
export const MIN_FOCUS_MAGNIFICATION = 1.25;
export const MAX_FOCUS_MAGNIFICATION = 8;
export const DEFAULT_FOCUS_MAGNIFICATION = 2;
/** The source lens and callout are circles represented by integer source-pixel squares. */
export const MIN_FOCUS_SOURCE_SIZE = 24;
export const DEFAULT_FOCUS_SOURCE_SIZE = 84;
export const MIN_CALLOUT_DIAMETER = 48;
export const DEFAULT_FOCUS_ZOOM_STYLE = Object.freeze({ borderColor: '#2563eb', strokeWidth: 4 });
export const MIN_RECTANGLE_SIZE = 8;
export const MIN_ELLIPSE_SIZE = MIN_RECTANGLE_SIZE;
export const MIN_LINE_LENGTH = 8;
export const MIN_ARROW_LENGTH = 8;

/** Canonicalize partial/legacy style input without allowing arbitrary values. */
export function normalizeAnnotationStyle(type, style = {}) {
  switch (type) {
    case RECTANGLE_ANNOTATION_TYPE: {
      const input = style ?? {};
      return freezeStyle({
        strokeColor: supportedColor(input.strokeColor, DEFAULT_RECTANGLE_STYLE.strokeColor),
        fillMode: RECTANGLE_FILL_MODES.includes(input.fillMode) ? input.fillMode : DEFAULT_RECTANGLE_STYLE.fillMode,
        fillColor: supportedColor(input.fillColor, DEFAULT_RECTANGLE_STYLE.fillColor),
        strokeWidth: supportedWidth(input.strokeWidth, DEFAULT_RECTANGLE_STYLE.strokeWidth),
      });
    }
    case ELLIPSE_ANNOTATION_TYPE: {
      const input = style ?? {};
      return freezeStyle({
        strokeColor: supportedColor(input.strokeColor, DEFAULT_ELLIPSE_STYLE.strokeColor),
        fillMode: RECTANGLE_FILL_MODES.includes(input.fillMode) ? input.fillMode : DEFAULT_ELLIPSE_STYLE.fillMode,
        fillColor: supportedColor(input.fillColor, DEFAULT_ELLIPSE_STYLE.fillColor),
        strokeWidth: supportedWidth(input.strokeWidth, DEFAULT_ELLIPSE_STYLE.strokeWidth),
      });
    }
    case LINE_ANNOTATION_TYPE:
      return freezeStyle({
        color: supportedColor(style?.color, DEFAULT_LINE_STYLE.color),
        strokeWidth: supportedWidth(style?.strokeWidth, DEFAULT_LINE_STYLE.strokeWidth),
      });
    case ARROW_ANNOTATION_TYPE:
      return freezeStyle({
        color: supportedColor(style?.color, DEFAULT_ARROW_STYLE.color),
        strokeWidth: supportedWidth(style?.strokeWidth, DEFAULT_ARROW_STYLE.strokeWidth),
      });
    case HIGHLIGHT_ANNOTATION_TYPE:
      return freezeStyle({
        color: supportedColor(style?.color, DEFAULT_HIGHLIGHT_STYLE.color),
        // Opacity is deliberately not a Stage 6 control; retain the established alpha.
        opacity: DEFAULT_HIGHLIGHT_STYLE.opacity,
      });
    case MARKER_ANNOTATION_TYPE: {
      const color = supportedColor(style?.color ?? style?.fill, DEFAULT_MARKER_STYLE.color);
      return freezeStyle({ radius: DEFAULT_MARKER_STYLE.radius, color, text: markerTextColor(color) });
    }
    case TEXT_ANNOTATION_TYPE:
      return freezeStyle({
        fontFamily: TEXT_FONT_FAMILIES.includes(style?.fontFamily) ? style.fontFamily : DEFAULT_TEXT_STYLE.fontFamily,
        fontSize: textFontSize(style?.fontSize),
        lineHeight: DEFAULT_TEXT_STYLE.lineHeight,
        fontWeight: DEFAULT_TEXT_STYLE.fontWeight,
        color: supportedColor(style?.color, DEFAULT_TEXT_STYLE.color),
      });
    case BLUR_ANNOTATION_TYPE:
      return freezeStyle({
        strength: BLUR_STRENGTHS.includes(style?.strength) ? style.strength : DEFAULT_BLUR_STYLE.strength,
      });
    case PIXELATE_ANNOTATION_TYPE:
      return freezeStyle({
        blockSize: PIXELATE_BLOCK_SIZES.includes(style?.blockSize) ? style.blockSize : DEFAULT_PIXELATE_STYLE.blockSize,
      });
    case REDACT_ANNOTATION_TYPE:
      return freezeStyle({
        color: supportedRedactColor(style?.color, DEFAULT_REDACT_STYLE.color),
      });
    case FOCUS_ZOOM_ANNOTATION_TYPE:
      return freezeStyle({
        borderColor: supportedColor(style?.borderColor ?? style?.color, DEFAULT_FOCUS_ZOOM_STYLE.borderColor),
        strokeWidth: supportedWidth(style?.strokeWidth, DEFAULT_FOCUS_ZOOM_STYLE.strokeWidth),
      });
    default: throw new RangeError(`unsupported annotation type: ${type}`);
  }
}

/** Deterministic foreground for readable numbered markers in preview and export. */
export function markerTextColor(color) {
  const hex = supportedColor(color, DEFAULT_MARKER_STYLE.color).slice(1);
  const red = Number.parseInt(hex.slice(0, 2), 16);
  const green = Number.parseInt(hex.slice(2, 4), 16);
  const blue = Number.parseInt(hex.slice(4, 6), 16);
  return (red * 0.299 + green * 0.587 + blue * 0.114) >= 160 ? '#111827' : '#ffffff';
}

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
  return Object.freeze({
    id,
    type: RECTANGLE_ANNOTATION_TYPE,
    ...geometry,
    style: normalizeAnnotationStyle(RECTANGLE_ANNOTATION_TYPE, style),
  });
}

/** Ellipse shares Rectangle's source-pixel bounding-box contract and style controls. */
export function createEllipseAnnotation({ id, x, y, width, height, style = DEFAULT_ELLIPSE_STYLE }, document) {
  if (typeof id !== 'string' || !id.trim()) throw new RangeError('annotation id must be a non-empty string');
  const geometry = freezeSourceRect({ x, y, width, height }, document, 'ellipse');
  if (geometry.width < MIN_ELLIPSE_SIZE || geometry.height < MIN_ELLIPSE_SIZE) {
    throw new RangeError(`ellipse must be at least ${MIN_ELLIPSE_SIZE}px in each dimension`);
  }
  return Object.freeze({
    id,
    type: ELLIPSE_ANNOTATION_TYPE,
    ...geometry,
    style: normalizeAnnotationStyle(ELLIPSE_ANNOTATION_TYPE, style),
  });
}

/** Highlight reuses source rectangles but carries a fixed translucent semantic style. */
export function createHighlightAnnotation({ id, x, y, width, height, style = DEFAULT_HIGHLIGHT_STYLE }, document) {
  const geometry = freezeSourceRect({ x, y, width, height }, document, 'highlight');
  if (geometry.width < MIN_RECTANGLE_SIZE || geometry.height < MIN_RECTANGLE_SIZE) {
    throw new RangeError(`highlight must be at least ${MIN_RECTANGLE_SIZE}px in each dimension`);
  }
  const nextStyle = normalizeAnnotationStyle(HIGHLIGHT_ANNOTATION_TYPE, style);
  return Object.freeze({ id: annotationId(id), type: HIGHLIGHT_ANNOTATION_TYPE, ...geometry, style: nextStyle });
}

/** Arrow endpoints are independent source points so endpoint editing never rebases it. */
export function createArrowAnnotation({ id, x1, y1, x2, y2, style = DEFAULT_ARROW_STYLE }, document) {
  const endpoints = freezeArrowEndpoints({ x1, y1, x2, y2 }, document);
  const length = Math.hypot(endpoints.x2 - endpoints.x1, endpoints.y2 - endpoints.y1);
  if (length < MIN_ARROW_LENGTH) throw new RangeError(`arrow must be at least ${MIN_ARROW_LENGTH}px long`);
  return Object.freeze({ id: annotationId(id), type: ARROW_ANNOTATION_TYPE, ...endpoints, style: normalizeAnnotationStyle(ARROW_ANNOTATION_TYPE, style) });
}

/** A straight Line uses the same immutable source-pixel endpoint model as Arrow. */
export function createLineAnnotation({ id, x1, y1, x2, y2, style = DEFAULT_LINE_STYLE }, document) {
  const endpoints = freezeLineEndpoints({ x1, y1, x2, y2 }, document);
  const length = Math.hypot(endpoints.x2 - endpoints.x1, endpoints.y2 - endpoints.y1);
  if (length < MIN_LINE_LENGTH) throw new RangeError(`line must be at least ${MIN_LINE_LENGTH}px long`);
  return Object.freeze({
    id: annotationId(id),
    type: LINE_ANNOTATION_TYPE,
    ...endpoints,
    style: normalizeAnnotationStyle(LINE_ANNOTATION_TYPE, style),
  });
}

/** A marker's x/y is its source-pixel center and its number is explicit document state. */
export function createMarkerAnnotation({ id, x, y, number, style = DEFAULT_MARKER_STYLE }, document) {
  const nextStyle = normalizeAnnotationStyle(MARKER_ANNOTATION_TYPE, style);
  if (!Number.isInteger(number) || number < 1) throw new RangeError('marker number must be a positive integer');
  const point = freezeMarkerCenter({ x, y }, nextStyle.radius, document);
  return Object.freeze({ id: annotationId(id), type: MARKER_ANNOTATION_TYPE, ...point, number, style: nextStyle });
}

/** Text uses a top-left source-pixel anchor and explicit newline-delimited content. */
export function createTextAnnotation({ id, x, y, width = DEFAULT_TEXT_BOX_WIDTH, height = DEFAULT_TEXT_BOX_HEIGHT, text, style = DEFAULT_TEXT_STYLE }, document) {
  const nextStyle = normalizeAnnotationStyle(TEXT_ANNOTATION_TYPE, style);
  const content = textContent(text);
  const minimumHeight = textBoxLayout({ x, y, width, text: content, style: nextStyle }).height;
  const anchor = freezeTextAnchor({ x, y, width, height: Math.max(height, Math.ceil(minimumHeight)) }, document);
  return Object.freeze({ id: annotationId(id), type: TEXT_ANNOTATION_TYPE, ...anchor, text: content, style: nextStyle });
}

/** Privacy regions retain source coordinates and never mutate the captured PNG. */
export function createBlurAnnotation({ id, x, y, width, height, style = DEFAULT_BLUR_STYLE }, document) {
  return createPrivacyAnnotation({ id, x, y, width, height, style }, document, BLUR_ANNOTATION_TYPE, 'blur');
}

export function createPixelateAnnotation({ id, x, y, width, height, style = DEFAULT_PIXELATE_STYLE }, document) {
  return createPrivacyAnnotation({ id, x, y, width, height, style }, document, PIXELATE_ANNOTATION_TYPE, 'pixelate');
}

export function createRedactAnnotation({ id, x, y, width, height, style = DEFAULT_REDACT_STYLE }, document) {
  return createPrivacyAnnotation({ id, x, y, width, height, style }, document, REDACT_ANNOTATION_TYPE, 'redact');
}

/**
 * Focus Zoom stores two independent circle squares in original source pixels:
 * the magnified source lens and the callout that displays it. Magnification is
 * always derived (calloutDiameter / sourceSize); no zoom value exists here.
 */
export function createFocusZoomAnnotation({ id, sourceX, sourceY, sourceSize, calloutX, calloutY, calloutDiameter, style = DEFAULT_FOCUS_ZOOM_STYLE }, document) {
  if (typeof id !== 'string' || !id.trim()) throw new RangeError('annotation id must be a non-empty string');
  const lens = freezeSourceRect({ x: sourceX, y: sourceY, width: sourceSize, height: sourceSize }, document, 'source lens');
  const callout = freezeSourceRect({ x: calloutX, y: calloutY, width: calloutDiameter, height: calloutDiameter }, document, 'callout');
  if (lens.width < MIN_FOCUS_SOURCE_SIZE) throw new RangeError(`focus zoom source must be at least ${MIN_FOCUS_SOURCE_SIZE}px`);
  if (callout.width < MIN_CALLOUT_DIAMETER) throw new RangeError(`focus zoom callout must be at least ${MIN_CALLOUT_DIAMETER}px`);
  const magnification = callout.width / lens.width;
  if (magnification < MIN_FOCUS_MAGNIFICATION || magnification > MAX_FOCUS_MAGNIFICATION) {
    throw new RangeError(`focus zoom magnification must stay between ${MIN_FOCUS_MAGNIFICATION} and ${MAX_FOCUS_MAGNIFICATION}`);
  }
  return Object.freeze({
    id,
    type: FOCUS_ZOOM_ANNOTATION_TYPE,
    sourceX: lens.x,
    sourceY: lens.y,
    sourceSize: lens.width,
    calloutX: callout.x,
    calloutY: callout.y,
    calloutDiameter: callout.width,
    style: normalizeAnnotationStyle(FOCUS_ZOOM_ANNOTATION_TYPE, style),
  });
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
  const next = freezeAnnotation({
    ...current,
    ...changes,
    style: changes?.style ? { ...current.style, ...changes.style } : current.style,
    id: current.id,
    type: current.type,
  }, document);
  return Object.freeze({
    ...document,
    annotations: Object.freeze(document.annotations.map((item) => (item.id === id ? next : item))),
  });
}

/** Return a document without an annotation. A missing id is a no-op. */
export function withoutAnnotation(document, id) {
  return withoutAnnotations(document, [id]);
}

/**
 * Remove several annotations in ONE document change (multi-selection Delete).
 * Survivors keep their ids, paint order, and Numbers values; missing ids are
 * ignored and an empty/no-match set returns the same document.
 */
export function withoutAnnotations(document, ids) {
  if (!document) throw new TypeError('document is required');
  const remove = new Set(ids ?? []);
  const annotations = document.annotations.filter((item) => !remove.has(item.id));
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

function createPrivacyAnnotation({ id, x, y, width, height, style }, document, type, name) {
  const geometry = freezeSourceRect({ x, y, width, height }, document, name);
  if (geometry.width < MIN_RECTANGLE_SIZE || geometry.height < MIN_RECTANGLE_SIZE) {
    throw new RangeError(`${name} must be at least ${MIN_RECTANGLE_SIZE}px in each dimension`);
  }
  return Object.freeze({ id: annotationId(id), type, ...geometry, style: normalizeAnnotationStyle(type, style) });
}

function freezeArrowEndpoints({ x1, y1, x2, y2 } = {}, document) {
  if (![x1, y1, x2, y2].every(Number.isInteger)) throw new RangeError('arrow endpoints must be integer source pixels');
  if (x1 < 0 || y1 < 0 || x2 < 0 || y2 < 0 || x1 > document.imageWidth || x2 > document.imageWidth || y1 > document.imageHeight || y2 > document.imageHeight) {
    throw new RangeError('arrow endpoints must stay within the source image bounds');
  }
  return Object.freeze({ x1, y1, x2, y2 });
}

function freezeLineEndpoints({ x1, y1, x2, y2 } = {}, document) {
  if (![x1, y1, x2, y2].every(Number.isInteger)) throw new RangeError('line endpoints must be integer source pixels');
  if (x1 < 0 || y1 < 0 || x2 < 0 || y2 < 0 || x1 > document.imageWidth || x2 > document.imageWidth || y1 > document.imageHeight || y2 > document.imageHeight) {
    throw new RangeError('line endpoints must stay within the source image bounds');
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

function freezeTextAnchor({ x, y, width, height } = {}, document) {
  if (![x, y, width, height].every(Number.isInteger)) throw new RangeError('text box must use integer source pixels');
  if (x < 0 || y < 0 || width < MIN_TEXT_BOX_WIDTH || height <= 0 || x + width > document.imageWidth || y + height > document.imageHeight) {
    throw new RangeError('text box must stay within the source image bounds and minimum width');
  }
  return Object.freeze({ x, y, width, height });
}

function textContent(text) {
  if (typeof text !== 'string' || !text.trim()) throw new RangeError('text must contain non-whitespace content');
  return text;
}

/** An absent size takes the default; a present but unsupported size is an
 * error rather than a silent snap to the default. */
function textFontSize(value) {
  if (value === undefined) return DEFAULT_TEXT_STYLE.fontSize;
  if (!isSupportedTextFontSize(value)) {
    throw new RangeError(`text fontSize must be an integer from ${MIN_TEXT_FONT_SIZE} to ${MAX_TEXT_FONT_SIZE}px`);
  }
  return value;
}

function supportedColor(value, fallback) {
  const normalized = typeof value === 'string' ? value.toLowerCase() : '';
  return ANNOTATION_COLOR_VALUES.includes(normalized) ? normalized : fallback;
}

function supportedWidth(value, fallback) {
  return isSupportedStrokeWidth(value) ? value : fallback;
}

function supportedRedactColor(value, fallback) {
  const normalized = typeof value === 'string' ? value.toLowerCase() : '';
  return REDACT_COLORS.includes(normalized) ? normalized : fallback;
}

function freezeStyle(style) {
  return Object.freeze(style);
}

function freezeAnnotation(annotation, document) {
  switch (annotation?.type) {
    case RECTANGLE_ANNOTATION_TYPE: return createRectangleAnnotation(annotation, document);
    case ELLIPSE_ANNOTATION_TYPE: return createEllipseAnnotation(annotation, document);
    case HIGHLIGHT_ANNOTATION_TYPE: return createHighlightAnnotation(annotation, document);
    case LINE_ANNOTATION_TYPE: return createLineAnnotation(annotation, document);
    case ARROW_ANNOTATION_TYPE: return createArrowAnnotation(annotation, document);
    case MARKER_ANNOTATION_TYPE: return createMarkerAnnotation(annotation, document);
    case TEXT_ANNOTATION_TYPE: return createTextAnnotation(annotation, document);
    case BLUR_ANNOTATION_TYPE: return createBlurAnnotation(annotation, document);
    case PIXELATE_ANNOTATION_TYPE: return createPixelateAnnotation(annotation, document);
    case REDACT_ANNOTATION_TYPE: return createRedactAnnotation(annotation, document);
    case FOCUS_ZOOM_ANNOTATION_TYPE: return createFocusZoomAnnotation(annotation, document);
    default: throw new RangeError(`unsupported annotation type: ${annotation?.type}`);
  }
}

/** A crop is the first document edit; null remains the pristine export fast path. */
export function isDocumentPristine(document) {
  return Boolean(document) && document.cropRect === null && document.annotations.length === 0;
}
