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
  return Object.freeze({ ...viewState, selectionId: selectionId ?? null });
}
