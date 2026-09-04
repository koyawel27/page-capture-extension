// Shared flattened editor-document renderer (DECISIONS.md D042).
//
// This is THE one privacy-safe flatten path, extracted verbatim from
// preview.js's export renderer so every consumer — editor Download/Copy,
// Guide Creator save-time thumbnails, Guide Preview, and print — produces
// pixel-identical output. Render order is invariant: base source → privacy
// (document order) → Focus Zoom → ordinary annotations. Focus Zoom lenses are
// composed exclusively through editor-focus-sampler.js against the supplied
// immutable image, never from another callout or the output canvas, so
// non-nesting and privacy safety are structural. Selection/editor chrome is
// never drawn here.
//
// The module is DOM-light and Node-importable: canvases are created inside
// functions, never at module top level.

import {
  ARROW_ANNOTATION_TYPE,
  BLUR_ANNOTATION_TYPE,
  ELLIPSE_ANNOTATION_TYPE,
  FOCUS_ZOOM_ANNOTATION_TYPE,
  HIGHLIGHT_ANNOTATION_TYPE,
  LINE_ANNOTATION_TYPE,
  MARKER_ANNOTATION_TYPE,
  PRIVACY_ANNOTATION_TYPES,
  PIXELATE_ANNOTATION_TYPE,
  REDACT_ANNOTATION_TYPE,
  RECTANGLE_ANNOTATION_TYPE,
  TEXT_ANNOTATION_TYPE,
} from './editor-document.js';
import { partitionAnnotationsForRender } from './editor-render-order.js';
import { renderPrivacyPixels } from './editor-privacy-renderer.js';
import { composeFocusZoomRegionPixels, focusZoomBaseRect } from './editor-focus-sampler.js';
import { textBoxLayout } from './editor-text-layout.js';
import { focusZoomConnectorSegment } from './editor-geometry.js';

// Focus Zoom secondary visuals: the source indicator and connector share the
// annotation's border color at reduced alpha so they associate without
// competing with the screenshot or the callout. The source ring additionally
// carries a very faint inner veil (matching the live preview's contrast halo)
// so the dashed stroke stays visible over white/light screenshot content.
export const FOCUS_SOURCE_RING_ALPHA = 0.45;
export const FOCUS_SOURCE_RING_INNER_VEIL_ALPHA = 0.12;
export const FOCUS_CONNECTOR_ALPHA = 0.55;

/** The lens square: a Focus Zoom's rounded integer source-pixel sample region. */
export function focusLensRect(annotation) {
  const x = Math.round(annotation.sourceX);
  const y = Math.round(annotation.sourceY);
  const size = Math.max(1, Math.round(annotation.sourceSize));
  return { x, y, width: size, height: size };
}

/** Privacy annotations in document order — the sampler's other identity input. */
export function focusPrivacyAnnotations(doc) {
  return doc.annotations.filter((item) => PRIVACY_ANNOTATION_TYPES.includes(item.type));
}

/**
 * Build the local privacy raster for one Blur/Pixelate annotation against the
 * given immutable image. Live draft rects may be fractional, but rasters
 * sample the covering integer source region; committed integer rects map to
 * themselves. Shared by the live preview overlay and the flattened export.
 */
export function renderPrivacyRaster(annotation, image) {
  const x = Math.floor(annotation.x);
  const y = Math.floor(annotation.y);
  const width = Math.max(1, Math.ceil(annotation.x + annotation.width) - x);
  const height = Math.max(1, Math.ceil(annotation.y + annotation.height) - y);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  context.drawImage(image, x, y, width, height, 0, 0, width, height);
  const raster = context.getImageData(0, 0, width, height);
  raster.data.set(renderPrivacyPixels({ type: annotation.type, style: annotation.style, width, height, data: raster.data }));
  context.putImageData(raster, 0, 0);
  return canvas;
}

/**
 * Compose the privacy-safe pixels for one Focus Zoom lens from base image
 * bytes plus the document's privacy annotations (document order). This is the
 * single composition path shared by the live callout canvas and the flattened
 * export; it never samples raw hidden pixels or another callout.
 */
