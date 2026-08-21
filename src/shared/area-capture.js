// Pure Capture Area selection and bitmap mapping helpers.  A selection begins in
// viewport CSS pixels; captureVisibleTab returns a bitmap whose scale is derived
// from actual dimensions, never assumed from DPR or browser zoom.

import { clamp, planContentBitmapRect } from './capture-plan.js';

export const AREA_MIN_SIZE_CSS = 8;
export const AREA_SELECTION_STATE = Object.freeze({
  IDLE: 'idle',
  DRAWING: 'drawing',
  ADJUSTING: 'adjusting',
  CONFIRMING: 'confirming',
  CANCELLED: 'cancelled',
});

export function contentViewportRect(metrics) {
  const width = Math.max(0, metrics.contentViewportWidth ?? metrics.viewportWidth ?? 0);
  return {
    x: clamp(metrics.contentViewportLeft ?? 0, 0, Math.max(0, (metrics.viewportWidth ?? 0) - width)),
    y: 0,
    width,
    height: Math.max(0, metrics.viewportHeight ?? 0),
  };
}

/** Normalize any drag direction, clamp to content (not a native scrollbar), and
 * return null for accidental/tiny selections. */
export function normalizeAreaSelection(start, end, metrics, minSize = AREA_MIN_SIZE_CSS) {
  if (![start?.x, start?.y, end?.x, end?.y].every(Number.isFinite)) return null;
  const bounds = contentViewportRect(metrics);
  const left = clamp(Math.min(start.x, end.x), bounds.x, bounds.x + bounds.width);
  const top = clamp(Math.min(start.y, end.y), bounds.y, bounds.y + bounds.height);
  const right = clamp(Math.max(start.x, end.x), bounds.x, bounds.x + bounds.width);
  const bottom = clamp(Math.max(start.y, end.y), bounds.y, bounds.y + bounds.height);
  const width = right - left;
  const height = bottom - top;
  if (width < minSize || height < minSize) return null;
  return { x: left, y: top, width, height };
}

/** Small explicit state model used by the content-side Capture Area interaction. */
export function nextAreaSelectionState(state, event) {
  switch (event) {
    case 'start': return state === AREA_SELECTION_STATE.IDLE ? AREA_SELECTION_STATE.DRAWING : state;
    case 'valid-draw': return state === AREA_SELECTION_STATE.DRAWING ? AREA_SELECTION_STATE.ADJUSTING : state;
    case 'confirm': return state === AREA_SELECTION_STATE.ADJUSTING ? AREA_SELECTION_STATE.CONFIRMING : state;
    case 'cancel': return state === AREA_SELECTION_STATE.CONFIRMING ? state : AREA_SELECTION_STATE.CANCELLED;
    default: return state;
  }
}

/** Move an already-normalized selection without allowing any edge outside content. */
export function moveAreaSelection(rect, delta, metrics) {
  const bounds = contentViewportRect(metrics);
  if (!rect || !(rect.width > 0 && rect.height > 0)) return null;
  const width = Math.min(rect.width, bounds.width);
  const height = Math.min(rect.height, bounds.height);
  return {
    x: clamp(rect.x + (Number(delta?.x) || 0), bounds.x, bounds.x + bounds.width - width),
    y: clamp(rect.y + (Number(delta?.y) || 0), bounds.y, bounds.y + bounds.height - height),
    width,
    height,
  };
}

/** Resize from immutable pointer-down geometry. Crossing a fixed opposite edge
 * clamps at the shared minimum rather than producing a jumping inverted rect. */
export function resizeAreaSelection(rect, handle, point, metrics, minSize = AREA_MIN_SIZE_CSS) {
  const bounds = contentViewportRect(metrics);
  if (!rect || !Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return null;
  let left = rect.x; let top = rect.y; let right = rect.x + rect.width; let bottom = rect.y + rect.height;
  if (handle.includes('left')) left = clamp(point.x, bounds.x, right - minSize);
  if (handle.includes('right')) right = clamp(point.x, left + minSize, bounds.x + bounds.width);
  if (handle.includes('top')) top = clamp(point.y, bounds.y, bottom - minSize);
  if (handle.includes('bottom')) bottom = clamp(point.y, top + minSize, bounds.y + bounds.height);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * Map a valid viewport-CSS selection to its rect in the original captured
 * bitmap. Left/top floor and right/bottom ceil intentionally include fractional
 * edge pixels; clamp keeps the native scrollbar gutter out of the result.
 */
export function planAreaBitmapRect({ selection, metrics, bitmapWidth, bitmapHeight }) {
  if (!(bitmapWidth > 0 && bitmapHeight > 0)) throw new RangeError('bitmap dimensions must be > 0');
  if (!(metrics?.viewportWidth > 0 && metrics?.viewportHeight > 0)) throw new RangeError('viewport dimensions must be > 0');
  const normalized = normalizeAreaSelection(
    { x: selection?.x, y: selection?.y },
    { x: (selection?.x ?? NaN) + (selection?.width ?? NaN), y: (selection?.y ?? NaN) + (selection?.height ?? NaN) },
    metrics,
    0,
  );
  if (!normalized || !(normalized.width > 0 && normalized.height > 0)) throw new RangeError('invalid area selection');

  const scale = bitmapHeight / metrics.viewportHeight;
  const content = planContentBitmapRect({
    bitmapWidth,
    scale,
    captureViewportWidthCss: metrics.viewportWidth,
    contentViewportWidthCss: metrics.contentViewportWidth ?? metrics.viewportWidth,
    contentViewportLeftCss: metrics.contentViewportLeft ?? 0,
  });
  const contentCss = contentViewportRect(metrics);
  const cssLeft = normalized.x - contentCss.x;
  const cssRight = cssLeft + normalized.width;
  const x = clamp(content.sourceX + Math.floor((cssLeft / contentCss.width) * content.width), content.sourceX, content.sourceX + content.width - 1);
  // Subtract only floating-point noise before ceil: exact proportional edges
  // (for example 84/984 * 1230) must not expand because JS represents them as
  // 105.00000000000001, while genuinely fractional edges still include a pixel.
  const ceilEdge = (value) => Math.ceil(value - 1e-9);
  const right = clamp(content.sourceX + ceilEdge((cssRight / contentCss.width) * content.width), x + 1, content.sourceX + content.width);
  const y = clamp(Math.floor((normalized.y / contentCss.height) * bitmapHeight), 0, bitmapHeight - 1);
  const bottom = clamp(ceilEdge(((normalized.y + normalized.height) / contentCss.height) * bitmapHeight), y + 1, bitmapHeight);
  return { sourceX: x, sourceY: y, width: right - x, height: bottom - y, contentCropped: content.cropped };
}

/** The geometry that must stay fixed while a human selection is in progress. */
export function selectionGeometryMatches(a, b) {
  if (!a || !b) return false;
  return ['viewportWidth', 'viewportHeight', 'contentViewportWidth', 'contentViewportLeft', 'scrollX', 'scrollY']
    .every((key) => Math.abs(Number(a[key] ?? 0) - Number(b[key] ?? 0)) <= 0.5);
}
