// Preview editor. The captured PNG remains immutable; document geometry always
// uses original source-image pixels and only export flattens it to a canvas.

import { MSG } from '../shared/messages.js';
import { USER_MESSAGES, ERR } from '../shared/errors.js';
import { buildPngFilename } from '../shared/naming.js';
import { createEditorDocument, withCropRect, createRectangleAnnotation, createArrowAnnotation, createHighlightAnnotation, createMarkerAnnotation, nextMarkerNumber, withAddedAnnotation, withUpdatedAnnotation, withoutAnnotation, RECTANGLE_ANNOTATION_TYPE, ARROW_ANNOTATION_TYPE, HIGHLIGHT_ANNOTATION_TYPE, MARKER_ANNOTATION_TYPE, DEFAULT_ARROW_STYLE, DEFAULT_HIGHLIGHT_STYLE, DEFAULT_MARKER_STYLE, MIN_RECTANGLE_SIZE, MIN_ARROW_LENGTH } from './editor-document.js';
import { createDocumentHistory, currentDocument, commitDocument, undoDocument, redoDocument, canUndo, canRedo } from './editor-history.js';
import { createEditorViewState, withCustomZoom, withFitZoom, withActiveTool, withSelectionId, ZOOM_MODE } from './editor-view-state.js';
import { createImageViewportTransform, imageRectToViewport, sourcePointFromViewport, normalizeSourceRect, finalizeSourceRect, isSourceRectValid, moveSourceRect, resizeSourceRect, moveArrow, moveArrowEndpoint, finalizeArrow, isArrowValid, clampMarkerCenter, moveMarker, annotationBounds, sourceRectsIntersect } from './editor-geometry.js';
import { renderEditorExport } from './editor-export.js';

const TOOL = Object.freeze({ SELECT: 'select', RECTANGLE: 'rectangle', ARROW: 'arrow', HIGHLIGHT: 'highlight', MARKER: 'marker', CROP: 'crop' });
const HANDLES = ['top-left', 'top', 'top-right', 'right', 'bottom-right', 'bottom', 'bottom-left', 'left'];
const MIN_ZOOM = 0.05;
const MAX_ZOOM = 8;
const MIN_CROP_SIZE = 8;
const RECTANGLE_STROKE = '#ef4444';
const ARROW_STROKE = '#dc2626';

const els = {
  viewport: document.getElementById('viewport'), editorStage: document.getElementById('editor-stage'), editorOverlay: document.getElementById('editor-overlay'), annotationLayer: document.getElementById('annotation-layer'), cropSelection: document.getElementById('crop-selection'), shot: document.getElementById('shot'),
  infoName: document.getElementById('info-name'), infoDims: document.getElementById('info-dims'),
  zoomIn: document.getElementById('zoom-in'), zoomOut: document.getElementById('zoom-out'), zoomFit: document.getElementById('zoom-fit'), zoomFull: document.getElementById('zoom-full'), zoomLevel: document.getElementById('zoom-level'),
  select: document.getElementById('btn-select'), rectangle: document.getElementById('btn-rectangle'), arrow: document.getElementById('btn-arrow'), highlight: document.getElementById('btn-highlight'), marker: document.getElementById('btn-marker'), crop: document.getElementById('btn-crop'), undo: document.getElementById('btn-undo'), redo: document.getElementById('btn-redo'), deleteAnnotation: document.getElementById('btn-delete-annotation'), applyCrop: document.getElementById('btn-apply-crop'), cancelCrop: document.getElementById('btn-cancel-crop'), resetCrop: document.getElementById('btn-reset-crop'),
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
let annotationSequence = 0;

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
function arrowModeActive() { return editorViewState.activeTool === TOOL.ARROW; }
function highlightModeActive() { return editorViewState.activeTool === TOOL.HIGHLIGHT; }
function markerModeActive() { return editorViewState.activeTool === TOOL.MARKER; }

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
  cropInteraction = null;
  annotationInteraction = null;
  annotationDraft = null;
  editorViewState = withActiveTool(editorViewState, tool);
  updateEditorUi();
}

