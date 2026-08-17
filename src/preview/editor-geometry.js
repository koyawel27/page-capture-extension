// Single coordinate boundary for the editor. All future tool commands use
// original image pixels; this module converts only at the display boundary.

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
