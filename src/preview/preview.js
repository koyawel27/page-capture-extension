// Preview editor. The captured PNG remains immutable; document geometry always
// uses original source-image pixels and only export flattens it to a canvas.

import { MSG } from '../shared/messages.js';
import { USER_MESSAGES, ERR } from '../shared/errors.js';
import { buildPngFilename, buildJpegFilename } from '../shared/naming.js';
import { createEditorDocument, withCropRect, createRectangleAnnotation, createEllipseAnnotation, createLineAnnotation, createArrowAnnotation, createHighlightAnnotation, createMarkerAnnotation, createTextAnnotation, createBlurAnnotation, createPixelateAnnotation, createRedactAnnotation, createFocusZoomAnnotation, nextMarkerNumber, withAddedAnnotation, withUpdatedAnnotation, withoutAnnotation, withoutAnnotations, RECTANGLE_ANNOTATION_TYPE, ELLIPSE_ANNOTATION_TYPE, LINE_ANNOTATION_TYPE, ARROW_ANNOTATION_TYPE, HIGHLIGHT_ANNOTATION_TYPE, MARKER_ANNOTATION_TYPE, TEXT_ANNOTATION_TYPE, BLUR_ANNOTATION_TYPE, PIXELATE_ANNOTATION_TYPE, REDACT_ANNOTATION_TYPE, FOCUS_ZOOM_ANNOTATION_TYPE, PRIVACY_ANNOTATION_TYPES, DEFAULT_TEXT_STYLE, ANNOTATION_COLORS, RECTANGLE_FILL_MODES, TEXT_FONT_FAMILIES, TEXT_FONT_SIZES, BLUR_STRENGTHS, PIXELATE_BLOCK_SIZES, REDACT_COLORS, MIN_RECTANGLE_SIZE, MIN_LINE_LENGTH, MIN_ARROW_LENGTH, MIN_FOCUS_SOURCE_SIZE, DEFAULT_FOCUS_SOURCE_SIZE, MIN_CALLOUT_DIAMETER, DEFAULT_FOCUS_MAGNIFICATION, MIN_STROKE_WIDTH, MAX_STROKE_WIDTH, markerTextColor } from './editor-document.js';
import { createStyleAdjustment, resolveStyleAdjustment, RANGE_ADJUST_KEYS } from './editor-style-adjustment.js';
import { createDocumentHistory, currentDocument, commitDocument, undoDocument, redoDocument, canUndo, canRedo } from './editor-history.js';
import { createEditorViewState, withCustomZoom, withFitZoom, withActiveTool, withSelectionId, withSelectionIds, withToggledSelection, ZOOM_MODE } from './editor-view-state.js';
import { createImageViewportTransform, imageRectToViewport, sourcePointFromViewport, normalizeSourceRect, finalizeSourceRect, isSourceRectValid, moveSourceRect, resizeSourceRect, moveLine, moveLineEndpoint, finalizeLine, isLineValid, moveArrow, moveArrowEndpoint, finalizeArrow, isArrowValid, clampMarkerCenter, moveMarker, clampTextAnchor, moveText, resizeTextBox, finalizeTextBox, TEXT_RESIZE_HANDLES, textBlockSize, annotationBounds, sourceRectsIntersect, moveFocusSource, moveFocusCallout, resizeFocusCallout, placeFocusZoomCallout, normalizeFocusSourceSquare, focusZoomCalloutDiameterForSourceSize, focusZoomConnectorSegment, annotationsEnclosedBy, clampGroupDelta, withTranslatedAnnotations, translateAnnotationGeometry } from './editor-geometry.js';
import { editorHistoryShortcut, isEditableKeyboardTarget, canHandleEditorSingleKeyShortcut, resolveEditorToolShortcut, EDITOR_TOOL_SHORTCUT, isUnmodifiedBackspace } from './editor-keyboard.js';
import { renderEditorExport } from './editor-export.js';
import { createEditorOverview } from './editor-overview.js';
import { renderEditorJpegBlob } from './jpeg-export.js';
import { jpegPresetForExportAction } from '../shared/export-format.js';
import { createToolDefaults, toolDefaultFor, withToolDefault } from './editor-tool-defaults.js';
import { DEFAULT_TEXT_BOX_WIDTH, DEFAULT_TEXT_BOX_HEIGHT, MIN_TEXT_BOX_WIDTH, textBoxLayout } from './editor-text-layout.js';
import { partitionAnnotationsForRender } from './editor-render-order.js';
import { focusRegionCacheKey } from './editor-focus-sampler.js';
import { wireGuideCaptureContext, closeEditorTabIfTopLevel } from './preview-guide.js';
import { returnToWorkspace } from '../guide/guide-tab-registry.js';
import { parsePreviewBootContext } from './preview-boot.js';
import {
  blobToDataUrl,
  canonicalStepEditBaseline,
  createStepSaveController,
  decideStepEditCancel,
  resolveSavedStepContext,
  saveStepAvailability,
  shouldReplaceStepEditNotice,
  stepEditActionsFor,
  createStepEditSession,
  syncStepEditUnloadProtection,
  STEP_EDIT_NOTICE_KIND,
} from './preview-step-edit.js';
import { openGuideStore } from '../guide/guide-store.js';
import { GUIDE_ERROR } from '../guide/guide-domain.js';
import { isStorageFullError, STEP_STORAGE_FULL_TEXT } from '../guide/guide-ui.js';
import {
  FOCUS_CONNECTOR_ALPHA,
  FOCUS_SOURCE_RING_ALPHA,
  FOCUS_SOURCE_RING_INNER_VEIL_ALPHA,
  composeFocusRegionPixels,
  flattenEditorDocument,
  focusLensRect,
  focusPrivacyAnnotations,
  renderPrivacyRaster,
} from './editor-flatten.js';

const TOOL = Object.freeze({ SELECT: 'select', MARQUEE: 'marquee', RECTANGLE: 'rectangle', ELLIPSE: 'ellipse', LINE: 'line', ARROW: 'arrow', HIGHLIGHT: 'highlight', MARKER: 'marker', TEXT: 'text', BLUR: 'blur', PIXELATE: 'pixelate', REDACT: 'redact', FOCUS_ZOOM: 'focus-zoom', CROP: 'crop' });
const HANDLES = ['top-left', 'top', 'top-right', 'right', 'bottom-right', 'bottom', 'bottom-left', 'left'];
const MIN_ZOOM = 0.05;
const MAX_ZOOM = 8;
const MIN_CROP_SIZE = 8;

const els = {
  viewport: document.getElementById('viewport'), editorStage: document.getElementById('editor-stage'), editorOverlay: document.getElementById('editor-overlay'), annotationLayer: document.getElementById('annotation-layer'), cropSelection: document.getElementById('crop-selection'), shot: document.getElementById('shot'),
  infoName: document.getElementById('info-name'), infoDims: document.getElementById('info-dims'),
  zoomIn: document.getElementById('zoom-in'), zoomOut: document.getElementById('zoom-out'), zoomFit: document.getElementById('zoom-fit'), zoomFull: document.getElementById('zoom-full'), zoomLevel: document.getElementById('zoom-level'),
  select: document.getElementById('btn-select'), marquee: document.getElementById('btn-marquee'), shapes: document.getElementById('btn-shapes'), shapesMenu: document.getElementById('shapes-menu'), rectangle: document.getElementById('btn-rectangle'), ellipse: document.getElementById('btn-ellipse'), line: document.getElementById('btn-line'), arrow: document.getElementById('btn-arrow'), privacy: document.getElementById('btn-privacy'), privacyMenu: document.getElementById('privacy-menu'), blur: document.getElementById('btn-blur'), pixelate: document.getElementById('btn-pixelate'), redact: document.getElementById('btn-redact'), highlight: document.getElementById('btn-highlight'), marker: document.getElementById('btn-marker'), text: document.getElementById('btn-text'), crop: document.getElementById('btn-crop'), undo: document.getElementById('btn-undo'), redo: document.getElementById('btn-redo'), deleteAnnotation: document.getElementById('btn-delete-annotation'), applyCrop: document.getElementById('btn-apply-crop'), cancelCrop: document.getElementById('btn-cancel-crop'), resetCrop: document.getElementById('btn-reset-crop'), textEditor: document.getElementById('text-editor'),
  optionsPopover: document.getElementById('options-popover'), optionsContext: document.getElementById('options-context'), propertyControls: document.getElementById('property-controls'),
  dockScroll: document.getElementById('dock-scroll'),
  optionsHint: document.getElementById('options-hint'), shapeSubtypes: document.getElementById('shape-subtypes'), privacySubtypes: document.getElementById('privacy-subtypes'),
  focus: document.getElementById('btn-focus'),
  copy: document.getElementById('btn-copy'), export: document.getElementById('btn-export'), exportMenu: document.getElementById('export-menu'), exportPng: document.getElementById('btn-export-png'), exportJpegHigh: document.getElementById('btn-export-jpeg-high'), exportJpegMedium: document.getElementById('btn-export-jpeg-medium'), exportJpegCompact: document.getElementById('btn-export-jpeg-compact'), truncatedNote: document.getElementById('truncated-note'), messageView: document.getElementById('message-view'), messageText: document.getElementById('message-text'), messageDetail: document.getElementById('message-detail'),
  stepEditControls: document.getElementById('step-edit-controls'), saveStepEdit: document.getElementById('btn-save-step-edit'), cancelStepEdit: document.getElementById('btn-cancel-step-edit'),
  stepEditNotice: document.getElementById('step-edit-notice'), stepEditNoticeText: document.getElementById('step-edit-notice-text'), stepEditNoticeActions: document.getElementById('step-edit-notice-actions'),
};

let naturalWidth = 0;
let naturalHeight = 0;
let meta = null;
let dataUrl = null;
let documentHistory = null;
// Explicit editor boot mode (M-G4): 'capture' (ephemeral) or 'saved-step'
// (persisted). Set once in init(); later slices branch actions on it instead
// of re-inferring mode from DOM or query state.
let bootMode = 'capture';
// Saved-Step editing session (M-G4 Slice B): null in capture mode and on
// failed saved-step boots. Holds the canonical dirty baseline plus the
// (Slice-C) save seam; dirty refresh funnels through updateEditorUi().
let stepEditSession = null;
// Saved-Step persistence context (M-G4 Slice C): the immutable source Blob,
// route ids, and save controller for the current boot. Never rewritten.
let stepEditContext = null;
let stepEditSaving = false;
// Current transient notice kind (M-G4 Slice D): null when the bar is hidden.
// Exactly one notice shows; dirty refreshes never touch it.
let stepEditNoticeKind = null;
let editorViewState = createEditorViewState();
let cropDraft = null;
let cropInteraction = null;
let annotationDraft = null;
let annotationInteraction = null;
let textEdit = null;
let annotationSequence = 0;
let toolDefaults = createToolDefaults();

/**
 * Fresh annotation id unique against the CURRENT document (M-G4): a
 * saved-Step boot loads persisted `ann-N` ids while the boot sequence
 * restarts at zero, so blind incrementing collides and the strict add
 * throws — leaving a stuck draft and a stuck tool. Skips taken ids.
 */
function nextAnnotationId() {
  const taken = new Set((currentEditorDocument()?.annotations ?? []).map((annotation) => annotation.id));
  let id;
  do {
    id = `ann-${++annotationSequence}`;
  } while (taken.has(id));
  return id;
}

let shapesMenuOpen = false;
let privacyMenuOpen = false;
let optionsPopoverOpen = false;
let exportMenuOpen = false;
// View-only JPEG busy state (never document/history/storage): guards one
// async export at a time and drives the transient trigger label.
let exportBusy = false;
let exportRunId = 0;
let popoverTool = null;
// Add-to-Guide chooser closer (M-G3 Slice C): owned by preview-guide.js and
// registered through capabilities — the one-panel rule closes it like any
// other toolbar transient, without preview.js knowing guide internals.
let guideTransientCloser = null;
let pendingTextPointer = null;
/** Open color palette panel: { label, trigger, panel } (one at a time). */
let colorPalette = null;
/** Active thickness adjustment: { adjustment, slider, value, mode, pointerId, field }. */
let styleAdjustment = null;
/** Live, uncommitted style preview for one annotation: { id, key, value }. */
let stylePreview = null;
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
  // Presentation only: the filled "current" state of the two zoom-mode buttons.
  els.zoomFit.classList.toggle('is-current-zoom', editorViewState.zoomMode === ZOOM_MODE.FIT);
  els.zoomFull.classList.toggle('is-current-zoom', editorViewState.zoomMode !== ZOOM_MODE.FIT && Math.abs(zoom - 1) < 0.001);
  renderCropOverlay();
  renderAnnotations();
  editorOverview?.viewChanged();
}

function setCustomZoom(zoom) {
  editorViewState = withCustomZoom(editorViewState, Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom)));
  applyZoom();
}

function setSelection(id) {
  settlePendingStyleAdjustment();
  const previous = editorViewState.selectionId;
  editorViewState = withSelectionId(editorViewState, id);
  // Workbench options strip: the strip is permanent and always reflects the
  // selection/active tool (no dismissal state), so a selection change only
  // needs a resync. Annotation type strings equal TOOL strings, so the
  // popoverTrigger/expanded mapping stays truthful.
  if (id !== previous && !cropModeActive()) {
    const selected = id ? currentEditorDocument()?.annotations.find((item) => item.id === id) : null;
    setOptionsPopoverOpen(Boolean(selected), selected?.type);
  }
}

// ---- Multi-selection (temporary view state; never persisted) ---------------

const SELECTION_POPOVER = 'selection';
function marqueeModeActive() { return editorViewState.activeTool === TOOL.MARQUEE; }
function selectedIds() { return editorViewState.selectionIds ?? []; }
function multiSelectionActive() { return selectedIds().length > 1; }

/** Selected annotations that still exist, in document (paint) order. */
function selectedAnnotationsList() {
  const ids = new Set(selectedIds());
  return currentEditorDocument()?.annotations.filter((annotation) => ids.has(annotation.id)) ?? [];
}

/**
 * Replace the selection. One id takes the existing single-selection path
 * (properties, handles); several open the context bar with the count and
 * Delete only.
 */
function setSelectionIds(ids) {
  settlePendingStyleAdjustment();
  const unique = [...new Set(ids)];
  if (unique.length <= 1) { setSelection(unique[0] ?? null); return; }
  editorViewState = withSelectionIds(editorViewState, unique);
  // A dedicated popover owner: a null owner would make the one-panel rule
  // (closeToolbarTransientUI) close the bar it is opening.
  if (!cropModeActive()) setOptionsPopoverOpen(true, SELECTION_POPOVER);
}

function reconcileSelection() {
  const doc = currentEditorDocument();
  const ids = selectedIds();
  const live = ids.filter((id) => doc?.annotations.some((annotation) => annotation.id === id));
  if (live.length !== ids.length) setSelectionIds(live);
}

