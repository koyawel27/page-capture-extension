// Pure capture-planning math. No browser APIs — unit tested in Node (tests/unit).

/** Hard cap on viewport segments per capture (guards infinite-scroll pages + memory). */
export const MAX_SEGMENTS = 50;

/**
 * Chromium canvas limits. A canvas exceeding these silently fails to render or throws,
 * so we check up front and fail with a clear error instead of producing corruption.
 * See KNOWN_ISSUES.md for very-tall-page behavior.
 */
export const MAX_CANVAS_SIDE = 65535;
export const MAX_CANVAS_AREA = 268435456; // 2^28 px (16384 x 16384)

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/**
 * Scroll positions to capture for a page of `pageHeight` CSS px with a viewport of
 * `viewportHeight` CSS px, assuming the height does not change mid-capture.
 *
 * The segment captured at scroll position y covers the CSS range [y, y + viewportHeight).
 * Full-step positions tile the page from the top; if a remainder is left that a full
 * step cannot cover, one final segment is taken at maxScroll = pageHeight - viewportHeight
 * (the browser clamps; the stitcher uses the *actual* position, see capture-job.js).
 *
 * Pages no taller than the viewport produce a single segment at 0.
 */
export function scrollTargetsForPage(pageHeight, viewportHeight) {
  if (!(viewportHeight > 0)) throw new RangeError('viewportHeight must be > 0');
  if (!(pageHeight > 0)) throw new RangeError('pageHeight must be > 0');

  const targets = [];
  let y = 0;
  while (y + viewportHeight <= pageHeight + 0.5) {
    targets.push(y);
    y += viewportHeight;
  }
  if (targets.length === 0) return [0]; // page shorter than the viewport

  const coveredEnd = y; // last pushed target + one viewport
  const remainder = pageHeight - coveredEnd;
  if (remainder > 0.5) {
    targets.push(Math.max(0, pageHeight - viewportHeight));
  }
  return targets;
}

/** Estimated segment count for progress display (page may grow while capturing). */
export function estimateSegmentCount(pageHeight, viewportHeight) {
  if (!(viewportHeight > 0)) return 1;
  return Math.max(1, Math.ceil(pageHeight / viewportHeight));
}

/**
 * Total output canvas size in device pixels.
 * `scale` is derived from the first captured segment (see DECISIONS.md D007):
 * scale = segmentBitmapHeight / viewportHeightCss. Width comes from the segment
 * bitmap directly so there is no horizontal resampling; height maps the covered
 * CSS height through the same scale.
 */
export function planCanvasSize({ coveredHeightCss, scale, bitmapWidth }) {
  if (!(scale > 0)) throw new RangeError('scale must be > 0');
  if (!(coveredHeightCss > 0)) throw new RangeError('coveredHeightCss must be > 0');
  if (!(bitmapWidth > 0)) throw new RangeError('bitmapWidth must be > 0');
  return {
    width: Math.round(bitmapWidth),
    height: Math.round(coveredHeightCss * scale),
  };
}

/**
 * Maps the page's CSS content viewport onto the pixel width of a captured tab
 * bitmap. `captureVisibleTab` can include a classic root-scrollbar gutter even
 * though page content ends at documentElement.clientWidth. The bitmap's
 * CSS-equivalent width is checked first, so an implementation that has already
 * excluded the scrollbar is never cropped. Mapping through the actual bitmap
 * width avoids assuming devicePixelRatio or a browser zoom factor.
 *
 * `contentViewportLeftCss` is normally zero. It permits the same calculation to
 * trim a root scrollbar rendered on the left (for example an RTL/UA placement)
 * without ever discarding the page's right edge.
 */
export function planContentBitmapRect({
  bitmapWidth,
  scale,
  captureViewportWidthCss,
  contentViewportWidthCss,
  contentViewportLeftCss = 0,
}) {
  if (!(bitmapWidth > 0)) throw new RangeError('bitmapWidth must be > 0');
  if (!(scale > 0)) throw new RangeError('scale must be > 0');
  if (!(captureViewportWidthCss > 0)) throw new RangeError('captureViewportWidthCss must be > 0');
  if (!(contentViewportWidthCss > 0)) throw new RangeError('contentViewportWidthCss must be > 0');
  if (!(contentViewportLeftCss >= 0)) throw new RangeError('contentViewportLeftCss must be >= 0');

  const viewportWidth = captureViewportWidthCss;
  const contentLeft = clamp(contentViewportLeftCss, 0, viewportWidth);
  const contentWidth = clamp(contentViewportWidthCss, 0, viewportWidth - contentLeft);
  const bitmapCssWidth = bitmapWidth / scale;

  // Chromium on Windows currently gives us the full innerWidth bitmap, native
  // scrollbar included. If another platform/API output already matches the CSS
  // content viewport, preserve it exactly rather than removing page pixels.
  const bitmapIncludesGutter =
    contentWidth < viewportWidth &&
    Math.abs(bitmapCssWidth - viewportWidth) <= Math.abs(bitmapCssWidth - contentWidth);
  if (!bitmapIncludesGutter) {
    return { sourceX: 0, width: Math.round(bitmapWidth), cropped: false };
  }

  const sourceX = Math.round((contentLeft / viewportWidth) * bitmapWidth);
  const width = Math.round((contentWidth / viewportWidth) * bitmapWidth);
  const clampedX = clamp(sourceX, 0, Math.max(0, bitmapWidth - 1));
  const clampedWidth = clamp(width, 1, bitmapWidth - clampedX);

  return {
    sourceX: clampedX,
    width: clampedWidth,
    cropped: clampedX !== 0 || clampedWidth !== bitmapWidth,
  };
}

/**
 * Check a planned canvas against Chromium's canvas limits.
 * Returns { ok: true } or { ok: false, reason } with a human-readable reason.
 */
export function checkCanvasSize({ width, height }) {
  if (width <= 0 || height <= 0) {
    return { ok: false, reason: `invalid canvas size ${width}x${height}` };
  }
  if (width > MAX_CANVAS_SIDE || height > MAX_CANVAS_SIDE) {
    return { ok: false, reason: `canvas side exceeds ${MAX_CANVAS_SIDE}px (${width}x${height})` };
  }
  if (width * height > MAX_CANVAS_AREA) {
    return { ok: false, reason: `canvas area exceeds ${MAX_CANVAS_AREA}px (${width}x${height})` };
  }
  return { ok: true };
}
