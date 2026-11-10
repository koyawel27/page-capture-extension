// Ephemeral presentation state. It is intentionally separate from
// editor-document.js so zoom, fit mode, and future selection state cannot alter
// the screenshot document or its exported pixels.

export const ZOOM_MODE = Object.freeze({ FIT: 'fit', CUSTOM: 'custom' });

export function createEditorViewState() {
  return Object.freeze({
    zoomMode: ZOOM_MODE.FIT,
    customZoom: 1,
    activeTool: 'select',
    selectionId: null,
    selectionIds: Object.freeze([]),
  });
}

export function withCustomZoom(viewState, zoom) {
  if (!(zoom > 0)) throw new RangeError('zoom must be > 0');
  return Object.freeze({ ...viewState, zoomMode: ZOOM_MODE.CUSTOM, customZoom: zoom });
}

export function withFitZoom(viewState) {
  return Object.freeze({ ...viewState, zoomMode: ZOOM_MODE.FIT });
}

export function withActiveTool(viewState, activeTool) {
  return Object.freeze({ ...viewState, activeTool });
}

export function withSelectionId(viewState, selectionId) {
  return withSelectionIds(viewState, selectionId ? [selectionId] : []);
}

/**
 * Temporary multi-selection (never persisted, never part of the document).
 * `selectionIds` is the ordered, de-duplicated set; `selectionId` names the
 * one selected annotation only when exactly one is selected, so every
 * single-object path (properties, handles, Enter-to-edit, resize) naturally
 * stays inactive for a multi-selection.
 */
export function withSelectionIds(viewState, ids) {
  const unique = Object.freeze([...new Set((ids ?? []).filter((id) => typeof id === 'string' && id))]);
  return Object.freeze({ ...viewState, selectionIds: unique, selectionId: unique.length === 1 ? unique[0] : null });
}

/** Toggle one id in the selection (Shift/Ctrl-click). */
export function withToggledSelection(viewState, id) {
  const current = viewState.selectionIds ?? [];
  return withSelectionIds(viewState, current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
}
