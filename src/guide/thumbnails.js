// Guide step thumbnail primitive (DECISIONS.md D041/D042).
//
// A thumbnail is DERIVED output: it is generated from the immutable source
// screenshot through the SAME privacy-safe flatten path used by editor
// export, Guide Preview, and print — privacy annotations are visible, Redact
// stays opaque, Focus Zoom is reflected, and the raw source itself is never
// the distributable image. Bounded output size with preserved aspect ratio;
// the original Blob is untouched.

import { flattenEditorDocument, canvasToBlob } from '../preview/editor-flatten.js';

/** Sidebar/list box the thumbnail must fit inside (source-pixels of the box). */
export const THUMBNAIL_MAX_BOX = 320;

/**
 * Pure scale computation so the sizing rule is unit-testable without a
 * canvas: fit `width × height` inside `maxBox × maxBox`, preserving aspect,
 * never upscaling, and never producing a zero side.
 */
export function thumbnailDimensionsFor(width, height, maxBox = THUMBNAIL_MAX_BOX) {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new RangeError('thumbnail source dimensions must be positive integers');
  }
  const scale = Math.min(1, maxBox / width, maxBox / height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/**
 * Generate the persisted thumbnail record for one step.
 *
 * @param {Blob} sourceBlob the immutable source screenshot Blob
 * @param {object} document the step's semantic editor document
 * @returns {Promise<{thumb: Blob, width: number, height: number, bytes: number}>}
 */
export async function generateThumbnail(sourceBlob, doc) {
  if (!sourceBlob || typeof sourceBlob.arrayBuffer !== 'function') {
    throw new TypeError('source Blob is required');
  }
  if (!doc || typeof doc !== 'object') {
    throw new TypeError('editor document is required');
  }
  const bitmap = await createImageBitmap(sourceBlob);
  try {
    const flattened = flattenEditorDocument({ image: bitmap, document: doc });
    const display = thumbnailDimensionsFor(flattened.width, flattened.height);
    const canvas = document.createElement('canvas');
    canvas.width = display.width;
    canvas.height = display.height;
    const context = canvas.getContext('2d');
    context.drawImage(flattened, 0, 0, flattened.width, flattened.height, 0, 0, display.width, display.height);
    flattened.width = flattened.height = 0;
    const thumb = await canvasToBlob(canvas);
    canvas.width = canvas.height = 0;
    return { thumb, width: display.width, height: display.height, bytes: thumb.size };
  } finally {
    bitmap.close();
  }
}
