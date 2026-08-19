// Single coordinate boundary for the editor. All future tool commands use
// original image pixels; this module converts only at the display boundary.

import { MIN_TEXT_BOX_WIDTH, textBoxLayout } from './editor-text-layout.js';

function finite(value, name) {
  if (!Number.isFinite(value)) throw new RangeError(`${name} must be finite`);
  return value;
}

export function createImageViewportTransform({ zoom, offsetX = 0, offsetY = 0 }) {
  if (!(zoom > 0) || !Number.isFinite(zoom)) throw new RangeError('zoom must be > 0');
  return Object.freeze({ zoom, offsetX: finite(offsetX, 'offsetX'), offsetY: finite(offsetY, 'offsetY') });
}

export function imageToViewportPoint({ x, y }, transform) {
  return {
    x: finite(x, 'x') * transform.zoom + transform.offsetX,
    y: finite(y, 'y') * transform.zoom + transform.offsetY,
  };
}

export function viewportToImagePoint({ x, y }, transform) {
  return {
    x: (finite(x, 'x') - transform.offsetX) / transform.zoom,
    y: (finite(y, 'y') - transform.offsetY) / transform.zoom,
  };
}

export function imageRectToViewport({ x, y, width, height }, transform) {
  if (!(width >= 0) || !(height >= 0)) throw new RangeError('width and height must be >= 0');
  const origin = imageToViewportPoint({ x, y }, transform);
  return { x: origin.x, y: origin.y, width: width * transform.zoom, height: height * transform.zoom };
}

/**
 * Convert a display point into source coordinates. Persisted document geometry
 * uses rounded source pixels; live interaction drafts may retain fractions.
 */
export function sourcePointFromViewport(point, transform, bounds, { round = true } = {}) {
  const imagePoint = viewportToImagePoint(point, transform);
  return clampSourcePoint(imagePoint, bounds, { round });
}

/** Normalize a two-point drag into a source-pixel rectangle within image bounds. */
export function normalizeSourceRect(start, end, bounds, { round = true } = {}) {
  const a = clampSourcePoint(start, bounds, { round });
  const b = clampSourcePoint(end, bounds, { round });
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) };
}

export function normalizeCropRect(start, end, bounds) {
  return normalizeSourceRect(start, end, bounds);
}

/** Finalize a live rectangle into the document's integer source-pixel policy. */
export function finalizeSourceRect(rect, bounds) {
  return normalizeSourceRect(
    { x: rect.x, y: rect.y },
    { x: rect.x + rect.width, y: rect.y + rect.height },
    bounds,
  );
}

export function isSourceRectValid(rect, bounds, minimumSize = 8) {
  return Boolean(
    rect &&
      [rect.x, rect.y, rect.width, rect.height].every(Number.isInteger) &&
      rect.x >= 0 &&
      rect.y >= 0 &&
      rect.width >= minimumSize &&
      rect.height >= minimumSize &&
      rect.x + rect.width <= bounds.width &&
      rect.y + rect.height <= bounds.height,
  );
}

export function isCropRectValid(rect, bounds, minimumSize = 8) {
  return isSourceRectValid(rect, bounds, minimumSize);
}

export function moveSourceRect(rect, delta, bounds, { round = true } = {}) {
  const region = normalizedBounds(bounds);
  const width = rect.width;
  const height = rect.height;
  return {
    x: clamp(round ? Math.round(rect.x + delta.x) : rect.x + delta.x, region.x, region.x + region.width - width),
    y: clamp(round ? Math.round(rect.y + delta.y) : rect.y + delta.y, region.y, region.y + region.height - height),
    width,
    height,
  };
}

export function moveCropRect(rect, delta, bounds) {
  return moveSourceRect(rect, delta, bounds);
}

/** Resize a crop from one of the eight named handles while retaining source bounds. */
export function resizeSourceRect(rect, handle, point, bounds, minimumSize = 8, { round = true } = {}) {
  const region = normalizedBounds(bounds);
  const p = clampSourcePoint(point, region, { round });
  const right = rect.x + rect.width;
  const bottom = rect.y + rect.height;
  let left = rect.x;
  let top = rect.y;
  let nextRight = right;
  let nextBottom = bottom;

  if (handle.includes('left')) left = clamp(p.x, region.x, right - minimumSize);
  if (handle.includes('right')) nextRight = clamp(p.x, rect.x + minimumSize, region.x + region.width);
  if (handle.includes('top')) top = clamp(p.y, region.y, bottom - minimumSize);
  if (handle.includes('bottom')) nextBottom = clamp(p.y, rect.y + minimumSize, region.y + region.height);

  return { x: left, y: top, width: nextRight - left, height: nextBottom - top };
}

