// Preview editor. The captured PNG remains immutable; document geometry always
// uses original source-image pixels and only export flattens it to a canvas.

import { MSG } from '../shared/messages.js';
import { USER_MESSAGES, ERR } from '../shared/errors.js';
import { buildPngFilename } from '../shared/naming.js';
import { createEditorDocument, withCropRect, createRectangleAnnotation, createEllipseAnnotation, createLineAnnotation, createArrowAnnotation, createHighlightAnnotation, createMarkerAnnotation, createTextAnnotation, createBlurAnnotation, createPixelateAnnotation, createRedactAnnotation, createFocusZoomAnnotation, nextMarkerNumber, withAddedAnnotation, withUpdatedAnnotation, withoutAnnotation, RECTANGLE_ANNOTATION_TYPE, ELLIPSE_ANNOTATION_TYPE, LINE_ANNOTATION_TYPE, ARROW_ANNOTATION_TYPE, HIGHLIGHT_ANNOTATION_TYPE, MARKER_ANNOTATION_TYPE, TEXT_ANNOTATION_TYPE, BLUR_ANNOTATION_TYPE, PIXELATE_ANNOTATION_TYPE, REDACT_ANNOTATION_TYPE, FOCUS_ZOOM_ANNOTATION_TYPE, PRIVACY_ANNOTATION_TYPES, DEFAULT_TEXT_STYLE, ANNOTATION_COLORS, STROKE_WIDTHS, RECTANGLE_FILL_MODES, TEXT_FONT_FAMILIES, TEXT_FONT_SIZES, BLUR_STRENGTHS, PIXELATE_BLOCK_SIZES, REDACT_COLORS, MIN_RECTANGLE_SIZE, MIN_LINE_LENGTH, MIN_ARROW_LENGTH, MIN_FOCUS_SOURCE_SIZE, DEFAULT_FOCUS_SOURCE_SIZE, MIN_CALLOUT_DIAMETER, DEFAULT_FOCUS_MAGNIFICATION } from './editor-document.js';
import { createDocumentHistory, currentDocument, commitDocument, undoDocument, redoDocument, canUndo, canRedo } from './editor-history.js';
import { createEditorViewState, withCustomZoom, withFitZoom, withActiveTool, withSelectionId, ZOOM_MODE } from './editor-view-state.js';
import { createImageViewportTransform, imageRectToViewport, sourcePointFromViewport, normalizeSourceRect, finalizeSourceRect, isSourceRectValid, moveSourceRect, resizeSourceRect, moveLine, moveLineEndpoint, finalizeLine, isLineValid, moveArrow, moveArrowEndpoint, finalizeArrow, isArrowValid, clampMarkerCenter, moveMarker, clampTextAnchor, moveText, resizeTextBox, finalizeTextBox, textBlockSize, annotationBounds, sourceRectsIntersect, moveFocusSource, moveFocusCallout, resizeFocusCallout, placeFocusZoomCallout, normalizeFocusSourceSquare, focusZoomCalloutDiameterForSourceSize, focusZoomConnectorSegment } from './editor-geometry.js';
import { renderEditorExport } from './editor-export.js';
import { createToolDefaults, toolDefaultFor, withToolDefault } from './editor-tool-defaults.js';
import { DEFAULT_TEXT_BOX_WIDTH, DEFAULT_TEXT_BOX_HEIGHT, MIN_TEXT_BOX_WIDTH, textBoxLayout } from './editor-text-layout.js';
import { placeToolPopover } from './editor-popover-position.js';
import { partitionAnnotationsForRender } from './editor-render-order.js';
import { renderPrivacyPixels } from './editor-privacy-renderer.js';
import { composeFocusZoomRegionPixels, focusZoomBaseRect, focusRegionCacheKey } from './editor-focus-sampler.js';

const TOOL = Object.freeze({ SELECT: 'select', RECTANGLE: 'rectangle', ELLIPSE: 'ellipse', LINE: 'line', ARROW: 'arrow', HIGHLIGHT: 'highlight', MARKER: 'marker', TEXT: 'text', BLUR: 'blur', PIXELATE: 'pixelate', REDACT: 'redact', FOCUS_ZOOM: 'focus-zoom', CROP: 'crop' });
const HANDLES = ['top-left', 'top', 'top-right', 'right', 'bottom-right', 'bottom', 'bottom-left', 'left'];
const MIN_ZOOM = 0.05;
const MAX_ZOOM = 8;
const MIN_CROP_SIZE = 8;
// Focus Zoom secondary visuals: the source indicator and connector share the
// annotation's border color at reduced alpha so they associate without
// competing with the screenshot or the callout. The source ring additionally
// carries a very faint inner veil (matching the live preview's contrast halo)
// so the dashed stroke stays visible over white/light screenshot content.
const FOCUS_SOURCE_RING_ALPHA = 0.45;
const FOCUS_SOURCE_RING_INNER_VEIL_ALPHA = 0.12;
const FOCUS_CONNECTOR_ALPHA = 0.55;

const els = {
  viewport: document.getElementById('viewport'), editorStage: document.getElementById('editor-stage'), editorOverlay: document.getElementById('editor-overlay'), annotationLayer: document.getElementById('annotation-layer'), cropSelection: document.getElementById('crop-selection'), shot: document.getElementById('shot'),
  infoName: document.getElementById('info-name'), infoDims: document.getElementById('info-dims'),
  zoomIn: document.getElementById('zoom-in'), zoomOut: document.getElementById('zoom-out'), zoomFit: document.getElementById('zoom-fit'), zoomFull: document.getElementById('zoom-full'), zoomLevel: document.getElementById('zoom-level'),
  select: document.getElementById('btn-select'), shapes: document.getElementById('btn-shapes'), shapesMenu: document.getElementById('shapes-menu'), rectangle: document.getElementById('btn-rectangle'), ellipse: document.getElementById('btn-ellipse'), line: document.getElementById('btn-line'), arrow: document.getElementById('btn-arrow'), privacy: document.getElementById('btn-privacy'), privacyMenu: document.getElementById('privacy-menu'), blur: document.getElementById('btn-blur'), pixelate: document.getElementById('btn-pixelate'), redact: document.getElementById('btn-redact'), highlight: document.getElementById('btn-highlight'), marker: document.getElementById('btn-marker'), text: document.getElementById('btn-text'), crop: document.getElementById('btn-crop'), undo: document.getElementById('btn-undo'), redo: document.getElementById('btn-redo'), deleteAnnotation: document.getElementById('btn-delete-annotation'), applyCrop: document.getElementById('btn-apply-crop'), cancelCrop: document.getElementById('btn-cancel-crop'), resetCrop: document.getElementById('btn-reset-crop'), textEditor: document.getElementById('text-editor'),
  optionsPopover: document.getElementById('options-popover'), optionsContext: document.getElementById('options-context'), propertyControls: document.getElementById('property-controls'),
  focus: document.getElementById('btn-focus'),
  copy: document.getElementById('btn-copy'), download: document.getElementById('btn-download'), truncatedNote: document.getElementById('truncated-note'), messageView: document.getElementById('message-view'), messageText: document.getElementById('message-text'), messageDetail: document.getElementById('message-detail'),
};

let naturalWidth = 0;
let naturalHeight = 0;
let meta = null;
let dataUrl = null;
let documentHistory = null;
let editorViewState = createEditorViewState();
let cropDraft = null;
let cropInteraction = null;
let annotationDraft = null;
let annotationInteraction = null;
let textEdit = null;
let annotationSequence = 0;
let toolDefaults = createToolDefaults();
let shapesMenuOpen = false;
let privacyMenuOpen = false;
let optionsPopoverOpen = false;
let popoverTool = null;
let pendingTextPointer = null;
let lastShapeTool = TOOL.RECTANGLE;
let lastPrivacyTool = TOOL.BLUR;

function showMessage(text, { detail = '' } = {}) {
  els.messageView.hidden = false;
  els.messageText.textContent = text;
  els.messageDetail.hidden = !detail;
  els.messageDetail.textContent = detail;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function currentEditorDocument() {
  return documentHistory ? currentDocument(documentHistory) : null;
}

function imageBounds() {
  const doc = currentEditorDocument();
  return { width: doc?.imageWidth ?? naturalWidth, height: doc?.imageHeight ?? naturalHeight };
}

function fullSourceRect() {
  const bounds = imageBounds();
  return { x: 0, y: 0, width: bounds.width, height: bounds.height };
}

function cropModeActive() { return editorViewState.activeTool === TOOL.CROP; }
function rectangleModeActive() { return editorViewState.activeTool === TOOL.RECTANGLE; }
function ellipseModeActive() { return editorViewState.activeTool === TOOL.ELLIPSE; }
function lineModeActive() { return editorViewState.activeTool === TOOL.LINE; }
function arrowModeActive() { return editorViewState.activeTool === TOOL.ARROW; }
function highlightModeActive() { return editorViewState.activeTool === TOOL.HIGHLIGHT; }
function markerModeActive() { return editorViewState.activeTool === TOOL.MARKER; }
function textModeActive() { return editorViewState.activeTool === TOOL.TEXT; }
function blurModeActive() { return editorViewState.activeTool === TOOL.BLUR; }
function pixelateModeActive() { return editorViewState.activeTool === TOOL.PIXELATE; }
function redactModeActive() { return editorViewState.activeTool === TOOL.REDACT; }
function focusModeActive() { return editorViewState.activeTool === TOOL.FOCUS_ZOOM; }
function textEditingActive() { return Boolean(textEdit); }

// Synthetic pointer events used by the extension-page harness do not have an
// active native pointer, so Chromium can reject setPointerCapture with
// NotFoundError. Real pointer streams still capture normally; the narrow
// guard keeps the interaction draft path running when capture is unavailable.
function captureEditorPointer(pointerId) {
  try { els.editorOverlay.setPointerCapture(pointerId); }
  catch (error) { if (error?.name !== 'NotFoundError') throw error; }
}

function visibleSourceRect() {
  if (cropModeActive()) return fullSourceRect();
  return currentEditorDocument()?.cropRect ?? fullSourceRect();
}

function selectedAnnotation() {
  const id = editorViewState.selectionId;
  return id ? currentEditorDocument()?.annotations.find((annotation) => annotation.id === id) ?? null : null;
}

function annotationIsFullyVisible(annotation, visible = visibleSourceRect()) {
  const bounds = annotationBounds(annotation);
  return bounds.x >= visible.x && bounds.y >= visible.y && bounds.x + bounds.width <= visible.x + visible.width && bounds.y + bounds.height <= visible.y + visible.height;
}

function fitScale() {
  const cw = els.viewport.clientWidth - 32;
  const ch = els.viewport.clientHeight - 32;
  const visible = visibleSourceRect();
  return visible.width > 0 && cw > 0 && ch > 0 ? Math.min(cw / visible.width, ch / visible.height, 1) : 1;
}

function currentZoom() {
  return editorViewState.zoomMode === ZOOM_MODE.FIT ? fitScale() : editorViewState.customZoom;
}

function applyZoom() {
  const zoom = currentZoom();
  const visible = visibleSourceRect();
  const stageBounds = imageRectToViewport({ x: 0, y: 0, width: visible.width, height: visible.height }, createImageViewportTransform({ zoom }));
  els.editorStage.style.width = `${Math.max(1, Math.round(stageBounds.width))}px`;
  els.editorStage.style.height = `${Math.max(1, Math.round(stageBounds.height))}px`;
  els.shot.style.width = `${Math.max(1, Math.round(naturalWidth * zoom))}px`;
  els.shot.style.height = `${Math.max(1, Math.round(naturalHeight * zoom))}px`;
  els.shot.style.transform = `translate(${-visible.x * zoom}px, ${-visible.y * zoom}px)`;
  els.editorOverlay.dataset.imageScale = String(zoom);
  els.editorOverlay.dataset.tool = editorViewState.activeTool;
  els.zoomLevel.textContent = `${Math.round(zoom * 100)}%`;
  renderCropOverlay();
  renderAnnotations();
}

function setCustomZoom(zoom) {
  editorViewState = withCustomZoom(editorViewState, Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom)));
  applyZoom();
}

function setSelection(id) { editorViewState = withSelectionId(editorViewState, id); }

function reconcileSelection() {
  if (editorViewState.selectionId && !selectedAnnotation()) setSelection(null);
}

function setActiveTool(tool) {
  if (textEdit) commitTextEdit();
  cropInteraction = null;
  annotationInteraction = null;
  annotationDraft = null;
  if (tool !== TOOL.SELECT && tool !== TOOL.CROP && toolDefaultFor(toolDefaults, tool) && selectedAnnotation()?.type !== tool) setSelection(null);
  closeToolbarTransientUI({ exceptPopoverTool: tool });
  editorViewState = withActiveTool(editorViewState, tool);
  updateEditorUi();
}

function setCropMode(enabled) {
  if (textEdit) commitTextEdit();
  cropInteraction = null;
  annotationInteraction = null;
  annotationDraft = null;
  cropDraft = enabled ? cloneRect(currentEditorDocument()?.cropRect) : null;
  setSelection(null);
  editorViewState = withActiveTool(editorViewState, enabled ? TOOL.CROP : TOOL.SELECT);
  updateEditorUi();
}

