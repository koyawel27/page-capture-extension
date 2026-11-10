// Single coordinate boundary for the editor. All future tool commands use
// original image pixels; this module converts only at the display boundary.

import { MIN_CALLOUT_DIAMETER, MIN_FOCUS_MAGNIFICATION, MAX_FOCUS_MAGNIFICATION, MIN_TEXT_FONT_SIZE, MAX_TEXT_FONT_SIZE, withUpdatedAnnotation } from './editor-document.js';
import { MIN_TEXT_BOX_WIDTH, textBoxLayout, minimumTextBoxHeight } from './editor-text-layout.js';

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

/**
 * Text resize handles. Corners scale the typography and box together; left and
 * right change the wrapping width. Top/bottom are deliberately absent: Text
 * height is derived from its content, so a vertical-only drag has no
 * meaningful semantic effect.
 */
export const TEXT_RESIZE_HANDLES = Object.freeze(['top-left', 'top-right', 'right', 'bottom-right', 'bottom-left', 'left']);

/**
 * Resize a Text box from its immutable pointer-down geometry. The result is
 * always in the committed integer source-pixel policy (integer box and font
 * size), so the live drag preview and the released commit are identical.
 * `measure` is the caller's native text measure (Canvas in the browser); the
 * document fallback floor is always honored as well. `origin` is the
 * pointer-down point: when given, the drag is applied as a delta to the exact
 * corner/edge, so pressing anywhere on a handle (whose center is not the
 * geometric corner) and releasing without net movement is a true no-op.
 */
export function resizeTextBox(annotation, handle, point, bounds, { measure, origin } = {}) {
  if (!TEXT_RESIZE_HANDLES.includes(handle)) throw new RangeError(`unsupported text resize handle: ${handle}`);
  textBlockSize(annotation);
  const region = normalizedBounds(bounds);
  const basis = textBoxWithinRegion(annotation, region, measure);
  const target = origin ? textHandlePointFromDrag(basis, handle, point, origin) : point;
  const p = clampSourcePoint(target, region, { round: false });
  return handle === 'left' || handle === 'right'
    ? resizeTextWidth(annotation, basis, handle, p, region, measure)
    : scaleTextBox(annotation, basis, handle, p, region, measure);
}

/**
 * Moves clamp Text by its content height, so a box taller than its text (for
 * example a click-created 120px box holding one line) may extend its empty
 * space past the visible region's bottom. Resize from a basis whose empty space
 * is trimmed to the region; otherwise no candidate would ever fit.
 */
function textBoxWithinRegion(annotation, region, measure) {
  const available = region.y + region.height - annotation.y;
  if (annotation.height <= available) return annotation;
  const floor = minimumTextBoxHeight(annotation, measure);
  return floor <= available ? { ...annotation, height: Math.floor(available) } : annotation;
}

function textHandlePointFromDrag(annotation, handle, point, origin) {
  const x = handle.includes('left') ? annotation.x : handle.includes('right') ? annotation.x + annotation.width : annotation.x + annotation.width / 2;
  const y = handle.includes('top') ? annotation.y : handle.includes('bottom') ? annotation.y + annotation.height : annotation.y + annotation.height / 2;
  return { x: x + finite(point.x, 'x') - finite(origin.x, 'origin.x'), y: y + finite(point.y, 'y') - finite(origin.y, 'origin.y') };
}

function resizeTextWidth(original, annotation, handle, p, region, measure) {
  const right = annotation.x + annotation.width;
  const regionBottom = region.y + region.height;
  let width = handle === 'left'
    ? right - clamp(Math.round(p.x), region.x, right - MIN_TEXT_BOX_WIDTH)
    : clamp(Math.round(p.x), annotation.x + MIN_TEXT_BOX_WIDTH, region.x + region.width) - annotation.x;
  const heightFor = (w) => Math.max(annotation.height, minimumTextBoxHeight({ ...annotation, width: w }, measure));
  if (annotation.y + heightFor(width) > regionBottom) {
    // Narrowing would wrap lines past the visible region: keep the narrowest
    // width (between the pointer and the original) whose wrapped text still fits.
    let low = width;
    let high = Math.max(width, annotation.width);
    if (annotation.y + heightFor(high) > regionBottom) return textGeometry(original);
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (annotation.y + heightFor(mid) <= regionBottom) high = mid;
      else low = mid + 1;
    }
    width = high;
  }
  // An unchanged width is a strict no-op, even when the basis was trimmed.
  if (width === original.width) return textGeometry(original);
  return { x: handle === 'left' ? right - width : annotation.x, y: annotation.y, width, height: heightFor(width) };
}