function setCropMode(enabled) {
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
    if (event.target?.matches?.('input, textarea, select, [contenteditable="true"]')) return;
    if (event.key === 'Escape') {
      if (cropModeActive()) { event.preventDefault(); setCropMode(false); }
      else if (annotationInteraction || annotationDraft) { event.preventDefault(); cancelAnnotationInteraction(); }
      else if (editorViewState.activeTool !== TOOL.SELECT) { event.preventDefault(); setActiveTool(TOOL.SELECT); }
      else if (editorViewState.selectionId) { event.preventDefault(); setSelection(null); updateEditorUi(); }
    } else if (event.key === 'Delete' && !cropModeActive()) {
      event.preventDefault(); deleteSelectedAnnotation();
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
    const anchor = document.createElement('a');
    anchor.href = exportDataUrl();
    anchor.download = buildPngFilename({ host: meta?.host });
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  });
  els.copy.addEventListener('click', async () => {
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
  els.rectangle.addEventListener('click', () => setActiveTool(TOOL.RECTANGLE));
  els.arrow.addEventListener('click', () => setActiveTool(TOOL.ARROW));
  els.highlight.addEventListener('click', () => setActiveTool(TOOL.HIGHLIGHT));
  els.marker.addEventListener('click', () => setActiveTool(TOOL.MARKER));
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
  if (cropModeActive() || annotationInteraction || annotationDraft) return;
  documentHistory = undoDocument(documentHistory);
  reconcileSelection();
  updateEditorUi();
}

function redo() {
  if (cropModeActive() || annotationInteraction || annotationDraft) return;
  documentHistory = redoDocument(documentHistory);
  reconcileSelection();
  updateEditorUi();
}

function deleteSelectedAnnotation() {
  const selected = selectedAnnotation();
  if (!selected || cropModeActive()) return;
  documentHistory = commitDocument(documentHistory, withoutAnnotation(currentEditorDocument(), selected.id));
  setSelection(null);
  updateEditorUi();
}

function updateEditorUi() {
  const doc = currentEditorDocument();
  const cropMode = cropModeActive();
  els.select.hidden = cropMode;
  els.rectangle.hidden = cropMode;
  els.arrow.hidden = cropMode;
  els.highlight.hidden = cropMode;
  els.marker.hidden = cropMode;
  els.crop.hidden = cropMode;
  els.applyCrop.hidden = !cropMode;
  els.cancelCrop.hidden = !cropMode;
  els.resetCrop.hidden = cropMode || !doc?.cropRect;
  els.deleteAnnotation.hidden = cropMode || !selectedAnnotation();
  els.undo.disabled = cropMode || !canUndo(documentHistory);
  els.redo.disabled = cropMode || !canRedo(documentHistory);
  els.applyCrop.disabled = !isSourceRectValid(cropDraft, imageBounds(), MIN_CROP_SIZE);
  els.editorOverlay.hidden = !doc;
  els.editorOverlay.setAttribute('aria-hidden', String(!doc));
  els.annotationLayer.style.pointerEvents = cropMode ? 'none' : '';
  updateImageInfo();
  applyZoom();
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
  for (const annotation of doc.annotations) {
    const presented = annotationInteraction?.id === annotation.id
      ? { ...annotation, ...annotationInteraction.currentRect }
      : annotation;
    if (sourceRectsIntersect(annotationBounds(presented), visible)) els.annotationLayer.append(createAnnotationElement(presented, visible, zoom));
  }
  if (!cropModeActive() && annotationDraft) els.annotationLayer.append(createAnnotationElement({ ...annotationDraft, id: 'draft' }, visible, zoom, true));
}

function createAnnotationElement(annotation, visible, zoom, draft = false) {
  switch (annotation.type) {
    case ARROW_ANNOTATION_TYPE: return createArrowElement(annotation, visible, zoom, draft);
    case MARKER_ANNOTATION_TYPE: return createMarkerElement(annotation, visible, zoom, draft);
    case RECTANGLE_ANNOTATION_TYPE:
    case HIGHLIGHT_ANNOTATION_TYPE:
      return createBoxAnnotationElement(annotation, visible, zoom, draft);
    default: throw new RangeError(`unsupported annotation type: ${annotation.type}`);
  }
}

function createBoxAnnotationElement(annotation, visible, zoom, draft) {
  const element = document.createElement('div');
  const selected = !draft && annotation.id === editorViewState.selectionId;
  const editable = selected && annotationIsFullyVisible(annotation, visible) && !cropModeActive();
  const className = annotation.type === HIGHLIGHT_ANNOTATION_TYPE ? 'annotation-highlight' : 'annotation-rectangle';
  element.className = `${className}${selected ? ' is-selected' : ''}${draft ? ' is-draft' : ''}`;
  element.dataset.annotationId = annotation.id;
  applyAnnotationPresentation(element, annotation, visible, zoom);
  if (annotation.type === HIGHLIGHT_ANNOTATION_TYPE) element.style.backgroundColor = hexWithOpacity(annotation.style.color, annotation.style.opacity);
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
  line.setAttribute('stroke', ARROW_STROKE); line.setAttribute('stroke-width', String(strokeWidth)); line.setAttribute('stroke-linecap', 'round');
  const head = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  head.setAttribute('d', `M ${pointA.x} ${pointA.y} L ${x2} ${y2} L ${pointB.x} ${pointB.y}`);
  head.setAttribute('fill', 'none'); head.setAttribute('stroke', ARROW_STROKE); head.setAttribute('stroke-width', String(strokeWidth)); head.setAttribute('stroke-linecap', 'round'); head.setAttribute('stroke-linejoin', 'round');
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
  element.style.backgroundColor = annotation.style.fill;
  element.style.borderColor = annotation.style.stroke;
  element.style.color = annotation.style.text;
  element.style.fontSize = `${Math.max(10, radius * zoom * 0.85)}px`;
  element.textContent = String(annotation.number);
  return element;
}

function hexWithOpacity(color, opacity) {
  const value = color.slice(1);
  return `rgba(${Number.parseInt(value.slice(0, 2), 16)}, ${Number.parseInt(value.slice(2, 4), 16)}, ${Number.parseInt(value.slice(4, 6), 16)}, ${opacity})`;
}

function renderAnnotationInteraction() {
  const interaction = annotationInteraction;
  if (!interaction) return;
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
  if (cropModeActive()) startCropInteraction(event);
  else if (rectangleModeActive()) startBoxInteraction(event, RECTANGLE_ANNOTATION_TYPE);
  else if (highlightModeActive()) startBoxInteraction(event, HIGHLIGHT_ANNOTATION_TYPE);
  else if (arrowModeActive()) startArrowInteraction(event);
  else if (markerModeActive()) placeMarker(event);
  else startSelectInteraction(event);
}

function continueEditorInteraction(event) {
  if (cropModeActive()) continueCropInteraction(event);
  else if (annotationInteraction) continueAnnotationInteraction(event);
}

function endEditorInteraction(event, cancelled) {
  if (cropModeActive()) endCropInteraction(event);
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
  els.editorOverlay.setPointerCapture(event.pointerId);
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
  annotationDraft = { type, ...normalizeSourceRect(point, point, visibleSourceRect(), { round: false }), style: type === HIGHLIGHT_ANNOTATION_TYPE ? DEFAULT_HIGHLIGHT_STYLE : { strokeWidth: 4 } };
  annotationInteraction = { kind: 'create', start: point, pointerId: event.pointerId };
  els.editorOverlay.setPointerCapture(event.pointerId);
  renderAnnotations();
}

function startArrowInteraction(event) {
  event.preventDefault();
  const point = sourcePointFromOverlay(event, { round: false });
  annotationDraft = { type: ARROW_ANNOTATION_TYPE, x1: point.x, y1: point.y, x2: point.x, y2: point.y, style: DEFAULT_ARROW_STYLE };
  annotationInteraction = { kind: 'create', start: point, pointerId: event.pointerId };
  els.editorOverlay.setPointerCapture(event.pointerId);
  renderAnnotations();
}

function placeMarker(event) {
  event.preventDefault();
  const doc = currentEditorDocument();
  const center = clampMarkerCenter(sourcePointFromOverlay(event), DEFAULT_MARKER_STYLE.radius, visibleSourceRect());
  const id = `ann-${++annotationSequence}`;
  const annotation = createMarkerAnnotation({ id, ...center, number: nextMarkerNumber(doc), style: DEFAULT_MARKER_STYLE }, doc);
  documentHistory = commitDocument(documentHistory, withAddedAnnotation(doc, annotation));
  setSelection(id);
  editorViewState = withActiveTool(editorViewState, TOOL.SELECT);
  updateEditorUi();
}

function startSelectInteraction(event) {
  const element = event.target.closest('[data-annotation-id]');
  if (!element || element.dataset.annotationId === 'draft') { setSelection(null); updateEditorUi(); return; }
  event.preventDefault();
  const id = element.dataset.annotationId;
  const annotation = currentEditorDocument().annotations.find((item) => item.id === id);
  setSelection(id);
  // A cropped partial rectangle stays selectable, but editing waits until it is
  // fully visible. This preserves hidden geometry without creating unreachable
  // move/resize destinations outside the interactive crop region.
  if (!annotationIsFullyVisible(annotation)) { updateEditorUi(); return; }
  const point = sourcePointFromOverlay(event, { round: false });
  const endpoint = event.target.closest('[data-arrow-handle]')?.dataset.arrowHandle;
  const handle = event.target.closest('[data-annotation-handle]')?.dataset.annotationHandle;
  annotationInteraction = endpoint
    ? { kind: 'endpoint', id, endpoint, start: point, initialRect: annotation, currentRect: annotation, pointerId: event.pointerId }
    : handle
      ? { kind: 'resize', id, handle, start: point, initialRect: annotation, currentRect: annotation, pointerId: event.pointerId }
      : { kind: 'move', id, start: point, initialRect: annotation, currentRect: annotation, pointerId: event.pointerId };
  els.editorOverlay.setPointerCapture(event.pointerId);
  updateEditorUi();
}

function continueAnnotationInteraction(event) {
  if (event.pointerId !== annotationInteraction.pointerId) return;
  const point = sourcePointFromOverlay(event, { round: false });
  const visible = visibleSourceRect();
  if (annotationInteraction.kind === 'create') {
    annotationDraft = annotationDraft.type === ARROW_ANNOTATION_TYPE
      ? { ...annotationDraft, x2: point.x, y2: point.y }
      : { ...annotationDraft, ...normalizeSourceRect(annotationInteraction.start, point, visible, { round: false }) };
  } else if (annotationInteraction.kind === 'move') {
    const delta = { x: point.x - annotationInteraction.start.x, y: point.y - annotationInteraction.start.y };
    const current = annotationInteraction.initialRect;
    annotationInteraction.currentRect = current.type === ARROW_ANNOTATION_TYPE
      ? moveArrow(current, delta, visible, { round: false })
      : current.type === MARKER_ANNOTATION_TYPE
        ? moveMarker(current, delta, visible, { round: false })
        : moveSourceRect(current, delta, visible, { round: false });
  } else if (annotationInteraction.kind === 'endpoint') {
    annotationInteraction.currentRect = moveArrowEndpoint(annotationInteraction.initialRect, annotationInteraction.endpoint, point, visible, { round: false });
  } else {
    annotationInteraction.currentRect = resizeSourceRect(annotationInteraction.initialRect, annotationInteraction.handle, point, visible, MIN_RECTANGLE_SIZE, { round: false });
  }
  renderAnnotationInteraction(); // Only the active DOM overlay changes; source image is never rerasterized while dragging.
}

function endAnnotationInteraction(event, cancelled) {
  if (!annotationInteraction) return;
  if (event.pointerId !== annotationInteraction.pointerId) return;
  if (els.editorOverlay.hasPointerCapture(event.pointerId)) els.editorOverlay.releasePointerCapture(event.pointerId);
  const interaction = annotationInteraction;
  annotationInteraction = null;
  if (cancelled) { annotationDraft = null; renderAnnotations(); return; }
  if (interaction.kind === 'create') {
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
  updateEditorUi();
}

function cancelAnnotationInteraction() {
  if (annotationInteraction && els.editorOverlay.hasPointerCapture(annotationInteraction.pointerId)) {
    els.editorOverlay.releasePointerCapture(annotationInteraction.pointerId);
  }
  annotationInteraction = null;
  annotationDraft = null;
  updateEditorUi();
}

function finalizeAnnotationDraft(annotation) {
  if (annotation.type === ARROW_ANNOTATION_TYPE) return { ...annotation, ...finalizeArrow(annotation, imageBounds()) };
  if (annotation.type === MARKER_ANNOTATION_TYPE) return { ...annotation, ...clampMarkerCenter(annotation, annotation.style.radius, imageBounds()) };
  return { ...annotation, ...finalizeSourceRect(annotation, imageBounds()) };
}

function isAnnotationDraftValid(annotation) {
  return annotation.type === ARROW_ANNOTATION_TYPE
    ? isArrowValid(annotation, imageBounds(), MIN_ARROW_LENGTH)
    : annotation.type === MARKER_ANNOTATION_TYPE
      ? true
      : isSourceRectValid(annotation, imageBounds(), MIN_RECTANGLE_SIZE);
}

function createAnnotationFromDraft(annotation, doc) {
  switch (annotation.type) {
    case RECTANGLE_ANNOTATION_TYPE: return createRectangleAnnotation(annotation, doc);
    case HIGHLIGHT_ANNOTATION_TYPE: return createHighlightAnnotation(annotation, doc);
    case ARROW_ANNOTATION_TYPE: return createArrowAnnotation(annotation, doc);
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
  for (const annotation of doc.annotations) drawAnnotation(context, annotation, offsetX, offsetY);
  const flattenedDataUrl = canvas.toDataURL('image/png');
  canvas.width = canvas.height = 0;
  return { dataUrl: flattenedDataUrl, rendered: true };
}

function drawAnnotation(context, annotation, offsetX, offsetY) {
  switch (annotation.type) {
    case RECTANGLE_ANNOTATION_TYPE: drawRectangle(context, annotation, offsetX, offsetY); break;
    case HIGHLIGHT_ANNOTATION_TYPE: drawHighlight(context, annotation, offsetX, offsetY); break;
    case ARROW_ANNOTATION_TYPE: drawArrow(context, annotation, offsetX, offsetY); break;
    case MARKER_ANNOTATION_TYPE: drawMarker(context, annotation, offsetX, offsetY); break;
    default: throw new RangeError(`unsupported export annotation type: ${annotation.type}`);
  }
}

function drawRectangle(context, annotation, offsetX, offsetY) {
  const strokeWidth = annotation.style.strokeWidth;
  context.save();
  context.strokeStyle = RECTANGLE_STROKE;
  context.lineWidth = strokeWidth;
  // The stroke stays inside source bounds; canvas clipping naturally clips crop intersections.
  context.strokeRect(annotation.x - offsetX + strokeWidth / 2, annotation.y - offsetY + strokeWidth / 2, Math.max(0, annotation.width - strokeWidth), Math.max(0, annotation.height - strokeWidth));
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
  const { strokeWidth } = annotation.style;
  const x1 = annotation.x1 - offsetX;
  const y1 = annotation.y1 - offsetY;
  const x2 = annotation.x2 - offsetX;
  const y2 = annotation.y2 - offsetY;
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const headLength = Math.max(12, strokeWidth * 3);
  const headAngle = Math.PI / 7;
  context.save();
  context.strokeStyle = ARROW_STROKE;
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
  const { radius, fill, stroke, text } = annotation.style;
  const x = annotation.x - offsetX;
  const y = annotation.y - offsetY;
  context.save();
  context.fillStyle = fill;
  context.strokeStyle = stroke;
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
