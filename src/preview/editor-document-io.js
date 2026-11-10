// Strict persistence boundary for editor documents (DECISIONS.md D041/D042).
//
// serializeEditorDocument produces a plain JSON-safe snapshot of the editor's
// immutable semantic document. parseEditorDocument rebuilds a frozen editor
// document from such a snapshot and is deliberately STRICT and NON-REPAIRING:
// a malformed or corrupt snapshot fails with a typed GuideError and the stored
// data is never clamped, moved, resized, dropped, or reinterpreted (privacy
// geometry in particular). Corruption is not a migration — known schema
// changes belong in explicit IndexedDB migrations.
//
// Validation matches the exact set of canonical document states the Phase B
// editor can legitimately produce: geometry invariants are the document-level
// creators' own rules (integer source pixels, image bounds, minimum sizes,
// canonical style sets), re-checked here and then rebuilt THROUGH those same
// creators so reconstruction cannot drift from accepted semantics. One
// exception exists by necessity: Text's creation path up-clamps its box height
// against context-dependent font metrics (Canvas in the browser, a fallback
// approximation in tests). That minimum is therefore NOT a context-independent
// invariant of stored bytes, and the parser reconstructs Text boxes with the
// freezeTextAnchor contract alone (integer, width >= MIN_TEXT_BOX_WIDTH,
// positive height, image bounds) instead of re-running the metric-dependent
// up-clamp — enforcing it here could reject legitimately committed documents.

import {
  ANNOTATION_COLOR_VALUES,
  BLUR_STRENGTHS,
  DEFAULT_HIGHLIGHT_STYLE,
  DEFAULT_MARKER_STYLE,
  DEFAULT_TEXT_STYLE,
  ELLIPSE_ANNOTATION_TYPE,
  FOCUS_ZOOM_ANNOTATION_TYPE,
  MARKER_ANNOTATION_TYPE,
  MAX_FOCUS_MAGNIFICATION,
  MIN_FOCUS_MAGNIFICATION,
  MIN_FOCUS_SOURCE_SIZE,
  MIN_CALLOUT_DIAMETER,
  MIN_RECTANGLE_SIZE,
  PIXELATE_BLOCK_SIZES,
  REDACT_ANNOTATION_TYPE,
  RECTANGLE_ANNOTATION_TYPE,
  RECTANGLE_FILL_MODES,
  isSupportedStrokeWidth,
  MIN_STROKE_WIDTH,
  MAX_STROKE_WIDTH,
  TEXT_ANNOTATION_TYPE,
  TEXT_FONT_FAMILIES,
  isSupportedTextFontSize,
  MIN_TEXT_FONT_SIZE,
  MAX_TEXT_FONT_SIZE,
  BLUR_ANNOTATION_TYPE,
  ARROW_ANNOTATION_TYPE,
  HIGHLIGHT_ANNOTATION_TYPE,
  LINE_ANNOTATION_TYPE,
  PIXELATE_ANNOTATION_TYPE,
  createEditorDocument,
  createEllipseAnnotation,
  createRectangleAnnotation,
  createLineAnnotation,
  createArrowAnnotation,
  createHighlightAnnotation,
  createMarkerAnnotation,
  createBlurAnnotation,
  createPixelateAnnotation,
  createRedactAnnotation,
  createFocusZoomAnnotation,
  markerTextColor,
  withCropRect,
} from './editor-document.js';
import { MIN_TEXT_BOX_WIDTH } from './editor-text-layout.js';
import { GuideError, GUIDE_ERROR } from '../guide/guide-domain.js';

const DOCUMENT_KEYS = ['imageWidth', 'imageHeight', 'cropRect', 'annotations'];