function setActiveTool(tool) {
  settlePendingStyleAdjustment();
  if (textEdit) commitTextEdit();
  cropInteraction = null;
  annotationInteraction = null;
  annotationDraft = null;
  // Move and Select share the selection; any other tool drops a multi-selection.
  if (multiSelectionActive() && tool !== TOOL.SELECT && tool !== TOOL.MARQUEE) setSelection(null);
  if (tool !== TOOL.SELECT && tool !== TOOL.MARQUEE && tool !== TOOL.CROP && toolDefaultFor(toolDefaults, tool) && selectedAnnotation()?.type !== tool) setSelection(null);
  closeToolbarTransientUI({ exceptPopoverTool: tool });
  editorViewState = withActiveTool(editorViewState, tool);
  updateEditorUi();
}

function setCropMode(enabled) {
  settlePendingStyleAdjustment();
  if (textEdit) commitTextEdit();
  cropInteraction = null;
  annotationInteraction = null;
  annotationDraft = null;
  cropDraft = enabled ? cloneRect(currentEditorDocument()?.cropRect) : null;
  setSelection(null);
  editorViewState = withActiveTool(editorViewState, enabled ? TOOL.CROP : TOOL.SELECT);
  updateEditorUi();
  // Keep keyboard focus on a visible control across the Crop mode swap
  // (M-UX1 Slice B §25H): entering lands on the first usable Crop action,
  // exiting returns to the Crop trigger. preventScroll: these are state
  // tracking moves, never user navigation — scrolling here would shift the
  // stage under subsequent pointer geometry. Pointer users are unaffected
  // (no visible ring without keyboard modality).
  if (enabled) (els.applyCrop.disabled ? els.cancelCrop : els.applyCrop).focus?.({ preventScroll: true });
  else els.crop.focus?.({ preventScroll: true });
}

/**
 * Slice B transient keyboard ownership (M-PROD1 review precondition): while
 * any of these states owns the keyboard, single-letter tool shortcuts must
 * not fire — the user resolves the transient through its existing workflow
 * (Escape/menus/Apply/Cancel). textEditingActive() is covered by the
 * document handler's early return and the eligibility context below.
 */
function guideChooserOwnsKeyboard() {
  // preview-guide.js setChooserOpen() always syncs chooser.hidden with its
  // open state, so the rendered attribute is the source of truth here.
  const chooser = document.getElementById('guide-chooser');
  return Boolean(chooser && !chooser.hidden);
}

function editorTransientOwnsKeyboard() {
  // Menus, chooser, Crop, and live gestures own the keyboard by state.
  // The options popover owns it only while keyboard focus is INSIDE it:
  // popover inputs/selects are already covered by the editable guard, and a
  // merely-visible popover must not block tool switching (mouse users switch
  // tools without closing it — keyboard/mouse convergence, §4). Focus on a
  // popover button/swatch means the user is tuning: letters stay suppressed
  // until focus leaves.
  if (shapesMenuOpen || privacyMenuOpen) return true;
  if (exportMenuOpen) return true;
  if (optionsPopoverOpen && els.optionsPopover.contains(document.activeElement)) return true;
  if (cropModeActive()
    || Boolean(annotationInteraction)
    || Boolean(annotationDraft)) return true;
  return guideChooserOwnsKeyboard();
}

/**
 * Canonical tool activation for keyboard shortcuts: .click() on the real
 * dock/menu button runs the EXACT listener a mouse click runs (lastShapeTool
 * / lastPrivacyTool, active tool, popover, aria-expanded, UI render), so
 * keyboard and mouse converge on one state transition. No keyboard-only
 * tool behavior exists. Hidden/disabled/detached buttons never activate.
 */
function activateEditorToolButton(button) {
  if (!button || button.disabled || button.hidden || !button.isConnected) return;
  button.click();
}

function shapeMenuItemForTool(tool) {
  if (tool === TOOL.ELLIPSE) return els.ellipse;
  if (tool === TOOL.LINE) return els.line;
  if (tool === TOOL.ARROW) return els.arrow;
  return els.rectangle;
}

function privacyMenuItemForTool(tool) {
  if (tool === TOOL.PIXELATE) return els.pixelate;
  if (tool === TOOL.REDACT) return els.redact;
  return els.blur;
}

/** S/P open their menu (never a direct child): focus the current child when
 *  it supports it, else the same first-item target as ArrowDown opening. */
function openShapesMenuForKeyboard() {
  if (shapesMenuOpen) return;
  setShapesMenuOpen(true);
  const current = shapeMenuItemForTool(lastShapeTool);
  if (current && !current.disabled) current.focus();
  else openMenuAndFocus(els.shapesMenu, shapesMenuItems(), 'first');
}

function openPrivacyMenuForKeyboard() {
  if (privacyMenuOpen) return;
  setPrivacyMenuOpen(true);
  const current = privacyMenuItemForTool(lastPrivacyTool);
  if (current && !current.disabled) current.focus();
  else openMenuAndFocus(els.privacyMenu, privacyMenuItems(), 'first');
}

function dispatchEditorToolShortcut(intent) {
  switch (intent) {
    case EDITOR_TOOL_SHORTCUT.MOVE: activateEditorToolButton(els.select); break;
    case EDITOR_TOOL_SHORTCUT.RECTANGLE: activateEditorToolButton(els.rectangle); break;
    case EDITOR_TOOL_SHORTCUT.HIGHLIGHT: activateEditorToolButton(els.highlight); break;
    case EDITOR_TOOL_SHORTCUT.TEXT: activateEditorToolButton(els.text); break;
    case EDITOR_TOOL_SHORTCUT.NUMBERS: activateEditorToolButton(els.marker); break;
    case EDITOR_TOOL_SHORTCUT.BLUR: activateEditorToolButton(els.blur); break;
    case EDITOR_TOOL_SHORTCUT.FOCUS: activateEditorToolButton(els.focus); break;
    case EDITOR_TOOL_SHORTCUT.CROP: activateEditorToolButton(els.crop); break;
    case EDITOR_TOOL_SHORTCUT.SHAPES_MENU: openShapesMenuForKeyboard(); break;
    case EDITOR_TOOL_SHORTCUT.PRIVACY_MENU: openPrivacyMenuForKeyboard(); break;
    default: break; // unknown intents do nothing by contract
  }
}

/** Document-level single-letter dispatch (Slice B): gate first, pure mapping
 *  second, canonical UI action last. No preventDefault here — these keys
 *  have no native default outside editable targets. */
function handleEditorToolShortcut(event) {
  if (!canHandleEditorSingleKeyShortcut(event, { textEditingActive: textEditingActive(), transientOwnsKey: editorTransientOwnsKeyboard() })) return false;
  const intent = resolveEditorToolShortcut(event.key);
  if (!intent) return false;
  dispatchEditorToolShortcut(intent);
  return true;
}

function wireZoomControls() {
  els.zoomIn.addEventListener('click', () => setCustomZoom(currentZoom() * 1.25));
  els.zoomOut.addEventListener('click', () => setCustomZoom(currentZoom() / 1.25));
  els.zoomFit.addEventListener('click', () => { editorViewState = withFitZoom(editorViewState); applyZoom(); });
  els.zoomFull.addEventListener('click', () => setCustomZoom(1));
  document.addEventListener('keydown', (event) => {
    if (textEditingActive()) return;
    // Centralized editable-target guard (M-PROD1 Slice A): also covers nested
    // contenteditable descendants, which a bare matches() selector misses.
    if (isEditableKeyboardTarget(event.target)) return;
    if (event.key === 'Escape') {
      // A selected Text keeps its context bar open, so an in-progress Text
      // resize must be cancelled before the bar-closing branch can swallow
      // Escape and let pointerup commit the drag.
      if (['text-resize', 'group-move', 'marquee', 'select-toggle'].includes(annotationInteraction?.kind)) { event.preventDefault(); cancelAnnotationInteraction(); }
      else if (colorPalette) { event.preventDefault(); closeColorPalette({ restoreFocus: true }); }
      else if (cropModeActive()) { event.preventDefault(); setCropMode(false); }
      else if (annotationInteraction || annotationDraft) { event.preventDefault(); cancelAnnotationInteraction(); }
      // In the Select tool, Escape clears the selection before leaving the tool.
      else if (marqueeModeActive() && selectedIds().length) { event.preventDefault(); setSelection(null); updateEditorUi(); }
      else if (editorViewState.activeTool !== TOOL.SELECT) { event.preventDefault(); setActiveTool(TOOL.SELECT); }
      else if (selectedIds().length) { event.preventDefault(); setSelection(null); updateEditorUi(); }
    } else if ((event.key === 'Delete' || isUnmodifiedBackspace(event)) && !cropModeActive()) {
      // Slice C: plain Backspace joins Delete on the exact same path and
      // contract (editable/text-edit guards above, no-selection no-op inside
      // deleteSelectedAnnotation). Modified/repeat Backspace never reaches
      // here; plain Delete keeps its existing behavior.
      event.preventDefault(); deleteSelectedAnnotation();
    } else if (event.key === 'Enter' && !cropModeActive() && selectedAnnotation()?.type === TEXT_ANNOTATION_TYPE) {
      event.preventDefault(); beginTextEdit(selectedAnnotation());
    } else if (editorHistoryShortcut(event) === 'undo') {
      // Ctrl/Cmd+Z → canvas history (Meta parity added Slice A; editable
      // targets return above so native text undo always wins there).
      event.preventDefault(); undo();
    } else if (editorHistoryShortcut(event) === 'redo') {
      // Ctrl/Cmd+Shift+Z and Ctrl/Cmd+Y → canvas redo.
      event.preventDefault(); redo();
    } else if (event.ctrlKey && (event.key === '+' || event.key === '=')) {
      event.preventDefault(); setCustomZoom(currentZoom() * 1.25);
    } else if (event.ctrlKey && event.key === '-') {
      event.preventDefault(); setCustomZoom(currentZoom() / 1.25);
    } else if (event.key === '0') {
      editorViewState = withFitZoom(editorViewState); applyZoom();
    } else if (event.key === '1') setCustomZoom(1);
    else if (handleEditorToolShortcut(event)) {
      // Single-letter tool shortcut dispatched through the canonical UI
      // action (Slice B). Unknown letters return false and do nothing.
    }
  });
  // Registered after the shortcut handler above: re-derives the overview hold once
  // Escape/Delete/history shortcuts have run (cancel paths that skip updateEditorUi).
  document.addEventListener('keydown', () => syncOverviewHold());
  new ResizeObserver(() => { if (editorViewState.zoomMode === ZOOM_MODE.FIT) applyZoom(); }).observe(els.viewport);
  // Re-anchor an OPEN Export menu when toolbar layout changes under it (wrapping,
  // Guide/step-edit controls appearing, status text changing) or its own width changes.
  const reanchorExportMenu = () => { if (exportMenuOpen) positionExportMenu(); };
  const exportLayoutObserver = new ResizeObserver(reanchorExportMenu);
  for (const node of [els.export.closest('.toolbar'), els.export.closest('.toolbar-secondary'), els.exportMenu]) if (node) exportLayoutObserver.observe(node);
}

function exportDataUrl() {
  return renderEditorExport({ document: currentEditorDocument(), originalDataUrl: dataUrl, renderEditedDocument }).dataUrl;
}

function wireExportControls() {
  els.export.addEventListener('click', () => setExportMenuOpen(!exportMenuOpen));
  els.export.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') { event.preventDefault(); openExportMenuAndFocus('first'); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); openExportMenuAndFocus('last'); }
    else if (event.key === 'Escape' && exportMenuOpen) { event.preventDefault(); event.stopPropagation(); setExportMenuOpen(false); }
  });
  els.exportMenu.addEventListener('keydown', (event) => {
    if (handleMenuArrowKeys(event, exportMenuItems())) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setExportMenuOpen(false); els.export.focus(); }
  });
  els.exportMenu.addEventListener('focusout', (event) => {
    // Wrap-level leave (mirrors the dock-menu contract): Tab is not trapped,
    // so focus moving anywhere outside the trigger+menu group closes the
    // menu. Moves within the group (trigger ↔ items) keep it open.
    if (!exportMenuOpen) return;
    const wrap = event.currentTarget.parentElement;
    if (event.relatedTarget && wrap.contains(event.relatedTarget)) return;
    setExportMenuOpen(false);
  });
  els.exportPng.addEventListener('click', () => {
    setExportMenuOpen(false);
    downloadPng();
  });
  els.exportJpegHigh.addEventListener('click', () => { void downloadJpegAction('export-jpeg-high'); });
  els.exportJpegMedium.addEventListener('click', () => { void downloadJpegAction('export-jpeg-medium'); });
  els.exportJpegCompact.addEventListener('click', () => { void downloadJpegAction('export-jpeg-compact'); });
  els.copy.addEventListener('click', async () => {
    if (textEdit) commitTextEdit();
    const label = 'Copy';
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': await (await fetch(exportDataUrl())).blob() })]);
      setButtonFeedback(els.copy, 'Copied', { check: true });
    } catch (error) {
      console.error('[PageCapture preview] clipboard write failed:', error);
      setButtonFeedback(els.copy, 'Copy failed');
    } finally { setTimeout(() => resetButtonLabel(els.copy, label), 1600); }
  });
}