function wireZoomControls() {
  els.zoomIn.addEventListener('click', () => setCustomZoom(currentZoom() * 1.25));
  els.zoomOut.addEventListener('click', () => setCustomZoom(currentZoom() / 1.25));
  els.zoomFit.addEventListener('click', () => { editorViewState = withFitZoom(editorViewState); applyZoom(); });
  els.zoomFull.addEventListener('click', () => setCustomZoom(1));
  document.addEventListener('keydown', (event) => {
    if (textEditingActive()) return;
    if (event.target?.matches?.('input, textarea, select, [contenteditable="true"]')) return;
    if (event.key === 'Escape') {
      if (optionsPopoverOpen) { event.preventDefault(); setOptionsPopoverOpen(false); }
      else if (cropModeActive()) { event.preventDefault(); setCropMode(false); }
      else if (annotationInteraction || annotationDraft) { event.preventDefault(); cancelAnnotationInteraction(); }
      else if (editorViewState.activeTool !== TOOL.SELECT) { event.preventDefault(); setActiveTool(TOOL.SELECT); }
      else if (editorViewState.selectionId) { event.preventDefault(); setSelection(null); updateEditorUi(); }
    } else if (event.key === 'Delete' && !cropModeActive()) {
      event.preventDefault(); deleteSelectedAnnotation();
    } else if (event.key === 'Enter' && !cropModeActive() && selectedAnnotation()?.type === TEXT_ANNOTATION_TYPE) {
      event.preventDefault(); beginTextEdit(selectedAnnotation());
    } else if (event.ctrlKey && !event.altKey && event.key.toLowerCase() === 'z') {
      event.preventDefault(); if (event.shiftKey) redo(); else undo();
    } else if (event.ctrlKey && !event.altKey && event.key.toLowerCase() === 'y') {
      event.preventDefault(); redo();
    } else if (event.ctrlKey && (event.key === '+' || event.key === '=')) {
      event.preventDefault(); setCustomZoom(currentZoom() * 1.25);
    } else if (event.ctrlKey && event.key === '-') {
      event.preventDefault(); setCustomZoom(currentZoom() / 1.25);
    } else if (event.key === '0') {
      editorViewState = withFitZoom(editorViewState); applyZoom();
    } else if (event.key === '1') setCustomZoom(1);
  });
  new ResizeObserver(() => { if (editorViewState.zoomMode === ZOOM_MODE.FIT) applyZoom(); }).observe(els.viewport);
}

function exportDataUrl() {
  return renderEditorExport({ document: currentEditorDocument(), originalDataUrl: dataUrl, renderEditedDocument }).dataUrl;
}

function wireExportControls() {
  els.download.addEventListener('click', () => {
    if (textEdit) commitTextEdit();
    const anchor = document.createElement('a');
    anchor.href = exportDataUrl();
    anchor.download = buildPngFilename({ host: meta?.host });
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  });
  els.copy.addEventListener('click', async () => {
    if (textEdit) commitTextEdit();
    const label = els.copy.textContent;
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': await (await fetch(exportDataUrl())).blob() })]);
      els.copy.textContent = 'Copied ✓';
    } catch (error) {
      console.error('[PageCapture preview] clipboard write failed:', error);
      els.copy.textContent = 'Copy failed';
    } finally { setTimeout(() => (els.copy.textContent = label), 1600); }
  });
}

function wireEditorControls() {
  els.select.addEventListener('click', () => setActiveTool(TOOL.SELECT));
  els.shapes.addEventListener('click', () => setShapesMenuOpen(!shapesMenuOpen));
  // Menu keyboard contract: ArrowDown/ArrowUp on the closed trigger open the
  // menu and focus its first/last item; Enter/Space activate (native button
  // behavior); Escape closes and restores trigger focus. Tab is NOT trapped.
  els.shapes.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') { event.preventDefault(); openMenuAndFocus(els.shapesMenu, shapesMenuItems(), 'first'); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); openMenuAndFocus(els.shapesMenu, shapesMenuItems(), 'last'); }
    else if (event.key === 'Escape') setShapesMenuOpen(false);
  });
  els.shapesMenu.addEventListener('keydown', (event) => {
    if (handleMenuArrowKeys(event, shapesMenuItems())) return;
    if (event.key === 'Escape') { event.preventDefault(); setShapesMenuOpen(false); els.shapes.focus(); }
  });
  els.privacy.addEventListener('click', () => setPrivacyMenuOpen(!privacyMenuOpen));
  els.privacy.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') { event.preventDefault(); openMenuAndFocus(els.privacyMenu, privacyMenuItems(), 'first'); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); openMenuAndFocus(els.privacyMenu, privacyMenuItems(), 'last'); }
    else if (event.key === 'Escape') setPrivacyMenuOpen(false);
  });
  els.privacyMenu.addEventListener('keydown', (event) => {
    if (handleMenuArrowKeys(event, privacyMenuItems())) return;
    if (event.key === 'Escape') { event.preventDefault(); setPrivacyMenuOpen(false); els.privacy.focus(); }
  });
  els.rectangle.addEventListener('click', () => { lastShapeTool = TOOL.RECTANGLE; setActiveTool(TOOL.RECTANGLE); setOptionsPopoverOpen(true, TOOL.RECTANGLE); });
  els.ellipse.addEventListener('click', () => { lastShapeTool = TOOL.ELLIPSE; setActiveTool(TOOL.ELLIPSE); setOptionsPopoverOpen(true, TOOL.ELLIPSE); });
  els.line.addEventListener('click', () => { lastShapeTool = TOOL.LINE; setActiveTool(TOOL.LINE); setOptionsPopoverOpen(true, TOOL.LINE); });
  els.arrow.addEventListener('click', () => { lastShapeTool = TOOL.ARROW; setActiveTool(TOOL.ARROW); setOptionsPopoverOpen(true, TOOL.ARROW); });
  els.blur.addEventListener('click', () => { lastPrivacyTool = TOOL.BLUR; setActiveTool(TOOL.BLUR); setOptionsPopoverOpen(true, TOOL.BLUR); });
  els.pixelate.addEventListener('click', () => { lastPrivacyTool = TOOL.PIXELATE; setActiveTool(TOOL.PIXELATE); setOptionsPopoverOpen(true, TOOL.PIXELATE); });
  els.redact.addEventListener('click', () => { lastPrivacyTool = TOOL.REDACT; setActiveTool(TOOL.REDACT); setOptionsPopoverOpen(true, TOOL.REDACT); });
  els.highlight.addEventListener('click', () => { setActiveTool(TOOL.HIGHLIGHT); setOptionsPopoverOpen(true, TOOL.HIGHLIGHT); });
  els.marker.addEventListener('click', () => { setActiveTool(TOOL.MARKER); setOptionsPopoverOpen(true, TOOL.MARKER); });
  els.text.addEventListener('click', () => { setActiveTool(TOOL.TEXT); setOptionsPopoverOpen(true, TOOL.TEXT); });
  els.focus.addEventListener('click', () => { setActiveTool(TOOL.FOCUS_ZOOM); setOptionsPopoverOpen(true, TOOL.FOCUS_ZOOM); });
  els.crop.addEventListener('click', () => setCropMode(true));
  els.applyCrop.addEventListener('click', applyCrop);
  els.cancelCrop.addEventListener('click', () => setCropMode(false));
  els.resetCrop.addEventListener('click', resetCrop);
  els.undo.addEventListener('click', undo);
  els.redo.addEventListener('click', redo);
  els.deleteAnnotation.addEventListener('click', deleteSelectedAnnotation);
  els.editorOverlay.addEventListener('pointerdown', startEditorInteraction);
  els.editorOverlay.addEventListener('pointermove', continueEditorInteraction);
  els.editorOverlay.addEventListener('pointerup', (event) => endEditorInteraction(event, false));
  els.editorOverlay.addEventListener('pointercancel', (event) => endEditorInteraction(event, true));
  els.editorOverlay.addEventListener('dblclick', startTextEditFromDoubleClick);
  document.addEventListener('pointerdown', commitTextOnOutsidePointer, true);
  document.addEventListener('pointerdown', (event) => {
    if (shapesMenuOpen && !event.target.closest('.shapes-menu-wrap') && event.target !== els.shapes) setShapesMenuOpen(false);
    if (privacyMenuOpen && !event.target.closest('.privacy-anchor-wrap') && event.target !== els.privacy) setPrivacyMenuOpen(false);
    if (optionsPopoverOpen && !event.target.closest('#options-popover') && !event.target.closest('#btn-highlight, #btn-marker, #btn-text, #btn-focus, #btn-shapes, #btn-privacy')) setOptionsPopoverOpen(false);
  }, true);
  window.addEventListener('resize', positionOptionsPopover);
  els.textEditor.addEventListener('input', () => { if (textEdit) textEdit.text = els.textEditor.value; resizeTextEditor(); });
  els.textEditor.addEventListener('keydown', handleTextEditorKeydown);
  els.textEditor.addEventListener('blur', commitTextOnBlur);
}

/**
 * The one toolbar transient-UI rule (M-38): at most ONE panel — Shapes menu,
 * Privacy menu, or the tool options popover — may be open at a time. Every
 * opener funnels through here so no cross-category combination (e.g. Privacy
 * menu + Highlight options) can ever overlap.
 */
function closeToolbarTransientUI({ exceptPopoverTool = null, exceptMenu = null } = {}) {
  if (exceptMenu !== 'shapes') setShapesMenuOpen(false);
  if (exceptMenu !== 'privacy') setPrivacyMenuOpen(false);
  if (!exceptPopoverTool || popoverTool !== exceptPopoverTool) setOptionsPopoverOpen(false);
}

function setShapesMenuOpen(open) {
  shapesMenuOpen = Boolean(open) && !cropModeActive();
  if (shapesMenuOpen) {
    // Opening Shapes excludes every other toolbar panel.
    privacyMenuOpen = false;
    els.privacyMenu.hidden = true;
    els.privacy.setAttribute('aria-expanded', 'false');
    setOptionsPopoverOpen(false);
  }
  els.shapesMenu.hidden = !shapesMenuOpen;
  els.shapes.setAttribute('aria-expanded', String(shapesMenuOpen));
}

function shapesMenuItems() { return [els.rectangle, els.ellipse, els.line, els.arrow]; }

function privacyMenuItems() { return [els.blur, els.pixelate, els.redact]; }

function focusMenuItem(items, index) {
  const item = items[Math.max(0, Math.min(index, items.length - 1))];
  if (item) item.focus();
}

/** Open a dropdown menu and move DOM focus to its first or last enabled item. */
function openMenuAndFocus(menu, items, position) {
  const isShapes = menu === els.shapesMenu;
  if (isShapes) setShapesMenuOpen(true); else setPrivacyMenuOpen(true);
  const enabled = items.filter((item) => !item.disabled);
  if (!enabled.length) return;
  const target = position === 'last' ? enabled.length - 1 : 0;
  // Focus synchronously: the hidden→shown layout flip must be complete before
  // .focus() so the browser can actually move DOM focus into the menu (an
  // rAF deferral raced the harness and real clicks alike).
  focusMenuItem(enabled, target);
}

/**
 * Roving-arrow navigation inside an open dropdown menu: ArrowDown/ArrowUp
 * move with wrap-around, Home/End jump to the ends. Other keys fall through
 * to the browser (notably Tab, which keeps normal toolbar flow — no trap).
 */
function handleMenuArrowKeys(event, items) {
  const enabled = items.filter((item) => !item.disabled);
  if (!enabled.length) return false;
  const currentIndex = enabled.indexOf(document.activeElement);
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    focusMenuItem(enabled, currentIndex < 0 ? 0 : (currentIndex + 1) % enabled.length);
    return true;
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault();
    focusMenuItem(enabled, currentIndex < 0 ? enabled.length - 1 : (currentIndex - 1 + enabled.length) % enabled.length);
    return true;
  }
  if (event.key === 'Home') {
    event.preventDefault();
    focusMenuItem(enabled, 0);
    return true;
  }
  if (event.key === 'End') {
    event.preventDefault();
    focusMenuItem(enabled, enabled.length - 1);
    return true;
  }
  return false;
}

function setPrivacyMenuOpen(open) {
  privacyMenuOpen = Boolean(open) && !cropModeActive();
  if (privacyMenuOpen) {
    // Opening Privacy excludes every other toolbar panel.
    shapesMenuOpen = false;
    els.shapesMenu.hidden = true;
    els.shapes.setAttribute('aria-expanded', 'false');
    setOptionsPopoverOpen(false);
  }
  els.privacyMenu.hidden = !privacyMenuOpen;
  els.privacy.setAttribute('aria-expanded', String(privacyMenuOpen));
}

function setOptionsPopoverOpen(open, tool = popoverTool) {
  popoverTool = tool;
  optionsPopoverOpen = Boolean(open) && Boolean(propertyTarget()) && !cropModeActive();
  if (optionsPopoverOpen) {
    // Opening a tool-options popover excludes both dropdown menus (M-38: the
    // Privacy menu used to survive Highlight opening and overlap it).
    closeToolbarTransientUI({ exceptPopoverTool: tool });
  }
  els.optionsPopover.hidden = !optionsPopoverOpen;
  for (const button of [els.shapes, els.privacy, els.highlight, els.marker, els.text]) button.setAttribute('aria-expanded', String(optionsPopoverOpen && toolMatchesButton(tool, button)));
  if (optionsPopoverOpen) {
    positionOptionsPopover();
    requestAnimationFrame(positionOptionsPopover);
  }
}

function toolMatchesButton(tool, button) { return (tool === TOOL.RECTANGLE || tool === TOOL.ELLIPSE || tool === TOOL.LINE || tool === TOOL.ARROW) ? button === els.shapes : (tool === TOOL.BLUR || tool === TOOL.PIXELATE || tool === TOOL.REDACT) ? button === els.privacy : tool === TOOL.HIGHLIGHT ? button === els.highlight : tool === TOOL.MARKER ? button === els.marker : tool === TOOL.TEXT ? button === els.text : tool === TOOL.FOCUS_ZOOM ? button === els.focus : false; }

function popoverTrigger(tool = popoverTool) {
  return (tool === TOOL.RECTANGLE || tool === TOOL.ELLIPSE || tool === TOOL.LINE || tool === TOOL.ARROW) ? els.shapes
    : (tool === TOOL.BLUR || tool === TOOL.PIXELATE || tool === TOOL.REDACT) ? els.privacy
    : tool === TOOL.HIGHLIGHT ? els.highlight
      : tool === TOOL.MARKER ? els.marker
        : tool === TOOL.TEXT ? els.text
          : tool === TOOL.FOCUS_ZOOM ? els.focus : null;
}

function positionOptionsPopover() {
  if (!optionsPopoverOpen || els.optionsPopover.hidden) return;
  const trigger = popoverTrigger();
  if (!trigger) return;
  const position = placeToolPopover({
    triggerRect: trigger.getBoundingClientRect(),
    popoverSize: { width: els.optionsPopover.offsetWidth, height: els.optionsPopover.offsetHeight },
    viewportSize: { width: window.innerWidth, height: window.innerHeight },
  });
  els.optionsPopover.style.left = `${Math.round(position.left)}px`;
  els.optionsPopover.style.top = `${Math.round(position.top)}px`;
  els.optionsPopover.dataset.placement = position.placement;
}

