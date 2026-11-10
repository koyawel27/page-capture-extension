// Continuous style adjustments (the thickness slider). A pointer drag or a
// held arrow key previews many values but resolves ONCE, against the target
// captured when the adjustment began: a selected annotation by id, or the
// active tool's next-object default. The current selection at resolution time
// is deliberately never consulted, so a pending adjustment can never land on
// a newly selected object. This module owns no DOM, history, or listeners.

import { withUpdatedAnnotation } from './editor-document.js';
import { withToolDefault } from './editor-tool-defaults.js';

/**
 * @param {{ kind: 'annotation', id: string, type: string } | { kind: 'default', type: string }} target
 * @param {string} key style field (e.g. 'strokeWidth')
 * @param {*} original value when the adjustment began
 */
export function createStyleAdjustment(target, key, original) {
  if (!target || (target.kind !== 'annotation' && target.kind !== 'default') || typeof target.type !== 'string') {
    throw new RangeError('style adjustment needs an annotation or tool-default target');
  }
  if (target.kind === 'annotation' && (typeof target.id !== 'string' || !target.id)) throw new RangeError('annotation target needs an id');
  if (typeof key !== 'string' || !key) throw new RangeError('style adjustment needs a style key');
  return Object.freeze({ target: Object.freeze({ ...target }), key, original });
}

/**
 * Resolve an adjustment to its final value. Returns the (possibly unchanged)
 * document and tool defaults plus whether anything changed. Unchanged values,
 * a missing target annotation, or a target whose type no longer matches all
 * resolve to "no change" (no history entry for the caller to commit).
 */
export function resolveStyleAdjustment(adjustment, value, { document, toolDefaults }) {
  const unchanged = { document, toolDefaults, changed: false };
  if (!adjustment || value === adjustment.original) return unchanged;
  const { target, key } = adjustment;
  if (target.kind === 'annotation') {
    const annotation = document?.annotations.find((item) => item.id === target.id);
    if (!annotation || annotation.type !== target.type || annotation.style?.[key] === value) return unchanged;
    const next = withUpdatedAnnotation(document, target.id, { style: { [key]: value } });
    return next.annotations.find((item) => item.id === target.id).style[key] === value
      ? { document: next, toolDefaults, changed: true }
      : unchanged; // an unsupported value was normalized away: treat as no-op
  }
  const nextDefaults = withToolDefault(toolDefaults, target.type, { [key]: value });
  return { document, toolDefaults: nextDefaults, changed: nextDefaults !== toolDefaults };
}

/** Keys that adjust a native range input; held repeats coalesce into one resolution. */
export const RANGE_ADJUST_KEYS = Object.freeze(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End']);