export function composeFocusRegionPixels(annotation, image, doc) {
  const lens = focusLensRect(annotation);
  const privacy = focusPrivacyAnnotations(doc);
  const baseRect = focusZoomBaseRect({ regionRect: lens, privacyAnnotations: privacy });
  const grab = document.createElement('canvas');
  grab.width = baseRect.width;
  grab.height = baseRect.height;
  const grabContext = grab.getContext('2d', { willReadFrequently: true });
  grabContext.drawImage(image, baseRect.x, baseRect.y, baseRect.width, baseRect.height, 0, 0, baseRect.width, baseRect.height);
  const pixels = composeFocusZoomRegionPixels({
    regionRect: lens,
    baseRect,
    baseData: grabContext.getImageData(0, 0, baseRect.width, baseRect.height).data,
    privacyAnnotations: privacy,
  });
  grab.width = grab.height = 0;
  return pixels;
}

/**
 * Flatten a whole editor document onto one new canvas: the crop (or full
 * image), then privacy annotations, then Focus Zoom, then ordinary
 * annotations — the same order the live preview presents. Returns the canvas;
 * callers encode (data URL / Blob) and release it.
 */
export function flattenEditorDocument({ image, document: doc }) {
  if (!image) throw new TypeError('image is required');
  if (!doc) throw new TypeError('document is required');
  const crop = doc.cropRect;
  const canvas = document.createElement('canvas');
  canvas.width = crop?.width ?? doc.imageWidth;
  canvas.height = crop?.height ?? doc.imageHeight;
  const context = canvas.getContext('2d');
  const offsetX = crop?.x ?? 0;
  const offsetY = crop?.y ?? 0;
  if (crop) context.drawImage(image, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height);
  else context.drawImage(image, 0, 0);
  const ordered = partitionAnnotationsForRender(doc.annotations);
  for (const annotation of ordered.privacy) drawPrivacyAnnotation(context, annotation, image, doc, offsetX, offsetY);
  // Every Focus Zoom callout composes from the SAME privacy-safe sampler used
  // by the live preview (raw image + replayed renderPrivacyPixels), so a later
  // callout can never magnify an earlier one and privacy can never be bypassed.
  // Ordinary annotations stay sharp above all callouts.
  for (const annotation of ordered.focusZoom) drawFocusZoomAnnotation(context, annotation, image, doc, offsetX, offsetY);
  for (const annotation of ordered.content) drawAnnotation(context, annotation, offsetX, offsetY);
  return canvas;
}

/** Flattened Focus Zoom: circle-clipped magnified privacy-safe lens plus the
 * exported circular source indicator. Selection chrome is never drawn here. */