function applyCrop() {
  if (!isSourceRectValid(cropDraft, imageBounds(), MIN_CROP_SIZE)) return;
  documentHistory = commitDocument(documentHistory, withCropRect(currentEditorDocument(), cropDraft));
  setCropMode(false);
}

function resetCrop() {
  if (!currentEditorDocument()?.cropRect) return;
  documentHistory = commitDocument(documentHistory, withCropRect(currentEditorDocument(), null));
  setSelection(null);
  updateEditorUi();
}

function undo() {
  if (cropModeActive() || annotationInteraction || annotationDraft || textEdit) return;
  documentHistory = undoDocument(documentHistory);
  reconcileSelection();
  updateEditorUi();
}

function redo() {
  if (cropModeActive() || annotationInteraction || annotationDraft || textEdit) return;
  documentHistory = redoDocument(documentHistory);
  reconcileSelection();
  updateEditorUi();
}

function deleteSelectedAnnotation() {
  const selected = selectedAnnotation();
  if (!selected || cropModeActive() || textEdit) return;
  documentHistory = commitDocument(documentHistory, withoutAnnotation(currentEditorDocument(), selected.id));
  setSelection(null);
  updateEditorUi();
}

function updateEditorUi() {
  const doc = currentEditorDocument();
  const cropMode = cropModeActive();
  els.select.hidden = cropMode;
  els.shapes.hidden = cropMode;
  els.privacy.hidden = cropMode;
  if (cropMode) { setShapesMenuOpen(false); setPrivacyMenuOpen(false); }
  els.highlight.hidden = cropMode;
  els.marker.hidden = cropMode;
  els.text.hidden = cropMode;
  els.focus.hidden = cropMode;
  els.crop.hidden = cropMode;
  els.applyCrop.hidden = !cropMode;
  els.cancelCrop.hidden = !cropMode;
  els.resetCrop.hidden = cropMode || !doc?.cropRect;
  els.deleteAnnotation.hidden = cropMode || !selectedAnnotation();
  els.undo.disabled = cropMode || !canUndo(documentHistory);
  els.redo.disabled = cropMode || !canRedo(documentHistory);
  els.applyCrop.disabled = !isSourceRectValid(cropDraft, imageBounds(), MIN_CROP_SIZE);
  els.editorOverlay.hidden = !doc;
  els.editorOverlay.setAttribute('aria-hidden', String(!doc || !textEdit));
  els.annotationLayer.style.pointerEvents = cropMode ? 'none' : '';
  updateToolActiveState();
  renderOptions();
  updateImageInfo();
  applyZoom();
}

function updateToolActiveState() {
  const active = editorViewState.activeTool;
  const shapeTools = [TOOL.RECTANGLE, TOOL.ELLIPSE, TOOL.LINE, TOOL.ARROW];
  const privacyTools = [TOOL.BLUR, TOOL.PIXELATE, TOOL.REDACT];
  const shapeActive = shapeTools.includes(active);
  const privacyActive = privacyTools.includes(active);
  for (const [button, isActive] of [[els.select, active === TOOL.SELECT], [els.shapes, shapeActive], [els.privacy, privacyActive], [els.highlight, active === TOOL.HIGHLIGHT], [els.marker, active === TOOL.MARKER], [els.text, active === TOOL.TEXT], [els.focus, active === TOOL.FOCUS_ZOOM], [els.crop, active === TOOL.CROP]]) {
    button.classList.toggle('is-active-tool', isActive);
    button.setAttribute('aria-pressed', String(isActive));
  }
  // The Focus Zoom button carries the popover-expanded state like the other
  // tool-owned option triggers.
  els.focus.setAttribute('aria-expanded', String(optionsPopoverOpen && popoverTool === TOOL.FOCUS_ZOOM));
  const selectedType = selectedAnnotation()?.type;
  const selectedShape = shapeTools.includes(selectedType) ? selectedType : null;
  const currentShape = shapeTools.includes(active) ? active : selectedShape ?? lastShapeTool;
  for (const [button, tool] of [[els.rectangle, TOOL.RECTANGLE], [els.ellipse, TOOL.ELLIPSE], [els.line, TOOL.LINE], [els.arrow, TOOL.ARROW]]) {
    const isCurrent = tool === currentShape;
    button.classList.toggle('is-active-subtool', isCurrent);
    button.setAttribute('aria-checked', String(isCurrent));
  }
  const selectedPrivacy = privacyTools.includes(selectedType) ? selectedType : null;
  const currentPrivacy = privacyTools.includes(active) ? active : selectedPrivacy ?? lastPrivacyTool;
  for (const [button, tool] of [[els.blur, TOOL.BLUR], [els.pixelate, TOOL.PIXELATE], [els.redact, TOOL.REDACT]]) {
    const isCurrent = tool === currentPrivacy;
    button.classList.toggle('is-active-subtool', isCurrent);
    button.setAttribute('aria-checked', String(isCurrent));
  }
}

function propertyTarget() {
  const selected = selectedAnnotation();
  if (selected) return { type: selected.type, style: selected.style, selected: true };
  const type = editorViewState.activeTool;
  return toolDefaultFor(toolDefaults, type) ? { type, style: toolDefaultFor(toolDefaults, type), selected: false } : null;
}

function renderOptions() {
  const target = !cropModeActive() ? propertyTarget() : null;
  if (!target) setOptionsPopoverOpen(false);
  els.propertyControls.replaceChildren();
  if (!target) return;
  els.optionsContext.textContent = target.selected ? `${labelForType(target.type)} selected` : `Next ${labelForType(target.type)}`;
  const change = (changes) => applyStyleChange(target, changes);
  switch (target.type) {
    case RECTANGLE_ANNOTATION_TYPE:
    case ELLIPSE_ANNOTATION_TYPE:
      els.propertyControls.append(
        createColorControl('Stroke color', target.style.strokeColor, (color) => change({ strokeColor: color })),
        createSelectControl('Fill', target.style.fillMode, RECTANGLE_FILL_MODES.map((value) => ({ value, label: value === 'none' ? 'None' : 'Solid' })), (fillMode) => change({ fillMode })),
        ...(target.style.fillMode === 'solid' ? [createColorControl('Fill color', target.style.fillColor, (fillColor) => change({ fillColor }))] : []),
        createSelectControl('Stroke width', target.style.strokeWidth, STROKE_WIDTHS.map((value) => ({ value, label: `${value} pixels` })), (strokeWidth) => change({ strokeWidth: Number(strokeWidth) })),
      );
      break;
    case LINE_ANNOTATION_TYPE:
      els.propertyControls.append(
        createColorControl('Line color', target.style.color, (color) => change({ color })),
        createSelectControl('Thickness', target.style.strokeWidth, STROKE_WIDTHS.map((value) => ({ value, label: `${value} pixels` })), (strokeWidth) => change({ strokeWidth: Number(strokeWidth) })),
      );
      break;
    case ARROW_ANNOTATION_TYPE:
      els.propertyControls.append(
        createColorControl('Arrow color', target.style.color, (color) => change({ color })),
        createSelectControl('Thickness', target.style.strokeWidth, STROKE_WIDTHS.map((value) => ({ value, label: `${value} pixels` })), (strokeWidth) => change({ strokeWidth: Number(strokeWidth) })),
      );
      break;
    case HIGHLIGHT_ANNOTATION_TYPE:
      els.propertyControls.append(createColorControl('Highlight color', target.style.color, (color) => change({ color })));
      break;
    case MARKER_ANNOTATION_TYPE:
      els.propertyControls.append(createColorControl('Marker color', target.style.color, (color) => change({ color })));
      break;
    case TEXT_ANNOTATION_TYPE:
      els.propertyControls.append(
        createSelectControl('Font', target.style.fontFamily, TEXT_FONT_FAMILIES.map((value) => ({ value, label: value })), (fontFamily) => change({ fontFamily })),
        createSelectControl('Font size', target.style.fontSize, TEXT_FONT_SIZES.map((value) => ({ value, label: `${value} pixels` })), (fontSize) => change({ fontSize: Number(fontSize) })),
        createColorControl('Text color', target.style.color, (color) => change({ color })),
      );
      break;
    case BLUR_ANNOTATION_TYPE:
      els.propertyControls.append(createSelectControl('Strength', target.style.strength, BLUR_STRENGTHS.map((value, index) => ({ value, label: ['Light', 'Medium', 'Strong'][index] })), (strength) => change({ strength: Number(strength) })));
      break;
    case PIXELATE_ANNOTATION_TYPE:
      els.propertyControls.append(createSelectControl('Block size', target.style.blockSize, PIXELATE_BLOCK_SIZES.map((value, index) => ({ value, label: ['Small', 'Medium', 'Large'][index] })), (blockSize) => change({ blockSize: Number(blockSize) })));
      break;
    case REDACT_ANNOTATION_TYPE:
      els.propertyControls.append(createSelectControl('Color', target.style.color, REDACT_COLORS.map((value) => ({ value, label: value === '#000000' ? 'Black' : 'White' })), (color) => change({ color })));
      break;
    case FOCUS_ZOOM_ANNOTATION_TYPE:
      els.propertyControls.append(
        createColorControl('Border color', target.style.borderColor, (borderColor) => change({ borderColor })),
        createSelectControl('Border thickness', target.style.strokeWidth, STROKE_WIDTHS.map((value) => ({ value, label: `${value} pixels` })), (strokeWidth) => change({ strokeWidth: Number(strokeWidth) })),
      );
      break;
    default:
      setOptionsPopoverOpen(false);
  }
  if (optionsPopoverOpen) {
    positionOptionsPopover();
    requestAnimationFrame(positionOptionsPopover);
  }
}

function labelForType(type) {
  return ({ rectangle: 'Rectangle', ellipse: 'Ellipse', line: 'Line', arrow: 'Arrow', highlight: 'Highlight', marker: 'Marker', text: 'Text', blur: 'Blur', pixelate: 'Pixelate', redact: 'Redact', 'focus-zoom': 'Focus Zoom' })[type] ?? 'Annotation';
}

function createSelectControl(label, value, options, onChange) {
  const field = document.createElement('label');
  field.className = 'property-field';
  field.textContent = label;
  const select = document.createElement('select');
  select.className = 'property-select';
  select.setAttribute('aria-label', label);
  for (const option of options) {
    const item = document.createElement('option');
    item.value = String(option.value);
    item.textContent = option.label;
    item.selected = String(option.value) === String(value);
    select.append(item);
  }
  select.addEventListener('change', () => onChange(select.value));
  field.append(select);
  return field;
}

function createColorControl(label, value, onChange) {
  const field = document.createElement('div');
  field.className = 'property-field';
  field.setAttribute('role', 'group');
  field.setAttribute('aria-label', label);
  const caption = document.createElement('span');
  caption.textContent = label;
  const swatches = document.createElement('div');
  swatches.className = 'color-swatches';
  for (const color of ANNOTATION_COLORS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `color-swatch${color.value === value ? ' is-active' : ''}`;
    button.style.setProperty('--swatch-color', color.value);
    button.title = `${label}: ${color.name}`;
    button.setAttribute('aria-label', `${label}: ${color.name}`);
    button.setAttribute('aria-pressed', String(color.value === value));
    button.addEventListener('click', () => onChange(color.value));
    swatches.append(button);
  }
  field.append(caption, swatches);
  return field;
}

function applyStyleChange(target, changes) {
  if (target.selected) {
    const selected = selectedAnnotation();
    if (!selected || selected.type !== target.type) return;
    documentHistory = commitDocument(documentHistory, withUpdatedAnnotation(currentEditorDocument(), selected.id, { style: changes }));
  } else if (editorViewState.activeTool === target.type) {
    toolDefaults = withToolDefault(toolDefaults, target.type, changes);
  }
  updateEditorUi();
}

function renderCropOverlay() {
  if (!cropModeActive() || !cropDraft) { els.cropSelection.hidden = true; return; }
  const rect = imageRectToViewport(cropDraft, createImageViewportTransform({ zoom: currentZoom() }));
  els.cropSelection.hidden = false;
  els.cropSelection.style.left = `${rect.x}px`;
  els.cropSelection.style.top = `${rect.y}px`;
  els.cropSelection.style.width = `${Math.max(0, rect.width)}px`;
  els.cropSelection.style.height = `${Math.max(0, rect.height)}px`;
}

function renderAnnotations() {
  const doc = currentEditorDocument();
  if (!doc) return;
  const visible = visibleSourceRect();
  const zoom = currentZoom();
  els.annotationLayer.replaceChildren();
  const presentedById = new Map(doc.annotations.map((annotation) => [annotation.id, annotationInteraction?.id === annotation.id ? { ...annotation, ...annotationInteraction.currentRect } : annotation]));
  const ordered = partitionAnnotationsForRender(doc.annotations);
  for (const annotation of [...ordered.privacy, ...ordered.focusZoom, ...ordered.content]) {
    if (textEdit?.id === annotation.id) continue;
    const presented = presentedById.get(annotation.id);
    if (sourceRectsIntersect(annotationBounds(presented), visible)) els.annotationLayer.append(createAnnotationElement(presented, visible, zoom));
  }
  // Privacy effects stay below normal annotations, but an active privacy
  // selection remains visible and editable above the composed preview.
  const selected = selectedAnnotation();
  if (selected && [BLUR_ANNOTATION_TYPE, PIXELATE_ANNOTATION_TYPE, REDACT_ANNOTATION_TYPE].includes(selected.type)) {
    const presented = presentedById.get(selected.id);
    if (sourceRectsIntersect(annotationBounds(presented), visible)) {
      const effect = [...els.annotationLayer.children].find((item) => item.classList.contains('annotation-privacy') && item.dataset.annotationId === selected.id);
      effect?.append(createPrivacySelectionElement(presented, visible, zoom, { local: true }));
    }
  }
  if (!cropModeActive() && annotationDraft) els.annotationLayer.append(createAnnotationElement({ ...annotationDraft, id: 'draft' }, visible, zoom, true));
  renderTextEditor();
}