export function resizeCropRect(rect, handle, point, bounds, minimumSize = 8) {
  return resizeSourceRect(rect, handle, point, bounds, minimumSize);
}

/** Translate an Arrow without allowing either endpoint to leave the active source region. */
export function moveArrow(annotation, delta, bounds, { round = true } = {}) {
  const region = normalizedBounds(bounds);
  const dx = finite(delta.x, 'delta.x');
  const dy = finite(delta.y, 'delta.y');
  const minX = Math.min(annotation.x1, annotation.x2);
  const maxX = Math.max(annotation.x1, annotation.x2);
  const minY = Math.min(annotation.y1, annotation.y2);
  const maxY = Math.max(annotation.y1, annotation.y2);
  const nextDx = clamp(round ? Math.round(dx) : dx, region.x - minX, region.x + region.width - maxX);
  const nextDy = clamp(round ? Math.round(dy) : dy, region.y - minY, region.y + region.height - maxY);
  return { x1: annotation.x1 + nextDx, y1: annotation.y1 + nextDy, x2: annotation.x2 + nextDx, y2: annotation.y2 + nextDy };
}

/** Straight Line uses the same immutable endpoint translation semantics as Arrow. */
export function moveLine(annotation, delta, bounds, { round = true } = {}) {
  return moveArrow(annotation, delta, bounds, { round });
}

/** Move one Arrow endpoint while preserving the other endpoint exactly. */
export function moveArrowEndpoint(annotation, endpoint, point, bounds, { round = true } = {}) {
  if (endpoint !== 'start' && endpoint !== 'end') throw new RangeError(`unsupported arrow endpoint: ${endpoint}`);
  const p = clampSourcePoint(point, bounds, { round });
  return endpoint === 'start'
    ? { x1: p.x, y1: p.y, x2: annotation.x2, y2: annotation.y2 }
    : { x1: annotation.x1, y1: annotation.y1, x2: p.x, y2: p.y };
}

/** Move one Line endpoint while preserving the other endpoint exactly. */
export function moveLineEndpoint(annotation, endpoint, point, bounds, { round = true } = {}) {
  return moveArrowEndpoint(annotation, endpoint, point, bounds, { round });
}

/** Finalize a fractional Arrow draft under the persisted integer source-pixel policy. */
export function finalizeArrow(annotation, bounds) {
  const start = clampSourcePoint({ x: annotation.x1, y: annotation.y1 }, bounds);
  const end = clampSourcePoint({ x: annotation.x2, y: annotation.y2 }, bounds);
  return { x1: start.x, y1: start.y, x2: end.x, y2: end.y };
}

/** Finalize a fractional Line draft under the persisted integer source-pixel policy. */
export function finalizeLine(annotation, bounds) {
  return finalizeArrow(annotation, bounds);
}

export function isArrowValid(annotation, bounds, minimumLength = 8) {
  return Boolean(
    annotation &&
      [annotation.x1, annotation.y1, annotation.x2, annotation.y2].every(Number.isInteger) &&
      annotation.x1 >= 0 && annotation.x1 <= bounds.width && annotation.x2 >= 0 && annotation.x2 <= bounds.width &&
      annotation.y1 >= 0 && annotation.y1 <= bounds.height && annotation.y2 >= 0 && annotation.y2 <= bounds.height &&
      Math.hypot(annotation.x2 - annotation.x1, annotation.y2 - annotation.y1) >= minimumLength,
  );
}

export function isLineValid(annotation, bounds, minimumLength = 8) {
  return isArrowValid(annotation, bounds, minimumLength);
}

/** Clamp a marker's center so its fixed source-pixel radius remains visible. */
export function clampMarkerCenter(point, radius, bounds, { round = true } = {}) {
  if (!(radius > 0) || !Number.isFinite(radius)) throw new RangeError('marker radius must be > 0');
  const region = normalizedBounds(bounds);
  if (region.width < radius * 2 || region.height < radius * 2) throw new RangeError('bounds are too small for marker radius');
  const p = clampSourcePoint(point, region, { round });
  return {
    x: clamp(p.x, region.x + radius, region.x + region.width - radius),
    y: clamp(p.y, region.y + radius, region.y + region.height - radius),
  };
}

export function moveMarker(annotation, delta, bounds, { round = true } = {}) {
  const center = clampMarkerCenter({ x: annotation.x + finite(delta.x, 'delta.x'), y: annotation.y + finite(delta.y, 'delta.y') }, annotation.style.radius, bounds, { round });
  return { x: center.x, y: center.y };
}