/** Exact canonical field sets for committed annotations, by type. */
const ANNOTATION_KEYS = Object.freeze({
  [RECTANGLE_ANNOTATION_TYPE]: ['id', 'type', 'x', 'y', 'width', 'height', 'style'],
  [ELLIPSE_ANNOTATION_TYPE]: ['id', 'type', 'x', 'y', 'width', 'height', 'style'],
  [HIGHLIGHT_ANNOTATION_TYPE]: ['id', 'type', 'x', 'y', 'width', 'height', 'style'],
  [BLUR_ANNOTATION_TYPE]: ['id', 'type', 'x', 'y', 'width', 'height', 'style'],
  [PIXELATE_ANNOTATION_TYPE]: ['id', 'type', 'x', 'y', 'width', 'height', 'style'],
  [REDACT_ANNOTATION_TYPE]: ['id', 'type', 'x', 'y', 'width', 'height', 'style'],
  [LINE_ANNOTATION_TYPE]: ['id', 'type', 'x1', 'y1', 'x2', 'y2', 'style'],
  [ARROW_ANNOTATION_TYPE]: ['id', 'type', 'x1', 'y1', 'x2', 'y2', 'style'],
  [MARKER_ANNOTATION_TYPE]: ['id', 'type', 'x', 'y', 'number', 'style'],
  [TEXT_ANNOTATION_TYPE]: ['id', 'type', 'x', 'y', 'width', 'height', 'text', 'style'],
  [FOCUS_ZOOM_ANNOTATION_TYPE]: ['id', 'type', 'sourceX', 'sourceY', 'sourceSize', 'calloutX', 'calloutY', 'calloutDiameter', 'style'],
});

const COLOR_SET = new Set(ANNOTATION_COLOR_VALUES);

function fail(detail, cause) {
  throw new GuideError(GUIDE_ERROR.INVALID_DOCUMENT, `stored editor document rejected: ${detail}`, { cause });
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasExactKeys(value, keys, label) {
  if (!isPlainObject(value)) fail(`${label} must be an object`);
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    fail(`${label} fields ${actual.join(',')} do not match the canonical schema`);
  }
}

function canonicalColor(value, label) {
  if (typeof value !== 'string' || !COLOR_SET.has(value)) fail(`${label} ${JSON.stringify(value)} is not a canonical palette color`);
  return value;
}

function canonicalWidth(value, label) {
  if (!isSupportedStrokeWidth(value)) fail(`${label} ${JSON.stringify(value)} is not a canonical stroke width (integer ${MIN_STROKE_WIDTH}-${MAX_STROKE_WIDTH}px)`);
  return value;
}