function createAnnotationElement(annotation, visible, zoom, draft = false) {
  switch (annotation.type) {
    case LINE_ANNOTATION_TYPE: return createLineElement(annotation, visible, zoom, draft);
    case ARROW_ANNOTATION_TYPE: return createArrowElement(annotation, visible, zoom, draft);
    case MARKER_ANNOTATION_TYPE: return createMarkerElement(annotation, visible, zoom, draft);
    case TEXT_ANNOTATION_TYPE: return createTextElement(annotation, visible, zoom, draft);
    case BLUR_ANNOTATION_TYPE:
    case PIXELATE_ANNOTATION_TYPE:
    case REDACT_ANNOTATION_TYPE:
      return createPrivacyEffectElement(annotation, visible, zoom, draft);
    case RECTANGLE_ANNOTATION_TYPE:
    case ELLIPSE_ANNOTATION_TYPE:
    case HIGHLIGHT_ANNOTATION_TYPE:
      return createBoxAnnotationElement(annotation, visible, zoom, draft);
    case FOCUS_ZOOM_ANNOTATION_TYPE:
      return createFocusZoomElements(annotation, visible, zoom, draft);
    default: throw new RangeError(`unsupported annotation type: ${annotation.type}`);
  }
}

function createPrivacyEffectElement(annotation, visible, zoom, draft) {
  const element = document.createElement('div');
  updatePrivacyEffectPresentation(element, annotation, visible, zoom, draft);
  return element;
}

function updatePrivacyEffectPresentation(element, annotation, visible, zoom, draft = false) {
  const selection = element.querySelector('.annotation-privacy-selection');
  element.className = `annotation-privacy annotation-${annotation.type}${draft ? ' is-draft' : ''}`;
  element.dataset.annotationId = annotation.id;
  applyAnnotationPresentation(element, annotation, visible, zoom);
  if (annotation.type === REDACT_ANNOTATION_TYPE) {
    element.style.backgroundColor = annotation.style.color;
    element.replaceChildren(...(selection ? [selection] : []));
  } else {
    element.style.removeProperty('background-color');
    const raster = createPrivacyRaster(annotation);
    raster.className = 'privacy-raster';
    raster.style.width = '100%';
    raster.style.height = '100%';
    if (annotation.type === PIXELATE_ANNOTATION_TYPE) raster.style.imageRendering = 'pixelated';
    element.replaceChildren(raster, ...(selection ? [selection] : []));
  }
}

function createPrivacySelectionElement(annotation, visible, zoom, { local = false } = {}) {
  const element = document.createElement('div');
  const editable = annotationIsFullyVisible(annotation, visible) && !cropModeActive();
  element.className = 'annotation-privacy-selection is-selected';
  element.dataset.annotationId = annotation.id;
  if (local) Object.assign(element.style, { left: '0', top: '0', width: '100%', height: '100%' });
  else applyAnnotationPresentation(element, annotation, visible, zoom);
  if (editable) for (const handle of HANDLES) {
    const grip = document.createElement('span');
    grip.className = `crop-handle annotation-handle handle-${handle}`;
    grip.dataset.annotationHandle = handle;
    element.append(grip);
  }
  return element;
}

function findPrivacyPresentation(id) {
  const effect = [...els.annotationLayer.children].find((item) => item.classList.contains('annotation-privacy') && item.dataset.annotationId === id) ?? null;
  return {
    effect,
    selection: effect?.querySelector('.annotation-privacy-selection') ?? null,
  };
}

function createPrivacyRaster(annotation) {
  // Live draft rects are fractional, but rasters sample integer source pixels.
  // Sample the covering integer region and let CSS stretch it to the live box;
  // committed integer rects map to themselves.
  const x = Math.floor(annotation.x);
  const y = Math.floor(annotation.y);
  const width = Math.max(1, Math.ceil(annotation.x + annotation.width) - x);
  const height = Math.max(1, Math.ceil(annotation.y + annotation.height) - y);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  context.drawImage(els.shot, x, y, width, height, 0, 0, width, height);
  const image = context.getImageData(0, 0, width, height);
  image.data.set(renderPrivacyPixels({ type: annotation.type, style: annotation.style, width, height, data: image.data }));
  context.putImageData(image, 0, 0);
  return canvas;
}

// ---- Stage 11 Focus Zoom ----------------------------------------------------
// The callout canvas is painted exclusively from privacy-composed pixels built
// by editor-focus-sampler.js over the immutable <img>. It never draws
// els.shot directly and never samples another Focus Zoom or the annotation
// layer, so Blur/Pixelate/Redact cannot be bypassed through the lens.
//
// Interaction performance model: each committed Focus Zoom owns ONE stable
// shell (connector SVG + source indicator + callout with canvas/rim/handles).
// Pointermoves update geometry in place; only a genuine change of sampled
// pixels (source lens or privacy state) recomposes pixels, and that work is
// coalesced to at most one composition per animation frame.

function focusLensRect(annotation) {
  const x = Math.round(annotation.sourceX);
  const y = Math.round(annotation.sourceY);
  const size = Math.max(1, Math.round(annotation.sourceSize));
  return { x, y, width: size, height: size };
}

/** Privacy annotations in document order — the sampler's other identity input. */
function focusPrivacyAnnotations(doc) {
  return doc.annotations.filter((item) => PRIVACY_ANNOTATION_TYPES.includes(item.type));
}

/**
 * Ephemeral interaction cache: valid only while document privacy state and
 * the lens stay identical. Bounded Map (oldest entry evicted) rather than a
 * single slot so multiple Focus Zooms rendered in one pass do not evict each
 * other and recompose on every rebuild.
 */
const FOCUS_REGION_CACHE_LIMIT = 8;
let focusRegionCache = new Map();

/**
 * Monotonic sample-identity token: bumped every time a NEW composed buffer
 * enters the cache. Presentation painting uses this to distinguish "same
 * cached pixels" from "a fresh sample arrived" without coupling repaint
 * decisions to the recomposition cache key.
 */
let focusSampleStamp = 0;

// Behavior-level work counter for automated verification: counts actual
// privacy-safe compositions and live canvas paints (not wall-clock time) so
// tests can prove callout move neither recomposes nor repaints, resize
// repaints without recomposing, and source moves coalesce per frame.
const focusSamplerWork = { focusSamplerCompositions: 0, focusCanvasPaints: 0 };
if ('window' in globalThis) window.__focusSamplerWork = focusSamplerWork;

function clearFocusRegionCache() { focusRegionCache.clear(); }

function composeFocusRegionPixelsFor(annotation) {
  const doc = currentEditorDocument();
  const lens = focusLensRect(annotation);
  const privacy = focusPrivacyAnnotations(doc);
  const baseRect = focusZoomBaseRect({ regionRect: lens, privacyAnnotations: privacy });
  const grab = document.createElement('canvas');
  grab.width = baseRect.width;
  grab.height = baseRect.height;
  const grabContext = grab.getContext('2d', { willReadFrequently: true });
  grabContext.drawImage(els.shot, baseRect.x, baseRect.y, baseRect.width, baseRect.height, 0, 0, baseRect.width, baseRect.height);
  const pixels = composeFocusZoomRegionPixels({
    regionRect: lens,
    baseRect,
    baseData: grabContext.getImageData(0, 0, baseRect.width, baseRect.height).data,
    privacyAnnotations: privacy,
  });
  grab.width = grab.height = 0;
  focusSamplerWork.focusSamplerCompositions += 1;
  return pixels;
}

/**
 * Compose-or-reuse the privacy-safe lens pixels for one Focus Zoom. The key
 * comes from the pure shared `focusRegionCacheKey` so preview and any future
 * consumer agree on exactly which inputs invalidate a composed region:
 * source geometry + full privacy state. Callout position/diameter and border
 * style are deliberately absent — they cannot change sampled pixels, so they
 * must not invalidate the sample.
 */
function getFocusRegionPixels(annotation) {
  const doc = currentEditorDocument();
  const lens = focusLensRect(annotation);
  // Key inputs are the sampler's exact identity contract: rounded lens
  // geometry plus document-order privacy state. (Pass the named fields —
  // spreading the rect's x/y/width/height here once silently produced
  // undefined keys and cross-annotation cache collisions.)
  const key = focusRegionCacheKey({ sourceX: lens.x, sourceY: lens.y, sourceSize: lens.width, privacyAnnotations: focusPrivacyAnnotations(doc) });
  let cached = focusRegionCache.get(key);
  if (!cached) {
    const pixels = composeFocusRegionPixelsFor(annotation);
    if (focusRegionCache.size >= FOCUS_REGION_CACHE_LIMIT) {
      focusRegionCache.delete(focusRegionCache.keys().next().value);
    }
    focusSampleStamp += 1;
    cached = { pixels, stamp: focusSampleStamp };
    focusRegionCache.set(key, cached);
  }
  return cached;
}

/**
 * Presentation-paint state per callout canvas: the SAMPLE identity (which
 * composed buffer is shown) plus the display size it was scaled to. This is
 * deliberately separate from the sample cache key — recomposition depends on
 * lens geometry + privacy state, while a repaint is needed whenever the
 * sample identity OR the callout diameter changes. Callout POSITION never
 * triggers a repaint.
 */
const focusPaintState = new WeakMap();

/**
 * Paint the magnified lens into the callout canvas. A single module-level
 * scratch canvas stages the composed pixels at native resolution and is then
 * scale-drawn into the callout bitmap. The scratch is REUSED across paints
 * (no per-frame canvas allocation). Never draw a canvas onto itself here: a
 * self-referential drawImage reads the CURRENT bitmap, so clearing the
 * staging area first erases the pixels and renders the callout transparent
 * (the exact live-preview regression this replaced).
 */
const focusPaintScratch = document.createElement('canvas');

function paintFocusCalloutCanvas(canvas, annotation) {
  const displaySize = Math.max(1, Math.round(annotation.calloutDiameter * currentZoom()));
  const context = canvas.getContext('2d');
  const sampleEntry = getFocusRegionPixels(annotation);
  const pixels = sampleEntry.pixels;
  // Presentation-paint guard: skip only when BOTH the staged sample identity
  // and the destination size are unchanged. Diameter changes always repaint;
  // a changed sample (source-move rAF frame) always repaints even when the
  // callout geometry did not move.
  const previous = focusPaintState.get(canvas);
  if (previous && previous.stamp === sampleEntry.stamp && previous.displaySize === displaySize) {
    return;
  }
  if (canvas.width !== displaySize || canvas.height !== displaySize) {
    canvas.width = displaySize;
    canvas.height = displaySize;
  }
  context.clearRect(0, 0, displaySize, displaySize);
  const lens = focusLensRect(annotation);
  if (pixels.length !== 4 * lens.width * lens.height) {
    throw new RangeError(`focus pixel/lens mismatch for ${annotation.id}: ${pixels.length} bytes vs ${lens.width}x${lens.height}`);
  }
  if (focusPaintScratch.width !== lens.width || focusPaintScratch.height !== lens.height) {
    focusPaintScratch.width = lens.width;
    focusPaintScratch.height = lens.height;
  }
  const scratchContext = focusPaintScratch.getContext('2d', { willReadFrequently: false });
  scratchContext.putImageData(new ImageData(new Uint8ClampedArray(pixels), lens.width, lens.height), 0, 0);
  context.drawImage(focusPaintScratch, 0, 0, lens.width, lens.height, 0, 0, displaySize, displaySize);
  focusPaintState.set(canvas, { stamp: sampleEntry.stamp, displaySize });
  focusSamplerWork.focusCanvasPaints += 1;
}

/** Stable-shell lookup: the connector/source/callout trio for one annotation id. */
function findFocusShell(id) {
  for (const element of els.annotationLayer.children) {
    if (element.classList.contains('focus-shell') && element.dataset.focusAnnotationId === id) return element;
  }
  return null;
}

function applyFocusSourcePresentation(element, annotation, visible, zoom, { selected = false } = {}) {
  element.style.left = `${(annotation.sourceX - visible.x) * zoom}px`;
  element.style.top = `${(annotation.sourceY - visible.y) * zoom}px`;
  element.style.width = `${annotation.sourceSize * zoom}px`;
  element.style.height = `${annotation.sourceSize * zoom}px`;
  element.classList.toggle('is-selected', selected);
}

function applyFocusCalloutPresentation(element, annotation, visible, zoom, { selected = false, editable = false, repaintCanvas = true } = {}) {
  element.style.left = `${(annotation.calloutX - visible.x) * zoom}px`;
  element.style.top = `${(annotation.calloutY - visible.y) * zoom}px`;
  const diameter = annotation.calloutDiameter * zoom;
  element.style.width = `${diameter}px`;
  element.style.height = `${diameter}px`;
  if (repaintCanvas) paintFocusCalloutCanvas(element.querySelector('.focus-canvas'), annotation);
  const rim = element.querySelector('.focus-rim');
  rim.style.setProperty('--annotation-stroke-color', annotation.style.borderColor);
  rim.style.setProperty('--annotation-stroke-width', `${annotation.style.strokeWidth}px`);
  element.classList.toggle('is-selected', selected);
  for (const grip of element.querySelectorAll('[data-annotation-handle]')) grip.hidden = !editable;
}

/**
 * Update the connector SVG in place for live or committed geometry. The
 * segment is derived every call and never stored; overlapping/touching
 * circles hide the line entirely instead of drawing through interiors.
 */
function applyFocusConnectorPresentation(svg, annotation, visible, zoom) {
  const segment = focusZoomConnectorSegment(annotation);
  const line = svg.firstElementChild;
  if (!segment) {
    svg.style.display = 'none';
    return;
  }
  svg.style.display = '';
  const minX = Math.min(segment.x1, segment.x2);
  const minY = Math.min(segment.y1, segment.y2);
  const width = Math.max(1e-6, Math.abs(segment.x2 - segment.x1));
  const height = Math.max(1e-6, Math.abs(segment.y2 - segment.y1));
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.style.left = `${(minX - visible.x) * zoom}px`;
  svg.style.top = `${(minY - visible.y) * zoom}px`;
  svg.style.width = `${width * zoom}px`;
  svg.style.height = `${height * zoom}px`;
  line.setAttribute('x1', String(segment.x1 - minX));
  line.setAttribute('y1', String(segment.y1 - minY));
  line.setAttribute('x2', String(segment.x2 - minX));
  line.setAttribute('y2', String(segment.y2 - minY));
  line.setAttribute('stroke', 'transparent');
  return true;
}

