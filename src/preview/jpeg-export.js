// M-EXP1 Slice B: browser-side JPEG encode core (D054/D055).
//
// Privacy-safe flattened canvas in, JPEG Blob out. The ONLY pixel source is
// flattenEditorDocument() — the shared format-neutral renderer — so Crop,
// privacy, Focus Zoom, and ordinary annotations behave exactly as in PNG
// export, Guide thumbnails, Preview, and print. Even pristine documents take
// the flatten path: JPEG has no source-byte bypass (D054).
//
// Side-effect-free: the editor document, the immutable source image, and all
// Guide state are only read. The temporary flattened canvas is released in a
// finally block on every path.

import { flattenEditorDocument } from './editor-flatten.js';
import { EXPORT_MIME, jpegQualityForPreset } from '../shared/export-format.js';

/** Opaque background flattened behind existing pixels before JPEG encode (D055). */
export const JPEG_BACKGROUND = '#ffffff';

/**
 * Composite opaque white BEHIND the canvas's existing pixels (JPEG has no
 * alpha). Existing opaque pixels pass through to the encoder unchanged;
 * only transparency becomes white. Restores the context state afterwards.
 * Operates on the caller-supplied temporary canvas — never the source.
 */
export function applyJpegBackground(canvas) {
  const context = canvas.getContext('2d');
  context.save();
  try {
    context.globalCompositeOperation = 'destination-over';
    context.fillStyle = JPEG_BACKGROUND;
    context.fillRect(0, 0, canvas.width, canvas.height);
  } finally {
    context.restore();
  }
  return canvas;
}

/**
 * Encode one canvas as a JPEG Blob at an exact quality value.
 * Rejects explicitly on null Blob or an unexpected MIME type.
 */
export function canvasToJpegBlob(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('canvas JPEG encoding produced no blob'));
      } else if (blob.type && blob.type !== EXPORT_MIME.JPEG) {
        reject(new Error(`unexpected JPEG MIME type: ${blob.type}`));
      } else {
        resolve(blob);
      }
    }, EXPORT_MIME.JPEG, quality);
  });
}

/**
 * Render an editor document to a JPEG Blob.
 *
 * @param {object} args
 * @param {CanvasImageSource} args.image immutable source image (read-only)
 * @param {object} args.document editor document (read-only, pristine or edited)
 * @param {string} args.preset one of HIGH/MEDIUM/COMPACT (Slice A policy)
 * @param {object} [args.deps] injectable seams for unit tests
 * @returns {Promise<Blob>} image/jpeg Blob; temporary canvas always released
 */
export async function renderEditorJpegBlob({ image, document, preset, deps = {} }) {
  const quality = jpegQualityForPreset(preset);
  if (quality === null) {
    throw new RangeError(`unknown JPEG quality preset: ${String(preset)}`);
  }
  const flatten = deps.flattenEditorDocument ?? flattenEditorDocument;
  const encode = deps.encodeJpeg ?? canvasToJpegBlob;
  // Pristine documents intentionally render here too: no source-byte bypass.
  const canvas = flatten({ image, document });
  try {
    applyJpegBackground(canvas);
    return await encode(canvas, quality);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}