function scaleTextBox(original, annotation, handle, p, region, measure) {
  const left = handle.includes('left');
  const top = handle.includes('top');
  const anchorX = left ? annotation.x + annotation.width : annotation.x;
  const anchorY = top ? annotation.y + annotation.height : annotation.y;
  const w0 = annotation.width;
  const h0 = annotation.height;
  const f0 = annotation.style.fontSize;
  // Project the pointer onto the box diagonal from the anchored corner so both
  // axes contribute smoothly; dragging past the anchor collapses to the minimum.
  const dx = (p.x - anchorX) * (left ? -1 : 1);
  const dy = (p.y - anchorY) * (top ? -1 : 1);
  const raw = (dx * w0 + dy * h0) / (w0 * w0 + h0 * h0);
  const availableX = left ? anchorX - region.x : region.x + region.width - anchorX;
  const availableY = top ? anchorY - region.y : region.y + region.height - anchorY;
  // Growth is limited by the text content, not by empty box space: the scaled
  // empty space below the text yields to the region before the font is blocked.
  const content0 = minimumTextBoxHeight(annotation, measure);
  const minScale = Math.min(1, Math.max(MIN_TEXT_FONT_SIZE / f0, MIN_TEXT_BOX_WIDTH / w0));
  const maxScale = Math.max(1, Math.min(MAX_TEXT_FONT_SIZE / f0, availableX / w0, availableY / content0));
  let fontSize = clamp(Math.round(f0 * clamp(raw, minScale, maxScale)), MIN_TEXT_FONT_SIZE, MAX_TEXT_FONT_SIZE);
  const geometryFor = (size) => {
    const k = size / f0;
    const style = { ...annotation.style, fontSize: size };
    // Ceil keeps every line that fit at the old size fitting at the new one.
    const width = Math.max(MIN_TEXT_BOX_WIDTH, Math.ceil(w0 * k - 1e-9));
    const floor = minimumTextBoxHeight({ ...annotation, width, style }, measure);
    const height = Math.max(floor, Math.min(Math.round(h0 * k), Math.floor(availableY)));
    return { x: left ? anchorX - width : anchorX, y: top ? anchorY - height : anchorY, width, height, style };
  };
  const fits = (r) => r.width >= MIN_TEXT_BOX_WIDTH && r.x >= region.x && r.y >= region.y
    && r.x + r.width <= region.x + region.width && r.y + r.height <= region.y + region.height;
  // Rounding or the content height floor can overshoot a bound by a pixel;
  // step back toward the original size, which is always a valid result.
  while (fontSize !== f0) {
    const candidate = geometryFor(fontSize);
    if (fits(candidate)) return candidate;
    fontSize += fontSize > f0 ? -1 : 1;
  }
  return { ...textGeometry(original), style: original.style };
}

