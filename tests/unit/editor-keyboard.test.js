import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  canHandleEditorSingleKeyShortcut,
  editorHistoryShortcut,
  hasPrimaryShortcutModifier,
  isEditableKeyboardTarget,
  isUnmodifiedBackspace,
  resolveEditorToolShortcut,
  EDITOR_TOOL_SHORTCUT,
  shouldSuppressSingleKeyShortcut,
} from '../../src/preview/editor-keyboard.js';

function fakeEvent(overrides = {}) {
  return { key: 'r', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false, target: { tagName: 'DIV' }, ...overrides };
}

function fakeTarget(overrides = {}) {
  return { tagName: 'DIV', isContentEditable: false, ...overrides };
}

// ---- isEditableKeyboardTarget ----

test('editable guard recognizes input, textarea, and select', () => {
  for (const tag of ['INPUT', 'TEXTAREA', 'SELECT', 'input', 'textarea']) {
    assert.equal(isEditableKeyboardTarget(fakeTarget({ tagName: tag })), true, tag);
  }
});

test('editable guard recognizes contenteditable roots and nested descendants', () => {
  assert.equal(isEditableKeyboardTarget(fakeTarget({ tagName: 'DIV', isContentEditable: true })), true);
  // A nested span inside a contenteditable region inherits isContentEditable.
  assert.equal(isEditableKeyboardTarget(fakeTarget({ tagName: 'SPAN', isContentEditable: true })), true);
});

test('editable guard rejects ordinary buttons, divs, canvas, and body', () => {
  for (const tag of ['BUTTON', 'DIV', 'CANVAS', 'BODY', 'SPAN']) {
    assert.equal(isEditableKeyboardTarget(fakeTarget({ tagName: tag })), false, tag);
  }
});

test('editable guard is safe for non-Element targets', () => {
  assert.equal(isEditableKeyboardTarget(null), false);
  assert.equal(isEditableKeyboardTarget(undefined), false);
  assert.equal(isEditableKeyboardTarget('input'), false);
  assert.equal(isEditableKeyboardTarget(42), false);
  assert.equal(isEditableKeyboardTarget({}), false);
});

// ---- hasPrimaryShortcutModifier ----

test('primary modifier is Ctrl or Meta, never Alt alone', () => {
  assert.equal(hasPrimaryShortcutModifier(fakeEvent({ ctrlKey: true })), true);
  assert.equal(hasPrimaryShortcutModifier(fakeEvent({ metaKey: true })), true);
  assert.equal(hasPrimaryShortcutModifier(fakeEvent({ ctrlKey: true, metaKey: true })), true);
  assert.equal(hasPrimaryShortcutModifier(fakeEvent()), false);
  assert.equal(hasPrimaryShortcutModifier(fakeEvent({ altKey: true })), false);
  assert.equal(hasPrimaryShortcutModifier(fakeEvent({ shiftKey: true })), false);
  assert.equal(hasPrimaryShortcutModifier(null), false);
});

// ---- editorHistoryShortcut ----

test('history shortcut preserves Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y', () => {
  assert.equal(editorHistoryShortcut(fakeEvent({ key: 'z', ctrlKey: true })), 'undo');
  assert.equal(editorHistoryShortcut(fakeEvent({ key: 'Z', ctrlKey: true })), 'undo');
  assert.equal(editorHistoryShortcut(fakeEvent({ key: 'z', ctrlKey: true, shiftKey: true })), 'redo');
  assert.equal(editorHistoryShortcut(fakeEvent({ key: 'y', ctrlKey: true })), 'redo');
});

test('history shortcut adds Meta parity without Alt reinterpretation', () => {
  assert.equal(editorHistoryShortcut(fakeEvent({ key: 'z', metaKey: true })), 'undo');
  assert.equal(editorHistoryShortcut(fakeEvent({ key: 'z', metaKey: true, shiftKey: true })), 'redo');
  assert.equal(editorHistoryShortcut(fakeEvent({ key: 'y', metaKey: true })), 'redo');
  assert.equal(editorHistoryShortcut(fakeEvent({ key: 'z', ctrlKey: true, altKey: true })), null);
  assert.equal(editorHistoryShortcut(fakeEvent({ key: 'z', metaKey: true, altKey: true })), null);
});

