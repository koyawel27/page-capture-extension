// Segment stitching on an OffscreenCanvas inside the service worker (DECISIONS.md D006).
//
// Algorithm: the first segment defines the pixel scale (bitmap height / CSS viewport
// height, D007). Each segment is drawn at round(segmentScrollYCss * scale); the canvas
// clips the final partial segment automatically, so there is no final-crop math to
// get wrong. Segments are ordered ascending, so intentional overlaps (the final
// bottom segment) paint over earlier segments with the freshest pixels.

import { planCanvasSize, planContentBitmapRect, checkCanvasSize } from '../shared/capture-plan.js';
import { CaptureError, ERR } from '../shared/errors.js';

async function bitmapFromDataUrl(dataUrl) {
  try {
    const blob = await (await fetch(dataUrl)).blob();
    return await createImageBitmap(blob);
  } catch (err) {
    throw new CaptureError(ERR.STITCH_FAILED, {
      detail: `segment decode failed: ${err?.message ?? err}`,
      cause: err,
    });
  }
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(/** @type {string} */ (reader.result));
    reader.onerror = () => reject(new CaptureError(ERR.STITCH_FAILED, { detail: 'PNG encode failed' }));
    reader.readAsDataURL(blob);
  });
}

/**
 * @param {{dataUrl: string, yCss: number}[]} segments ascending by yCss
 * @param {{viewportHeightCss: number, captureViewportWidthCss: number,
 *          contentViewportWidthCss: number, contentViewportLeftCss?: number,
 *          coveredHeightCss: number}} page
 * @returns {Promise<{dataUrl: string, width: number, height: number, scale: number, bytes: number}>}
 */
export async function stitchSegments({
  segments,
  viewportHeightCss,
  captureViewportWidthCss,
  contentViewportWidthCss,
  contentViewportLeftCss = 0,
  coveredHeightCss,
}) {
  if (!Array.isArray(segments) || segments.length === 0) {
    throw new CaptureError(ERR.STITCH_FAILED, { detail: 'no segments to stitch' });
  }

  const first = await bitmapFromDataUrl(segments[0].dataUrl);
  const scale = first.height / viewportHeightCss;
  const contentRect = planContentBitmapRect({
    bitmapWidth: first.width,
    scale,
    captureViewportWidthCss,
    contentViewportWidthCss,
    contentViewportLeftCss,
  });
  const { width, height } = planCanvasSize({
    coveredHeightCss,
    scale,
    bitmapWidth: contentRect.width,
  });

  const limits = checkCanvasSize({ width, height });
  if (!limits.ok) {
    first.close();
    throw new CaptureError(ERR.PAGE_TOO_LARGE, { detail: limits.reason });
  }

  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  drawSegment(ctx, first, contentRect, Math.round(segments[0].yCss * scale));
  first.close();

  for (let i = 1; i < segments.length; i++) {
    const bitmap = await bitmapFromDataUrl(segments[i].dataUrl);
    drawSegment(ctx, bitmap, contentRect, Math.round(segments[i].yCss * scale));
    bitmap.close(); // release decode buffers eagerly (PER-002)
  }

  let blob;
  try {
    blob = await canvas.convertToBlob({ type: 'image/png' });
  } catch (err) {
    throw new CaptureError(ERR.STITCH_FAILED, { detail: `PNG encode failed: ${err?.message ?? err}` });
  } finally {
    canvas.width = canvas.height = 0; // drop the backing store eagerly
  }

  const dataUrl = await blobToDataUrl(blob);
  return { dataUrl, width, height, scale, bytes: blob.size };
}

function drawSegment(ctx, bitmap, contentRect, y) {
  // Source and destination widths are identical: this is a pixel crop, never
  // a horizontal resize. The y placement remains the existing scale-derived
  // stitch coordinate, so the scrollbar fix cannot introduce vertical seams.
  ctx.drawImage(bitmap, contentRect.sourceX, 0, contentRect.width, bitmap.height, 0, y, contentRect.width, bitmap.height);
}

/** Decode just enough of a PNG data URL to report its size and byte weight. */
export async function decodeImageInfo(dataUrl) {
  const bitmap = await bitmapFromDataUrl(dataUrl);
  const info = { width: bitmap.width, height: bitmap.height };
  bitmap.close();
  return info;
}
