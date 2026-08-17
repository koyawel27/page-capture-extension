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

/** Source geometry policy: display points resolve once to nearest source pixels. */
export function sourcePointFromViewport(point, transform, bounds) {
  const imagePoint = viewportToImagePoint(point, transform);
  return {
    x: clamp(Math.round(imagePoint.x), 0, bounds.width),
    y: clamp(Math.round(imagePoint.y), 0, bounds.height),
  };
}

/** Normalize a two-point drag into a source-pixel rectangle within image bounds. */
export function normalizeCropRect(start, end, bounds) {
  const a = clampSourcePoint(start, bounds);
  const b = clampSourcePoint(end, bounds);
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) };
}

export function isCropRectValid(rect, bounds, minimumSize = 8) {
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

export function moveCropRect(rect, delta, bounds) {
  const width = rect.width;
  const height = rect.height;
  return {
    x: clamp(Math.round(rect.x + delta.x), 0, bounds.width - width),
    y: clamp(Math.round(rect.y + delta.y), 0, bounds.height - height),
    width,
    height,
  };
}

/** Resize a crop from one of the eight named handles while retaining source bounds. */
export function resizeCropRect(rect, handle, point, bounds, minimumSize = 8) {
  const p = clampSourcePoint(point, bounds);
  const right = rect.x + rect.width;
  const bottom = rect.y + rect.height;
  let left = rect.x;
  let top = rect.y;
  let nextRight = right;
  let nextBottom = bottom;

  if (handle.includes('left')) left = clamp(p.x, 0, right - minimumSize);
  if (handle.includes('right')) nextRight = clamp(p.x, rect.x + minimumSize, bounds.width);
  if (handle.includes('top')) top = clamp(p.y, 0, bottom - minimumSize);
  if (handle.includes('bottom')) nextBottom = clamp(p.y, rect.y + minimumSize, bounds.height);

  return { x: left, y: top, width: nextRight - left, height: nextBottom - top };
}

function clampSourcePoint(point, bounds) {
  if (!(bounds?.width > 0) || !(bounds?.height > 0)) throw new RangeError('image bounds must be positive');
  return {
    x: clamp(Math.round(finite(point.x, 'x')), 0, bounds.width),
    y: clamp(Math.round(finite(point.y, 'y')), 0, bounds.height),
  };
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}
