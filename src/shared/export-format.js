// M-EXP1 pure export-format policy (D054/D055).
//
// Format/quality/filename contracts only: no DOM, no Chrome APIs, no canvas,
// no Blob, no downloads. The authoritative pixel renderer stays
// flattenEditorDocument(); JPEG encoding (Slice B) consumes these constants
// and a flattened canvas, never the immutable source.

/** MIME types for the supported export encodings. */
export const EXPORT_MIME = Object.freeze({
  PNG: 'image/png',
  JPEG: 'image/jpeg',
});

/** Supported export formats, in UI presentation order. */
export const EXPORT_FORMATS = Object.freeze(['png', 'jpeg']);

/** File extensions per export format (D055: JPEG uses `.jpg`, never `.jpeg`). */
export const EXPORT_EXTENSION = Object.freeze({
  png: 'png',
  jpeg: 'jpg',
});

/**
 * JPEG quality presets (D055). Exact owner-locked values; the preset object
 * is frozen so later slices cannot drift them by accident.
 */
export const JPEG_QUALITY_PRESETS = Object.freeze({
  HIGH: 0.92,
  MEDIUM: 0.8,
  COMPACT: 0.6,
});

/** Default presentation preset. M-EXP1 persists no selection (D055). */
export const DEFAULT_JPEG_PRESET = 'HIGH';

/**
 * Resolve a preset name to its exact quality number.
 * Unknown/malformed input returns null (explicit safe failure — never a
 * silent fallback, so a bad preset can never encode at an unintended quality).
 */
export function jpegQualityForPreset(preset) {
  if (typeof preset !== 'string') return null;
  const value = JPEG_QUALITY_PRESETS[preset];
  return typeof value === 'number' ? value : null;
}

/**
 * Resolve an export format id to its MIME type, or null for unknown input.
 */
export function mimeForExportFormat(format) {
  if (format === 'png') return EXPORT_MIME.PNG;
  if (format === 'jpeg') return EXPORT_MIME.JPEG;
  return null;
}

/**
 * Export menu action ids (D056: immediate actions, no selection state).
 * The PNG action has no JPEG preset (null); each JPEG action maps to exactly
 * one locked preset. Unknown actions also resolve to null so menu wiring
 * mistakes fail safely instead of encoding at an unintended quality.
 */
export const EXPORT_MENU_ACTIONS = Object.freeze({
  PNG: 'export-png',
  JPEG_HIGH: 'export-jpeg-high',
  JPEG_MEDIUM: 'export-jpeg-medium',
  JPEG_COMPACT: 'export-jpeg-compact',
});

/**
 * Resolve an Export menu action id to its JPEG preset, or null when the
 * action is not a JPEG export (PNG) or is unknown. Never returns a numeric
 * quality: menu handlers resolve presets through jpegQualityForPreset, so no
 * arbitrary quality can enter the encoder from UI wiring.
 */
export function jpegPresetForExportAction(action) {
  if (action === EXPORT_MENU_ACTIONS.JPEG_HIGH) return 'HIGH';
  if (action === EXPORT_MENU_ACTIONS.JPEG_MEDIUM) return 'MEDIUM';
  if (action === EXPORT_MENU_ACTIONS.JPEG_COMPACT) return 'COMPACT';
  return null;
}