/** Text dimensions are deliberately approximate for hit-testing and movement bounds.
 * Preview and export typography use the exact shared semantic font values. */
export function textBlockSize(annotation) {
  const style = annotation?.style;
  if (!style || !(style.fontSize > 0) || !(style.lineHeight > 0) || typeof annotation.text !== 'string') {
    throw new RangeError('text annotation must include semantic typography');
  }
  if (!(annotation.width >= MIN_TEXT_BOX_WIDTH)) throw new RangeError('text annotation must include a minimum semantic box width');
  const layout = textBoxLayout(annotation);
  return { width: layout.width, height: layout.height };
}

/** Keep a text anchor in the active source region without trying to model exact glyph metrics. */
export function clampTextAnchor(annotation, bounds, { round = true } = {}) {
  const region = normalizedBounds(bounds);
  const width = annotation.width;
  const x = finite(annotation.x, 'x');
  const y = finite(annotation.y, 'y');
  const maxX = region.x + Math.max(0, region.width - width);
  const maxY = region.y + Math.max(0, region.height - textBlockSize(annotation).height);
  return {
    x: clamp(round ? Math.round(x) : x, region.x, maxX),
    y: clamp(round ? Math.round(y) : y, region.y, maxY),
  };
}

/** Resize a Text box horizontally while preserving its source-pixel auto height. */
export function resizeTextBox(annotation, handle, point, bounds, { round = true } = {}) {
  const supported = ['top-left', 'top', 'top-right', 'right', 'bottom-right', 'bottom', 'bottom-left', 'left'];
  if (!supported.includes(handle)) throw new RangeError(`unsupported text resize handle: ${handle}`);
  const candidate = resizeSourceRect(annotation, handle, point, bounds, MIN_TEXT_BOX_WIDTH, { round });
  const minimumHeight = Math.ceil(textBoxLayout({ ...annotation, ...candidate }).height);
  if (candidate.height >= minimumHeight) return candidate;
  if (handle.includes('top')) return { ...candidate, y: annotation.y + annotation.height - minimumHeight, height: minimumHeight };
  return { ...candidate, height: minimumHeight };
}

export function finalizeTextBox(annotation, bounds) {
  const width = Math.max(MIN_TEXT_BOX_WIDTH, Math.round(annotation.width));
  const minimumHeight = Math.ceil(textBoxLayout({ ...annotation, width }).height);
  const height = Math.max(minimumHeight, Math.round(annotation.height ?? minimumHeight));
  const rect = finalizeSourceRect({ ...annotation, width, height }, bounds);
  return { ...rect, height: Math.max(rect.height, minimumHeight) };
}

export function moveText(annotation, delta, bounds, { round = true } = {}) {
  return clampTextAnchor({
    ...annotation,
    x: annotation.x + finite(delta.x, 'delta.x'),
    y: annotation.y + finite(delta.y, 'delta.y'),
  }, bounds, { round });
}

/** Common source bounds for clipping, selection, and DOM placement. */
export function annotationBounds(annotation) {
  if (annotation?.type === 'arrow' || annotation?.type === 'line') {
    const x = Math.min(annotation.x1, annotation.x2);
    const y = Math.min(annotation.y1, annotation.y2);
    return { x, y, width: Math.max(1, Math.abs(annotation.x2 - annotation.x1)), height: Math.max(1, Math.abs(annotation.y2 - annotation.y1)) };
  }
  if (annotation?.type === 'marker') {
    const radius = annotation.style.radius;
    return { x: annotation.x - radius, y: annotation.y - radius, width: radius * 2, height: radius * 2 };
  }
  if (annotation?.type === 'text') {
    const size = textBlockSize(annotation);
    return { x: annotation.x, y: annotation.y, ...size };
  }
  return { x: annotation.x, y: annotation.y, width: annotation.width, height: annotation.height };
}

export function sourceRectsIntersect(a, b) {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

function clampSourcePoint(point, bounds, { round = true } = {}) {
  const region = normalizedBounds(bounds);
  const x = finite(point.x, 'x');
  const y = finite(point.y, 'y');
  return {
    x: clamp(round ? Math.round(x) : x, region.x, region.x + region.width),
    y: clamp(round ? Math.round(y) : y, region.y, region.y + region.height),
  };
}

function normalizedBounds(bounds) {
  if (!(bounds?.width > 0) || !(bounds?.height > 0)) throw new RangeError('image bounds must be positive');
  return { x: bounds.x ?? 0, y: bounds.y ?? 0, width: bounds.width, height: bounds.height };
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}