/** Strict per-type style validation: exact keys, canonical values, no fallback. */
function strictValidateStyle(type, style) {
  hasExactKeys(style, {
    [RECTANGLE_ANNOTATION_TYPE]: ['strokeColor', 'fillMode', 'fillColor', 'strokeWidth'],
    [ELLIPSE_ANNOTATION_TYPE]: ['strokeColor', 'fillMode', 'fillColor', 'strokeWidth'],
    [LINE_ANNOTATION_TYPE]: ['color', 'strokeWidth'],
    [ARROW_ANNOTATION_TYPE]: ['color', 'strokeWidth'],
    [HIGHLIGHT_ANNOTATION_TYPE]: ['color', 'opacity'],
    [MARKER_ANNOTATION_TYPE]: ['radius', 'color', 'text'],
    [TEXT_ANNOTATION_TYPE]: ['fontFamily', 'fontSize', 'lineHeight', 'fontWeight', 'color'],
    [BLUR_ANNOTATION_TYPE]: ['strength'],
    [PIXELATE_ANNOTATION_TYPE]: ['blockSize'],
    [REDACT_ANNOTATION_TYPE]: ['color'],
    [FOCUS_ZOOM_ANNOTATION_TYPE]: ['borderColor', 'strokeWidth'],
  }[type], `${type} style`);
  switch (type) {
    case RECTANGLE_ANNOTATION_TYPE:
    case ELLIPSE_ANNOTATION_TYPE:
      canonicalColor(style.strokeColor, `${type} strokeColor`);
      if (!RECTANGLE_FILL_MODES.includes(style.fillMode)) fail(`${type} fillMode ${JSON.stringify(style.fillMode)} is not canonical`);
      canonicalColor(style.fillColor, `${type} fillColor`);
      canonicalWidth(style.strokeWidth, `${type} strokeWidth`);
      return;
    case LINE_ANNOTATION_TYPE:
    case ARROW_ANNOTATION_TYPE:
      canonicalColor(style.color, `${type} color`);
      canonicalWidth(style.strokeWidth, `${type} strokeWidth`);
      return;
    case HIGHLIGHT_ANNOTATION_TYPE:
      canonicalColor(style.color, 'highlight color');
      if (style.opacity !== DEFAULT_HIGHLIGHT_STYLE.opacity) fail('highlight opacity is not the fixed canonical alpha');
      return;
    case MARKER_ANNOTATION_TYPE:
      if (style.radius !== DEFAULT_MARKER_STYLE.radius) fail('marker radius is not the fixed canonical radius');
      canonicalColor(style.color, 'marker color');
      if (style.text !== markerTextColor(style.color)) fail('marker text color does not match the deterministic contrast rule');
      return;
    case TEXT_ANNOTATION_TYPE:
      if (!TEXT_FONT_FAMILIES.includes(style.fontFamily)) fail(`text fontFamily ${JSON.stringify(style.fontFamily)} is not canonical`);
      if (!isSupportedTextFontSize(style.fontSize)) fail(`text fontSize ${JSON.stringify(style.fontSize)} is not canonical (integer ${MIN_TEXT_FONT_SIZE}-${MAX_TEXT_FONT_SIZE}px)`);
      if (style.lineHeight !== DEFAULT_TEXT_STYLE.lineHeight) fail('text lineHeight is not the fixed canonical value');
      if (style.fontWeight !== DEFAULT_TEXT_STYLE.fontWeight) fail('text fontWeight is not the fixed canonical value');
      canonicalColor(style.color, 'text color');
      return;
    case BLUR_ANNOTATION_TYPE:
      if (!BLUR_STRENGTHS.includes(style.strength)) fail(`blur strength ${JSON.stringify(style.strength)} is not canonical`);
      return;
    case PIXELATE_ANNOTATION_TYPE:
      if (!PIXELATE_BLOCK_SIZES.includes(style.blockSize)) fail(`pixelate blockSize ${JSON.stringify(style.blockSize)} is not canonical`);
      return;
    case REDACT_ANNOTATION_TYPE:
      if (style.color !== '#000000' && style.color !== '#ffffff') fail(`redact color ${JSON.stringify(style.color)} is not canonical`);
      return;
    case FOCUS_ZOOM_ANNOTATION_TYPE:
      canonicalColor(style.borderColor, 'focus zoom borderColor');
      canonicalWidth(style.strokeWidth, 'focus zoom strokeWidth');
      return;
    default:
      fail(`unsupported annotation type ${JSON.stringify(type)}`);
  }
}

/** Shared strict rectangle/endpoint geometry checks mirroring the creators. */
function strictRect(annotation, doc, label) {
  const { x, y, width, height } = annotation;
  if (![x, y, width, height].every(Number.isInteger) || x < 0 || y < 0 || width <= 0 || height <= 0) {
    fail(`${label} must use non-negative integer origin and positive integer size`);
  }
  if (width < MIN_RECTANGLE_SIZE || height < MIN_RECTANGLE_SIZE) {
    fail(`${label} is smaller than the ${MIN_RECTANGLE_SIZE}px committed minimum`);
  }
  if (x + width > doc.imageWidth || y + height > doc.imageHeight) fail(`${label} escapes the source image bounds`);
}

function strictEndpoints(annotation, doc, label) {
  const { x1, y1, x2, y2 } = annotation;
  if (![x1, y1, x2, y2].every(Number.isInteger)) fail(`${label} endpoints must be integer source pixels`);
  if (x1 < 0 || y1 < 0 || x2 < 0 || y2 < 0 || x1 > doc.imageWidth || x2 > doc.imageWidth || y1 > doc.imageHeight || y2 > doc.imageHeight) {
    fail(`${label} endpoints escape the source image bounds`);
  }
}