test('history shortcut ignores non-history keys', () => {
  assert.equal(editorHistoryShortcut(fakeEvent({ key: 'r', ctrlKey: true })), null);
  assert.equal(editorHistoryShortcut(fakeEvent({ key: 'z' })), null);
  assert.equal(editorHistoryShortcut(fakeEvent({ key: '+' })), null);
  assert.equal(editorHistoryShortcut(null), null);
});

// ---- shouldSuppressSingleKeyShortcut ----

test('repeat and IME composition suppress single-key dispatch', () => {
  assert.equal(shouldSuppressSingleKeyShortcut(fakeEvent({ repeat: true })), true);
  assert.equal(shouldSuppressSingleKeyShortcut(fakeEvent({ isComposing: true })), true);
  assert.equal(shouldSuppressSingleKeyShortcut(fakeEvent()), false);
  assert.equal(shouldSuppressSingleKeyShortcut(null), false);
});

// ---- canHandleEditorSingleKeyShortcut ----

test('plain letter on a safe target is eligible', () => {
  assert.equal(canHandleEditorSingleKeyShortcut(fakeEvent()), true);
  assert.equal(canHandleEditorSingleKeyShortcut(fakeEvent({ target: fakeTarget({ tagName: 'BUTTON' }) })), true);
  assert.equal(canHandleEditorSingleKeyShortcut(fakeEvent({ target: fakeTarget({ tagName: 'BODY' }) })), true);
});

test('modifier combinations are never single-key eligible', () => {
  assert.equal(canHandleEditorSingleKeyShortcut(fakeEvent({ ctrlKey: true })), false);
  assert.equal(canHandleEditorSingleKeyShortcut(fakeEvent({ metaKey: true })), false);
  assert.equal(canHandleEditorSingleKeyShortcut(fakeEvent({ altKey: true })), false);
  assert.equal(canHandleEditorSingleKeyShortcut(fakeEvent({ shiftKey: true })), false);
});

test('repeat, composition, text-edit-active, and transient owners suppress', () => {
  assert.equal(canHandleEditorSingleKeyShortcut(fakeEvent({ repeat: true })), false);
  assert.equal(canHandleEditorSingleKeyShortcut(fakeEvent({ isComposing: true })), false);
  assert.equal(canHandleEditorSingleKeyShortcut(fakeEvent(), { textEditingActive: true }), false);
  assert.equal(canHandleEditorSingleKeyShortcut(fakeEvent(), { transientOwnsKey: true }), false);
});

test('editable targets suppress, including nested contenteditable', () => {
  assert.equal(canHandleEditorSingleKeyShortcut(fakeEvent({ target: fakeTarget({ tagName: 'TEXTAREA' }) })), false);
  assert.equal(canHandleEditorSingleKeyShortcut(fakeEvent({ target: fakeTarget({ tagName: 'INPUT' }) })), false);
  assert.equal(canHandleEditorSingleKeyShortcut(fakeEvent({ target: fakeTarget({ tagName: 'SELECT' }) })), false);
  assert.equal(canHandleEditorSingleKeyShortcut(fakeEvent({ target: fakeTarget({ tagName: 'SPAN', isContentEditable: true }) })), false);
});

test('space, Enter, and multi-char keys are never eligible', () => {
  assert.equal(canHandleEditorSingleKeyShortcut(fakeEvent({ key: ' ' })), false);
  assert.equal(canHandleEditorSingleKeyShortcut(fakeEvent({ key: 'Enter' })), false);
  assert.equal(canHandleEditorSingleKeyShortcut(fakeEvent({ key: 'Escape' })), false);
  assert.equal(canHandleEditorSingleKeyShortcut(fakeEvent({ key: 'ArrowDown' })), false);
  assert.equal(canHandleEditorSingleKeyShortcut(fakeEvent({ key: 'Delete' })), false);
});

