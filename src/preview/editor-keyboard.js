// Keyboard foundation for M-PROD1 editor shortcuts (Slice A).
//
// Pure, DOM-light, and Node-testable: editable-target detection (including
// nested contenteditable descendants), primary-modifier (Ctrl/Meta)
// normalization, repeat/composition policy, and the single-key eligibility
// gate that later slices consult before dispatching tool shortcuts.
//
// This module owns NO listeners and calls NO preventDefault: preview.js owns
// all addEventListener wiring and keeps its accepted Escape/menu/text-edit
// behavior. Slice A dispatches no tool letters (V/R/H/…); those arrive in
// Slice B on top of canHandleEditorSingleKeyShortcut().

/**
 * True when keyboard input must stay native: text fields, selects, and any
 * contenteditable region INCLUDING nested descendants (isContentEditable is
 * inherited, so a bare target.matches() check is insufficient). Safe for
 * non-Element EventTargets (window, document, null) — those are never
 * editable. Ordinary buttons/divs/canvas return false.
 */
export function isEditableKeyboardTarget(target) {
  if (!target || typeof target !== 'object') return false;
  try {
    if (target.isContentEditable) return true;
  } catch {
    return false;
  }
  const tag = typeof target.tagName === 'string' ? target.tagName.toUpperCase() : '';
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

/**
 * Primary shortcut modifier: Ctrl on Windows/Linux, Meta (Command) on macOS.
 * Alt is deliberately NOT a primary modifier and is handled per-shortcut.
 */
export function hasPrimaryShortcutModifier(event) {
  if (!event || typeof event !== 'object') return false;
  return Boolean(event.ctrlKey || event.metaKey);
}

/**
 * Editor-history intent for Undo/Redo application shortcuts, preserving the
 * accepted Ctrl semantics and adding Meta parity (no macOS device claim):
 * primary+Z → undo, primary+Shift+Z → redo, primary+Y → redo (matches the
 * existing no-shift-check on Y). Alt combinations never qualify. Returns
 * 'undo', 'redo', or null. Editable-target ownership is decided by the
 * caller: when a text field owns the key, native text undo must win and this
 * result must be ignored.
 */
export function editorHistoryShortcut(event) {
  if (!event || typeof event !== 'object') return null;
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return null;
  const key = typeof event.key === 'string' ? event.key.toLowerCase() : '';
  if (key === 'z') return event.shiftKey ? 'redo' : 'undo';
  if (key === 'y') return 'redo';
  return null;
}

/**
 * Repeat/composition suppression for future single-key tool dispatch: a held
 * key (event.repeat) must not redispatch tool activation, and an IME
 * composition keystroke (event.isComposing) must never activate a tool.
 * Scoped to shortcut eligibility only — never applied to text entry, native
 * controls, zoom, or menu navigation.
 */
export function shouldSuppressSingleKeyShortcut(event) {
  if (!event || typeof event !== 'object') return false;
  return Boolean(event.repeat || event.isComposing);
}

/**
 * Slice B editor tool-shortcut intents (owner-locked M-PROD1 mapping).
 * Pure data only: Slice B dispatch translates these through the existing
 * canonical UI actions in preview.js. No direct v1 key exists for Ellipse /
 * Line / Arrow / Pixelate / Redact — those resolve to null here.
 */
export const EDITOR_TOOL_SHORTCUT = Object.freeze({
  MOVE: 'move',
  RECTANGLE: 'rectangle',
  HIGHLIGHT: 'highlight',
  TEXT: 'text',
  NUMBERS: 'numbers',
  BLUR: 'blur',
  FOCUS: 'focus',
  CROP: 'crop',
  SHAPES_MENU: 'shapes-menu',
  PRIVACY_MENU: 'privacy-menu',
});

/**
 * Resolve a keydown key to a Slice B tool intent, case-insensitively so
 * Caps Lock ("R", no Shift) still maps while Shift+R never reaches here
 * (rejected by canHandleEditorSingleKeyShortcut). Returns null for unmapped
 * keys (E/L/A/X/…) — unknown keys do nothing by contract. Pure data lookup:
 * no listeners, no state, no DOM.
 */
export function resolveEditorToolShortcut(key) {
  if (typeof key !== 'string' || key.length !== 1) return null;
  switch (key.toLowerCase()) {
    case 'v': return EDITOR_TOOL_SHORTCUT.MOVE;
    case 'r': return EDITOR_TOOL_SHORTCUT.RECTANGLE;
    case 'h': return EDITOR_TOOL_SHORTCUT.HIGHLIGHT;
    case 't': return EDITOR_TOOL_SHORTCUT.TEXT;
    case 'n': return EDITOR_TOOL_SHORTCUT.NUMBERS;
    case 'b': return EDITOR_TOOL_SHORTCUT.BLUR;
    case 'f': return EDITOR_TOOL_SHORTCUT.FOCUS;
    case 'c': return EDITOR_TOOL_SHORTCUT.CROP;
    case 's': return EDITOR_TOOL_SHORTCUT.SHAPES_MENU;
    case 'p': return EDITOR_TOOL_SHORTCUT.PRIVACY_MENU;
    default: return null;
  }
}

/**
 * Slice C Backspace parity: plain, unmodified, non-repeating Backspace is a
 * canvas-delete candidate alongside Delete. Modifier chords keep their
 * native text/browser/OS semantics (never canvas Delete), and held-key
 * repeat performs at most one deletion per physical press (selection
 * disappears after the first, but the guard makes it explicit). Editable
 * targets, text-edit transactions, and Crop ownership are decided by the
 * caller's existing guards — this answers only "is this keypress shaped
 * like a canvas delete". Plain Delete keeps its existing contract untouched.
 */
export function isUnmodifiedBackspace(event) {
  if (!event || typeof event !== 'object') return false;
  if (event.key !== 'Backspace') return false;
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false;
  if (event.repeat) return false;
  return true;
}

/**
 * The Slice B dispatch gate (defined in Slice A so policy ships before any
 * letter does). True only for a safe editor-local single-key context:
 * a single printable non-space character, no Ctrl/Meta/Alt/Shift modifier,
 * no repeat, no IME composition, no active text-edit transaction, a
 * non-editable target, and no transient/menu owner for the key.
 *
 * Space/Enter/Tab/arrows are never eligible (native scroll/activation/
 * navigation must win); focused buttons therefore keep working and menu
 * arrow handling is unaffected.
 */
export function canHandleEditorSingleKeyShortcut(event, context = {}) {
  if (!event || typeof event !== 'object') return false;
  const { textEditingActive = false, transientOwnsKey = false } = context ?? {};
  if (textEditingActive || transientOwnsKey) return false;
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false;
  if (shouldSuppressSingleKeyShortcut(event)) return false;
  if (isEditableKeyboardTarget(event.target)) return false;
  const key = event.key;
  if (typeof key !== 'string' || key.length !== 1 || key === ' ') return false;
  return true;
}