/** Subtle secondary source indicator: thin dashed ring in the shared border color. */
function createFocusSourceElement(annotation) {
  const element = document.createElement('div');
  element.className = 'annotation-focus focus-source';
  element.dataset.annotationId = annotation.id ?? '';
  return element;
}

/** Strong primary callout: canvas + solid rim; handles are created once and shown/hidden. */
function createFocusCalloutElement(annotation, visible, zoom, { selected = false } = {}) {
  const editable = selected && annotationIsFullyVisible(annotation, visible) && !cropModeActive();
  const element = document.createElement('div');
  element.className = `annotation-focus focus-callout${selected ? ' is-selected' : ''}`;
  element.dataset.annotationId = annotation.id;
  const canvas = document.createElement('canvas');
  canvas.className = 'focus-canvas';
  const rim = document.createElement('div');
  rim.className = 'focus-rim';
  element.append(canvas, rim);
  for (const handle of HANDLES) {
    const grip = document.createElement('span');
    grip.className = `crop-handle annotation-handle handle-${handle}`;
    grip.dataset.annotationHandle = handle;
    grip.hidden = !editable;
    element.append(grip);
  }
  rim.style.setProperty('--annotation-stroke-color', annotation.style.borderColor);
  rim.style.setProperty('--annotation-stroke-width', `${annotation.style.strokeWidth}px`);
  applyFocusCalloutPresentation(element, annotation, visible, zoom, { selected, editable });
  return element;
}

/**
 * One stable shell per committed Focus Zoom: derived connector first, then the
 * source indicator, then the callout — so the connector never covers callout
 * content and ordinary annotations still render above the whole group.
 */
function createFocusZoomElements(annotation, visible, zoom, draft = false) {
  if (draft || !Number.isFinite(annotation.calloutX) || !(annotation.calloutDiameter > 0)) {
    return createDraftFocusZoomElements(annotation, visible, zoom);
  }
  const selected = annotation.id === editorViewState.selectionId;
  const shell = document.createElement('div');
  shell.className = `focus-shell${selected ? ' is-selected' : ''}`;
  shell.dataset.focusAnnotationId = annotation.id;
  const connector = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  // SVG elements have a read-only className; the class attribute must be set.
  connector.setAttribute('class', 'focus-connector');
  connector.setAttribute('aria-hidden', 'true');
  connector.append(document.createElementNS('http://www.w3.org/2000/svg', 'line'));
  const source = createFocusSourceElement(annotation);
  const callout = createFocusCalloutElement(annotation, visible, zoom, { selected });
  shell.append(connector, source, callout);
  applyFocusConnectorPresentation(connector, annotation, visible, zoom);
  applyFocusSourcePresentation(source, annotation, visible, zoom, { selected });
  applyFocusCalloutPresentation(callout, annotation, visible, zoom, { selected, editable: selected && annotationIsFullyVisible(annotation, visible) && !cropModeActive() });
  return shell;
}

// Creation draft: a lightweight dashed lens only; no callout or connector yet.
function createDraftFocusZoomElements(annotation, visible, zoom) {
  const fragment = document.createDocumentFragment();
  const element = createFocusSourceElement(annotation);
  element.classList.add('is-draft');
  applyFocusSourcePresentation(element, annotation, visible, zoom);
  fragment.append(element);
  return fragment;
}

/**
 * In-place geometry update for one stable Focus Zoom shell. This is the
 * pointermove hot path: styles, canvas pixels, connector endpoints, and
 * handle visibility update without recreating any node.
 */
function applyFocusShellPresentation(shell, annotation, visible, zoom, { selected = false, editable = false, repaintCanvas = true } = {}) {
  const source = shell.querySelector('.focus-source');
  const callout = shell.querySelector('.focus-callout');
  applyFocusConnectorPresentation(shell.querySelector('.focus-connector'), annotation, visible, zoom);
  applyFocusSourcePresentation(source, annotation, visible, zoom, { selected });
  applyFocusCalloutPresentation(callout, annotation, visible, zoom, { selected, editable, repaintCanvas });
  shell.classList.toggle('is-selected', selected);
}

function createTextElement(annotation, visible, zoom, draft) {
  const element = document.createElement('div');
  const selected = !draft && annotation.id === editorViewState.selectionId;
  element.className = `annotation-text${selected ? ' is-selected' : ''}`;
  element.dataset.annotationId = annotation.id;
  element.style.left = `${(annotation.x - visible.x) * zoom - 6}px`;
  element.style.top = `${(annotation.y - visible.y) * zoom - 4}px`;
  element.style.width = `${annotation.width * zoom}px`;
  element.style.height = `${annotation.height * zoom}px`;
  element.style.fontFamily = annotation.style.fontFamily;
  element.style.fontSize = `${annotation.style.fontSize * zoom}px`;
  element.style.fontWeight = String(annotation.style.fontWeight);
  element.style.lineHeight = String(annotation.style.lineHeight);
  element.style.color = annotation.style.color;
  const layout = textBoxLayout(annotation, measureTextWidth);
  element.textContent = layout.lines.join('\n');
  if (selected && annotationIsFullyVisible(annotation, visible)) for (const handle of HANDLES) element.append(createTextBoxHandle(handle));
  return element;
}

function createTextBoxHandle(side) {
  const handle = document.createElement('span');
  handle.className = `crop-handle annotation-handle handle-${side}`;
  handle.dataset.textHandle = side;
  return handle;
}

function renderTextEditor() {
  const edit = textEdit;
  if (!edit || cropModeActive()) { els.textEditor.hidden = true; return; }
  const visible = visibleSourceRect();
  const zoom = currentZoom();
  const style = edit.style;
  els.textEditor.hidden = false;
  els.textEditor.style.left = `${(edit.x - visible.x) * zoom - 6}px`;
  els.textEditor.style.top = `${(edit.y - visible.y) * zoom - 4}px`;
  els.textEditor.style.width = `${edit.width * zoom}px`;
  els.textEditor.style.height = `${edit.height * zoom}px`;
  els.textEditor.style.fontFamily = style.fontFamily;
  els.textEditor.style.fontSize = `${style.fontSize * zoom}px`;
  els.textEditor.style.fontWeight = String(style.fontWeight);
  els.textEditor.style.lineHeight = String(style.lineHeight);
  els.textEditor.style.color = style.color;
  if (els.textEditor.value !== edit.text) els.textEditor.value = edit.text;
  resizeTextEditor();
}

function resizeTextEditor() {
  if (!textEdit || els.textEditor.hidden) return;
  const zoom = currentZoom();
  const size = textBoxLayout({ type: TEXT_ANNOTATION_TYPE, x: textEdit.x, y: textEdit.y, width: textEdit.width, text: textEdit.text || ' ', style: textEdit.style }, measureTextWidth);
  els.textEditor.style.width = `${textEdit.width * zoom}px`;
  textEdit.height = Math.max(textEdit.height, Math.ceil(size.height));
  els.textEditor.style.height = `${textEdit.height * zoom}px`;
}

function measureTextWidth(text, style) {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  context.font = `${style.fontWeight} ${style.fontSize}px ${style.fontFamily}`;
  const width = context.measureText(text).width;
  canvas.width = canvas.height = 0;
  return width;
}

function createBoxAnnotationElement(annotation, visible, zoom, draft) {
  const element = document.createElement('div');
  const selected = !draft && annotation.id === editorViewState.selectionId;
  const editable = selected && annotationIsFullyVisible(annotation, visible) && !cropModeActive();
  const className = annotation.type === HIGHLIGHT_ANNOTATION_TYPE ? 'annotation-highlight' : annotation.type === ELLIPSE_ANNOTATION_TYPE ? 'annotation-ellipse' : 'annotation-rectangle';
  element.className = `${className}${selected ? ' is-selected' : ''}${draft ? ' is-draft' : ''}`;
  element.dataset.annotationId = annotation.id;
  applyAnnotationPresentation(element, annotation, visible, zoom);
  if (annotation.type === HIGHLIGHT_ANNOTATION_TYPE) element.style.backgroundColor = hexWithOpacity(annotation.style.color, annotation.style.opacity);
  if ((annotation.type === RECTANGLE_ANNOTATION_TYPE || annotation.type === ELLIPSE_ANNOTATION_TYPE) && annotation.style.fillMode === 'solid') element.style.backgroundColor = annotation.style.fillColor;
  if (editable) for (const handle of HANDLES) {
    const grip = document.createElement('span');
    grip.className = `crop-handle annotation-handle handle-${handle}`;
    grip.dataset.annotationHandle = handle;
    element.append(grip);
  }
  return element;
}

function applyAnnotationPresentation(element, annotation, visible, zoom) {
  element.style.left = `${(annotation.x - visible.x) * zoom}px`;
  element.style.top = `${(annotation.y - visible.y) * zoom}px`;
  element.style.width = `${annotation.width * zoom}px`;
  element.style.height = `${annotation.height * zoom}px`;
  if (annotation.style.strokeWidth) element.style.setProperty('--annotation-stroke-width', `${annotation.style.strokeWidth * zoom}px`);
  if (annotation.style.strokeColor) element.style.setProperty('--annotation-stroke-color', annotation.style.strokeColor);
}

function createLineElement(annotation, visible, zoom, draft) {
  const strokeWidth = annotation.style.strokeWidth;
  const padding = Math.max(12, strokeWidth * 3) + 10;
  const sourceBounds = annotationBounds(annotation);
  const x = sourceBounds.x - padding;
  const y = sourceBounds.y - padding;
  const width = sourceBounds.width + padding * 2;
  const height = sourceBounds.height + padding * 2;
  const element = document.createElement('div');
  const selected = !draft && annotation.id === editorViewState.selectionId;
  const editable = selected && annotationIsFullyVisible(annotation, visible) && !cropModeActive();
  element.className = `annotation-line${selected ? ' is-selected' : ''}${draft ? ' is-draft' : ''}`;
  element.dataset.annotationId = annotation.id;
  element.style.left = `${(x - visible.x) * zoom}px`;
  element.style.top = `${(y - visible.y) * zoom}px`;
  element.style.width = `${width * zoom}px`;
  element.style.height = `${height * zoom}px`;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('aria-hidden', 'true');
  const x1 = annotation.x1 - x;
  const y1 = annotation.y1 - y;
  const x2 = annotation.x2 - x;
  const y2 = annotation.y2 - y;
  const hit = document.createElementNS('http://www.w3.org/2000/svg', 'line');
  hit.setAttribute('x1', x1); hit.setAttribute('y1', y1); hit.setAttribute('x2', x2); hit.setAttribute('y2', y2);
  hit.setAttribute('stroke', 'transparent');
  hit.setAttribute('stroke-width', String(Math.max(20, strokeWidth * 4)));
  hit.setAttribute('stroke-linecap', 'round');
  hit.setAttribute('pointer-events', 'stroke');
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
  line.setAttribute('x1', x1); line.setAttribute('y1', y1); line.setAttribute('x2', x2); line.setAttribute('y2', y2);
  line.setAttribute('stroke', annotation.style.color);
  line.setAttribute('stroke-width', String(strokeWidth));
  line.setAttribute('stroke-linecap', 'round');
  svg.append(hit, line);
  element.append(svg);
  if (editable) {
    element.append(createLineHandle('start', x1 * zoom, y1 * zoom), createLineHandle('end', x2 * zoom, y2 * zoom));
  }
  return element;
}

function createLineHandle(endpoint, x, y) {
  const handle = document.createElement('span');
  handle.className = 'annotation-handle line-handle';
  handle.dataset.lineHandle = endpoint;
  handle.style.left = `${x - 6}px`;
  handle.style.top = `${y - 6}px`;
  return handle;
}

function createArrowElement(annotation, visible, zoom, draft) {
  const strokeWidth = annotation.style.strokeWidth;
  const padding = Math.max(12, strokeWidth * 3) + 10;
  const sourceBounds = annotationBounds(annotation);
  const x = sourceBounds.x - padding;
  const y = sourceBounds.y - padding;
  const width = sourceBounds.width + padding * 2;
  const height = sourceBounds.height + padding * 2;
  const element = document.createElement('div');
  const selected = !draft && annotation.id === editorViewState.selectionId;
  const editable = selected && annotationIsFullyVisible(annotation, visible) && !cropModeActive();
  element.className = `annotation-arrow${selected ? ' is-selected' : ''}${draft ? ' is-draft' : ''}`;
  element.dataset.annotationId = annotation.id;
  element.style.left = `${(x - visible.x) * zoom}px`;
  element.style.top = `${(y - visible.y) * zoom}px`;
  element.style.width = `${width * zoom}px`;
  element.style.height = `${height * zoom}px`;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('aria-hidden', 'true');
  const x1 = annotation.x1 - x;
  const y1 = annotation.y1 - y;
  const x2 = annotation.x2 - x;
  const y2 = annotation.y2 - y;
  const angle = Math.atan2(annotation.y2 - annotation.y1, annotation.x2 - annotation.x1);
  const headLength = Math.max(12, strokeWidth * 3);
  const headAngle = Math.PI / 7;
  const pointA = { x: x2 - headLength * Math.cos(angle - headAngle), y: y2 - headLength * Math.sin(angle - headAngle) };
  const pointB = { x: x2 - headLength * Math.cos(angle + headAngle), y: y2 - headLength * Math.sin(angle + headAngle) };
  const hit = document.createElementNS('http://www.w3.org/2000/svg', 'line');
  hit.setAttribute('x1', x1); hit.setAttribute('y1', y1); hit.setAttribute('x2', x2); hit.setAttribute('y2', y2);
  hit.setAttribute('stroke', 'transparent'); hit.setAttribute('stroke-width', String(Math.max(20, strokeWidth * 4))); hit.setAttribute('pointer-events', 'stroke');
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
  line.setAttribute('x1', x1); line.setAttribute('y1', y1); line.setAttribute('x2', x2); line.setAttribute('y2', y2);
  line.setAttribute('stroke', annotation.style.color); line.setAttribute('stroke-width', String(strokeWidth)); line.setAttribute('stroke-linecap', 'round');
  const head = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  head.setAttribute('d', `M ${pointA.x} ${pointA.y} L ${x2} ${y2} L ${pointB.x} ${pointB.y}`);
  head.setAttribute('fill', 'none'); head.setAttribute('stroke', annotation.style.color); head.setAttribute('stroke-width', String(strokeWidth)); head.setAttribute('stroke-linecap', 'round'); head.setAttribute('stroke-linejoin', 'round');
  svg.append(hit, line, head);
  element.append(svg);
  if (editable) {
    element.append(createArrowHandle('start', x1 * zoom, y1 * zoom));
    element.append(createArrowHandle('end', x2 * zoom, y2 * zoom));
  }
  return element;
}