test('malformed events are ineligible, never throwing', () => {
  assert.equal(canHandleEditorSingleKeyShortcut(null), false);
  assert.equal(canHandleEditorSingleKeyShortcut(undefined), false);
  assert.equal(canHandleEditorSingleKeyShortcut({}), false);
  assert.equal(canHandleEditorSingleKeyShortcut(fakeEvent({ key: null })), false);
  assert.equal(canHandleEditorSingleKeyShortcut(fakeEvent({ target: null })), true);
});

// ---- Slice-A gap: contenteditable=false island ----

test('contenteditable=false island is not editable', () => {
  assert.equal(isEditableKeyboardTarget(fakeTarget({ tagName: 'DIV', isContentEditable: false })), false);
  assert.equal(
    canHandleEditorSingleKeyShortcut(fakeEvent({ target: fakeTarget({ tagName: 'DIV', isContentEditable: false }) })),
    true,
  );
});

// ---- Slice-A gap: Y history parity ----

test('history Y parity: Ctrl+Y, Ctrl+Shift+Y, Meta+Y, Meta+Shift+Y all redo', () => {
  assert.equal(editorHistoryShortcut(fakeEvent({ key: 'y', ctrlKey: true })), 'redo');
  assert.equal(editorHistoryShortcut(fakeEvent({ key: 'Y', ctrlKey: true })), 'redo');
  assert.equal(editorHistoryShortcut(fakeEvent({ key: 'y', ctrlKey: true, shiftKey: true })), 'redo');
  assert.equal(editorHistoryShortcut(fakeEvent({ key: 'y', metaKey: true })), 'redo');
  assert.equal(editorHistoryShortcut(fakeEvent({ key: 'y', metaKey: true, shiftKey: true })), 'redo');
});

// ---- Slice B: resolveEditorToolShortcut ----

test('tool mapping resolves all ten locked letters', () => {
  assert.equal(resolveEditorToolShortcut('v'), EDITOR_TOOL_SHORTCUT.MOVE);
  assert.equal(resolveEditorToolShortcut('r'), EDITOR_TOOL_SHORTCUT.RECTANGLE);
  assert.equal(resolveEditorToolShortcut('h'), EDITOR_TOOL_SHORTCUT.HIGHLIGHT);
  assert.equal(resolveEditorToolShortcut('t'), EDITOR_TOOL_SHORTCUT.TEXT);
  assert.equal(resolveEditorToolShortcut('n'), EDITOR_TOOL_SHORTCUT.NUMBERS);
  assert.equal(resolveEditorToolShortcut('b'), EDITOR_TOOL_SHORTCUT.BLUR);
  assert.equal(resolveEditorToolShortcut('f'), EDITOR_TOOL_SHORTCUT.FOCUS);
  assert.equal(resolveEditorToolShortcut('c'), EDITOR_TOOL_SHORTCUT.CROP);
  assert.equal(resolveEditorToolShortcut('s'), EDITOR_TOOL_SHORTCUT.SHAPES_MENU);
  assert.equal(resolveEditorToolShortcut('p'), EDITOR_TOOL_SHORTCUT.PRIVACY_MENU);
});

test('tool mapping is case-insensitive (Caps Lock R works)', () => {
  assert.equal(resolveEditorToolShortcut('R'), EDITOR_TOOL_SHORTCUT.RECTANGLE);
  assert.equal(resolveEditorToolShortcut('V'), EDITOR_TOOL_SHORTCUT.MOVE);
  assert.equal(resolveEditorToolShortcut('N'), EDITOR_TOOL_SHORTCUT.NUMBERS);
});

