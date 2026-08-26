// Session-only creation preferences. This module intentionally never imports
// history or document state: changing these values cannot make a screenshot
// edited, mutate an existing annotation, or add a history entry.

import {
  RECTANGLE_ANNOTATION_TYPE,
  ELLIPSE_ANNOTATION_TYPE,
  LINE_ANNOTATION_TYPE,
  ARROW_ANNOTATION_TYPE,
  HIGHLIGHT_ANNOTATION_TYPE,
  MARKER_ANNOTATION_TYPE,
  TEXT_ANNOTATION_TYPE,
  BLUR_ANNOTATION_TYPE,
  PIXELATE_ANNOTATION_TYPE,
  REDACT_ANNOTATION_TYPE,
  FOCUS_ZOOM_ANNOTATION_TYPE,
  DEFAULT_RECTANGLE_STYLE,
  DEFAULT_ELLIPSE_STYLE,
  DEFAULT_LINE_STYLE,
  DEFAULT_ARROW_STYLE,
  DEFAULT_HIGHLIGHT_STYLE,
  DEFAULT_MARKER_STYLE,
  DEFAULT_TEXT_STYLE,
  DEFAULT_BLUR_STYLE,
  DEFAULT_PIXELATE_STYLE,
  DEFAULT_REDACT_STYLE,
  DEFAULT_FOCUS_ZOOM_STYLE,
  normalizeAnnotationStyle,
} from './editor-document.js';

export const STYLEABLE_ANNOTATION_TYPES = Object.freeze([
  RECTANGLE_ANNOTATION_TYPE,
  ELLIPSE_ANNOTATION_TYPE,
  LINE_ANNOTATION_TYPE,
  ARROW_ANNOTATION_TYPE,
  HIGHLIGHT_ANNOTATION_TYPE,
  MARKER_ANNOTATION_TYPE,
  TEXT_ANNOTATION_TYPE,
  BLUR_ANNOTATION_TYPE,
  PIXELATE_ANNOTATION_TYPE,
  REDACT_ANNOTATION_TYPE,
  FOCUS_ZOOM_ANNOTATION_TYPE,
]);

const DEFAULTS = Object.freeze({
  [RECTANGLE_ANNOTATION_TYPE]: DEFAULT_RECTANGLE_STYLE,
  [ELLIPSE_ANNOTATION_TYPE]: DEFAULT_ELLIPSE_STYLE,
  [LINE_ANNOTATION_TYPE]: DEFAULT_LINE_STYLE,
  [ARROW_ANNOTATION_TYPE]: DEFAULT_ARROW_STYLE,
  [HIGHLIGHT_ANNOTATION_TYPE]: DEFAULT_HIGHLIGHT_STYLE,
  [MARKER_ANNOTATION_TYPE]: DEFAULT_MARKER_STYLE,
  [TEXT_ANNOTATION_TYPE]: DEFAULT_TEXT_STYLE,
  [BLUR_ANNOTATION_TYPE]: DEFAULT_BLUR_STYLE,
  [PIXELATE_ANNOTATION_TYPE]: DEFAULT_PIXELATE_STYLE,
  [REDACT_ANNOTATION_TYPE]: DEFAULT_REDACT_STYLE,
  [FOCUS_ZOOM_ANNOTATION_TYPE]: DEFAULT_FOCUS_ZOOM_STYLE,
});

export function createToolDefaults() {
  return Object.freeze(Object.fromEntries(STYLEABLE_ANNOTATION_TYPES.map((type) => [type, normalizeAnnotationStyle(type, DEFAULTS[type])] )));
}

export function toolDefaultFor(toolDefaults, type) {
  if (!STYLEABLE_ANNOTATION_TYPES.includes(type)) return null;
  return toolDefaults?.[type] ?? normalizeAnnotationStyle(type, DEFAULTS[type]);
}

export function withToolDefault(toolDefaults, type, changes) {
  if (!STYLEABLE_ANNOTATION_TYPES.includes(type)) throw new RangeError(`unsupported styleable tool: ${type}`);
  const current = toolDefaultFor(toolDefaults, type);
  return Object.freeze({ ...toolDefaults, [type]: normalizeAnnotationStyle(type, { ...current, ...changes }) });
}