function createArrowHandle(endpoint, x, y) {
  const handle = document.createElement('span');
  handle.className = 'annotation-handle arrow-handle';
  handle.dataset.arrowHandle = endpoint;
  handle.style.left = `${x - 6}px`;
  handle.style.top = `${y - 6}px`;
  return handle;
}

function createMarkerElement(annotation, visible, zoom, draft) {
  const radius = annotation.style.radius;
  const element = document.createElement('div');
  const selected = !draft && annotation.id === editorViewState.selectionId;
  element.className = `annotation-marker${selected ? ' is-selected' : ''}${draft ? ' is-draft' : ''}`;
  element.dataset.annotationId = annotation.id;
  element.style.left = `${(annotation.x - radius - visible.x) * zoom}px`;
  element.style.top = `${(annotation.y - radius - visible.y) * zoom}px`;
  element.style.width = `${radius * 2 * zoom}px`;
  element.style.height = `${radius * 2 * zoom}px`;
  element.style.backgroundColor = annotation.style.color;
  element.style.borderColor = annotation.style.text;
  element.style.color = annotation.style.text;
  element.style.fontSize = `${Math.max(10, radius * zoom * 0.85)}px`;
  element.textContent = String(annotation.number);
  return element;
}

function hexWithOpacity(color, opacity) {
  const value = color.slice(1);
  return `rgba(${Number.parseInt(value.slice(0, 2), 16)}, ${Number.parseInt(value.slice(2, 4), 16)}, ${Number.parseInt(value.slice(4, 6), 16)}, ${opacity})`;
}

function renderPrivacyAnnotationInteraction(interaction) {
  if (!interaction || interaction.kind === 'create' || ![BLUR_ANNOTATION_TYPE, PIXELATE_ANNOTATION_TYPE, REDACT_ANNOTATION_TYPE].includes(interaction.initialRect?.type)) return false;
  // The effect shell and its nested selection are captured at pointerdown. A UI
  // reconciliation between pointer events rebuilds the layer, so re-resolve by
  // annotation id instead of trusting disconnected nodes. An existing paired
  // privacy selection is the authoritative signal for this renderer: inferring
  // it from transient tool/selection state could select the generic
  // effect-only path and leave the stable grips at their committed geometry
  // until pointerup.
  const captured = interaction.privacyPresentation;
  const { effect, selection } = captured?.effect?.isConnected && captured.selection?.isConnected ? captured : findPrivacyPresentation(interaction.id);
  if (!effect?.isConnected || !selection?.isConnected) return false;
  const selected = selectedAnnotation();
  const committed = selected?.id === interaction.id ? selected : interaction.initialRect;
  // The selection is a stable local child of the effect shell, so updating the
  // effect's live rectangle moves its border and all eight grips together;
  // only the raster canvas child is replaced on each pointermove.
  updatePrivacyEffectPresentation(effect, { ...committed, ...interaction.currentRect }, visibleSourceRect(), currentZoom());
  selection.classList.add('is-interacting');
  return true;
}

/**
 * Live Focus Zoom interaction presentation on the stable shell captured at
 * pointerdown. Callout move/resize never touch sampled pixels (the sampler is
 * not invoked); source move recomposes only the small lens region, coalesced
 * to at most one composition per animation frame with the latest draft.
 */
function renderFocusZoomInteraction(interaction) {
  if (!interaction || !interaction.kind.startsWith('focus-')) return false;
  const zoom = currentZoom();
  const visible = visibleSourceRect();
  if (interaction.kind === 'focus-create') {
    const element = [...els.annotationLayer.children].find((item) => item.dataset.annotationId === 'draft');
    if (element) element.replaceWith(createAnnotationElement({ ...annotationDraft, id: 'draft' }, visible, zoom, true));
    else renderAnnotations();
    return true;
  }
  // The shell is a stable group captured/rebuilt by UI reconciliation; it
  // survives every pointermove. Re-resolve by annotation id each call because
  // reconciliation between events can replace the node (same policy as the
  // privacy interaction path).
  const presented = { ...interaction.initialRect, ...interaction.currentRect };
  const shell = findFocusShell(interaction.id);
  if (!shell?.isConnected) {
    renderAnnotations();
    return true;
  }
  if (interaction.kind === 'focus-move-callout') {
    // Sampled pixels and the canvas bitmap are unchanged by a pure move:
    // geometry, connector, and handles update in place with zero repaints.
    applyFocusShellPresentation(shell, presented, visible, zoom, { selected: true, editable: true, repaintCanvas: false });
    return true;
  }
  if (interaction.kind === 'focus-resize') {
    // Diameter changed: the cached sample is still valid (no recomposition)
    // but the canvas MUST rescale it to the new bitmap size.
    applyFocusShellPresentation(shell, presented, visible, zoom, { selected: true, editable: true, repaintCanvas: true });
    return true;
  }
  // Source move: geometry updates immediately; PIXELS update in the coalesced
  // rAF frame, which composes the new privacy-safe sample once per animation
  // frame (latest draft only) and repaints the stable canvas with it. The
  // sync path must NOT paint here: painting per event would recompose from
  // each event's rounded draft lens (per-event sampler work).
  applyFocusShellPresentation(shell, presented, visible, zoom, { selected: true, editable: true, repaintCanvas: false });
  scheduleFocusSourceRaster(interaction.id);
  return true;
}

// ---- Stage 11 source-move raster scheduling ---------------------------------
// At most one privacy-safe composition per animation frame while dragging the
// lens. `pendingFocusRaster` always holds the LATEST draft — intermediate
// pointer positions are overwritten, never queued — and the frame callback
// composes exactly once for whichever annotation moved last.

let pendingFocusRaster = null;
let focusRasterFrame = 0;

function cancelPendingFocusSourceRaster() {
  pendingFocusRaster = null;
  if (focusRasterFrame) {
    cancelAnimationFrame(focusRasterFrame);
    focusRasterFrame = 0;
  }
}

function flushPendingFocusSourceRaster() {
  focusRasterFrame = 0;
  const pending = pendingFocusRaster;
  pendingFocusRaster = null;
  if (!pending) return;
  const doc = currentEditorDocument();
  const annotation = doc.annotations.find((item) => item.id === pending.id);
  if (!annotation) return;
  const zoom = currentZoom();
  // One composition (cache-guarded) plus one guarded repaint of the stable
  // canvas with the NEW sample — this is the only place source-motion pixels
  // reach the screen, so at most one of each happens per animation frame.
  getFocusRegionPixels({ ...annotation, ...pending.currentRect });
  const shell = findFocusShell(pending.id);
  if (shell?.isConnected) {
    applyFocusShellPresentation(shell, { ...annotation, ...pending.currentRect }, visibleSourceRect(), zoom, { selected: true, editable: true, repaintCanvas: true });
  }
}

function scheduleFocusSourceRaster(id) {
  pendingFocusRaster = { id, currentRect: annotationInteraction?.id === id ? annotationInteraction.currentRect : null };
  if (!focusRasterFrame) focusRasterFrame = requestAnimationFrame(flushPendingFocusSourceRaster);
}

function renderAnnotationInteraction() {
  const interaction = annotationInteraction;
  if (!interaction) return;
  if (renderPrivacyAnnotationInteraction(interaction)) return;
  if (renderFocusZoomInteraction(interaction)) return;
  const selected = selectedAnnotation();
  const visible = visibleSourceRect();
  const zoom = currentZoom();
  if (interaction.kind === 'create') {
    const element = [...els.annotationLayer.children].find((item) => item.dataset.annotationId === 'draft');
    if (element) element.replaceWith(createAnnotationElement({ ...annotationDraft, id: 'draft' }, visible, zoom, true));
    else renderAnnotations();
    return;
  }
  const element = [...els.annotationLayer.children].find((item) => item.dataset.annotationId === interaction.id);
  if (element) element.replaceWith(createAnnotationElement({ ...selectedAnnotation(), ...interaction.currentRect }, visible, zoom));
  else renderAnnotations();
}

function startEditorInteraction(event) {
  if (event.button !== 0) return;
  if (textEdit && els.textEditor.contains(event.target)) return;
  if (cropModeActive()) startCropInteraction(event);
  else if (rectangleModeActive()) startBoxInteraction(event, RECTANGLE_ANNOTATION_TYPE);
  else if (ellipseModeActive()) startBoxInteraction(event, ELLIPSE_ANNOTATION_TYPE);
  else if (blurModeActive()) startBoxInteraction(event, BLUR_ANNOTATION_TYPE);
  else if (pixelateModeActive()) startBoxInteraction(event, PIXELATE_ANNOTATION_TYPE);
  else if (redactModeActive()) startBoxInteraction(event, REDACT_ANNOTATION_TYPE);
  else if (lineModeActive()) startLineInteraction(event);
  else if (highlightModeActive()) startBoxInteraction(event, HIGHLIGHT_ANNOTATION_TYPE);
  else if (arrowModeActive()) startArrowInteraction(event);
  else if (markerModeActive()) placeMarker(event);
  else if (textModeActive()) startTextCreation(event);
  else if (focusModeActive()) startFocusZoomInteraction(event);
  else startSelectInteraction(event);
}

function continueEditorInteraction(event) {
  if (cropModeActive()) continueCropInteraction(event);
  else if (pendingTextPointer && event.pointerId === pendingTextPointer.pointerId) {
    const point = sourcePointFromOverlay(event, { round: false });
    if (Math.hypot(point.x - pendingTextPointer.start.x, point.y - pendingTextPointer.start.y) > 3) {
      annotationInteraction = { kind: 'move', id: pendingTextPointer.id, start: pendingTextPointer.start, initialRect: pendingTextPointer.annotation, currentRect: pendingTextPointer.annotation, pointerId: event.pointerId };
      pendingTextPointer = null;
      captureEditorPointer(event.pointerId);
      continueAnnotationInteraction(event);
    }
  }
  else if (annotationInteraction) continueAnnotationInteraction(event);
}

// Stage 11 Focus Zoom creation: drag a square source lens; on release the callout
// is auto-placed at default magnification and the object is selected. A tiny
// click-like gesture deterministically creates the default-size lens instead.
function startFocusZoomInteraction(event) {
  event.preventDefault();
  const point = sourcePointFromOverlay(event, { round: false });
  annotationDraft = { type: FOCUS_ZOOM_ANNOTATION_TYPE, ...normalizeFocusSourceSquare(point, point, visibleSourceRect()), style: toolDefaultFor(toolDefaults, TOOL.FOCUS_ZOOM) };
  annotationInteraction = { kind: 'focus-create', start: point, pointerId: event.pointerId };
  captureEditorPointer(event.pointerId);
  renderAnnotations();
}

function endEditorInteraction(event, cancelled) {
  if (cropModeActive()) endCropInteraction(event);
  else if (pendingTextPointer?.pointerId === event.pointerId) {
    pendingTextPointer = cancelled ? null : { ...pendingTextPointer, pointerId: null };
  }
  else if (annotationInteraction) endAnnotationInteraction(event, cancelled);
}

function sourcePointFromOverlay(event, options) {
  const overlayBounds = els.editorOverlay.getBoundingClientRect();
  const visible = visibleSourceRect();
  const local = sourcePointFromViewport({ x: event.clientX, y: event.clientY }, createImageViewportTransform({ zoom: currentZoom(), offsetX: overlayBounds.left, offsetY: overlayBounds.top }), { width: visible.width, height: visible.height }, options);
  return { x: local.x + visible.x, y: local.y + visible.y };
}

function startCropInteraction(event) {
  event.preventDefault();
  const point = sourcePointFromOverlay(event);
  const handle = event.target.closest('[data-crop-handle]')?.dataset.cropHandle;
  if (cropDraft && handle) cropInteraction = { kind: 'resize', handle, initialRect: cropDraft };
  else if (cropDraft && els.cropSelection.contains(event.target)) cropInteraction = { kind: 'move', start: point, initialRect: cropDraft };
  else { cropDraft = normalizeSourceRect(point, point, imageBounds()); cropInteraction = { kind: 'create', start: point }; }
  captureEditorPointer(event.pointerId);
  updateEditorUi();
}

function continueCropInteraction(event) {
  if (!cropInteraction) return;
  const point = sourcePointFromOverlay(event);
  if (cropInteraction.kind === 'create') cropDraft = normalizeSourceRect(cropInteraction.start, point, imageBounds());
  else if (cropInteraction.kind === 'move') cropDraft = moveSourceRect(cropInteraction.initialRect, { x: point.x - cropInteraction.start.x, y: point.y - cropInteraction.start.y }, imageBounds());
  else cropDraft = resizeSourceRect(cropInteraction.initialRect, cropInteraction.handle, point, imageBounds(), MIN_CROP_SIZE);
  updateEditorUi();
}

function endCropInteraction(event) {
  if (!cropInteraction) return;
  if (els.editorOverlay.hasPointerCapture(event.pointerId)) els.editorOverlay.releasePointerCapture(event.pointerId);
  cropInteraction = null;
  updateEditorUi();
}

function startBoxInteraction(event, type) {
  event.preventDefault();
  const point = sourcePointFromOverlay(event, { round: false });
  annotationDraft = { type, ...normalizeSourceRect(point, point, visibleSourceRect(), { round: false }), style: toolDefaultFor(toolDefaults, type) };
  annotationInteraction = { kind: 'create', start: point, pointerId: event.pointerId };
  captureEditorPointer(event.pointerId);
  renderAnnotations();
}