function drawFocusZoomAnnotation(context, annotation, image, doc, offsetX, offsetY) {
  const lens = focusLensRect(annotation);
  const pixels = composeFocusRegionPixels(annotation, image, doc);
  const scratch = document.createElement('canvas');
  scratch.width = lens.width;
  scratch.height = lens.height;
  scratch.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(pixels), lens.width, lens.height), 0, 0);
  const centerX = annotation.calloutX - offsetX + annotation.calloutDiameter / 2;
  const centerY = annotation.calloutY - offsetY + annotation.calloutDiameter / 2;
  const radius = Math.max(0.5, (annotation.calloutDiameter - annotation.style.strokeWidth) / 2);
  // Derived connector first: it must never cover callout or source rims, and
  // overlapping circles simply omit it (same geometry as the live preview).
  const segment = focusZoomConnectorSegment(annotation);
  if (segment) {
    context.save();
    context.globalAlpha = FOCUS_CONNECTOR_ALPHA;
    context.strokeStyle = annotation.style.borderColor;
    context.lineWidth = Math.max(1, Math.min(annotation.style.strokeWidth, 2));
    context.beginPath();
    context.moveTo(segment.x1 - offsetX, segment.y1 - offsetY);
    context.lineTo(segment.x2 - offsetX, segment.y2 - offsetY);
    context.stroke();
    context.restore();
  }
  // Secondary source indicator: thin dashed ring in the shared border color
  // with the same restrained contrast backing as the live preview (a faint
  // dark veil just inside and outside the dashed stroke) so it stays visible
  // on white or dark screenshot content while remaining clearly subordinate
  // to the solid callout rim.
  context.save();
  const ringLineWidth = Math.max(1, annotation.style.strokeWidth * 0.5);
  const ringCenterX = lens.x - offsetX + lens.width / 2;
  const ringCenterY = lens.y - offsetY + lens.height / 2;
  const ringRadius = Math.max(0.5, (lens.width - annotation.style.strokeWidth * 0.5) / 2);
  // Contrast backing first: two hairline solid veils hugging the dashed stroke.
  context.globalAlpha = FOCUS_SOURCE_RING_INNER_VEIL_ALPHA;
  context.strokeStyle = '#1f2430';
  context.lineWidth = 1;
  for (const veilRadius of [ringRadius + ringLineWidth, Math.max(0.5, ringRadius - ringLineWidth)]) {
    context.beginPath();
    context.arc(ringCenterX, ringCenterY, veilRadius, 0, Math.PI * 2);
    context.stroke();
  }
  // The dashed border-color stroke on top, exactly as before.
  context.globalAlpha = FOCUS_SOURCE_RING_ALPHA;
  context.strokeStyle = annotation.style.borderColor;
  context.setLineDash([4, 4]);
  context.lineWidth = ringLineWidth;
  context.beginPath();
  context.arc(ringCenterX, ringCenterY, ringRadius, 0, Math.PI * 2);
  context.stroke();
  context.restore();
  context.save();
  context.beginPath();
  context.arc(centerX, centerY, radius, 0, Math.PI * 2);
  context.closePath();
  context.clip();
  context.drawImage(scratch, annotation.calloutX - offsetX, annotation.calloutY - offsetY, annotation.calloutDiameter, annotation.calloutDiameter);
  context.restore();
  context.save();
  context.beginPath();
  context.arc(centerX, centerY, Math.max(0.5, (annotation.calloutDiameter - annotation.style.strokeWidth) / 2), 0, Math.PI * 2);
  context.strokeStyle = annotation.style.borderColor;
  context.lineWidth = annotation.style.strokeWidth;
  context.stroke();
  context.restore();
  scratch.width = scratch.height = 0;
}

function drawPrivacyAnnotation(context, annotation, image, doc, offsetX, offsetY) {
  const x = annotation.x - offsetX;
  const y = annotation.y - offsetY;
  if (annotation.type === REDACT_ANNOTATION_TYPE) {
    context.save();
    context.fillStyle = annotation.style.color;
    context.fillRect(x, y, annotation.width, annotation.height);
    context.restore();
    return;
  }
  const raster = renderPrivacyRaster(annotation, image);
  context.drawImage(raster, x, y);
  raster.width = raster.height = 0;
}

function drawAnnotation(context, annotation, offsetX, offsetY) {
  switch (annotation.type) {
    case RECTANGLE_ANNOTATION_TYPE: drawRectangle(context, annotation, offsetX, offsetY); break;
    case ELLIPSE_ANNOTATION_TYPE: drawEllipse(context, annotation, offsetX, offsetY); break;
    case LINE_ANNOTATION_TYPE: drawLine(context, annotation, offsetX, offsetY); break;
    case HIGHLIGHT_ANNOTATION_TYPE: drawHighlight(context, annotation, offsetX, offsetY); break;
    case ARROW_ANNOTATION_TYPE: drawArrow(context, annotation, offsetX, offsetY); break;
    case MARKER_ANNOTATION_TYPE: drawMarker(context, annotation, offsetX, offsetY); break;
    case TEXT_ANNOTATION_TYPE: drawText(context, annotation, offsetX, offsetY); break;
    default: throw new RangeError(`unsupported export annotation type: ${annotation.type}`);
  }
}

function drawRectangle(context, annotation, offsetX, offsetY) {
  const { strokeWidth, strokeColor, fillMode, fillColor } = annotation.style;
  context.save();
  if (fillMode === 'solid') {
    context.fillStyle = fillColor;
    context.fillRect(annotation.x - offsetX, annotation.y - offsetY, annotation.width, annotation.height);
  }
  context.strokeStyle = strokeColor;
  context.lineWidth = strokeWidth;
  // The stroke stays inside source bounds; canvas clipping naturally clips crop intersections.
  context.strokeRect(annotation.x - offsetX + strokeWidth / 2, annotation.y - offsetY + strokeWidth / 2, Math.max(0, annotation.width - strokeWidth), Math.max(0, annotation.height - strokeWidth));
  context.restore();
}