/** Validate one annotation against its canonical schema (no mutation). */
function strictValidateAnnotation(annotation, doc) {
  if (!isPlainObject(annotation)) fail('annotation must be an object');
  const keys = ANNOTATION_KEYS[annotation.type];
  if (!keys) fail(`unsupported annotation type ${JSON.stringify(annotation?.type)}`);
  hasExactKeys(annotation, keys, `annotation ${JSON.stringify(annotation.id ?? null)}`);
  if (typeof annotation.id !== 'string' || !annotation.id.trim()) fail('annotation id must be a non-empty string');
  strictValidateStyle(annotation.type, annotation.style);
  switch (annotation.type) {
    case RECTANGLE_ANNOTATION_TYPE:
    case ELLIPSE_ANNOTATION_TYPE:
    case HIGHLIGHT_ANNOTATION_TYPE:
    case BLUR_ANNOTATION_TYPE:
    case PIXELATE_ANNOTATION_TYPE:
    case REDACT_ANNOTATION_TYPE:
      strictRect(annotation, doc, annotation.type);
      return annotation;
    case LINE_ANNOTATION_TYPE:
    case ARROW_ANNOTATION_TYPE:
      strictEndpoints(annotation, doc, annotation.type);
      return annotation;
    case MARKER_ANNOTATION_TYPE:
      if (!Number.isInteger(annotation.number) || annotation.number < 1) fail('marker number must be a positive integer');
      if (![annotation.x, annotation.y].every(Number.isInteger)) fail('marker center must use integer source pixels');
      if (annotation.x - annotation.style.radius < 0 || annotation.y - annotation.style.radius < 0 ||
          annotation.x + annotation.style.radius > doc.imageWidth || annotation.y + annotation.style.radius > doc.imageHeight) {
        fail('marker escapes the source image bounds');
      }
      return annotation;
    case TEXT_ANNOTATION_TYPE: {
      const { x, y, width, height } = annotation;
      if (![x, y, width, height].every(Number.isInteger)) fail('text box must use integer source pixels');
      if (typeof annotation.text !== 'string' || !annotation.text.trim()) fail('text content must be a non-whitespace string');
      if (x < 0 || y < 0 || width < MIN_TEXT_BOX_WIDTH || height <= 0 || x + width > doc.imageWidth || y + height > doc.imageHeight) {
        fail('text box escapes the source image bounds or minimum width');
      }
      // Reconstructed without the metric-dependent creation up-clamp: see the
      // module comment. The committed height was validated by the editor at
      // commit time against its own font metrics.
      return Object.freeze({
        id: annotation.id,
        type: TEXT_ANNOTATION_TYPE,
        x, y, width, height,
        text: annotation.text,
        style: Object.freeze({ ...annotation.style }),
      });
    }
    case FOCUS_ZOOM_ANNOTATION_TYPE: {
      const { sourceX, sourceY, sourceSize, calloutX, calloutY, calloutDiameter } = annotation;
      if (![sourceX, sourceY, sourceSize, calloutX, calloutY, calloutDiameter].every(Number.isInteger)) {
        fail('focus zoom squares must use integer source pixels');
      }
      if (sourceX < 0 || sourceY < 0 || sourceSize < MIN_FOCUS_SOURCE_SIZE ||
          sourceX + sourceSize > doc.imageWidth || sourceY + sourceSize > doc.imageHeight) {
        fail('focus zoom source lens escapes the source image bounds or minimum size');
      }
      if (calloutX < 0 || calloutY < 0 || calloutDiameter < MIN_CALLOUT_DIAMETER ||
          calloutX + calloutDiameter > doc.imageWidth || calloutY + calloutDiameter > doc.imageHeight) {
        fail('focus zoom callout escapes the source image bounds or minimum size');
      }
      const magnification = calloutDiameter / sourceSize;
      if (magnification < MIN_FOCUS_MAGNIFICATION || magnification > MAX_FOCUS_MAGNIFICATION) {
        fail(`focus zoom magnification ${magnification} is outside the canonical range`);
      }
      return annotation;
    }
    default:
      fail(`unsupported annotation type ${JSON.stringify(annotation.type)}`);
  }
}

function rebuildAnnotation(validated, doc) {
  // The strict pre-checks above guarantee every value the creators normalize
  // is already canonical, so creator output is identical to the stored object
  // (no silent style fallback can occur). Text is reconstructed directly: the
  // creator's height up-clamp is metric-dependent and would be a repair.
  switch (validated.type) {
    case RECTANGLE_ANNOTATION_TYPE: return createRectangleAnnotation(validated, doc);
    case ELLIPSE_ANNOTATION_TYPE: return createEllipseAnnotation(validated, doc);
    case LINE_ANNOTATION_TYPE: return createLineAnnotation(validated, doc);
    case ARROW_ANNOTATION_TYPE: return createArrowAnnotation(validated, doc);
    case HIGHLIGHT_ANNOTATION_TYPE: return createHighlightAnnotation(validated, doc);
    case MARKER_ANNOTATION_TYPE: return createMarkerAnnotation(validated, doc);
    case TEXT_ANNOTATION_TYPE: return validated;
    case BLUR_ANNOTATION_TYPE: return createBlurAnnotation(validated, doc);
    case PIXELATE_ANNOTATION_TYPE: return createPixelateAnnotation(validated, doc);
    case REDACT_ANNOTATION_TYPE: return createRedactAnnotation(validated, doc);
    case FOCUS_ZOOM_ANNOTATION_TYPE: return createFocusZoomAnnotation(validated, doc);
    default: fail(`unsupported annotation type ${JSON.stringify(validated.type)}`);
  }
}

