import { BLUR_ANNOTATION_TYPE, PIXELATE_ANNOTATION_TYPE, REDACT_ANNOTATION_TYPE, PRIVACY_ANNOTATION_TYPES } from './editor-document.js';
import { renderPrivacyPixels } from './editor-privacy-renderer.js';

// Pure privacy-safe region composition for Focus Zoom.
//
// Focus Zoom must never expose raw pixels hidden by Blur/Pixelate/Redact, so it
// never samples a screenshot directly. Callers supply raw base bytes plus the
// document's privacy annotations; this module replays the SAME pure
// renderPrivacyPixels transforms per annotation, aligned to each annotation's
// own canonical covering rect (identical to the primary privacy presentation),
// then composites them in document order over the requested region.
//
// It deliberately accepts ONLY privacy annotation types: ordinary annotations
// and other Focus Zooms are structurally impossible to magnify through this
// API. No second blur/pixelate algorithm lives here — rendering is delegated
// entirely to editor-privacy-renderer.js.

function assertPrivacyAnnotations(privacyAnnotations) {
  for (const annotation of privacyAnnotations ?? []) {
    if (!PRIVACY_ANNOTATION_TYPES.includes(annotation?.type)) {
      throw new RangeError(`focus zoom regions may only compose privacy annotations, got: ${annotation?.type}`);
    }
  }
}

/**
 * Cache identity for one composed lens region: exactly the inputs that change
 * the sampled pixels — lens geometry plus the full privacy state (type, style,
 * geometry, document order). Callout position/diameter and the Focus Zoom's
 * own border style are deliberately NOT inputs because they cannot alter
 * sampled pixels. Undo/Redo that restores different privacy state produces a
 * different key; restoring byte-identical state hits safely because the base
 * image is immutable.
 */
export function focusRegionCacheKey({ sourceX, sourceY, sourceSize, privacyAnnotations = [] }) {
  assertPrivacyAnnotations(privacyAnnotations);
  return JSON.stringify([
    sourceX, sourceY, sourceSize,
    privacyAnnotations.map((item) => [item.type, item.style, item.x, item.y, item.width, item.height]),
  ]);
}

function coveringRect(rect) {
  const x = Math.floor(rect.x);
  const y = Math.floor(rect.y);
  return {
    x,
    y,
    width: Math.max(1, Math.ceil(rect.x + rect.width) - x),
    height: Math.max(1, Math.ceil(rect.y + rect.height) - y),
  };
}

function rectsIntersect(a, b) {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

function containsPoint(rect, x, y) {
  return x >= rect.x && y >= rect.y && x < rect.x + rect.width && y < rect.y + rect.height;
}

/** Extract one rect (in source coordinates) as RGBA rows from baseData, which covers baseRect. */
function copySubRect(baseData, baseRect, rect) {
  if (!containsPoint(baseRect, rect.x, rect.y) || !containsPoint(baseRect, rect.x + rect.width - 1, rect.y + rect.height - 1)) {
    throw new RangeError('requested rect escapes the supplied base data coverage');
  }
  const output = new Uint8ClampedArray(rect.width * rect.height * 4);
  for (let row = 0; row < rect.height; row += 1) {
    const sourceStart = ((row + rect.y - baseRect.y) * baseRect.width + (rect.x - baseRect.x)) * 4;
    output.set(baseData.subarray(sourceStart, sourceStart + rect.width * 4), row * rect.width * 4);
  }
  return output;
}

/**
 * Smallest base-data window a caller must supply: the region plus every
 * canonical covering rect of intersecting privacy annotations (blur needs the
 * surrounding context to reproduce boundary pixels exactly).
 */
export function focusZoomBaseRect({ regionRect, privacyAnnotations = [] }) {
  if (!regionRect || ![regionRect.x, regionRect.y, regionRect.width, regionRect.height].every(Number.isInteger)) {
    throw new RangeError('regionRect must be an integer source-pixel rect');
  }
  assertPrivacyAnnotations(privacyAnnotations);
  let bounds = { ...regionRect };
  for (const annotation of privacyAnnotations) {
    const canonical = coveringRect(annotation);
    if (!rectsIntersect(canonical, regionRect)) continue;
    const right = Math.max(bounds.x + bounds.width, canonical.x + canonical.width);
    const bottom = Math.max(bounds.y + bounds.height, canonical.y + canonical.height);
    bounds = {
      x: Math.min(bounds.x, canonical.x),
      y: Math.min(bounds.y, canonical.y),
      width: right - Math.min(bounds.x, canonical.x),
      height: bottom - Math.min(bounds.y, canonical.y),
    };
  }
  return bounds;
}

/**
 * Compose the privacy-safe pixels for one Focus Zoom source region.
 *
 * @param {object} params
 * @param {{x:number,y:number,width:number,height:number}} params.regionRect integer source rect (the lens square)
 * @param {{x:number,y:number,width:number,height:number}} params.baseRect source rect covered by baseData (see focusZoomBaseRect)
 * @param {Uint8ClampedArray} params.baseData raw RGBA pixels for baseRect
 * @param {Array<{type:string,style:object,x:number,y:number,width:number,height:number}>} params.privacyAnnotations document-order privacy annotations
 * @returns {Uint8ClampedArray} regionRect.width × regionRect.height RGBA pixels, safe for magnification
 */
export function composeFocusZoomRegionPixels({ regionRect, baseRect, baseData, privacyAnnotations = [] }) {
  if (!regionRect || !baseRect || ![regionRect.x, regionRect.y, regionRect.width, regionRect.height].every(Number.isInteger) || ![baseRect.x, baseRect.y, baseRect.width, baseRect.height].every(Number.isInteger)) {
    throw new RangeError('region and base rects must use integer source pixels');
  }
  if (!(baseData instanceof Uint8ClampedArray) || baseData.length !== baseRect.width * baseRect.height * 4) {
    throw new TypeError('baseData must be an RGBA Uint8ClampedArray covering baseRect');
  }
  assertPrivacyAnnotations(privacyAnnotations);

  // Seed with the raw region pixels; privacy passes then repaint in document order.
  const output = copySubRect(baseData, baseRect, regionRect);
  for (const annotation of privacyAnnotations) {
    const canonical = coveringRect(annotation);
    if (!rectsIntersect(canonical, regionRect)) continue;
    // Full canonical raster: identical inputs to the primary privacy
    // presentation, so blur boundaries and pixelate block phase match exactly.
    const canonicalData = copySubRect(baseData, baseRect, canonical);
    const transformed = renderPrivacyPixels({
      type: annotation.type,
      style: annotation.style,
      width: canonical.width,
      height: canonical.height,
      data: canonicalData,
    });
    const intersectX = Math.max(canonical.x, regionRect.x);
    const intersectY = Math.max(canonical.y, regionRect.y);
    const intersectWidth = Math.min(canonical.x + canonical.width, regionRect.x + regionRect.width) - intersectX;
    const intersectHeight = Math.min(canonical.y + canonical.height, regionRect.y + regionRect.height) - intersectY;
    for (let row = 0; row < intersectHeight; row += 1) {
      const sourceStart = ((row + intersectY - canonical.y) * canonical.width + (intersectX - canonical.x)) * 4;
      const targetStart = ((row + intersectY - regionRect.y) * regionRect.width + (intersectX - regionRect.x)) * 4;
      output.set(transformed.subarray(sourceStart, sourceStart + intersectWidth * 4), targetStart);
    }
  }
  return output;
}