function startArrowInteraction(event) {
  event.preventDefault();
  const point = sourcePointFromOverlay(event, { round: false });
  annotationDraft = { type: ARROW_ANNOTATION_TYPE, x1: point.x, y1: point.y, x2: point.x, y2: point.y, style: toolDefaultFor(toolDefaults, ARROW_ANNOTATION_TYPE) };
  annotationInteraction = { kind: 'create', start: point, pointerId: event.pointerId };
  captureEditorPointer(event.pointerId);
  renderAnnotations();
}

function startLineInteraction(event) {
  event.preventDefault();
  const point = sourcePointFromOverlay(event, { round: false });
  annotationDraft = { type: LINE_ANNOTATION_TYPE, x1: point.x, y1: point.y, x2: point.x, y2: point.y, style: toolDefaultFor(toolDefaults, LINE_ANNOTATION_TYPE) };
  annotationInteraction = { kind: 'create', start: point, pointerId: event.pointerId };
  captureEditorPointer(event.pointerId);
  renderAnnotations();
}

function placeMarker(event) {
  event.preventDefault();
  const doc = currentEditorDocument();
  const style = toolDefaultFor(toolDefaults, MARKER_ANNOTATION_TYPE);
  const center = clampMarkerCenter(sourcePointFromOverlay(event), style.radius, visibleSourceRect());
  const id = `ann-${++annotationSequence}`;
  const annotation = createMarkerAnnotation({ id, ...center, number: nextMarkerNumber(doc), style }, doc);
  documentHistory = commitDocument(documentHistory, withAddedAnnotation(doc, annotation));
  setSelection(id);
  editorViewState = withActiveTool(editorViewState, TOOL.SELECT);
  updateEditorUi();
}

function startTextCreation(event) {
  event.preventDefault();
  const point = sourcePointFromOverlay(event, { round: false });
  const visible = visibleSourceRect();
  const start = { ...point, x: Math.min(point.x, visible.x + visible.width - MIN_TEXT_BOX_WIDTH), y: Math.min(point.y, visible.y + visible.height - DEFAULT_TEXT_BOX_HEIGHT) };
  annotationDraft = { type: TEXT_ANNOTATION_TYPE, x: start.x, y: start.y, width: Math.min(DEFAULT_TEXT_BOX_WIDTH, visible.x + visible.width - start.x), height: Math.min(DEFAULT_TEXT_BOX_HEIGHT, visible.y + visible.height - start.y), text: '', style: toolDefaultFor(toolDefaults, TEXT_ANNOTATION_TYPE) };
  annotationInteraction = { kind: 'text-create', start, pointerId: event.pointerId };
  captureEditorPointer(event.pointerId);
}

function startTextEditFromDoubleClick(event) {
  if (cropModeActive() || textEditingActive()) return;
  const element = event.target.closest('[data-annotation-id]');
  const annotation = element?.dataset.annotationId
    ? currentEditorDocument()?.annotations.find((item) => item.id === element.dataset.annotationId)
    : null;
  if (!annotation || annotation.type !== TEXT_ANNOTATION_TYPE || !annotationIsFullyVisible(annotation)) return;
  event.preventDefault();
  setSelection(annotation.id);
  beginTextEdit(annotation);
}

function beginTextEdit(annotation, { creating = false } = {}) {
  if (!annotation || (annotation.type && annotation.type !== TEXT_ANNOTATION_TYPE)) return;
  const doc = currentEditorDocument();
  const style = annotation.style ?? DEFAULT_TEXT_STYLE;
  const anchor = clampTextAnchor({ type: TEXT_ANNOTATION_TYPE, x: annotation.x, y: annotation.y, width: annotation.width ?? DEFAULT_TEXT_BOX_WIDTH, text: annotation.text || ' ', style }, visibleSourceRect());
  textEdit = {
    creating,
    id: creating ? null : annotation.id,
    x: anchor.x,
    y: anchor.y,
    width: annotation.width ?? DEFAULT_TEXT_BOX_WIDTH,
    height: annotation.height ?? DEFAULT_TEXT_BOX_HEIGHT,
    text: annotation.text ?? '',
    style,
    originalText: creating ? null : annotation.text,
  };
  annotationInteraction = null;
  annotationDraft = null;
  if (creating) setSelection(null);
  editorViewState = withActiveTool(editorViewState, creating ? TOOL.TEXT : TOOL.SELECT);
  updateEditorUi();
  els.textEditor.focus();
  els.textEditor.setSelectionRange(els.textEditor.value.length, els.textEditor.value.length);
  requestAnimationFrame(() => {
    if (textEdit) {
      els.textEditor.focus();
      els.textEditor.setSelectionRange(els.textEditor.value.length, els.textEditor.value.length);
    }
  });
}

function hasMeaningfulText(text) {
  return typeof text === 'string' && Boolean(text.trim());
}

function commitTextEdit() {
  const edit = textEdit;
  if (!edit) return;
  textEdit = null;
  const doc = currentEditorDocument();
  const meaningful = hasMeaningfulText(edit.text);
  if (edit.creating) {
    if (meaningful) {
      const id = `ann-${++annotationSequence}`;
      const anchor = clampTextAnchor({ ...edit, text: edit.text }, visibleSourceRect());
      const annotation = createTextAnnotation({ id, x: anchor.x, y: anchor.y, width: edit.width, height: edit.height, text: edit.text, style: edit.style }, doc);
      documentHistory = commitDocument(documentHistory, withAddedAnnotation(doc, annotation));
      setSelection(id);
    } else setSelection(null);
  } else if (!meaningful) {
    documentHistory = commitDocument(documentHistory, withoutAnnotation(doc, edit.id));
    setSelection(null);
  } else {
    documentHistory = commitDocument(documentHistory, withUpdatedAnnotation(doc, edit.id, { text: edit.text, width: edit.width, height: edit.height }));
    setSelection(edit.id);
  }
  editorViewState = withActiveTool(editorViewState, TOOL.SELECT);
  updateEditorUi();
}

function cancelTextEdit() {
  const edit = textEdit;
  if (!edit) return;
  textEdit = null;
  if (edit.creating) setSelection(null);
  else setSelection(edit.id);
  editorViewState = withActiveTool(editorViewState, TOOL.SELECT);
  updateEditorUi();
}

function handleTextEditorKeydown(event) {
  event.stopPropagation();
  if (event.key === 'Escape') {
    event.preventDefault();
    cancelTextEdit();
  } else if (event.key === 'Enter' && event.ctrlKey && !event.altKey) {
    event.preventDefault();
    commitTextEdit();
  }
}

function commitTextOnOutsidePointer(event) {
  if (textEdit && !els.textEditor.contains(event.target)) commitTextEdit();
}

function commitTextOnBlur() {
  queueMicrotask(() => {
    if (textEdit && document.activeElement !== els.textEditor) commitTextEdit();
  });
}

function startSelectInteraction(event) {
  const element = event.target.closest('[data-annotation-id]');
  if (!element || element.dataset.annotationId === 'draft') { pendingTextPointer = null; setSelection(null); updateEditorUi(); return; }
  event.preventDefault();
  const id = element.dataset.annotationId;
  if (pendingTextPointer?.id !== id) pendingTextPointer = null;
  const annotation = currentEditorDocument().annotations.find((item) => item.id === id);
  setSelection(id);
  // A cropped partial rectangle stays selectable, but editing waits until it is
  // fully visible. This preserves hidden geometry without creating unreachable
  // move/resize destinations outside the interactive crop region.
  if (!annotationIsFullyVisible(annotation)) { updateEditorUi(); return; }
  const point = sourcePointFromOverlay(event, { round: false });
  const endpointElement = event.target.closest('[data-arrow-handle], [data-line-handle]');
  const endpoint = endpointElement?.dataset.arrowHandle ?? endpointElement?.dataset.lineHandle;
  const handle = event.target.closest('[data-annotation-handle]')?.dataset.annotationHandle;
  const textHandle = event.target.closest('[data-text-handle]')?.dataset.textHandle;
  // Stage 11: the callout claims every pointer inside it; the source lens stays
  // draggable wherever the callout does not cover it.
  if (annotation.type === FOCUS_ZOOM_ANNOTATION_TYPE) {
    const calloutElement = event.target.closest('.focus-callout');
    const sourceElement = event.target.closest('.focus-source');
    if (calloutElement) {
      annotationInteraction = handle
        ? { kind: 'focus-resize', id, handle, start: point, initialRect: annotation, currentRect: {}, pointerId: event.pointerId }
        : { kind: 'focus-move-callout', id, start: point, initialRect: annotation, currentRect: {}, pointerId: event.pointerId };
      captureEditorPointer(event.pointerId);
      updateEditorUi();
      return;
    }
    if (sourceElement && !handle) {
      annotationInteraction = { kind: 'focus-move-source', id, start: point, initialRect: annotation, currentRect: {}, pointerId: event.pointerId };
      captureEditorPointer(event.pointerId);
      updateEditorUi();
      return;
    }
    updateEditorUi();
    return;
  }
  if (annotation.type === TEXT_ANNOTATION_TYPE && !textHandle) {
    const now = performance.now();
    if (pendingTextPointer?.id === id && now - pendingTextPointer.time < 550 && Math.hypot(point.x - pendingTextPointer.start.x, point.y - pendingTextPointer.start.y) < 8) {
      pendingTextPointer = null;
      beginTextEdit(annotation);
      return;
    }
    pendingTextPointer = { id, annotation, start: point, pointerId: event.pointerId, time: now };
    updateEditorUi();
    return;
  }
  annotationInteraction = endpoint
    ? { kind: 'endpoint', id, endpoint, start: point, initialRect: annotation, currentRect: annotation, pointerId: event.pointerId }
    : textHandle
      ? { kind: 'text-resize', id, side: textHandle, start: point, initialRect: annotation, currentRect: annotation, pointerId: event.pointerId }
      : handle
      ? { kind: 'resize', id, handle, start: point, initialRect: annotation, currentRect: annotation, pointerId: event.pointerId }
      : { kind: 'move', id, start: point, initialRect: annotation, currentRect: annotation, pointerId: event.pointerId };
  captureEditorPointer(event.pointerId);
  updateEditorUi();
  if ([BLUR_ANNOTATION_TYPE, PIXELATE_ANNOTATION_TYPE, REDACT_ANNOTATION_TYPE].includes(annotation.type)) {
    annotationInteraction.privacyPresentation = findPrivacyPresentation(id);
  }
  if (annotation.type === FOCUS_ZOOM_ANNOTATION_TYPE) {
    // Warm the privacy-safe sample once at pointerdown so the first move frame
    // reuses it instead of composing mid-gesture.
    getFocusRegionPixels(annotation);
  }
}

function continueAnnotationInteraction(event) {
  if (event.pointerId !== annotationInteraction.pointerId) return;
  const point = sourcePointFromOverlay(event, { round: false });
  const visible = visibleSourceRect();
  if (annotationInteraction.kind === 'focus-create') {
    const square = normalizeFocusSourceSquare(annotationInteraction.start, point, visible);
    annotationDraft = { ...annotationDraft, sourceX: square.x, sourceY: square.y, sourceSize: square.width };
  } else if (annotationInteraction.kind === 'create') {
    annotationDraft = annotationDraft.type === ARROW_ANNOTATION_TYPE || annotationDraft.type === LINE_ANNOTATION_TYPE
      ? { ...annotationDraft, x2: point.x, y2: point.y }
      : { ...annotationDraft, ...normalizeSourceRect(annotationInteraction.start, point, visible, { round: false }) };
  } else if (annotationInteraction.kind === 'text-create') {
    annotationDraft = { ...annotationDraft, ...normalizeSourceRect(annotationInteraction.start, point, visible, { round: false }) };
  } else if (annotationInteraction.kind === 'move') {
    const delta = { x: point.x - annotationInteraction.start.x, y: point.y - annotationInteraction.start.y };
    const current = annotationInteraction.initialRect;
    annotationInteraction.currentRect = current.type === ARROW_ANNOTATION_TYPE
      ? moveArrow(current, delta, visible, { round: false })
      : current.type === LINE_ANNOTATION_TYPE
        ? moveLine(current, delta, visible, { round: false })
      : current.type === MARKER_ANNOTATION_TYPE
        ? moveMarker(current, delta, visible, { round: false })
        : current.type === TEXT_ANNOTATION_TYPE
          ? moveText(current, delta, visible, { round: false })
        : moveSourceRect(current, delta, visible, { round: false });
  } else if (annotationInteraction.kind === 'text-resize') {
    annotationInteraction.currentRect = resizeTextBox(annotationInteraction.initialRect, annotationInteraction.side, point, visible, { round: false });
  } else if (annotationInteraction.kind === 'focus-move-source') {
    // Source move: the lens geometry changes, so the privacy-safe sample is
    // recomposed — but only here, coalesced per animation frame by
    // renderFocusZoomInteraction. The callout fields stay untouched.
    annotationInteraction.currentRect = {
      ...moveFocusSource(annotationInteraction.initialRect, { x: point.x - annotationInteraction.start.x, y: point.y - annotationInteraction.start.y }, visible),
    };
  } else if (annotationInteraction.kind === 'focus-move-callout') {
    annotationInteraction.currentRect = moveFocusCallout(annotationInteraction.initialRect, { x: point.x - annotationInteraction.start.x, y: point.y - annotationInteraction.start.y }, visible);
  } else if (annotationInteraction.kind === 'focus-resize') {
    annotationInteraction.currentRect = resizeFocusCallout(annotationInteraction.initialRect, annotationInteraction.handle, point, visible, { round: false });
  } else if (annotationInteraction.kind === 'endpoint') {
    annotationInteraction.currentRect = annotationInteraction.initialRect.type === LINE_ANNOTATION_TYPE
      ? moveLineEndpoint(annotationInteraction.initialRect, annotationInteraction.endpoint, point, visible, { round: false })
      : moveArrowEndpoint(annotationInteraction.initialRect, annotationInteraction.endpoint, point, visible, { round: false });
  } else {
    annotationInteraction.currentRect = resizeSourceRect(annotationInteraction.initialRect, annotationInteraction.handle, point, visible, MIN_RECTANGLE_SIZE, { round: false });
  }
  // The live privacy canvas and its nested selection are updated in lockstep
  // here, immediately after deriving the draft from the immutable pointer-down
  // rect. Only the active DOM overlay changes; the source image is never
  // rerasterized outside the draft rect while dragging.
  if (renderPrivacyAnnotationInteraction(annotationInteraction)) return;
  renderAnnotationInteraction();
}