/**
 * Serialize the editor's current immutable document into a plain JSON-safe
 * snapshot suitable for IndexedDB persistence.
 */
export function serializeEditorDocument(document) {
  if (!isPlainObject(document)) throw new GuideError(GUIDE_ERROR.INVALID_DOCUMENT, 'editor document is required');
  if (!Number.isInteger(document.imageWidth) || document.imageWidth <= 0 ||
      !Number.isInteger(document.imageHeight) || document.imageHeight <= 0 ||
      document.cropRect === undefined || !Array.isArray(document.annotations)) {
    throw new GuideError(GUIDE_ERROR.INVALID_DOCUMENT, 'editor document does not match the canonical schema');
  }
  return {
    imageWidth: document.imageWidth,
    imageHeight: document.imageHeight,
    cropRect: document.cropRect ? { ...document.cropRect } : null,
    annotations: document.annotations.map((annotation) => ({ ...annotation, style: { ...annotation.style } })),
  };
}

/**
 * Strictly parse a stored snapshot back into a frozen editor document.
 *
 * @param {object} serialized the stored snapshot
 * @param {{imageWidth:number, imageHeight:number}} expectedImageMetadata the
 *   persisted source dimensions the document must match exactly
 * @returns {object} a frozen editor document (same shape the editor uses)
 */
export function parseEditorDocument(serialized, expectedImageMetadata) {
  try {
    hasExactKeys(serialized, DOCUMENT_KEYS, 'document');
    const { imageWidth, imageHeight } = serialized;
    if (!Number.isInteger(imageWidth) || imageWidth <= 0 || !Number.isInteger(imageHeight) || imageHeight <= 0) {
      fail('image dimensions must be positive integers');
    }
    if (expectedImageMetadata &&
        (expectedImageMetadata.imageWidth !== imageWidth || expectedImageMetadata.imageHeight !== imageHeight)) {
      fail('stored image dimensions do not match the saved screenshot');
    }
    let doc = createEditorDocument({ imageWidth, imageHeight });
    if (serialized.cropRect !== null) {
      hasExactKeys(serialized.cropRect, ['x', 'y', 'width', 'height'], 'cropRect');
      doc = withCropRect(doc, serialized.cropRect); // strict: throws outside bounds / non-integer
    }
    if (!Array.isArray(serialized.annotations)) fail('annotations must be an array');
    // Annotations are rebuilt directly instead of through withAddedAnnotation:
    // that helper re-freezes via the creators, whose Text path carries the
    // metric-dependent height up-clamp this parser must not perform. Duplicate
    // ids remain rejected, matching the editor's own document invariants.
    const annotations = [];
    const seenIds = new Set();
    for (const raw of serialized.annotations) {
      const rebuilt = rebuildAnnotation(strictValidateAnnotation(raw, doc), doc);
      if (seenIds.has(rebuilt.id)) fail(`duplicate annotation id: ${rebuilt.id}`);
      seenIds.add(rebuilt.id);
      annotations.push(rebuilt);
    }
    doc = Object.freeze({ ...doc, annotations: Object.freeze(annotations) });
    return doc;
  } catch (error) {
    if (error instanceof GuideError && error.code === GUIDE_ERROR.INVALID_DOCUMENT) throw error;
    // Creator/geometry RangeErrors and malformed containers all surface as one
    // typed corruption error; the caller keeps the stored record untouched.
    throw error instanceof GuideError
      ? error
      : new GuideError(GUIDE_ERROR.INVALID_DOCUMENT, `stored editor document rejected: ${error?.message ?? error}`, { cause: error });
  }
}