function wireEditorControls() {
  els.select.addEventListener('click', () => setActiveTool(TOOL.SELECT));
  els.marquee.addEventListener('click', () => setActiveTool(TOOL.MARQUEE));
  els.shapes.addEventListener('click', () => setShapesMenuOpen(!shapesMenuOpen));
  // Menu keyboard contract: ArrowDown/ArrowUp on the closed trigger open the
  // menu and focus its first/last item; Enter/Space activate (native button
  // behavior); Escape closes and restores trigger focus. Tab is NOT trapped.
  els.shapes.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') { event.preventDefault(); openMenuAndFocus(els.shapesMenu, shapesMenuItems(), 'first'); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); openMenuAndFocus(els.shapesMenu, shapesMenuItems(), 'last'); }
    // One Escape closes the open menu only: stop the bubble so the
    // document-level Escape chain does not also reset tool/selection/bar on
    // the same keypress. A closed menu lets the outer behavior run.
    else if (event.key === 'Escape' && shapesMenuOpen) { event.preventDefault(); event.stopPropagation(); setShapesMenuOpen(false); }
  });
  els.shapesMenu.addEventListener('keydown', (event) => {
    if (handleMenuArrowKeys(event, shapesMenuItems())) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setShapesMenuOpen(false); els.shapes.focus(); }
  });
  els.privacy.addEventListener('click', () => setPrivacyMenuOpen(!privacyMenuOpen));
  els.privacy.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') { event.preventDefault(); openMenuAndFocus(els.privacyMenu, privacyMenuItems(), 'first'); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); openMenuAndFocus(els.privacyMenu, privacyMenuItems(), 'last'); }
    else if (event.key === 'Escape' && privacyMenuOpen) { event.preventDefault(); event.stopPropagation(); setPrivacyMenuOpen(false); }
  });
  els.privacyMenu.addEventListener('keydown', (event) => {
    if (handleMenuArrowKeys(event, privacyMenuItems())) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setPrivacyMenuOpen(false); els.privacy.focus(); }
  });
  // Menu focus-leave (Slice D §12): Tab is intentionally NOT trapped, so an
  // open menu must not linger once keyboard focus clearly leaves its trigger
  // + menu group. Focus moving within the group (trigger ↔ items) keeps it
  // open; anything else (including focus dropping to body on canvas pointer
  // interaction) closes it. No trapping, no roving tabindex.
  for (const [wrapSelector, isOpen, close] of [
    ['.shapes-anchor-wrap', () => shapesMenuOpen, (open) => setShapesMenuOpen(open)],
    ['.privacy-anchor-wrap', () => privacyMenuOpen, (open) => setPrivacyMenuOpen(open)],
  ]) {
    const wrap = els.shapes.closest('.tool-dock').querySelector(wrapSelector);
    wrap?.addEventListener('focusout', (event) => {
      if (!isOpen()) return;
      if (event.relatedTarget && wrap.contains(event.relatedTarget)) return;
      close(false);
    });
  }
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
  wireSubtypeSwitches();
  els.crop.addEventListener('click', () => setCropMode(true));
  els.applyCrop.addEventListener('click', applyCrop);
  els.cancelCrop.addEventListener('click', () => setCropMode(false));
  els.resetCrop.addEventListener('click', resetCrop);
  els.undo.addEventListener('click', undo);
  els.redo.addEventListener('click', redo);
  els.deleteAnnotation.addEventListener('click', deleteSelectedAnnotation);
  els.editorOverlay.addEventListener('pointerdown', (event) => { startEditorInteraction(event); syncOverviewHold(); });
  els.editorOverlay.addEventListener('pointermove', (event) => { continueEditorInteraction(event); syncOverviewHold(); });
  els.editorOverlay.addEventListener('pointerup', (event) => { endEditorInteraction(event, false); syncOverviewHold(); });
  els.editorOverlay.addEventListener('pointercancel', (event) => { endEditorInteraction(event, true); syncOverviewHold(); });
  els.editorOverlay.addEventListener('dblclick', startTextEditFromDoubleClick);
  document.addEventListener('pointerdown', commitTextOnOutsidePointer, true);
  document.addEventListener('pointerdown', (event) => {
    if (shapesMenuOpen && !event.target.closest('.shapes-menu-wrap') && event.target !== els.shapes) setShapesMenuOpen(false);
    if (privacyMenuOpen && !event.target.closest('.privacy-anchor-wrap') && event.target !== els.privacy) setPrivacyMenuOpen(false);
    if (exportMenuOpen && !event.target.closest('.export-anchor-wrap') && event.target !== els.export) setExportMenuOpen(false);
    if (colorPalette && !colorPalette.panel.contains(event.target) && !colorPalette.trigger.contains(event.target)) closeColorPalette();
    // A press anywhere else resolves a pending keyboard thickness adjustment
    // against its original target before that press can change the selection.
    if (styleAdjustment && event.target !== styleAdjustment.slider) settlePendingStyleAdjustment();
  }, true);
  window.addEventListener('resize', repositionDockMenus);
  // Any scroll container (options strip, rail/dock, viewport) can move a trigger.
  document.addEventListener('scroll', () => positionColorPalette(), { capture: true, passive: true });
  if (els.dockScroll) els.dockScroll.addEventListener('scroll', repositionDockMenus, { passive: true });
  els.textEditor.addEventListener('input', () => { if (textEdit) textEdit.text = els.textEditor.value; resizeTextEditor(); });
  els.textEditor.addEventListener('keydown', handleTextEditorKeydown);
  els.textEditor.addEventListener('blur', commitTextOnBlur);
}

/**
 * Visible subtypes (Workbench W3). The strip's segmented controls are a second
 * way to choose among the SAME tools the Shapes/Privacy menu items select: a
 * segment activates the matching menu item with .click(), so it runs the exact
 * menu-item listener (lastShapeTool/lastPrivacyTool, setActiveTool, tool
 * defaults, no history entry). Radiogroup semantics with a roving tabindex;
 * arrow keys move and select, Home/End jump. No editor shortcut is added, and
 * focus inside the strip keeps single-key shortcuts suppressed (tuning).
 */
function wireSubtypeSwitches() {
  const menuItemForTool = (tool) => (tool === TOOL.RECTANGLE || tool === TOOL.ELLIPSE || tool === TOOL.LINE || tool === TOOL.ARROW ? shapeMenuItemForTool(tool) : privacyMenuItemForTool(tool));
  for (const group of [els.shapeSubtypes, els.privacySubtypes]) {
    const options = [...group.querySelectorAll('[data-subtype-tool]')];
    const choose = (option) => {
      if (option.getAttribute('aria-checked') !== 'true') menuItemForTool(option.dataset.subtypeTool).click();
      option.focus({ preventScroll: true });
    };
    for (const option of options) option.addEventListener('click', () => choose(option));
    group.addEventListener('keydown', (event) => {
      const index = options.indexOf(document.activeElement);
      if (index < 0 || event.ctrlKey || event.metaKey || event.altKey) return;
      let next = null;
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (index + 1) % options.length;
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (index - 1 + options.length) % options.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = options.length - 1;
      if (next === null) return;
      event.preventDefault();
      choose(options[next]);
    });
  }
}

/**
 * The one toolbar transient-UI rule (M-38): at most ONE panel — Shapes menu,
 * Privacy menu, Export menu, color palette or Guide chooser — may be open at a
 * time. Every opener funnels through here. The options strip itself is
 * permanent (Workbench layout) and is never one of the panels; closing it here
 * only settles a pending thickness adjustment and closes its palette.
 */
function closeToolbarTransientUI({ exceptPopoverTool = null, exceptMenu = null } = {}) {
  if (exceptMenu !== 'color') closeColorPalette();
  if (exceptMenu !== 'shapes') setShapesMenuOpen(false);
  if (exceptMenu !== 'privacy') setPrivacyMenuOpen(false);
  if (exceptMenu !== 'export') setExportMenuOpen(false);
  if (!exceptPopoverTool || popoverTool !== exceptPopoverTool) setOptionsPopoverOpen(false);
  // The guide chooser participates in the one-panel rule; preview-guide.js
  // closes editor panels through this same function before opening it, so an
  // unconditional close here can never fight an in-progress chooser open.
  try { guideTransientCloser?.(); } catch { /* guide closer is best-effort */ }
}

function setShapesMenuOpen(open) {
  shapesMenuOpen = Boolean(open) && !cropModeActive();
  if (shapesMenuOpen) {
    // Opening Shapes excludes every other toolbar panel.
    privacyMenuOpen = false;
    els.privacyMenu.hidden = true;
    els.privacy.setAttribute('aria-expanded', 'false');
    setExportMenuOpen(false);
    setOptionsPopoverOpen(false);
    try { guideTransientCloser?.(); } catch { /* guide closer is best-effort */ }
  }
  els.shapesMenu.hidden = !shapesMenuOpen;
  els.shapes.setAttribute('aria-expanded', String(shapesMenuOpen));
  if (shapesMenuOpen) positionDockMenu(els.shapesMenu, els.shapes);
  else if (els.shapesMenu.contains(document.activeElement)) els.shapes.focus?.({ preventScroll: true });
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

/** Open the Export menu and move DOM focus to its first or last item. */
function openExportMenuAndFocus(position) {
  setExportMenuOpen(true);
  if (!exportMenuOpen) return;
  const enabled = exportMenuItems().filter((item) => !item.disabled);
  if (!enabled.length) return;
  focusMenuItem(enabled, position === 'last' ? enabled.length - 1 : 0);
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
    setExportMenuOpen(false);
    setOptionsPopoverOpen(false);
    try { guideTransientCloser?.(); } catch { /* guide closer is best-effort */ }
  }
  els.privacyMenu.hidden = !privacyMenuOpen;
  els.privacy.setAttribute('aria-expanded', String(privacyMenuOpen));
  if (privacyMenuOpen) positionDockMenu(els.privacyMenu, els.privacy);
  else if (els.privacyMenu.contains(document.activeElement)) els.privacy.focus?.({ preventScroll: true });
}

/**
 * Export menu (M-EXP1 Slice C): immediate PNG/JPEG download actions reusing
 * the dock-menu ownership contract. Opening excludes every other toolbar
 * panel; the menu never holds selection state (D056).
 */
function setExportMenuOpen(open) {
  exportMenuOpen = Boolean(open) && !cropModeActive() && !exportBusy;
  if (exportMenuOpen) {
    shapesMenuOpen = false;
    els.shapesMenu.hidden = true;
    els.shapes.setAttribute('aria-expanded', 'false');
    privacyMenuOpen = false;
    els.privacyMenu.hidden = true;
    els.privacy.setAttribute('aria-expanded', 'false');
    setOptionsPopoverOpen(false);
    try { guideTransientCloser?.(); } catch { /* guide closer is best-effort */ }
  }
  els.exportMenu.hidden = !exportMenuOpen;
  els.export.setAttribute('aria-expanded', String(exportMenuOpen));
  if (exportMenuOpen) positionExportMenu();
  else if (els.exportMenu.contains(document.activeElement)) els.export.focus?.({ preventScroll: true });
}

function exportMenuItems() { return [els.exportPng, els.exportJpegHigh, els.exportJpegMedium, els.exportJpegCompact]; }

/**
 * Anchor the Export menu below its top-toolbar trigger: right edges aligned,
 * shifted only as far as needed to stay inside the viewport. The menu is
 * absolutely positioned inside its anchor wrap, so CSS `right` is measured
 * from the WRAP's right edge, not the viewport's: the viewport-space target is
 * converted to wrap space before it is applied (Slice 1B; previously the
 * viewport inset was applied as-is and pushed the menu left of the button).
 * It rides toolbar layout, but the clamp offset goes stale when the trigger
 * moves or the menu resizes, so the open menu is re-anchored on those
 * changes (see the observers wired next to the Export handlers).
 */
function positionExportMenu() {
  if (els.exportMenu.hidden) return;
  const trigger = els.export.getBoundingClientRect();
  const wrap = els.export.closest('.export-anchor-wrap') ?? els.export.parentElement;
  const wrapRight = wrap.getBoundingClientRect().right;
  const width = els.exportMenu.offsetWidth;
  const left = Math.min(Math.max(8, trigger.right - width), Math.max(8, window.innerWidth - width - 8));
  els.exportMenu.style.right = `${Math.round(wrapRight - (left + width))}px`;
  els.exportMenu.style.top = 'calc(100% + 5px)';
}