function endAnnotationInteraction(event, cancelled) {
  if (!annotationInteraction) return;
  if (event.pointerId !== annotationInteraction.pointerId) return;
  if (els.editorOverlay.hasPointerCapture(event.pointerId)) els.editorOverlay.releasePointerCapture(event.pointerId);
  const interaction = annotationInteraction;
  annotationInteraction = null;
  els.annotationLayer.querySelector('.annotation-privacy-selection.is-interacting')?.classList.remove('is-interacting');
  if (cancelled) {
    annotationDraft = null;
    clearFocusRegionCache();
    cancelPendingFocusSourceRaster();
    renderAnnotations();
    return;
  }
  if (interaction.kind === 'focus-create') {
    const visible = visibleSourceRect();
    let sourceRect = { x: annotationDraft.sourceX, y: annotationDraft.sourceY, width: annotationDraft.sourceSize, height: annotationDraft.sourceSize };
    annotationDraft = null;
    // A click or very tiny drag deterministically creates the default lens
    // centered on the pointer instead of silently doing nothing.
    if (sourceRect.width < MIN_FOCUS_SOURCE_SIZE || sourceRect.height < MIN_FOCUS_SOURCE_SIZE) {
      const size = Math.min(DEFAULT_FOCUS_SOURCE_SIZE, Math.max(MIN_FOCUS_SOURCE_SIZE, Math.floor(Math.min(visible.width, visible.height))));
      sourceRect = {
        x: Math.round(interaction.start.x) - Math.floor(size / 2),
        y: Math.round(interaction.start.y) - Math.floor(size / 2),
        width: size,
        height: size,
      };
      sourceRect.x = Math.min(Math.max(sourceRect.x, visible.x), visible.x + visible.width - size);
      sourceRect.y = Math.min(Math.max(sourceRect.y, visible.y), visible.y + visible.height - size);
    }
    const doc = currentEditorDocument();
    const placement = placeFocusZoomCallout({ x: sourceRect.x, y: sourceRect.y, width: sourceRect.width, height: sourceRect.height }, DEFAULT_FOCUS_MAGNIFICATION, visible);
    const id = `ann-${++annotationSequence}`;
    const annotation = createFocusZoomAnnotation({
      id,
      sourceX: sourceRect.x,
      sourceY: sourceRect.y,
      sourceSize: sourceRect.width,
      calloutX: placement.calloutX,
      calloutY: placement.calloutY,
      calloutDiameter: placement.calloutDiameter,
      style: toolDefaultFor(toolDefaults, TOOL.FOCUS_ZOOM),
    }, doc);
    documentHistory = commitDocument(documentHistory, withAddedAnnotation(doc, annotation));
    setSelection(id);
    editorViewState = withActiveTool(editorViewState, TOOL.SELECT); // one-shot tool
  } else if (interaction.kind === 'text-create') {
    const tiny = annotationDraft.width < MIN_TEXT_BOX_WIDTH || annotationDraft.height < 12;
    const provisional = tiny
      ? { ...annotationDraft, x: interaction.start.x, y: interaction.start.y, width: Math.min(DEFAULT_TEXT_BOX_WIDTH, visibleSourceRect().x + visibleSourceRect().width - interaction.start.x), height: DEFAULT_TEXT_BOX_HEIGHT }
      : annotationDraft;
    const draft = finalizeTextBox(provisional, visibleSourceRect());
    annotationDraft = null;
    beginTextEdit({ ...draft, text: '', style: toolDefaultFor(toolDefaults, TEXT_ANNOTATION_TYPE) }, { creating: true });
    return;
  } else if (interaction.kind === 'create') {
    const draft = finalizeAnnotationDraft(annotationDraft);
    annotationDraft = null;
    if (isAnnotationDraftValid(draft)) {
      const id = `ann-${++annotationSequence}`;
      const annotation = createAnnotationFromDraft({ id, ...draft }, currentEditorDocument());
      documentHistory = commitDocument(documentHistory, withAddedAnnotation(currentEditorDocument(), annotation));
      setSelection(id);
    }
    editorViewState = withActiveTool(editorViewState, TOOL.SELECT); // one-shot shape tools
  } else {
    const finalized = finalizeAnnotationDraft({ ...interaction.initialRect, ...interaction.currentRect });
    if (isAnnotationDraftValid(finalized)) {
      documentHistory = commitDocument(documentHistory, withUpdatedAnnotation(currentEditorDocument(), interaction.id, finalized));
    }
  }
  clearFocusRegionCache();
  cancelPendingFocusSourceRaster();
  updateEditorUi();
}

function cancelAnnotationInteraction() {
  if (annotationInteraction && els.editorOverlay.hasPointerCapture(annotationInteraction.pointerId)) {
    els.editorOverlay.releasePointerCapture(annotationInteraction.pointerId);
  }
  annotationInteraction = null;
  annotationDraft = null;
  clearFocusRegionCache();
  cancelPendingFocusSourceRaster();
  updateEditorUi();
}

function finalizeAnnotationDraft(annotation) {
  if (annotation.type === LINE_ANNOTATION_TYPE) return { ...annotation, ...finalizeLine(annotation, imageBounds()) };
  if (annotation.type === ARROW_ANNOTATION_TYPE) return { ...annotation, ...finalizeArrow(annotation, imageBounds()) };
  if (annotation.type === MARKER_ANNOTATION_TYPE) return { ...annotation, ...clampMarkerCenter(annotation, annotation.style.radius, imageBounds()) };
  if (annotation.type === TEXT_ANNOTATION_TYPE) return { ...annotation, ...finalizeTextBox(annotation, imageBounds()) };
  if (annotation.type === FOCUS_ZOOM_ANNOTATION_TYPE) {
    return {
      type: FOCUS_ZOOM_ANNOTATION_TYPE,
      sourceX: Math.round(annotation.sourceX),
      sourceY: Math.round(annotation.sourceY),
      sourceSize: Math.round(annotation.sourceSize),
      calloutX: Math.round(annotation.calloutX),
      calloutY: Math.round(annotation.calloutY),
      calloutDiameter: Math.round(annotation.calloutDiameter),
    };
  }
  return { ...annotation, ...finalizeSourceRect(annotation, imageBounds()) };
}

function isAnnotationDraftValid(annotation) {
  return annotation.type === LINE_ANNOTATION_TYPE
    ? isLineValid(annotation, imageBounds(), MIN_LINE_LENGTH)
    : annotation.type === ARROW_ANNOTATION_TYPE
    ? isArrowValid(annotation, imageBounds(), MIN_ARROW_LENGTH)
    : annotation.type === MARKER_ANNOTATION_TYPE
      ? true
      : annotation.type === TEXT_ANNOTATION_TYPE
        ? hasMeaningfulText(annotation.text)
      : annotation.type === FOCUS_ZOOM_ANNOTATION_TYPE
        ? true
      : isSourceRectValid(annotation, imageBounds(), MIN_RECTANGLE_SIZE);
}

function createAnnotationFromDraft(annotation, doc) {
  switch (annotation.type) {
    case RECTANGLE_ANNOTATION_TYPE: return createRectangleAnnotation(annotation, doc);
    case ELLIPSE_ANNOTATION_TYPE: return createEllipseAnnotation(annotation, doc);
    case LINE_ANNOTATION_TYPE: return createLineAnnotation(annotation, doc);
    case HIGHLIGHT_ANNOTATION_TYPE: return createHighlightAnnotation(annotation, doc);
    case ARROW_ANNOTATION_TYPE: return createArrowAnnotation(annotation, doc);
    case BLUR_ANNOTATION_TYPE: return createBlurAnnotation(annotation, doc);
    case PIXELATE_ANNOTATION_TYPE: return createPixelateAnnotation(annotation, doc);
    case REDACT_ANNOTATION_TYPE: return createRedactAnnotation(annotation, doc);
    case FOCUS_ZOOM_ANNOTATION_TYPE: return createFocusZoomAnnotation(annotation, doc);
    default: throw new RangeError(`unsupported draft annotation type: ${annotation.type}`);
  }
}

function cloneRect(rect) { return rect ? { ...rect } : null; }

function renderEditedDocument({ document: doc }) {
  const crop = doc.cropRect;
  const canvas = document.createElement('canvas');
  canvas.width = crop?.width ?? doc.imageWidth;
  canvas.height = crop?.height ?? doc.imageHeight;
  const context = canvas.getContext('2d');
  const offsetX = crop?.x ?? 0;
  const offsetY = crop?.y ?? 0;
  if (crop) context.drawImage(els.shot, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height);
  else context.drawImage(els.shot, 0, 0);
  const ordered = partitionAnnotationsForRender(doc.annotations);
  for (const annotation of ordered.privacy) drawPrivacyAnnotation(context, annotation, offsetX, offsetY);
  // Stage 11: every Focus Zoom callout composes from the SAME privacy-safe
  // sampler used by the live preview (raw <img> + replayed renderPrivacyPixels),
  // so a later callout can never magnify an earlier one and privacy can never
  // be bypassed. Ordinary annotations stay sharp above all callouts.
  for (const annotation of ordered.focusZoom) drawFocusZoomAnnotation(context, annotation, offsetX, offsetY);
  for (const annotation of ordered.content) drawAnnotation(context, annotation, offsetX, offsetY);
  const flattenedDataUrl = canvas.toDataURL('image/png');
  canvas.width = canvas.height = 0;
  return { dataUrl: flattenedDataUrl, rendered: true };
}

/** Flattened Focus Zoom: circle-clipped magnified privacy-safe lens plus the
 * exported circular source indicator. Selection chrome is never drawn here. */
function drawFocusZoomAnnotation(context, annotation, offsetX, offsetY) {
  const lens = focusLensRect(annotation);
  const pixels = composeFocusRegionPixelsFor(annotation);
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

function drawPrivacyAnnotation(context, annotation, offsetX, offsetY) {
  const x = annotation.x - offsetX;
  const y = annotation.y - offsetY;
  if (annotation.type === REDACT_ANNOTATION_TYPE) {
    context.save();
    context.fillStyle = annotation.style.color;
    context.fillRect(x, y, annotation.width, annotation.height);
    context.restore();
    return;
  }
  const raster = createPrivacyRaster(annotation);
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

function updateImageInfo() {
  if (!meta) return;
  const doc = currentEditorDocument();
  const crop = doc?.cropRect;
  const count = doc?.annotations.length ?? 0;
  els.infoDims.textContent = `${crop?.width ?? meta.width} × ${crop?.height ?? meta.height} px · ${formatBytes(meta.bytes)}` + (crop ? ' · cropped' : '') + (count ? ` · ${count} annotation${count === 1 ? '' : 's'}` : '') + (meta.segments > 1 ? ` · ${meta.segments} segments` : '') + (meta.durationMs ? ` · ${(meta.durationMs / 1000).toFixed(1)}s` : '');
}

function render({ dataUrl: url, meta: captureMeta }) {
  dataUrl = url;
  meta = captureMeta;
  documentHistory = createDocumentHistory(createEditorDocument({ imageWidth: captureMeta.width, imageHeight: captureMeta.height }));
  editorViewState = createEditorViewState();
  toolDefaults = createToolDefaults();
  lastShapeTool = TOOL.RECTANGLE;
  setShapesMenuOpen(false);
  els.messageView.hidden = true;
  els.shot.hidden = false;
  els.shot.src = url;
  els.shot.addEventListener('load', () => { naturalWidth = els.shot.naturalWidth; naturalHeight = els.shot.naturalHeight; updateEditorUi(); }, { once: true });
  els.shot.addEventListener('error', () => showMessage('The captured image could not be displayed.', { detail: 'decode failed' }));
  const filename = buildPngFilename({ host: captureMeta.host });
  els.infoName.textContent = captureMeta.title || captureMeta.host || 'Screenshot';
  els.infoName.title = captureMeta.url || '';
  updateImageInfo();
  els.truncatedNote.hidden = !captureMeta.truncated;
  if (captureMeta.truncated) els.truncatedNote.textContent = captureMeta.truncatedReason === 'scroll-limited' ? 'This page could not be scrolled any further (custom scroll container or overflow layout) — only the top portion could be captured.' : 'The page exceeded the maximum capture size — the top portion is shown.';
  document.title = `${filename} — PageCapture`;
}

const CLAIM_RETRY_DELAYS_MS = [600, 2500];
const CLAIM_WATCHDOG_MS = 12000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function claimWithRetry(captureId) {
  let lastReply = null;
  for (let attempt = 0; ; attempt++) {
    try { lastReply = await chrome.runtime.sendMessage({ type: MSG.GET_CAPTURE, captureId }); }
    catch (error) { lastReply = { ok: false, code: ERR.INTERNAL, detail: String(error?.message ?? error) }; }
    if (lastReply?.ok || attempt >= CLAIM_RETRY_DELAYS_MS.length) return lastReply;
    await sleep(CLAIM_RETRY_DELAYS_MS[attempt]);
  }
}

async function init() {
  const params = new URLSearchParams(location.search);
  const errorCode = params.get('error');
  if (errorCode) { showMessage(USER_MESSAGES[errorCode] ?? USER_MESSAGES[ERR.INTERNAL]); return; }
  const captureId = params.get('id');
  if (!captureId) { showMessage(USER_MESSAGES[ERR.INTERNAL], { detail: 'no capture id in URL' }); return; }
  const watchdog = setTimeout(() => showMessage('The capture took too long to load. Please capture again.', { detail: `capture id ${captureId}` }), CLAIM_WATCHDOG_MS);
  let reply;
  try { reply = await claimWithRetry(captureId); } finally { clearTimeout(watchdog); }
  if (!reply?.ok) { showMessage(USER_MESSAGES[reply?.code] ?? USER_MESSAGES[ERR.CAPTURE_UNAVAILABLE], { detail: `capture id ${captureId}` }); return; }
  wireZoomControls();
  wireEditorControls();
  wireExportControls();
  render(reply);
}

init();