function textGeometry(annotation) {
  return { x: annotation.x, y: annotation.y, width: annotation.width, height: annotation.height };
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
  if (annotation?.type === 'focus-zoom') {
    const source = { x: annotation.sourceX, y: annotation.sourceY, width: annotation.sourceSize, height: annotation.sourceSize };
    const callout = { x: annotation.calloutX, y: annotation.calloutY, width: annotation.calloutDiameter, height: annotation.calloutDiameter };
    const right = Math.max(source.x + source.width, callout.x + callout.width);
    const bottom = Math.max(source.y + source.height, callout.y + callout.height);
    return {
      x: Math.min(source.x, callout.x),
      y: Math.min(source.y, callout.y),
      width: right - Math.min(source.x, callout.x),
      height: bottom - Math.min(source.y, callout.y),
    };
  }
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

// ---- Multi-selection (temporary editor state; never persisted) -------------

/** True when `inner` lies entirely inside `outer` (marquee "fully encloses"). */
export function sourceRectContains(outer, inner) {
  return inner.x >= outer.x && inner.y >= outer.y
    && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
}

/** Ids of annotations whose common bounds are fully enclosed by a source rect, in paint order. */
export function annotationsEnclosedBy(annotations, rect) {
  return annotations.filter((annotation) => sourceRectContains(rect, annotationBounds(annotation))).map((annotation) => annotation.id);
}

/** Union of the common bounds of several annotations. */
export function groupBounds(annotations) {
  if (!annotations.length) return null;
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  for (const annotation of annotations) {
    const b = annotationBounds(annotation);
    minX = Math.min(minX, b.x); minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.width); maxY = Math.max(maxY, b.y + b.height);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/**
 * Clamp a group translation as ONE unit: the integer delta keeps the union of
 * every member's bounds inside the region, so no member is ever clamped (or
 * left behind) on its own and relative positions are preserved exactly.
 */
export function clampGroupDelta(annotations, delta, bounds) {
  const region = normalizedBounds(bounds);
  const union = groupBounds(annotations);
  if (!union) return { x: 0, y: 0 };
  const clampAxis = (value, low, high) => (low > high ? 0 : clamp(Math.round(finite(value, 'delta')), low, high));
  return {
    x: clampAxis(delta.x, Math.ceil(region.x - union.x), Math.floor(region.x + region.width - (union.x + union.width))) || 0,
    y: clampAxis(delta.y, Math.ceil(region.y - union.y), Math.floor(region.y + region.height - (union.y + union.height))) || 0,
  };
}

/**
 * Translate one annotation's geometry by an integer delta. Every type moves
 * as a whole: line/arrow endpoints together, a Focus Zoom's lens and callout
 * together (magnification and relationship preserved), and box/center types
 * by their origin. Style, id, number, and text content are untouched.
 */
export function translateAnnotationGeometry(annotation, delta) {
  const dx = finite(delta.x, 'delta.x');
  const dy = finite(delta.y, 'delta.y');
  switch (annotation?.type) {
    case 'arrow':
    case 'line':
      return { x1: annotation.x1 + dx, y1: annotation.y1 + dy, x2: annotation.x2 + dx, y2: annotation.y2 + dy };
    case 'focus-zoom':
      return { sourceX: annotation.sourceX + dx, sourceY: annotation.sourceY + dy, calloutX: annotation.calloutX + dx, calloutY: annotation.calloutY + dy };
    default:
      return { x: annotation.x + dx, y: annotation.y + dy };
  }
}

/**
 * One document change translating every listed annotation by the same
 * (already group-clamped) delta. A zero delta returns the same document, so
 * a no-op group gesture never reaches history. Text uses the single-move
 * commit policy: empty box space past the image bottom is trimmed while the
 * content floor is kept.
 */
export function withTranslatedAnnotations(document, ids, delta) {
  if (!document) throw new TypeError('document is required');
  if (!delta.x && !delta.y) return document;
  const members = new Set(ids);
  const image = { width: document.imageWidth, height: document.imageHeight };
  let next = document;
  for (const annotation of document.annotations) {
    if (!members.has(annotation.id)) continue;
    let changes = translateAnnotationGeometry(annotation, delta);
    if (annotation.type === 'text') changes = { ...changes, ...finalizeTextBox({ ...annotation, ...changes }, image) };
    next = withUpdatedAnnotation(next, annotation.id, changes);
  }
  return next;
}

// ---- Focus Zoom (Stage 11) -------------------------------------------------
// The lens and callout are circles represented by integer source-pixel squares.
// Magnification is derived: calloutDiameter / sourceSize. Moves and resizes
// always derive from the immutable pointer-down geometry.

const FOCUS_PLACEMENT_GAP = 12;

/** Move the source lens without touching the callout; clamped to bounds. */
export function moveFocusSource(annotation, delta, bounds) {
  const lens = moveSourceRect({ x: annotation.sourceX, y: annotation.sourceY, width: annotation.sourceSize, height: annotation.sourceSize }, delta, bounds);
  return { sourceX: lens.x, sourceY: lens.y };
}

/** Move the callout without touching the source lens; clamped to bounds. */
export function moveFocusCallout(annotation, delta, bounds) {
  const callout = moveSourceRect({ x: annotation.calloutX, y: annotation.calloutY, width: annotation.calloutDiameter, height: annotation.calloutDiameter }, delta, bounds);
  return { calloutX: callout.x, calloutY: callout.y };
}

/**
 * Resize the callout through one of the eight named handles while keeping the
 * final geometry a square (width = height = calloutDiameter). The dragged axis
 * wins; its perpendicular mirrors so no ellipse can result. The source lens is
 * never mutated here — magnification guardrails clamp the diameter instead.
 */
export function resizeFocusCallout(annotation, handle, point, bounds, { round = true } = {}) {
  if (!annotation || typeof handle !== 'string') throw new RangeError('focus zoom resize needs an annotation and handle');
  const region = normalizedBounds(bounds);
  const p = clampSourcePoint(point, region, { round });
  const left = annotation.calloutX;
  const top = annotation.calloutY;
  const right = left + annotation.calloutDiameter;
  const bottom = top + annotation.calloutDiameter;
  let nextLeft = left;
  let nextTop = top;
  let nextRight = right;
  let nextBottom = bottom;
  if (handle.includes('left')) nextLeft = Math.min(p.x, right - MIN_CALLOUT_DIAMETER);
  if (handle.includes('right')) nextRight = Math.max(p.x, left + MIN_CALLOUT_DIAMETER);
  if (handle.includes('top')) nextTop = Math.min(p.y, bottom - MIN_CALLOUT_DIAMETER);
  if (handle.includes('bottom')) nextBottom = Math.max(p.y, top + MIN_CALLOUT_DIAMETER);

  // Square normalization from the bounding box of the moved edges.
  const x0 = Math.round(Math.min(nextLeft, nextRight));
  const y0 = Math.round(Math.min(nextTop, nextBottom));
  const side = Math.max(MIN_CALLOUT_DIAMETER, Math.round(Math.max(nextRight - nextLeft, nextBottom - nextTop)));
  // Keep the anchored (non-dragged) corner/edge visually fixed where possible.
  let anchorX = x0;
  let anchorY = y0;
  if (handle.includes('left')) anchorX = Math.round(nextRight) - side;
  else if (!handle.includes('right')) anchorX = x0 + Math.floor((nextRight - nextLeft - side) / 2);
  if (handle.includes('top')) anchorY = Math.round(nextBottom) - side;
  else if (!handle.includes('bottom')) anchorY = y0 + Math.floor((nextBottom - nextTop - side) / 2);

  // Magnification + image-bounds guardrail on the diameter only; the source
  // lens is never mutated here.
  const maximumByMagnification = annotation.sourceSize * MAX_FOCUS_MAGNIFICATION;
  const minimumByMagnification = Math.ceil(annotation.sourceSize * MIN_FOCUS_MAGNIFICATION);
  const diameter = Math.max(
    MIN_CALLOUT_DIAMETER,
    minimumByMagnification,
    Math.min(side, maximumByMagnification),
  );
  // Bounds always win over the anchored corner once the final diameter is known.
  const calloutX = Math.min(Math.max(anchorX, region.x), Math.max(region.x, region.x + region.width - diameter));
  const calloutY = Math.min(Math.max(anchorY, region.y), Math.max(region.y, region.y + region.height - diameter));
  return {
    calloutX,
    calloutY,
    calloutDiameter: diameter,
    sourceSize: annotation.sourceSize,
    sourceX: annotation.sourceX,
    sourceY: annotation.sourceY,
  };
}

/**
 * Deterministic callout auto-placement for creation at default magnification.
 * Preference order: right → left → below → above → bottom-right fallback.
 * Every candidate keeps the whole square inside bounds.
 */
export function placeFocusZoomCallout(sourceRect, magnification, bounds) {
  if (!sourceRect || ![sourceRect.x, sourceRect.y, sourceRect.width].every(Number.isInteger)) {
    throw new RangeError('sourceRect must be an integer source rect');
  }
  if (!(magnification > 0)) throw new RangeError('magnification must be > 0');
  const region = normalizedBounds(bounds);
  const diameter = focusZoomCalloutDiameterForSourceSize(sourceRect.width, magnification);
  const centerVertical = sourceRect.y + Math.round((sourceRect.height - diameter) / 2);
  const centerHorizontal = sourceRect.x + Math.round((sourceRect.width - diameter) / 2);
  const candidates = [
    { x: sourceRect.x + sourceRect.width + FOCUS_PLACEMENT_GAP, y: centerVertical },
    { x: sourceRect.x - FOCUS_PLACEMENT_GAP - diameter, y: centerVertical },
    { x: centerHorizontal, y: sourceRect.y + sourceRect.height + FOCUS_PLACEMENT_GAP },
    { x: centerHorizontal, y: sourceRect.y - FOCUS_PLACEMENT_GAP - diameter },
  ];
  for (const candidate of candidates) {
    if (candidate.x >= region.x && candidate.x + diameter <= region.x + region.width && candidate.y >= region.y && candidate.y + diameter <= region.y + region.height) {
      return { calloutX: candidate.x, calloutY: candidate.y, calloutDiameter: diameter };
    }
  }
  return {
    calloutX: Math.max(region.x, region.x + region.width - diameter),
    calloutY: Math.max(region.y, region.y + region.height - diameter),
    calloutDiameter: diameter,
  };
}

/** Default-magnification diameter for a source size, honoring the global minimum. */
export function focusZoomCalloutDiameterForSourceSize(sourceSize, magnification) {
  return Math.max(MIN_CALLOUT_DIAMETER, Math.round(sourceSize * magnification));
}

/**
 * Derived source↔callout connector segment for one Focus Zoom: the straight
 * line between the nearest points on the two circle circumferences along the
 * center line. This is presentation-only geometry — never stored in the
 * document; callers derive it from committed or live lens/callout squares on
 * every render. Returns null when the circles touch, overlap, or share a
 * center, because a meaningful exterior segment no longer exists there.
 */
const CONNECTOR_TOUCH_EPSILON = 0.5;

export function focusZoomConnectorSegment(annotation) {
  if (!annotation) return null;
  const sourceRadius = annotation.sourceSize / 2;
  const calloutRadius = annotation.calloutDiameter / 2;
  if (!(sourceRadius > 0) || !(calloutRadius > 0)) return null;
  const sx = annotation.sourceX + sourceRadius;
  const sy = annotation.sourceY + sourceRadius;
  const cx = annotation.calloutX + calloutRadius;
  const cy = annotation.calloutY + calloutRadius;
  const dx = cx - sx;
  const dy = cy - sy;
  const distance = Math.hypot(dx, dy);
  if (distance <= sourceRadius + calloutRadius + CONNECTOR_TOUCH_EPSILON) return null;
  const ux = dx / distance;
  const uy = dy / distance;
  return {
    x1: sx + ux * sourceRadius,
    y1: sy + uy * sourceRadius,
    x2: cx - ux * calloutRadius,
    y2: cy - uy * calloutRadius,
  };
}

/**
 * Normalize a two-point drag into an integer square source lens. The dominant
 * extent wins and anchors at the drag origin, so all four drag directions are
 * supported with one deterministic rule. Tiny gestures collapse to zero-size
 * and are rejected by the caller as click-like.
 */
export function normalizeFocusSourceSquare(start, end, bounds) {
  const region = normalizedBounds(bounds);
  const a = clampSourcePoint(start, region);
  const b = clampSourcePoint(end, region);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const extent = Math.abs(dx) >= Math.abs(dy) ? Math.abs(dx) : Math.abs(dy);
  const x = dragSign(dx) < 0 ? a.x - extent : a.x;
  const y = dragSign(dy) < 0 ? a.y - extent : a.y;
  return { x: Math.round(x), y: Math.round(y), width: extent, height: extent };
}

function dragSign(delta) {
  return delta === 0 ? 1 : Math.sign(delta);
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