test('unmapped letters resolve to null and do nothing', () => {
  for (const key of ['e', 'l', 'a', 'x', 'q', 'g', 'j', 'k', 'E', 'X']) {
    assert.equal(resolveEditorToolShortcut(key), null, key);
  }
  assert.equal(resolveEditorToolShortcut(''), null);
  assert.equal(resolveEditorToolShortcut('Enter'), null);
  assert.equal(resolveEditorToolShortcut(' '), null);
  assert.equal(resolveEditorToolShortcut(null), null);
  assert.equal(resolveEditorToolShortcut(undefined), null);
});

test('Caps Lock R without Shift is eligible; Shift+R is rejected', () => {
  assert.equal(canHandleEditorSingleKeyShortcut(fakeEvent({ key: 'R', shiftKey: false })), true);
  assert.equal(canHandleEditorSingleKeyShortcut(fakeEvent({ key: 'R', shiftKey: true })), false);
  assert.equal(resolveEditorToolShortcut('R'), EDITOR_TOOL_SHORTCUT.RECTANGLE);
});

test('eligibility + mapping composition: unsafe contexts never dispatch', () => {
  const cases = [
    fakeEvent({ key: 'r', repeat: true }),
    fakeEvent({ key: 'r', isComposing: true }),
    fakeEvent({ key: 'r', ctrlKey: true }),
    fakeEvent({ key: 'r', metaKey: true }),
    fakeEvent({ key: 'r', target: fakeTarget({ tagName: 'TEXTAREA' }) }),
    fakeEvent({ key: 'n', target: fakeTarget({ tagName: 'SPAN', isContentEditable: true }) }),
  ];
  for (const event of cases) {
    assert.equal(canHandleEditorSingleKeyShortcut(event), false);
  }
  // And the eligible counterpart resolves.
  assert.equal(canHandleEditorSingleKeyShortcut(fakeEvent({ key: 'r' })), true);
  assert.equal(resolveEditorToolShortcut('r'), EDITOR_TOOL_SHORTCUT.RECTANGLE);
});

test('transient ownership suppresses even mapped letters', () => {
  assert.equal(canHandleEditorSingleKeyShortcut(fakeEvent({ key: 'r' }), { transientOwnsKey: true }), false);
  assert.equal(canHandleEditorSingleKeyShortcut(fakeEvent({ key: 's' }), { transientOwnsKey: true }), false);
  assert.equal(canHandleEditorSingleKeyShortcut(fakeEvent({ key: 'r' }), { transientOwnsKey: false }), true);
});

// ---- Slice C: isUnmodifiedBackspace ----

test('plain Backspace is a canvas-delete candidate; Delete is not its job', () => {
  assert.equal(isUnmodifiedBackspace(fakeEvent({ key: 'Backspace' })), true);
  assert.equal(isUnmodifiedBackspace(fakeEvent({ key: 'Delete' })), false);
  assert.equal(isUnmodifiedBackspace(fakeEvent({ key: 'backspace' })), false);
  assert.equal(isUnmodifiedBackspace(null), false);
  assert.equal(isUnmodifiedBackspace({}), false);
});

test('modified Backspace keeps native semantics, never canvas Delete', () => {
  assert.equal(isUnmodifiedBackspace(fakeEvent({ key: 'Backspace', ctrlKey: true })), false);
  assert.equal(isUnmodifiedBackspace(fakeEvent({ key: 'Backspace', metaKey: true })), false);
  assert.equal(isUnmodifiedBackspace(fakeEvent({ key: 'Backspace', altKey: true })), false);
  assert.equal(isUnmodifiedBackspace(fakeEvent({ key: 'Backspace', shiftKey: true })), false);
});

test('held Backspace performs at most one deletion per press', () => {
  assert.equal(isUnmodifiedBackspace(fakeEvent({ key: 'Backspace', repeat: true })), false);
});

test('Backspace never reaches single-key tool dispatch', () => {
  assert.equal(canHandleEditorSingleKeyShortcut(fakeEvent({ key: 'Backspace' })), false);
  assert.equal(resolveEditorToolShortcut('Backspace'), null);
});
