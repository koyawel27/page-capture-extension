// Segment stitching on an OffscreenCanvas inside the service worker (DECISIONS.md D006).
//
// Algorithm: the first segment defines the pixel scale (bitmap height / CSS viewport
// height, D007). Each segment is drawn at round(segmentScrollYCss * scale); the canvas
// clips the final partial segment automatically, so there is no final-crop math to
// get wrong. Segments are ordered ascending, so intentional overlaps (the final
// bottom segment) paint over earlier segments with the freshest pixels.

import { planCanvasSize, planContentBitmapRect, checkCanvasSize } from '../shared/capture-plan.js';
import { planAreaBitmapRect } from '../shared/area-capture.js';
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

function pngDataUrlBytes(dataUrl) {
  return Math.round((dataUrl.length - 'data:image/png;base64,'.length) * 0.75);
}

/**
 * Removes a root native-scrollbar gutter from one visible-area bitmap when the
 * bitmap actually contains it. The rect is the same geometry-derived source
 * rect used by full-page stitching; this function never touches the page DOM.
 *
 * @returns {Promise<{dataUrl: string, width: number, height: number, bytes: number, cropped: boolean}>}
 */
export async function cropVisibleCaptureToContent({
  dataUrl,
  viewportHeightCss,
  captureViewportWidthCss,
  contentViewportWidthCss,
  contentViewportLeftCss = 0,
}) {
  const bitmap = await bitmapFromDataUrl(dataUrl);
  try {
    const scale = bitmap.height / viewportHeightCss;
    const contentRect = planContentBitmapRect({
      bitmapWidth: bitmap.width,
      scale,
      captureViewportWidthCss,
      contentViewportWidthCss,
      contentViewportLeftCss,
    });

    // Overlay/no-width scrollbars and capture APIs that already return content
    // width take this zero-allocation path and preserve the original PNG exactly.
    if (!contentRect.cropped) {
      return {
        dataUrl,
        width: bitmap.width,
        height: bitmap.height,
        bytes: pngDataUrlBytes(dataUrl),
        cropped: false,
      };
    }

    const width = contentRect.width;
    const height = bitmap.height; // Never alter the visible viewport's height.
    const limits = checkCanvasSize({ width, height });
    if (!limits.ok) throw new CaptureError(ERR.PAGE_TOO_LARGE, { detail: limits.reason });

    const canvas = new OffscreenCanvas(width, height);
    try {
      const ctx = canvas.getContext('2d');
      // Identical source/destination dimensions make this a pixel crop, never
      // a resize. The right page edge remains in the content rect.
      ctx.drawImage(bitmap, contentRect.sourceX, 0, width, height, 0, 0, width, height);
      const blob = await canvas.convertToBlob({ type: 'image/png' });
      return {
        dataUrl: await blobToDataUrl(blob),
        width,
        height,
        bytes: blob.size,
        cropped: true,
      };
    } catch (err) {
      if (CaptureError.is(err)) throw err;
      throw new CaptureError(ERR.STITCH_FAILED, { detail: `visible PNG crop failed: ${err?.message ?? err}`, cause: err });
    } finally {
      canvas.width = canvas.height = 0; // release temporary visible-crop backing store
    }
  } finally {
    bitmap.close();
  }
}

/** Crop a viewport-CSS Capture Area directly from the original visible bitmap.
 * The geometry planner excludes any native root scrollbar before allocation, so
 * this creates only the selected output canvas rather than a full cleaned copy. */
export async function cropAreaCapture({ dataUrl, selection, metrics }) {
  const bitmap = await bitmapFromDataUrl(dataUrl);
  try {
    const rect = planAreaBitmapRect({ selection, metrics, bitmapWidth: bitmap.width, bitmapHeight: bitmap.height });
    const limits = checkCanvasSize({ width: rect.width, height: rect.height });
    if (!limits.ok) throw new CaptureError(ERR.PAGE_TOO_LARGE, { detail: limits.reason });
    const canvas = new OffscreenCanvas(rect.width, rect.height);
    try {
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bitmap, rect.sourceX, rect.sourceY, rect.width, rect.height, 0, 0, rect.width, rect.height);
      const blob = await canvas.convertToBlob({ type: 'image/png' });
      return { dataUrl: await blobToDataUrl(blob), width: rect.width, height: rect.height, bytes: blob.size };
    } catch (err) {
      if (CaptureError.is(err)) throw err;
      throw new CaptureError(ERR.STITCH_FAILED, { detail: `area PNG crop failed: ${err?.message ?? err}`, cause: err });
    } finally {
      canvas.width = canvas.height = 0;
    }
  } finally {
    bitmap.close();
  }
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