function drawEllipse(context, annotation, offsetX, offsetY) {
  const { strokeWidth, strokeColor, fillMode, fillColor } = annotation.style;
  const centerX = annotation.x - offsetX + annotation.width / 2;
  const centerY = annotation.y - offsetY + annotation.height / 2;
  const radiusX = Math.max(0.5, annotation.width / 2 - strokeWidth / 2);
  const radiusY = Math.max(0.5, annotation.height / 2 - strokeWidth / 2);
  context.save();
  context.beginPath();
  context.ellipse(centerX, centerY, radiusX, radiusY, 0, 0, Math.PI * 2);
  if (fillMode === 'solid') {
    context.fillStyle = fillColor;
    context.fill();
  }
  context.strokeStyle = strokeColor;
  context.lineWidth = strokeWidth;
  context.stroke();
  context.restore();
}

function drawLine(context, annotation, offsetX, offsetY) {
  const { strokeWidth, color } = annotation.style;
  context.save();
  context.strokeStyle = color;
  context.lineWidth = strokeWidth;
  context.lineCap = 'round';
  context.beginPath();
  context.moveTo(annotation.x1 - offsetX, annotation.y1 - offsetY);
  context.lineTo(annotation.x2 - offsetX, annotation.y2 - offsetY);
  context.stroke();
  context.restore();
}

function drawHighlight(context, annotation, offsetX, offsetY) {
  context.save();
  context.fillStyle = annotation.style.color;
  context.globalAlpha = annotation.style.opacity;
  context.fillRect(annotation.x - offsetX, annotation.y - offsetY, annotation.width, annotation.height);
  context.restore();
}

function drawArrow(context, annotation, offsetX, offsetY) {
  const { strokeWidth, color } = annotation.style;
  const x1 = annotation.x1 - offsetX;
  const y1 = annotation.y1 - offsetY;
  const x2 = annotation.x2 - offsetX;
  const y2 = annotation.y2 - offsetY;
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const headLength = Math.max(12, strokeWidth * 3);
  const headAngle = Math.PI / 7;
  context.save();
  context.strokeStyle = color;
  context.lineWidth = strokeWidth;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.beginPath();
  context.moveTo(x1, y1);
  context.lineTo(x2, y2);
  context.moveTo(x2 - headLength * Math.cos(angle - headAngle), y2 - headLength * Math.sin(angle - headAngle));
  context.lineTo(x2, y2);
  context.lineTo(x2 - headLength * Math.cos(angle + headAngle), y2 - headLength * Math.sin(angle + headAngle));
  context.stroke();
  context.restore();
}

function drawMarker(context, annotation, offsetX, offsetY) {
  const { radius, color, text } = annotation.style;
  const x = annotation.x - offsetX;
  const y = annotation.y - offsetY;
  context.save();
  context.fillStyle = color;
  context.strokeStyle = text;
  context.lineWidth = 2;
  context.beginPath();
  context.arc(x, y, radius, 0, Math.PI * 2);
  context.fill();
  context.stroke();
  context.fillStyle = text;
  context.font = `700 ${Math.max(12, Math.round(radius * 0.95))}px system-ui, sans-serif`;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(String(annotation.number), x, y + 0.5);
  context.restore();
}

function drawText(context, annotation, offsetX, offsetY) {
  const { fontFamily, fontSize, lineHeight, fontWeight, color } = annotation.style;
  const x = annotation.x - offsetX;
  const y = annotation.y - offsetY;
  context.save();
  context.fillStyle = color;
  context.font = `${fontWeight} ${fontSize}px ${fontFamily}`;
  context.textAlign = 'left';
  context.textBaseline = 'top';
  const layout = textBoxLayout(annotation, (text, style) => {
    context.font = `${style.fontWeight} ${style.fontSize}px ${style.fontFamily}`;
    return context.measureText(text).width;
  });
  for (const [index, line] of layout.lines.entries()) {
    context.fillText(line, x, y + index * fontSize * lineHeight);
  }
  context.restore();
}

/** Convenience for Blob-based consumers (guide persistence): encode the
 * flattened canvas as a PNG Blob. */
export function canvasToBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('canvas toBlob produced no blob'))), 'image/png');
  });
}