/** PNG export action: the exact pre-menu Download PNG contract (D054). */
function downloadPng() {
  if (textEdit) commitTextEdit();
  const anchor = document.createElement('a');
  anchor.href = exportDataUrl();
  anchor.download = buildPngFilename({ host: meta?.host });
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

/** Transient label with an optional SVG check mark (not a text glyph). Presentation only. */
const CHECK_ICON = '<svg class="btn-check" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 4.5" /></svg>';
const CHECK_PATH = '<path d="M3 8.5l3.2 3.2L13 4.5" />';
/** Icon buttons keep a `.btn-glyph` + `.btn-label`; the label text is the only thing that changes. */
function setButtonLabel(button, text) {
  const label = button.querySelector('.btn-label');
  if (label) label.textContent = text;
  else button.textContent = text;
}
function restoreButtonGlyph(button) {
  const glyph = button.querySelector('.btn-glyph');
  if (!glyph || glyph.dataset.rest === undefined) return;
  glyph.innerHTML = glyph.dataset.rest;
  delete glyph.dataset.rest;
  glyph.classList.remove('btn-check');
}
/** Back to the resting label AND the resting icon. */
function resetButtonLabel(button, text) {
  setButtonLabel(button, text);
  restoreButtonGlyph(button);
}
/**
 * On an icon button a success check REPLACES the leading icon (same 14px box);
 * failures and busy labels keep the resting icon. Buttons without a glyph keep
 * the old trailing mark.
 */
function setButtonFeedback(button, text, { check = false } = {}) {
  setButtonLabel(button, text);
  const glyph = button.querySelector('.btn-glyph');
  if (!glyph) {
    if (check) button.insertAdjacentHTML('beforeend', CHECK_ICON);
    return;
  }
  if (check) {
    if (glyph.dataset.rest === undefined) glyph.dataset.rest = glyph.innerHTML;
    glyph.innerHTML = CHECK_PATH;
    glyph.classList.add('btn-check');
  } else restoreButtonGlyph(button);
}

/** View-only busy label; the trigger re-enables on settle (never persisted). */
function setExportBusy(busy) {
  exportBusy = Boolean(busy);
  els.export.disabled = exportBusy;
  if (exportBusy) setButtonFeedback(els.export, 'Exporting…');
}

/** Brief settled feedback mirroring the Copy control's transient style. */
function flashExportResult(ok) {
  const run = exportRunId;
  if (ok) setButtonFeedback(els.export, 'Exported', { check: true });
  else setButtonFeedback(els.export, 'Export failed');
  setTimeout(() => {
    if (run === exportRunId && !exportBusy) resetButtonLabel(els.export, 'Export');
  }, 1600);
}

/**
 * JPEG menu dispatch: resolve the clicked action through the pure Slice A
 * mapping so no numeric quality can enter from UI wiring. Unknown actions
 * close the menu and do nothing (the encoder would reject them anyway).
 */
function downloadJpegAction(action) {
  const preset = jpegPresetForExportAction(action);
  if (preset === null) {
    console.error('[PageCapture preview] unknown export action:', action);
    setExportMenuOpen(false);
    return Promise.resolve();
  }
  return downloadJpeg(preset);
}

/**
 * JPEG export action: Slice B pixels (flatten → white-behind → encode),
 * downloaded through a short-lived object URL with no new permission.
 * Revocation is deferred narrowly (not in the click-call stack): Chromium
 * accepts a synthetic download asynchronously, and a stubbed or consumed
 * click must never strand-or-kill the URL before the download resolves.
 * The timer handle is intentionally not retained — a 1s grace URL cannot
 * accumulate because exports are busy-guarded and each run revokes its own.
 */
async function downloadJpeg(preset) {
  if (exportBusy) return;
  if (textEdit) commitTextEdit();
  setExportMenuOpen(false);
  const run = ++exportRunId;
  setExportBusy(true);
  const anchor = document.createElement('a');
  let url = null;
  try {
    const blob = await renderEditorJpegBlob({ image: els.shot, document: currentEditorDocument(), preset });
    url = URL.createObjectURL(blob);
    anchor.href = url;
    anchor.download = buildJpegFilename({ host: meta?.host });
    document.body.appendChild(anchor);
    anchor.click();
    if (run === exportRunId) flashExportResult(true);
  } catch (err) {
    console.error('[PageCapture preview] JPEG export failed:', err);
    if (run === exportRunId) flashExportResult(false);
  } finally {
    anchor.remove();
    if (url) setTimeout(() => URL.revokeObjectURL(url), 1000);
    if (run === exportRunId) {
      exportBusy = false;
      els.export.disabled = false;
      if (els.export.textContent === 'Exporting…') resetButtonLabel(els.export, 'Export');
    }
  }
}

/**
 * Anchor an open dock dropdown above its trigger (M-UX1 Slice A). Dock menus
 * are `position: fixed` so they escape the inner horizontal scroller's clip;
 * coordinates are recomputed on every open (unhidden first, so measurement
 * is real) and on viewport/scroll changes while open. Menu visuals, roles,
 * keyboard behavior, and mutual exclusion are untouched.
 */
function positionDockMenu(menu, trigger) {
  if (menu.hidden) return;
  let rect = trigger.getBoundingClientRect();
  const width = menu.offsetWidth;
  const height = menu.offsetHeight;
  // Left tool rail (>= 760px): the menu opens beside its trigger, top-aligned
  // and nudged up only as far as needed to stay inside the window.
  if (toolRailLayout()) {
    const railLeft = Math.min(Math.max(8, rect.right + 6), Math.max(8, window.innerWidth - width - 8));
    const railTop = Math.min(Math.max(8, rect.top), Math.max(8, window.innerHeight - height - 8));
    menu.style.left = `${Math.round(railLeft)}px`;
    menu.style.top = `${Math.round(railTop)}px`;
    return;
  }
  // In a narrow window the dock scrolls horizontally. When the menu would not
  // fit beside its trigger, scroll the dock just enough that it does, so the
  // menu opens under its own trigger instead of being clamped away from it.
  const overflow = rect.left + width + 8 - window.innerWidth;
  if (overflow > 0 && els.dockScroll && els.dockScroll.scrollWidth > els.dockScroll.clientWidth) {
    const before = els.dockScroll.scrollLeft;
    els.dockScroll.scrollLeft = before + Math.ceil(overflow);
    if (els.dockScroll.scrollLeft !== before) rect = trigger.getBoundingClientRect();
  }
  const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8));
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(Math.max(8, rect.top - height - 5))}px`;
}

/** True when the tools are arranged as the vertical left rail (window >= 760px). */
function toolRailLayout() {
  return window.matchMedia('(min-width: 760px)').matches;
}

/** Keep open dock menus glued to their triggers across resize/scroll. */
function repositionDockMenus() {
  if (exportMenuOpen) positionExportMenu();
  positionColorPalette();
  if (shapesMenuOpen) positionDockMenu(els.shapesMenu, els.shapes);
  if (privacyMenuOpen) positionDockMenu(els.privacyMenu, els.privacy);
}

/**
 * Options strip state (Workbench layout). The strip is a permanent, fixed-height
 * region under the document bar, so there is no open/dismissed state: it shows
 * the controls of the selection or active drawing tool when there are any, the
 * Crop actions in Crop, and otherwise the active tool name with a hint. The
 * (open, tool) signature is kept for the existing call sites; `open === false`
 * only closes the strip's own transients (palette, pending thickness gesture).
 * `optionsPopoverOpen` therefore means "the strip is showing tool options". The
 * strip is a named region, not a disclosure: tool buttons express their state
 * with aria-pressed only (no aria-expanded / aria-haspopup / aria-controls).
 */
function setOptionsPopoverOpen(open, tool = popoverTool) {
  if (!open) { settlePendingStyleAdjustment(); closeColorPalette(); }
  popoverTool = tool;
  syncContextBarVisibility();
}

/** Strip state: reserved whenever a capture is loaded; content is derived. */
function syncContextBarVisibility() {
  const doc = currentEditorDocument();
  const target = doc && !cropModeActive() ? propertyTarget() : null;
  optionsPopoverOpen = Boolean(target);
  if (target) popoverTool = target.multi ? SELECTION_POPOVER : target.type;
  els.optionsPopover.hidden = !doc;
  els.optionsPopover.dataset.mode = cropModeActive() ? 'crop' : !target ? 'hint' : target.multi ? 'multi' : 'options';
  els.optionsHint.hidden = Boolean(target);
}


function popoverTrigger(tool = popoverTool) {
  return (tool === TOOL.RECTANGLE || tool === TOOL.ELLIPSE || tool === TOOL.LINE || tool === TOOL.ARROW) ? els.shapes
    : (tool === TOOL.BLUR || tool === TOOL.PIXELATE || tool === TOOL.REDACT) ? els.privacy
    : tool === TOOL.HIGHLIGHT ? els.highlight
      : tool === TOOL.MARKER ? els.marker
        : tool === TOOL.TEXT ? els.text
          : tool === TOOL.FOCUS_ZOOM ? els.focus : null;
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
  settlePendingStyleAdjustment();
  if (cropModeActive() || annotationInteraction || annotationDraft || textEdit) return;
  documentHistory = undoDocument(documentHistory);
  reconcileSelection();
  updateEditorUi();
}

function redo() {
  settlePendingStyleAdjustment();
  if (cropModeActive() || annotationInteraction || annotationDraft || textEdit) return;
  documentHistory = redoDocument(documentHistory);
  reconcileSelection();
  updateEditorUi();
}

/** Delete every selected annotation as ONE history step (Delete/Backspace/button). */
function deleteSelectedAnnotation() {
  const ids = selectedAnnotationsList().map((annotation) => annotation.id);
  if (!ids.length || cropModeActive() || textEdit) return;
  documentHistory = commitDocument(documentHistory, withoutAnnotations(currentEditorDocument(), ids));
  setSelection(null);
  updateEditorUi();
}

function updateEditorUi() {
  const doc = currentEditorDocument();
  const cropMode = cropModeActive();
  // Capture keyboard focus BEFORE the hidden/render sync below: hiding the
  // focused control itself (Delete, Reset) drops focus to body, which a
  // post-sync guard alone cannot distinguish from "never focused".
  const focusedBefore = document.activeElement;
  const focusWasInChrome = Boolean(focusedBefore
    && focusedBefore !== document.body
    && focusedBefore !== document.documentElement
    && (els.optionsPopover.contains(focusedBefore) || focusedBefore.closest?.('#dock-scroll')));
  els.select.hidden = cropMode;
  els.marquee.hidden = cropMode;
  els.shapes.hidden = cropMode;
  els.privacy.hidden = cropMode;
  if (cropMode) { setShapesMenuOpen(false); setPrivacyMenuOpen(false); }
  els.highlight.hidden = cropMode;
  els.marker.hidden = cropMode;
  els.text.hidden = cropMode;
  els.focus.hidden = cropMode;
  els.crop.hidden = cropMode;
  // Crop mode is owned by the context/action bar (Apply/Cancel/Reset live
  // there): collapse the now-empty primary dock row so no residual shell
  // sits beneath the Crop bar, and report Crop expansion truthfully.
  if (els.dockScroll) els.dockScroll.hidden = cropMode;
  els.applyCrop.hidden = !cropMode;
  els.cancelCrop.hidden = !cropMode;
  els.resetCrop.hidden = cropMode || !doc?.cropRect;
  els.deleteAnnotation.hidden = cropMode || !selectedAnnotationsList().length;
  els.deleteAnnotation.title = multiSelectionActive() ? 'Delete selected annotations (Delete / Backspace)' : 'Delete selected annotation (Delete / Backspace)';
  els.undo.disabled = cropMode || !canUndo(documentHistory);
  els.redo.disabled = cropMode || !canRedo(documentHistory);
  els.applyCrop.disabled = !isSourceRectValid(cropDraft, imageBounds(), MIN_CROP_SIZE);
  els.editorOverlay.hidden = !doc;
  els.editorOverlay.setAttribute('aria-hidden', String(!doc || !textEdit));
  els.annotationLayer.style.pointerEvents = cropMode ? 'none' : '';
  updateToolActiveState();
  renderOptions();
  // Generic hidden-focus recovery for in-bar actions (Delete, Reset Crop)
  // that hide themselves on activation: rescue only when focus did not land
  // on a usable control (an earlier guard may already have moved it well).
  recoverHiddenBarFocus(focusWasInChrome ? focusedBefore : null);
  updateImageInfo();
  applyZoom();
  refreshStepEditDirtyState();
  syncOverviewDocument();
  syncOverviewHold();
}

// Whole-page overview (navigation only). One central notification: the panel's
// thumbnail is re-rendered only when the COMMITTED document object or Crop mode
// changes (documents are immutable), never for selection, zoom or live style
// previews, so a palette/slider drag never triggers a flatten.
let editorOverview = null;
let overviewSignature = null;
function syncOverviewDocument() {
  if (!editorOverview) return;
  const signature = { doc: currentEditorDocument(), crop: cropModeActive() };
  if (overviewSignature && overviewSignature.doc === signature.doc && overviewSignature.crop === signature.crop) return;
  overviewSignature = signature;
  editorOverview.documentChanged();
}

// Privacy-affecting gestures hide the overview thumbnail for their whole duration
// (beginHold) and until a safe refresh after they end (endHold), because the
// committed document, and so the thumbnail, only changes at the end: the old
// pixels would otherwise show content the user is covering right now.
// Included: creating Blur/Pixelate/Redact; moving/resizing a privacy annotation;
// a group move whose members include one; a live style adjustment targeting a
// privacy annotation (today only the stroke-width slider exists, which never
// targets one; Strength/Block size/Color are selects that commit at once).
// Excluded on purpose: other annotation moves/creates, text editing, selection,
// marquee, Focus Zoom (its lens composes from the privacy-safe sampler, so a
// moving lens never exposes hidden pixels), zoom and scroll.
// The hold is DERIVED from live state and re-evaluated at every choke point
// (overlay pointer events, document keydown, updateEditorUi, style-adjustment
// cancel), so a missed end path self-heals on the next event; it is idempotent
// and a no-op unless the derived value changed.
let overviewHeld = false;
function privacyGestureActive() {
  const interaction = annotationInteraction;
  if (interaction) {
    if (interaction.privacyHold === undefined) {
      if (interaction.kind === 'create') interaction.privacyHold = Boolean(annotationDraft && PRIVACY_ANNOTATION_TYPES.includes(annotationDraft.type));
      else if (interaction.kind === 'group-move') interaction.privacyHold = (interaction.members ?? []).some((member) => PRIVACY_ANNOTATION_TYPES.includes(member.type));
      else if (interaction.id) {
        const target = currentEditorDocument()?.annotations.find((item) => item.id === interaction.id);
        interaction.privacyHold = Boolean(target && PRIVACY_ANNOTATION_TYPES.includes(target.type));
      } else interaction.privacyHold = false;
    }
    if (interaction.privacyHold) return true;
  }
  return Boolean(styleAdjustment && PRIVACY_ANNOTATION_TYPES.includes(styleAdjustment.adjustment?.target?.type));
}

function syncOverviewHold() {
  if (!editorOverview) return;
  const want = privacyGestureActive();
  if (want === overviewHeld) return;
  overviewHeld = want;
  if (want) editorOverview.beginHold();
  else editorOverview.endHold();
}

function createOverview() {
  const root = document.getElementById('overview-panel');
  if (!root || editorOverview) return;
  editorOverview = createEditorOverview({
    root,
    viewport: els.viewport,
    stage: els.editorStage,
    // Same source of truth as the stage layout (applyZoom): the presented rect.
    getDocumentSize: () => { const visible = visibleSourceRect(); return { width: visible.width, height: visible.height }; },
    // The only pixel source: the export flatten of the presented COMMITTED
    // document (Crop mode presents the uncropped document).
    renderDocument: () => {
      const doc = currentEditorDocument();
      return flattenEditorDocument({ image: els.shot, document: cropModeActive() ? withCropRect(doc, null) : doc });
    },
    isAvailable: () => Boolean(documentHistory) && els.messageView.hidden && !els.shot.hidden && naturalWidth > 0,
  });
}

/**
 * Narrow reusable guard for context-bar/dock focus destroyed by the sync
 * above (Delete/Reset hiding while focused drops focus to body; rebuilds
 * detach it). Rescues to the first visible property control, else a visible
 * bar action, else the related tool trigger, else Move. Never steals focus
 * that already sits on a usable control. preventScroll: state tracking only.
 */
function recoverHiddenBarFocus(focusedBefore) {
  if (!focusedBefore) return;
  const usable = (el) => el && el !== document.body && el !== document.documentElement
    && el.isConnected && !el.hidden && !el.disabled && !el.closest?.('[hidden]');
  if (usable(document.activeElement)) return;
  const fallback = [...els.propertyControls.querySelectorAll('button, select, input, textarea')].find(usable)
    ?? [els.applyCrop, els.cancelCrop, els.resetCrop, els.deleteAnnotation].find(usable)
    ?? [popoverTrigger(), els.crop, els.select].find(usable);
  fallback?.focus?.({ preventScroll: true });
}

/**
 * Saved-Step dirty refresh (M-G4 Slice B): the single centralized seam.
 * Every semantic mutation funnels through updateEditorUi(), so comparing the
 * canonical current-document encoding against the session baseline here
 * covers tools, crop, privacy edits, undo, and redo with no per-tool logic.
 * View-only changes (zoom/pan) leave the document untouched and stay clean.
 * No-op in capture mode and before a session exists.
 */
function refreshStepEditDirtyState() {
  if (bootMode !== 'saved-step' || !stepEditSession) return;
  const doc = currentEditorDocument();
  if (!doc) return;
  const dirty = stepEditSession.isDirty(doc);
  // Save Step enables only when dirty, available, and idle (Slice C rule).
  els.saveStepEdit.disabled = !saveStepAvailability({ dirty, saving: stepEditSaving, saveAvailable: stepEditSession.saveAvailable });
  els.stepEditControls.dataset.dirty = String(dirty);
  syncStepEditUnloadProtection(window, dirty);
}

/** Current dirty state for the Cancel decision contract. */
function currentStepEditDirty() {
  if (bootMode !== 'saved-step' || !stepEditSession) return false;
  const doc = currentEditorDocument();
  return Boolean(doc && stepEditSession.isDirty(doc));
}

function updateToolActiveState() {
  const active = editorViewState.activeTool;
  const shapeTools = [TOOL.RECTANGLE, TOOL.ELLIPSE, TOOL.LINE, TOOL.ARROW];
  const privacyTools = [TOOL.BLUR, TOOL.PIXELATE, TOOL.REDACT];
  const shapeActive = shapeTools.includes(active);
  const privacyActive = privacyTools.includes(active);
  for (const [button, isActive] of [[els.select, active === TOOL.SELECT], [els.marquee, active === TOOL.MARQUEE], [els.shapes, shapeActive], [els.privacy, privacyActive], [els.highlight, active === TOOL.HIGHLIGHT], [els.marker, active === TOOL.MARKER], [els.text, active === TOOL.TEXT], [els.focus, active === TOOL.FOCUS_ZOOM], [els.crop, active === TOOL.CROP]]) {
    button.classList.toggle('is-active-tool', isActive);
    button.setAttribute('aria-pressed', String(isActive));
  }
  const selectedType = selectedAnnotation()?.type;
  const selectedShape = shapeTools.includes(selectedType) ? selectedType : null;
  const currentShape = shapeTools.includes(active) ? active : selectedShape ?? lastShapeTool;
  for (const [button, tool] of [[els.rectangle, TOOL.RECTANGLE], [els.ellipse, TOOL.ELLIPSE], [els.line, TOOL.LINE], [els.arrow, TOOL.ARROW]]) {
    const isCurrent = tool === currentShape;
    button.classList.toggle('is-active-subtool', isCurrent);
    button.setAttribute('aria-checked', String(isCurrent));
  }
  // Visible subtypes: the segmented controls follow the ACTIVE drawing tool
  // only. A selected shape/privacy annotation (Move) never offers conversion.
  for (const [group, groupActive, current] of [[els.shapeSubtypes, shapeActive, active], [els.privacySubtypes, privacyActive, active]]) {
    group.hidden = !groupActive;
    for (const option of group.querySelectorAll('[data-subtype-tool]')) {
      const isCurrent = groupActive && option.dataset.subtypeTool === current;
      option.setAttribute('aria-checked', String(isCurrent));
      option.tabIndex = isCurrent ? 0 : -1;
      option.classList.toggle('is-active-subtool', isCurrent);
    }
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
  if (multiSelectionActive()) {
    const members = selectedAnnotationsList();
    return { multi: true, count: members.length, partlyCropped: members.some((annotation) => !annotationIsFullyVisible(annotation)) };
  }
  const selected = selectedAnnotation();
  if (selected) return { type: selected.type, style: selected.style, selected: true };
  const type = editorViewState.activeTool;
  return toolDefaultFor(toolDefaults, type) ? { type, style: toolDefaultFor(toolDefaults, type), selected: false } : null;
}

function renderOptions() {
  // A live thickness gesture owns its slider (pointer capture, focus, value):
  // never rebuild it mid-gesture. The gesture's resolution re-renders.
  if (styleAdjustment?.slider?.isConnected) return;
  const target = !cropModeActive() ? propertyTarget() : null;
  if (!target) setOptionsPopoverOpen(false);
  else syncContextBarVisibility();
  // Preserve keyboard focus across the rebuild below: a swatch/select
  // activation re-renders every control, which would otherwise drop focus to
  // body while the bar stays open. Capture the focused control's accessible
  // name (unique per property schema) only when focus is already inside the
  // property controls — never steal focus from elsewhere.
  const focusedControl = document.activeElement;
  const focusInControls = Boolean(focusedControl && els.propertyControls.contains(focusedControl));
  // Stable key first (color trigger/swatches share one; the slider has one),
  // then the accessible name for the remaining controls.
  const focusKey = focusInControls ? focusedControl.dataset?.focusKey ?? null : null;
  const focusName = focusInControls ? focusedControl.getAttribute?.('aria-label') ?? null : null;
  // An open palette survives an unrelated rebuild of its own control.
  const reopenPalette = colorPalette ? { label: colorPalette.label, focus: Boolean(colorPalette.panel.contains(focusedControl)) } : null;
  if (colorPalette) closeColorPalette();
  els.propertyControls.replaceChildren();
  if (!target) {
    // No tool options: the strip names the active tool and gives a one-line hint.
    const idle = IDLE_STRIP_TEXT[editorViewState.activeTool] ?? IDLE_STRIP_TEXT[TOOL.SELECT];
    els.optionsContext.textContent = idle.name;
    els.optionsHint.textContent = idle.hint;
    return;
  }
  if (target.multi) {
    // Multi-selection: count + Delete only (no bulk styling, no group resize).
    els.optionsContext.textContent = `${target.count} objects selected${target.partlyCropped ? ' · partly outside the crop, so they cannot be moved' : ''}`;
    return;
  }
  els.optionsContext.textContent = target.selected ? `${labelForType(target.type)} selected` : `Next ${labelForType(target.type)}`;
  const change = (changes) => applyStyleChange(target, changes);
  // The thickness slider's target is captured NOW (render time): a gesture
  // resolves against it even if the selection or tool changes meanwhile.
  const selectedNow = target.selected ? selectedAnnotation() : null;
  const widthTarget = selectedNow ? { kind: 'annotation', id: selectedNow.id, type: selectedNow.type } : { kind: 'default', type: target.type };
  switch (target.type) {
    case RECTANGLE_ANNOTATION_TYPE:
    case ELLIPSE_ANNOTATION_TYPE:
      els.propertyControls.append(
        createColorControl('Stroke color', target.style.strokeColor, (color) => change({ strokeColor: color })),
        createSelectControl('Fill', target.style.fillMode, RECTANGLE_FILL_MODES.map((value) => ({ value, label: value === 'none' ? 'None' : 'Solid' })), (fillMode) => change({ fillMode })),
        ...(target.style.fillMode === 'solid' ? [createColorControl('Fill color', target.style.fillColor, (fillColor) => change({ fillColor }))] : []),
        createWidthControl('Stroke width', 'strokeWidth', target.style.strokeWidth, target.style.strokeColor, widthTarget),
      );
      break;
    case LINE_ANNOTATION_TYPE:
      els.propertyControls.append(
        createColorControl('Line color', target.style.color, (color) => change({ color })),
        createWidthControl('Thickness', 'strokeWidth', target.style.strokeWidth, target.style.color, widthTarget),
      );
      break;
    case ARROW_ANNOTATION_TYPE:
      els.propertyControls.append(
        createColorControl('Arrow color', target.style.color, (color) => change({ color })),
        createWidthControl('Thickness', 'strokeWidth', target.style.strokeWidth, target.style.color, widthTarget),
      );
      break;
    case HIGHLIGHT_ANNOTATION_TYPE:
      els.propertyControls.append(createColorControl('Highlight color', target.style.color, (color) => change({ color })));
      break;
    case MARKER_ANNOTATION_TYPE:
      els.propertyControls.append(createColorControl('Numbers color', target.style.color, (color) => change({ color })));
      break;
    case TEXT_ANNOTATION_TYPE:
      els.propertyControls.append(
        createSelectControl('Font', target.style.fontFamily, TEXT_FONT_FAMILIES.map((value) => ({ value, label: value })), (fontFamily) => change({ fontFamily })),
        createSelectControl('Font size', target.style.fontSize, textFontSizeOptions(target.style.fontSize), (fontSize) => change({ fontSize: Number(fontSize) })),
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
        createWidthControl('Border thickness', 'strokeWidth', target.style.strokeWidth, target.style.borderColor, widthTarget),
      );
      break;
    default:
      setOptionsPopoverOpen(false);
  }
  // Restore focus to the replacement control with the same accessible name
  // when the rebuild above detached the focused one and the strip is still
  // showing properties. preventScroll: state tracking, never navigation.
  if ((focusKey || focusName) && optionsPopoverOpen) {
    const candidates = [...els.propertyControls.querySelectorAll('button:not([disabled]), select:not([disabled]), input:not([disabled]), textarea:not([disabled])')]
      .filter((control) => !control.closest('[hidden]'));
    const replacement = (focusKey && candidates.find((control) => control.dataset.focusKey === focusKey))
      ?? candidates.find((control) => control.getAttribute?.('aria-label') === focusName);
    replacement?.focus?.({ preventScroll: true });
  }
  if (reopenPalette && optionsPopoverOpen) {
    const trigger = [...els.propertyControls.querySelectorAll('.color-trigger')].find((item) => item.dataset.focusKey === `color:${reopenPalette.label}`);
    const panel = trigger?.parentElement?.querySelector('.color-palette');
    if (trigger && panel) openColorPalette({ label: reopenPalette.label, trigger, panel }, { focus: reopenPalette.focus, claim: false });
  }
}

/** Strip text when there are no tool options (Move, Select and Crop). */
const IDLE_STRIP_TEXT = Object.freeze({
  [TOOL.SELECT]: { name: 'Move', hint: 'Click an annotation to edit it. Drag to move it.' },
  [TOOL.MARQUEE]: { name: 'Select', hint: 'Drag a box around annotations, or Shift-click to add or remove one.' },
  [TOOL.CROP]: { name: 'Crop', hint: 'Drag the handles to choose the area to keep.' },
});

function labelForType(type) {
  // Display names only: internal persisted/tool identifiers (TOOL.MARKER,
  // marker annotation type, stored documents) are unchanged (M-UX1 Slice A).
  return ({ rectangle: 'Rectangle', ellipse: 'Ellipse', line: 'Line', arrow: 'Arrow', highlight: 'Highlight', marker: 'Numbers', text: 'Text', blur: 'Blur', pixelate: 'Pixelate', redact: 'Redact', 'focus-zoom': 'Focus' })[type] ?? 'Annotation';
}

/** Presets plus the exact current size when corner scaling produced one. */
function textFontSizeOptions(current) {
  const sizes = TEXT_FONT_SIZES.includes(current) ? [...TEXT_FONT_SIZES] : [...TEXT_FONT_SIZES, current].sort((a, b) => a - b);
  return sizes.map((value) => ({ value, label: `${value} pixels` }));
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

const PALETTE_COLUMNS = 8;

function colorName(value) {
  return ANNOTATION_COLORS.find((color) => color.value === value)?.name ?? value;
}

/**
 * Compact color control: a trigger showing the current color opens an
 * anchored palette panel of named swatches. The selected swatch carries a
 * visible ring and check mark (not color alone), aria-pressed, and the
 * accessible name `${label}: ${name}`. Arrow keys move between swatches;
 * Enter/Space choose; Escape closes and returns focus to the trigger.
 */
function createColorControl(label, value, onChange) {
  const field = document.createElement('div');
  field.className = 'property-field color-field';
  field.setAttribute('role', 'group');
  field.setAttribute('aria-label', label);
  const caption = document.createElement('span');
  caption.textContent = label;
  const focusKey = `color:${label}`;
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'btn color-trigger';
  trigger.dataset.focusKey = focusKey;
  trigger.setAttribute('aria-haspopup', 'true');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-label', `${label}, ${colorName(value)}`);
  trigger.title = `${label}: ${colorName(value)}`;
  const chip = document.createElement('span');
  chip.className = 'color-trigger-chip';
  chip.style.setProperty('--swatch-color', value);
  chip.setAttribute('aria-hidden', 'true');
  const name = document.createElement('span');
  name.className = 'color-trigger-name';
  name.textContent = colorName(value);
  name.setAttribute('aria-hidden', 'true');
  const caret = document.createElement('span');
  caret.className = 'color-trigger-caret';
  caret.setAttribute('aria-hidden', 'true');
  trigger.append(chip, name, caret);
  const panel = document.createElement('div');
  panel.className = 'color-palette';
  panel.setAttribute('role', 'group');
  panel.setAttribute('aria-label', `${label} palette`);
  panel.hidden = true;
  const swatches = document.createElement('div');
  swatches.className = 'color-swatches';
  for (const color of ANNOTATION_COLORS) {
    const button = document.createElement('button');
    button.type = 'button';
    const active = color.value === value;
    button.className = `color-swatch${active ? ' is-active' : ''}`;
    button.dataset.focusKey = focusKey;
    button.style.setProperty('--swatch-color', color.value);
    button.style.setProperty('--swatch-mark', markerTextColor(color.value));
    button.title = color.name;
    button.setAttribute('aria-label', `${label}: ${color.name}`);
    button.setAttribute('aria-pressed', String(active));
    button.tabIndex = active ? 0 : -1;
    button.addEventListener('click', () => {
      // Focus the trigger before hiding the panel so the rebuild that follows
      // restores focus to the (new) trigger instead of dropping it to body.
      trigger.focus({ preventScroll: true });
      closeColorPalette();
      if (color.value !== value) onChange(color.value);
    });
    swatches.append(button);
  }
  panel.append(swatches);
  panel.addEventListener('keydown', (event) => handlePaletteKeydown(event, panel, trigger));
  trigger.addEventListener('click', () => {
    if (colorPalette?.trigger === trigger) closeColorPalette({ restoreFocus: true });
    else openColorPalette({ label, trigger, panel });
  });
  field.append(caption, trigger, panel);
  return field;
}

function openColorPalette(palette, { focus = true, claim = true } = {}) {
  if (colorPalette) closeColorPalette();
  // One transient panel at a time: menus and the guide chooser close; the
  // context bar that owns this control stays open. A rebuild re-showing an
  // already-open palette does not re-claim (it must not close newer panels).
  if (claim) closeToolbarTransientUI({ exceptPopoverTool: popoverTool, exceptMenu: 'color' });
  colorPalette = palette;
  palette.panel.hidden = false;
  palette.trigger.setAttribute('aria-expanded', 'true');
  positionColorPalette();
  if (!focus) return;
  const selected = palette.panel.querySelector('.color-swatch.is-active') ?? palette.panel.querySelector('.color-swatch');
  selected?.focus({ preventScroll: true });
}

function closeColorPalette({ restoreFocus = false } = {}) {
  const palette = colorPalette;
  if (!palette) return;
  colorPalette = null;
  palette.panel.hidden = true;
  palette.trigger.setAttribute('aria-expanded', 'false');
  if (restoreFocus && palette.trigger.isConnected) palette.trigger.focus({ preventScroll: true });
}

/** Anchor the palette to its trigger: above it, or below when there is no room; always inside the window. */
function positionColorPalette() {
  if (!colorPalette || colorPalette.panel.hidden) return;
  const { trigger, panel } = colorPalette;
  if (!trigger.isConnected) { closeColorPalette(); return; }
  const rect = trigger.getBoundingClientRect();
  const width = panel.offsetWidth;
  const height = panel.offsetHeight;
  const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8));
  let top = rect.top - height - 6;
  if (top < 8) top = Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - height - 8));
  panel.style.left = `${Math.round(left)}px`;
  panel.style.top = `${Math.round(top)}px`;
}

function handlePaletteKeydown(event, panel, trigger) {
  const swatches = [...panel.querySelectorAll('.color-swatch')];
  const index = swatches.indexOf(document.activeElement);
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    closeColorPalette({ restoreFocus: true });
    return;
  }
  const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: PALETTE_COLUMNS, ArrowUp: -PALETTE_COLUMNS }[event.key];
  let next = null;
  if (step !== undefined && index >= 0) next = Math.min(swatches.length - 1, Math.max(0, index + step));
  else if (event.key === 'Home') next = 0;
  else if (event.key === 'End') next = swatches.length - 1;
  else if (event.key === 'Tab') { closeColorPalette(); if (!event.shiftKey) return; event.preventDefault(); trigger.focus({ preventScroll: true }); return; }
  if (next === null) return;
  event.preventDefault();
  event.stopPropagation();
  for (const [i, swatch] of swatches.entries()) swatch.tabIndex = i === next ? 0 : -1;
  swatches[next].focus({ preventScroll: true });
}

/**
 * Thickness control: a native range input (1-32 source px), a visible pixel
 * value, and a sample stroke in the current color. Dragging or held arrow
 * keys preview live without rebuilding the control; the gesture resolves once
 * (pointer release / key release / blur) against the target captured when it
 * began. Escape or pointer cancellation restores the original value.
 */
function createWidthControl(label, key, value, color, adjustmentTarget) {
  const field = document.createElement('div');
  field.className = 'property-field width-field';
  const caption = document.createElement('span');
  caption.textContent = label;
  const row = document.createElement('div');
  row.className = 'width-row';
  const slider = document.createElement('input');
  slider.type = 'range';
  slider.className = 'property-range';
  slider.min = String(MIN_STROKE_WIDTH);
  slider.max = String(MAX_STROKE_WIDTH);
  slider.step = '1';
  slider.value = String(value);
  slider.dataset.focusKey = `width:${label}`;
  slider.setAttribute('aria-label', label);
  const output = document.createElement('output');
  output.className = 'width-value';
  const sample = document.createElement('span');
  sample.className = 'width-sample';
  sample.setAttribute('aria-hidden', 'true');
  const stroke = document.createElement('span');
  stroke.className = 'width-sample-stroke';
  stroke.style.setProperty('--sample-color', color);
  if (color === '#ffffff' || color === '#f3f4f6') stroke.classList.add('is-light');
  sample.append(stroke);
  const show = (width) => {
    output.textContent = `${width} px`;
    slider.setAttribute('aria-valuetext', `${width} pixels`);
    stroke.style.height = `${width}px`;
  };
  show(value);
  const begin = (mode, pointerId = null) => {
    // Same gesture continuing (e.g. key then pointer): keep its original value.
    if (styleAdjustment?.slider === slider) { if (mode !== 'programmatic') { styleAdjustment.mode = mode; styleAdjustment.pointerId = pointerId; } return; }
    settlePendingStyleAdjustment();
    styleAdjustment = { adjustment: createStyleAdjustment(adjustmentTarget, key, value), slider, show, value, mode, pointerId };
  };
  const preview = (width) => {
    if (styleAdjustment?.slider !== slider) return;
    styleAdjustment.value = width;
    show(width);
    if (adjustmentTarget.kind === 'annotation') {
      stylePreview = { id: adjustmentTarget.id, key, value: width };
      renderAnnotations();
    }
  };
  slider.addEventListener('pointerdown', (event) => begin('pointer', event.pointerId));
  slider.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (styleAdjustment?.slider === slider) cancelStyleAdjustment();
      // No adjustment in flight: nothing to cancel (the permanent strip has no
      // dismissal); the range input keeps Escape inert like other native inputs.
      return;
    }
    if (RANGE_ADJUST_KEYS.includes(event.key)) begin('keyboard');
  });
  slider.addEventListener('keyup', (event) => {
    if (RANGE_ADJUST_KEYS.includes(event.key) && styleAdjustment?.slider === slider && styleAdjustment.mode === 'keyboard') commitStyleAdjustment();
  });
  slider.addEventListener('input', () => {
    if (styleAdjustment?.slider !== slider) begin('programmatic');
    preview(Number(slider.value));
  });
  slider.addEventListener('change', () => {
    if (styleAdjustment?.slider !== slider) { begin('programmatic'); preview(Number(slider.value)); }
    // A held key fires change per step: keep previewing until key release.
    if (styleAdjustment.mode === 'keyboard') return;
    commitStyleAdjustment();
  });
  slider.addEventListener('pointercancel', () => { if (styleAdjustment?.slider === slider) cancelStyleAdjustment(); });
  slider.addEventListener('pointerup', () => {
    // A release without a value change fires no change event: resolve as a no-op.
    setTimeout(() => { if (styleAdjustment?.slider === slider && styleAdjustment.mode === 'pointer') commitStyleAdjustment(); }, 0);
  });
  slider.addEventListener('blur', () => { if (styleAdjustment?.slider === slider) commitStyleAdjustment(); });
  row.append(slider, output, sample);
  field.append(caption, row);
  return field;
}

/** Resolve the active adjustment once, against its original target. */
function commitStyleAdjustment() {
  const active = styleAdjustment;
  if (!active) return;
  styleAdjustment = null;
  stylePreview = null;
  const doc = currentEditorDocument();
  const resolved = resolveStyleAdjustment(active.adjustment, active.value, { document: doc, toolDefaults });
  if (resolved.document !== doc) documentHistory = commitDocument(documentHistory, resolved.document);
  toolDefaults = resolved.toolDefaults;
  updateEditorUi();
}

/** Escape / pointer cancel: restore the original value; no history. */
function cancelStyleAdjustment() {
  const active = styleAdjustment;
  if (!active) return;
  styleAdjustment = null;
  stylePreview = null;
  active.slider.value = String(active.adjustment.original);
  active.show(active.adjustment.original);
  renderAnnotations();
  syncOverviewHold();
}

/** Selection/tool/history changes resolve a pending adjustment first, against its original target. */
function settlePendingStyleAdjustment() {
  if (styleAdjustment) commitStyleAdjustment();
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
  const groupDoc = groupMovePresentationDocument();
  const presentedById = groupDoc
    ? new Map(groupDoc.annotations.map((annotation) => [annotation.id, annotation]))
    : new Map(doc.annotations.map((annotation) => [annotation.id, annotationInteraction?.id === annotation.id ? { ...annotation, ...annotationInteraction.currentRect } : annotation]));
  // Uncommitted thickness preview for exactly its original target annotation.
  if (stylePreview && presentedById.has(stylePreview.id)) {
    const presented = presentedById.get(stylePreview.id);
    presentedById.set(stylePreview.id, { ...presented, style: { ...presented.style, [stylePreview.key]: stylePreview.value } });
  }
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
  // Multi-selection: every member is marked (no handles); single selection
  // keeps its existing per-type selected presentation and handles.
  if (multiSelectionActive()) {
    for (const id of selectedIds()) {
      const escaped = CSS.escape(id);
      for (const element of els.annotationLayer.querySelectorAll(`[data-annotation-id="${escaped}"], [data-focus-annotation-id="${escaped}"]`)) element.classList.add('is-group-selected');
    }
  }
  if (annotationInteraction?.kind === 'marquee') {
    const rect = normalizeSourceRect(annotationInteraction.start, annotationInteraction.current, visible, { round: false });
    const marquee = document.createElement('div');
    marquee.className = 'selection-marquee';
    marquee.setAttribute('aria-hidden', 'true');
    marquee.style.left = `${(rect.x - visible.x) * zoom}px`;
    marquee.style.top = `${(rect.y - visible.y) * zoom}px`;
    marquee.style.width = `${rect.width * zoom}px`;
    marquee.style.height = `${rect.height * zoom}px`;
    els.annotationLayer.append(marquee);
  }
  renderTextEditor();
}

/** The committed document with the live group-move delta applied, or null. */
function groupMovePresentationDocument() {
  const interaction = annotationInteraction;
  if (interaction?.kind !== 'group-move' || (!interaction.delta.x && !interaction.delta.y)) return null;
  const doc = currentEditorDocument();
  if (!doc) return null;
  const members = new Set(interaction.ids);
  return { ...doc, annotations: doc.annotations.map((annotation) => (members.has(annotation.id) ? { ...annotation, ...translateAnnotationGeometry(annotation, interaction.delta) } : annotation)) };
}

/**
 * Document used for privacy-safe Focus Zoom sampling: during a live group
 * move, privacy annotations moving with the group must be sampled at their
 * presented positions, never their pre-move ones.
 */
function presentedEditorDocument() {
  return groupMovePresentationDocument() ?? currentEditorDocument();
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
  return renderPrivacyRaster(annotation, els.shot);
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

/** Live-path composition delegates to the shared flatten module and counts
 * the work for the interaction-perf regression proofs. */
function composeFocusRegionPixelsFor(annotation) {
  // A live group move samples privacy at its presented (moved) positions;
  // otherwise the committed document is the privacy source.
  const pixels = groupMovePresentationDocument()
    ? composeFocusRegionPixels(annotation, els.shot, groupMovePresentationDocument())
    : composeFocusRegionPixels(annotation, els.shot, currentEditorDocument());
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
  const doc = presentedEditorDocument();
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
  // Glyphs render in an inner block so the export-baseline correction moves
  // only the text, never the box, its outline, or its handles.
  const content = document.createElement('span');
  content.className = 'annotation-text-content';
  content.textContent = layout.lines.join('\n');
  const shift = textBaselineShift(annotation.style, zoom);
  if (shift) content.style.transform = `translateY(${shift}px)`;
  element.append(content);
  if (selected && annotationIsFullyVisible(annotation, visible)) {
    const box = { left: (annotation.x - visible.x) * zoom - 6, top: (annotation.y - visible.y) * zoom - 4, width: annotation.width * zoom, height: annotation.height * zoom };
    for (const handle of TEXT_RESIZE_HANDLES) element.append(createTextBoxHandle(handle, box, { width: visible.width * zoom, height: visible.height * zoom }));
  }
  return element;
}

const TEXT_HANDLE_SIZE = 12;

/**
 * Text handles sit 1px outside the box corners/edges. When a Text touches the
 * image or crop edge, that position falls outside the clipping stage and the
 * handle cannot be seen or grabbed, so its hit target is kept inside the stage.
 * Presentation only: resize applies the pointer delta from pointer-down to the
 * exact geometric corner, so an inset handle anchors and scales identically.
 */
function createTextBoxHandle(side, box, stage) {
  const handle = document.createElement('span');
  handle.className = `crop-handle annotation-handle handle-${side}`;
  handle.dataset.textHandle = side;
  const half = TEXT_HANDLE_SIZE / 2;
  // Empty box space past the region bottom is clipped and is trimmed by the
  // resize basis too, so bottom/side handles sit on the visible box.
  const height = Math.max(0, Math.min(box.height, stage.height - (box.top + 4)));
  const centerX = side.includes('left') ? -1 : side.includes('right') ? box.width + 1 : box.width / 2;
  const centerY = side.includes('top') ? -1 : side.includes('bottom') ? height + 1 : height / 2;
  const insideX = Math.min(Math.max(box.left + centerX, half), Math.max(half, stage.width - half)) - box.left;
  const insideY = Math.min(Math.max(box.top + centerY, half), Math.max(half, stage.height - half)) - box.top;
  handle.style.left = `${insideX - half}px`;
  handle.style.top = `${insideY - half}px`;
  handle.style.right = 'auto';
  handle.style.bottom = 'auto';
  return handle;
}

// Export (editor-flatten drawText) draws each line with textBaseline 'top' at
// y + line * fontSize * lineHeight. CSS instead places a line's baseline at
// half-leading + font ascent, which differs per font family and size. Both
// distances are measured from the real font metrics (Canvas for export, a DOM
// probe laid out like the preview) and the rendered glyphs are shifted by the
// difference, in display pixels. Stored coordinates are never adjusted.
const textBaselineShiftCache = new Map();
let textBaselineProbe = null;

function textBaselineShift(style, zoom) {
  const displaySize = style.fontSize * zoom;
  const cacheKey = `${style.fontWeight}|${style.fontFamily}|${style.fontSize}|${displaySize}|${style.lineHeight}`;
  if (textBaselineShiftCache.has(cacheKey)) return textBaselineShiftCache.get(cacheKey);
  measureTextWidth('', style); // ensures the shared measuring context exists
  const context = textMeasureContext;
  context.font = `${style.fontWeight} ${style.fontSize}px ${style.fontFamily}`;
  context.textBaseline = 'top';
  const fromTop = context.measureText('Hg').fontBoundingBoxAscent;
  context.textBaseline = 'alphabetic';
  const fromBaseline = context.measureText('Hg').fontBoundingBoxAscent;
  let shift = 0;
  if (Number.isFinite(fromTop) && Number.isFinite(fromBaseline)) {
    if (!textBaselineProbe) {
      textBaselineProbe = document.createElement('div');
      textBaselineProbe.setAttribute('aria-hidden', 'true');
      textBaselineProbe.style.cssText = 'position:absolute;left:-10000px;top:0;visibility:hidden;white-space:pre;margin:0;padding:0;border:0;';
      textBaselineProbe.append(document.createTextNode('Hg'), Object.assign(document.createElement('span'), { style: 'display:inline-block;width:0;height:0;vertical-align:baseline' }));
      document.body.append(textBaselineProbe);
    }
    textBaselineProbe.style.font = `${style.fontWeight} ${displaySize}px ${style.fontFamily}`;
    textBaselineProbe.style.lineHeight = String(style.lineHeight);
    const domBaseline = textBaselineProbe.lastChild.getBoundingClientRect().top - textBaselineProbe.getBoundingClientRect().top;
    shift = (fromBaseline - fromTop) * zoom - domBaseline;
  }
  if (textBaselineShiftCache.size > 256) textBaselineShiftCache.clear();
  textBaselineShiftCache.set(cacheKey, shift);
  return shift;
}

/** Padding + border of the native inline editor, read from its stylesheet. */
function textEditorChrome() {
  const computed = getComputedStyle(els.textEditor);
  const px = (name) => parseFloat(computed[name]) || 0;
  const left = px('paddingLeft') + px('borderLeftWidth');
  const top = px('paddingTop') + px('borderTopWidth');
  return { left, top, horizontal: left + px('paddingRight') + px('borderRightWidth'), vertical: top + px('paddingBottom') + px('borderBottomWidth') };
}

function renderTextEditor() {
  const edit = textEdit;
  if (!edit || cropModeActive()) { els.textEditor.hidden = true; return; }
  const visible = visibleSourceRect();
  const zoom = currentZoom();
  const style = edit.style;
  els.textEditor.hidden = false;
  // The editor's content box starts exactly at the Text's source origin and
  // its glyphs carry the same export-baseline correction as the preview, so
  // typing happens where the committed and exported text will appear.
  const chrome = textEditorChrome();
  els.textEditor.style.left = `${(edit.x - visible.x) * zoom - chrome.left}px`;
  els.textEditor.style.top = `${(edit.y - visible.y) * zoom - chrome.top + textBaselineShift(style, zoom)}px`;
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
  const chrome = textEditorChrome();
  // Content width == the semantic wrap width, so the editor soft-wraps where
  // the committed layout and export wrap.
  els.textEditor.style.width = `${textEdit.width * zoom + chrome.horizontal}px`;
  textEdit.height = Math.max(textEdit.height, Math.ceil(size.height));
  // The committed box height follows the semantic layout (saved geometry and
  // export are unchanged). The editor's own display height additionally
  // follows what the native editor actually renders: the semantic layout keeps
  // a paragraph's over-wide FIRST token on one overflowing line (legacy,
  // export-compatible), while the editor soft-wraps it, so sizing the editor
  // from the layout alone hid all but its last line.
  const layoutHeight = textEdit.height * zoom + chrome.vertical;
  // Measure without a scrollbar: one would narrow the content box and change
  // the very wrapping being measured.
  els.textEditor.style.overflowY = 'hidden';
  els.textEditor.style.height = `${layoutHeight}px`;
  // scrollHeight covers content + padding; offsetHeight - clientHeight adds the borders.
  const contentHeight = els.textEditor.scrollHeight + (els.textEditor.offsetHeight - els.textEditor.clientHeight);
  // The clipping stage would hide an editor taller than the space below it:
  // cap there and let the editor scroll (controlled, reachable) instead.
  const available = els.editorStage.clientHeight - parseFloat(els.textEditor.style.top || '0');
  const wanted = Math.max(layoutHeight, contentHeight);
  const height = available > chrome.vertical + 8 ? Math.min(wanted, available) : wanted;
  els.textEditor.style.height = `${height}px`;
  els.textEditor.style.overflowY = height < wanted ? 'auto' : 'hidden';
  if (height >= wanted) { els.textEditor.scrollTop = 0; els.textEditor.scrollLeft = 0; }
}

// One reusable 0x0 measuring context: a resize drag can measure many candidate
// widths per pointer frame.
let textMeasureContext = null;

function measureTextWidth(text, style) {
  if (!textMeasureContext) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 0;
    textMeasureContext = canvas.getContext('2d');
  }
  textMeasureContext.font = `${style.fontWeight} ${style.fontSize}px ${style.fontFamily}`;
  return textMeasureContext.measureText(text).width;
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
  else if (marqueeModeActive()) startMarqueeToolInteraction(event);
  else startSelectInteraction(event);
}

/**
 * Select tool (multi-selection). Move keeps its single-object behavior.
 * - Shift/Ctrl(/Cmd)+press on an annotation toggles it; the gesture never drags.
 * - Press on empty space starts a marquee (Shift/Ctrl adds to the selection).
 * - Press on a member of a multi-selection starts a group move; releasing
 *   without moving narrows the selection to that annotation.
 * - Any other press is the existing single-object Move/resize path.
 */
function startMarqueeToolInteraction(event) {
  const additive = event.shiftKey || event.ctrlKey || event.metaKey;
  const element = event.target.closest('[data-annotation-id]');
  const id = element?.dataset.annotationId && element.dataset.annotationId !== 'draft' ? element.dataset.annotationId : null;
  const point = sourcePointFromOverlay(event, { round: false });
  if (additive || !id) {
    event.preventDefault();
    pendingTextPointer = null;
    if (id) {
      const toggled = withToggledSelection(editorViewState, id).selectionIds;
      setSelectionIds(toggled);
      annotationInteraction = { kind: 'select-toggle', pointerId: event.pointerId };
    } else {
      annotationInteraction = { kind: 'marquee', start: point, current: point, additive, base: [...selectedIds()], pointerId: event.pointerId };
    }
    captureEditorPointer(event.pointerId);
    updateEditorUi();
    return;
  }
  if (multiSelectionActive() && selectedIds().includes(id)) {
    event.preventDefault();
    pendingTextPointer = null;
    const members = selectedAnnotationsList();
    annotationInteraction = {
      kind: 'group-move',
      id,
      ids: members.map((annotation) => annotation.id),
      members,
      start: point,
      delta: { x: 0, y: 0 },
      moved: false,
      // Partly cropped members cannot be edited; the group never moves only
      // some of its members, so it does not move at all.
      movable: members.every((annotation) => annotationIsFullyVisible(annotation)),
      pointerId: event.pointerId,
    };
    captureEditorPointer(event.pointerId);
    return;
  }
  startSelectInteraction(event);
}

const GROUP_DRAG_THRESHOLD_PX = 3;
let groupRenderFrame = 0;

function scheduleGroupRender() {
  if (groupRenderFrame) return;
  groupRenderFrame = requestAnimationFrame(() => { groupRenderFrame = 0; renderAnnotations(); });
}

/** Marquee and group-move pointermoves; returns true when handled. */
function continueMultiSelectInteraction(interaction, point) {
  if (interaction.kind === 'select-toggle') return true;
  if (interaction.kind === 'marquee') {
    interaction.current = point;
    scheduleGroupRender();
    return true;
  }
  if (interaction.kind !== 'group-move') return false;
  const raw = { x: point.x - interaction.start.x, y: point.y - interaction.start.y };
  if (!interaction.moved && Math.hypot(raw.x, raw.y) * currentZoom() < GROUP_DRAG_THRESHOLD_PX) return true;
  interaction.moved = true;
  if (!interaction.movable) return true;
  const delta = clampGroupDelta(interaction.members, raw, visibleSourceRect());
  if (delta.x !== interaction.delta.x || delta.y !== interaction.delta.y) {
    interaction.delta = delta;
    scheduleGroupRender();
  }
  return true;
}

/** Marquee / toggle / group-move release; returns true when handled. */
function endMultiSelectInteraction(interaction) {
  if (interaction.kind === 'select-toggle') return true;
  if (interaction.kind === 'marquee') {
    const visible = visibleSourceRect();
    const rect = normalizeSourceRect(interaction.start, interaction.current, visible, { round: false });
    const zoom = currentZoom();
    if (rect.width * zoom < GROUP_DRAG_THRESHOLD_PX && rect.height * zoom < GROUP_DRAG_THRESHOLD_PX) {
      // A click on empty space clears; a modifier click on empty space keeps it.
      if (!interaction.additive) setSelection(null);
    } else {
      const enclosed = annotationsEnclosedBy(currentEditorDocument().annotations, rect);
      setSelectionIds(interaction.additive ? [...interaction.base, ...enclosed] : enclosed);
    }
    return true;
  }
  if (interaction.kind !== 'group-move') return false;
  if (!interaction.moved) {
    setSelection(interaction.id);
  } else if (interaction.movable && (interaction.delta.x || interaction.delta.y)) {
    // One completed group move == one history entry; ids/order/numbers kept.
    documentHistory = commitDocument(documentHistory, withTranslatedAnnotations(currentEditorDocument(), interaction.ids, interaction.delta));
  }
  return true;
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
  const id = nextAnnotationId();
  const annotation = createMarkerAnnotation({ id, ...center, number: nextMarkerNumber(doc), style }, doc);
  documentHistory = commitDocument(documentHistory, withAddedAnnotation(doc, annotation));
  // Continuous Numbers (M-UX1 Slice C): stay on the Numbers tool with no
  // selection, so the bar keeps showing "Next Numbers" tool defaults (a
  // selection would route style edits to the placed marker instead) and the
  // next tap places the following number. Exits (Escape/Move/tool switch)
  // work through the unchanged editor contracts; no sticky state exists
  // beyond activeTool === TOOL.MARKER.
  setSelection(null);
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
    // Editing an existing Text from the Select tool returns there afterwards.
    returnTool: marqueeModeActive() ? TOOL.MARQUEE : TOOL.SELECT,
  };
  annotationInteraction = null;
  annotationDraft = null;
  if (creating) setSelection(null);
  editorViewState = withActiveTool(editorViewState, creating ? TOOL.TEXT : textEdit.returnTool);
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
      const id = nextAnnotationId();
      const anchor = clampTextAnchor({ ...edit, text: edit.text }, visibleSourceRect());
      const annotation = createTextAnnotation({ id, x: anchor.x, y: anchor.y, width: edit.width, height: edit.height, text: edit.text, style: edit.style }, doc);
      documentHistory = commitDocument(documentHistory, withAddedAnnotation(doc, annotation));
      setSelection(id);
    } else setSelection(null);
  } else if (!meaningful) {
    documentHistory = commitDocument(documentHistory, withoutAnnotation(doc, edit.id));
    setSelection(null);
  } else {
    // Unchanged content is a no-op: the editor's auto-grown height alone must
    // not add a history entry now that Text width/height participate in it.
    if (edit.text !== edit.originalText) {
      documentHistory = commitDocument(documentHistory, withUpdatedAnnotation(doc, edit.id, { text: edit.text, width: edit.width, height: edit.height }));
    }
    setSelection(edit.id);
  }
  editorViewState = withActiveTool(editorViewState, edit.returnTool ?? TOOL.SELECT);
  updateEditorUi();
}

function cancelTextEdit() {
  const edit = textEdit;
  if (!edit) return;
  textEdit = null;
  if (edit.creating) setSelection(null);
  else setSelection(edit.id);
  editorViewState = withActiveTool(editorViewState, edit.returnTool ?? TOOL.SELECT);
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
    // Double-press stillness is measured in screen pixels: the first press
    // selects the Text, which can open the context bar and shift the stage
    // under a motionless pointer, so source coordinates drift between presses.
    if (pendingTextPointer?.id === id && now - pendingTextPointer.time < 550 && Math.hypot(event.clientX - pendingTextPointer.clientX, event.clientY - pendingTextPointer.clientY) < 8) {
      pendingTextPointer = null;
      beginTextEdit(annotation);
      return;
    }
    pendingTextPointer = { id, annotation, start: point, clientX: event.clientX, clientY: event.clientY, pointerId: event.pointerId, time: now };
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
  if (continueMultiSelectInteraction(annotationInteraction, point)) return;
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
    // Corners scale font size + box; sides rewrap. The result is already in the
    // committed integer policy, so release keeps exactly this live frame.
    annotationInteraction.currentRect = resizeTextBox(annotationInteraction.initialRect, annotationInteraction.side, point, visible, { measure: measureTextWidth, origin: annotationInteraction.start });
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
    closePopoverIfNothingSelected();
    return;
  }
  if (endMultiSelectInteraction(interaction)) {
    clearFocusRegionCache();
    closePopoverIfNothingSelected();
    updateEditorUi();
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
    const id = nextAnnotationId();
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
    closePopoverIfNothingSelected();
    return;
  } else if (interaction.kind === 'create') {
    const draft = finalizeAnnotationDraft(annotationDraft);
    annotationDraft = null;
    if (isAnnotationDraftValid(draft)) {
      const id = nextAnnotationId();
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
  closePopoverIfNothingSelected();
  updateEditorUi();
}

/**
 * Deferred canvas dismissal (M-UX1 Slice B): a canvas pointerdown no longer
 * closes the context bar (that would resize the in-flow viewport mid-gesture
 * and distort Fit-mapped pointer geometry). Instead the gesture end closes it
 * when nothing ended up selected — preserving tap-on-empty dismissal with
 * zero mid-gesture layout shifts.
 */
function closePopoverIfNothingSelected() {
  if (!selectedAnnotationsList().length && !cropModeActive()) setOptionsPopoverOpen(false);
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

/**
 * Flattened edited-document export delegates to the shared privacy-safe
 * renderer (editor-flatten.js) so guide thumbnails, preview, and print
 * produce pixel-identical output to Download/Copy.
 */
function renderEditedDocument({ document: doc }) {
  const canvas = flattenEditorDocument({ image: els.shot, document: doc });
  const flattenedDataUrl = canvas.toDataURL('image/png');
  canvas.width = canvas.height = 0;
  return { dataUrl: flattenedDataUrl, rendered: true };
}

function updateImageInfo() {
  if (!meta) return;
  const doc = currentEditorDocument();
  const crop = doc?.cropRect;
  const count = doc?.annotations.length ?? 0;
  els.infoDims.textContent = `${crop?.width ?? meta.width} × ${crop?.height ?? meta.height} px · ${formatBytes(meta.bytes)}` + (crop ? ' · cropped' : '') + (count ? ` · ${count} annotation${count === 1 ? '' : 's'}` : '') + (meta.segments > 1 ? ` · ${meta.segments} segments` : '') + (meta.durationMs ? ` · ${(meta.durationMs / 1000).toFixed(1)}s` : '');
}

function render({ dataUrl: url, meta: captureMeta }, { initialDocument = null } = {}) {
  dataUrl = url;
  meta = captureMeta;
  // LOCKED (M-G4): the persisted document is the INITIAL document — no fresh
  // empty document is ever created first in saved-step mode, so no stale
  // history/tool bindings can exist. Capture mode (null) keeps its fresh doc.
  documentHistory = createDocumentHistory(initialDocument ?? createEditorDocument({ imageWidth: captureMeta.width, imageHeight: captureMeta.height }));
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
  document.title = `${filename} — Tall`;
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

/**
 * Saved-step editor boot (M-G4 Slice A, READ-ONLY): loads the persisted step,
 * renders the immutable source with the persisted document as the INITIAL
 * document, then wires the standard (capture-agnostic) editor tools. Capture
 * Guide actions (Save as Step / Add to Guide) stay unwired — Slice B owns
 * Save Step and Cancel. Failures land on a bounded unavailable message.
 */
async function initSavedStepEditor(guideId, stepId) {
  let resolved;
  let store = null;
  try {
    store = await openGuideStore();
    resolved = await resolveSavedStepContext({ guideId, stepId, store });
  } catch (error) {
    showInvalidSavedStepMessage(error);
    return;
  }
  let url;
  try {
    url = await blobToDataUrl(resolved.sourceBlob);
  } catch {
    showInvalidSavedStepMessage(null);
    return;
  }
  const image = new Image();
  const decoded = await new Promise((resolve) => {
    image.onload = () => resolve(true);
    image.onerror = () => resolve(false);
    image.src = url;
  });
  if (!decoded) {
    // Source Blob could not be displayed — bounded unavailable state.
    showInvalidSavedStepMessage(null);
    return;
  }
  wireZoomControls();
  wireEditorControls();
  wireExportControls();
  createOverview();
  render(
    {
      dataUrl: url,
      meta: {
        width: resolved.sourceWidth,
        height: resolved.sourceHeight,
        bytes: resolved.sourceBlob.size ?? 0,
        segments: 1,
        host: '',
        title: 'Editing saved step',
        url: '',
      },
    },
    { initialDocument: resolved.document },
  );
  // Saved-Step action shell (M-G4 Slice B): explicit mode branch — capture
  // Guide actions stay unwired and hidden; Save Step / Cancel show instead.
  // The session baseline is the canonical encoding of the strictly loaded
  // document, so the freshly booted editor is clean.
  const actions = stepEditActionsFor(bootMode);
  if (actions.stepEditActions) {
    const controller = createStepSaveController({
      store,
      buildThumbnail: async (sourceBlob, serializedDoc) => {
        const { generateThumbnail } = await import('../guide/thumbnails.js');
        return generateThumbnail(sourceBlob, serializedDoc);
      },
    });
    stepEditContext = { guideId, stepId, sourceBlob: resolved.sourceBlob, controller, store, saveStep: (...args) => controller.save(...args) };
    stepEditSession = createStepEditSession({
      baseline: canonicalStepEditBaseline(resolved.document),
      expectedRevision: resolved.step.revision,
      saveStep: stepEditContext.saveStep,
    });
    els.stepEditControls.hidden = false;
    els.stepEditControls.dataset.dirty = 'false';
    els.saveStepEdit.disabled = true;
    els.saveStepEdit.addEventListener('click', onSaveStepEdit);
    els.cancelStepEdit.addEventListener('click', onCancelStepEdit);
    refreshStepEditDirtyState();
  }
}

/**
 * Save Step (Slice C): real atomic persistence — strict serialize of the
 * CURRENT document, privacy-safe thumbnail from the immutable source, and
 * the existing saveStepDocument CAS. Post-save advancement (§10) happens
 * BEFORE Workspace navigation so a failed return still leaves a truthful
 * saved session. Failures keep edits, baseline, and revision intact.
 */
async function onSaveStepEdit() {
  if (!stepEditSession || !stepEditContext || stepEditSaving) return;
  if (!currentStepEditDirty()) return;
  if (textEdit) commitTextEdit();
  const current = currentEditorDocument();
  if (!current) return;
  stepEditSaving = true;
  els.saveStepEdit.disabled = true;
  els.saveStepEdit.textContent = 'Saving…';
  hideStepEditNotice(); // fresh attempt: outcomes re-show what applies
  try {
    const { step, serialized } = await stepEditContext.controller.save({
      stepId: stepEditContext.stepId,
      currentDocument: current,
      expectedRevision: stepEditSession.expectedRevision,
      sourceBlob: stepEditContext.sourceBlob,
    });
    if (stepEditSaving !== true) return;
    // §10 order: adopt revision + persisted baseline FIRST — the session is
    // clean and disarmed before any navigation is attempted.
    stepEditSession.adoptSavedStep({ revision: step.revision, document: serialized });
    stepEditSaving = false;
    els.saveStepEdit.textContent = 'Save Step';
    hideStepEditNotice(); // a successful Save clears stale error/conflict state
    refreshStepEditDirtyState();
    let returned = false;
    try {
      returned = (await returnToWorkspace(stepEditContext.guideId, stepEditContext.stepId))?.returned === true;
    } catch { /* navigation failure must not roll back the saved step */ }
    if (returned && closeEditorTabIfTopLevel()) return;
    showStepEditNotice(STEP_EDIT_NOTICE_KIND.SAVED, 'Saved ✓ — your screenshot edits are saved.', [
      { id: 'open-workspace', label: 'Open Workspace', primary: true },
    ]);
  } catch (error) {
    stepEditSaving = false;
    els.saveStepEdit.textContent = 'Save Step';
    refreshStepEditDirtyState();
    if (error?.deduped) return;
    if (error?.code === GUIDE_ERROR.REVISION_CONFLICT) {
      // Locked conflict state: edits stay visible, baseline/revision stay
      // old, unload stays armed (still dirty). No retry, no rebase.
      showStepEditNotice(STEP_EDIT_NOTICE_KIND.CONFLICT, 'This step changed elsewhere. Your screenshot edits have not been saved.', [
        { id: 'reload-saved', label: 'Reload saved version', primary: true },
        { id: 'return-guide', label: 'Return to Guide' },
      ]);
      return;
    }
    if (isStorageFullError(error)) {
      showStepEditNotice(STEP_EDIT_NOTICE_KIND.ERROR, `${STEP_STORAGE_FULL_TEXT} Your edits remain open.`, []);
      return;
    }
    showStepEditNotice(STEP_EDIT_NOTICE_KIND.ERROR, 'Save Step failed. Your edits remain open and nothing was overwritten.', []);
    console.warn('[PageCapture preview] Save Step failed:', error);
  }
}

/**
 * Cancel (Slice C): clean proceeds silently to return; dirty requires the
 * native discard confirm. Confirmed discard writes nothing — in-memory edits
 * are simply abandoned when the editor tab closes (or stay visible behind
 * the fallback when navigation fails).
 */
function onCancelStepEdit() {
  if (!stepEditSession || !stepEditContext || stepEditSaving) return;
  const decision = decideStepEditCancel({
    dirty: currentStepEditDirty(),
    confirmDiscard: () => confirm('Discard screenshot changes?'),
  });
  if (decision === 'stay') return;
  void (async () => {
    let returned = false;
    try {
      returned = (await returnToWorkspace(stepEditContext.guideId, stepEditContext.stepId))?.returned === true;
    } catch { /* navigation failure keeps the editor open; nothing was written */ }
    if (returned && closeEditorTabIfTopLevel()) return;
    showStepEditNotice(STEP_EDIT_NOTICE_KIND.RETURN_FAILED, 'The Guide Workspace could not be opened. No changes were saved.', [
      { id: 'open-workspace', label: 'Open Workspace', primary: true },
    ]);
  })();
}

/**
 * Slim non-covering notice bar (Slice D): conflict/error/saved states show
 * here so unsaved edits stay visible. Exactly one notice at a time under the
 * deterministic precedence; dirty refreshes never touch this bar.
 */
function showStepEditNotice(kind, text, actions = []) {
  if (!shouldReplaceStepEditNotice(stepEditNoticeKind, kind)) return;
  stepEditNoticeKind = kind;
  els.stepEditNoticeText.textContent = text;
  els.stepEditNotice.classList.toggle('is-conflict', kind === STEP_EDIT_NOTICE_KIND.CONFLICT);
  els.stepEditNoticeActions.replaceChildren();
  for (const action of actions) {
    const button = document.createElement('button');
    button.className = action.primary ? 'btn btn-primary' : 'btn';
    button.type = 'button';
    button.textContent = action.label;
    button.dataset.noticeAction = action.id;
    button.addEventListener('click', () => void onStepEditNoticeAction(action.id, button));
    els.stepEditNoticeActions.append(button);
  }
  const dismiss = document.createElement('button');
  dismiss.className = 'btn';
  dismiss.type = 'button';
  dismiss.textContent = 'Dismiss';
  dismiss.setAttribute('aria-label', 'Dismiss this message and keep editing');
  dismiss.dataset.noticeAction = 'dismiss';
  dismiss.addEventListener('click', () => hideStepEditNotice());
  els.stepEditNoticeActions.append(dismiss);
  els.stepEditNotice.hidden = false;
}

function hideStepEditNotice() {
  stepEditNoticeKind = null;
  els.stepEditNoticeActions.replaceChildren();
  els.stepEditNotice.hidden = true;
}

async function onStepEditNoticeAction(id, button) {
  if (id === 'dismiss') {
    hideStepEditNotice();
    return;
  }
  if (id === 'open-workspace') {
    // Navigation-only retry: never saves, never advances revisions.
    button.disabled = true;
    try {
      const returned = (await returnToWorkspace(stepEditContext.guideId, stepEditContext.stepId))?.returned === true;
      if (returned) closeEditorTabIfTopLevel();
    } catch { /* truthful state already shown; the user can reopen the page */ }
    button.disabled = false;
    return;
  }
  if (id === 'reload-saved') {
    await onStepEditReloadSaved(button);
    return;
  }
  if (id === 'return-guide') {
    await onStepEditReturnFromConflict();
  }
}

/**
 * Clear transient interaction state before a session replacement (Slice D
 * reload): no crop/text/selection/menu state may leak from the discarded
 * session into the reloaded one.
 */
function resetStepEditInteractionState() {
  cropDraft = null;
  cropInteraction = null;
  annotationInteraction = null;
  annotationDraft = null;
  if (textEdit) cancelTextEdit();
  setSelection(null);
  closeToolbarTransientUI({});
  setShapesMenuOpen(false);
  setPrivacyMenuOpen(false);
  setOptionsPopoverOpen(false);
  syncOverviewHold();
}

/**
 * Reload saved version (Slice D): confirm discard when dirty, then re-run
 * the strict load and reinitialize the editor session with the NEW persisted
 * document as the initial document through the same render seam — no
 * render-then-swap, no stale history (history/tools/selection all reset by
 * render + reset above). No merge, no revision auto-refresh otherwise.
 */
async function onStepEditReloadSaved(button) {
  if (!stepEditSession || !stepEditContext) return;
  if (currentStepEditDirty()) {
    const decision = decideStepEditCancel({
      dirty: true,
      confirmDiscard: () => confirm('Discard screenshot changes?'),
    });
    if (decision === 'stay') return;
  }
  button.disabled = true;
  try {
    const { guideId, stepId, store } = stepEditContext;
    const resolved = await resolveSavedStepContext({ guideId, stepId, store });
    const url = await blobToDataUrl(resolved.sourceBlob);
    resetStepEditInteractionState();
    render(
      {
        dataUrl: url,
        meta: {
          width: resolved.sourceWidth,
          height: resolved.sourceHeight,
          bytes: resolved.sourceBlob.size ?? 0,
          segments: 1,
          host: '',
          title: 'Editing saved step',
          url: '',
        },
      },
      { initialDocument: resolved.document },
    );
    stepEditContext.sourceBlob = resolved.sourceBlob;
    stepEditSession = createStepEditSession({
      baseline: canonicalStepEditBaseline(resolved.document),
      expectedRevision: resolved.step.revision,
      saveStep: stepEditContext.saveStep,
    });
    hideStepEditNotice();
    updateEditorUi(); // same-URL fast path: sync UI now, not only on image load
  } catch (error) {
    button.disabled = false;
    if (isStorageFullError(error)) {
      showStepEditNotice(STEP_EDIT_NOTICE_KIND.ERROR, `${STEP_STORAGE_FULL_TEXT} Your edits remain open.`, []);
    } else {
      showStepEditNotice(STEP_EDIT_NOTICE_KIND.ERROR, 'The saved version could not be reloaded. Your edits remain open.', []);
      console.warn('[PageCapture preview] Reload saved version failed:', error);
    }
  }
}

/**
 * Return to Guide from conflict (Slice D): the banner button is already an
 * explicit discard intent, but consistency wins — dirty sessions confirm
 * through the same native contract. Writes nothing either way.
 */
async function onStepEditReturnFromConflict() {
  if (!stepEditSession || !stepEditContext) return;
  if (currentStepEditDirty()) {
    const decision = decideStepEditCancel({
      dirty: true,
      confirmDiscard: () => confirm('Discard screenshot changes?'),
    });
    if (decision === 'stay') return;
  }
  let returned = false;
  try {
    returned = (await returnToWorkspace(stepEditContext.guideId, stepEditContext.stepId))?.returned === true;
  } catch { /* navigation failure keeps the editor open; nothing was written */ }
  if (returned && closeEditorTabIfTopLevel()) return;
  showStepEditNotice(STEP_EDIT_NOTICE_KIND.RETURN_FAILED, 'The Guide Workspace could not be opened. No changes were saved.', [
    { id: 'open-workspace', label: 'Open Workspace', primary: true },
  ]);
}

/** Bounded unavailable/error message for every saved-step boot failure. */
function showInvalidSavedStepMessage(error) {
  if (error?.code === GUIDE_ERROR.GUIDE_NOT_FOUND) {
    showMessage('This guide no longer exists.', { detail: 'It may have been deleted in the Guide Workspace.' });
  } else if (error?.code === GUIDE_ERROR.STEP_NOT_FOUND) {
    showMessage('This step is unavailable.', { detail: error.message });
  } else if (error?.code === GUIDE_ERROR.INVALID_DOCUMENT) {
    showMessage('This step’s saved edits could not be loaded.', { detail: 'The saved edits are damaged.' });
  } else if (error?.code === GUIDE_ERROR.INVALID_BOOT_CONTEXT || error?.code === GUIDE_ERROR.INVALID_INPUT) {
    showMessage('This editor link is invalid.', { detail: 'Expected a capture link or a saved-step link.' });
  } else if (error?.code === GUIDE_ERROR.DB_OPEN_FAILED) {
    showMessage('Guide storage is unavailable.', { detail: 'Reload the editor and try again.' });
  } else {
    showMessage('This step is unavailable.', { detail: 'Reload the editor and try again.' });
  }
}

async function init() {
  const params = new URLSearchParams(location.search);
  const errorCode = params.get('error');
  if (errorCode) { showMessage(USER_MESSAGES[errorCode] ?? USER_MESSAGES[ERR.INTERNAL]); return; }
  // Deterministic boot mode (M-G4 Slice A): capture vs saved-step are
  // mutually exclusive; mixed/partial/malformed contexts fail here with a
  // bounded message and no editor initialization.
  let boot;
  try {
    boot = parsePreviewBootContext(location.search);
  } catch (error) {
    showMessage('This editor link is invalid.', { detail: 'Expected a capture link or a saved-step link.' });
    return;
  }
  if (boot.kind === 'saved-step') {
    bootMode = 'saved-step';
    await initSavedStepEditor(boot.guideId, boot.stepId);
    return;
  }
  bootMode = 'capture';
  const captureId = boot.captureId;
  if (!captureId) { showMessage(USER_MESSAGES[ERR.INTERNAL], { detail: 'no capture id in URL' }); return; }
  const watchdog = setTimeout(() => showMessage('The capture took too long to load. Please capture again.', { detail: `capture id ${captureId}` }), CLAIM_WATCHDOG_MS);
  let reply;
  try { reply = await claimWithRetry(captureId); } finally { clearTimeout(watchdog); }
  if (!reply?.ok) { showMessage(USER_MESSAGES[reply?.code] ?? USER_MESSAGES[ERR.CAPTURE_UNAVAILABLE], { detail: `capture id ${captureId}` }); return; }
  wireZoomControls();
  wireEditorControls();
  wireExportControls();
  createOverview();
  render(reply);
  // Guide integration (M-G3): additive and fail-open — a guide/IndexedDB/
  // session failure can never affect normal editor initialization.
  try {
    wireGuideCaptureContext({
      getSourceDataUrl: () => dataUrl,
      getEditorDocument: () => currentEditorDocument(),
      commitPendingEdits: () => { if (textEdit) commitTextEdit(); },
      // Slice C transient seam: the guide chooser closes editor panels before
      // opening, and registers its own closer so editor panels close it back.
      closeEditorPanels: () => closeToolbarTransientUI({}),
      registerGuidePanelCloser: (fn) => { guideTransientCloser = typeof fn === 'function' ? fn : null; },
    });
  } catch (error) {
    console.warn('[PageCapture preview] guide integration unavailable:', error);
  }
}

init();
