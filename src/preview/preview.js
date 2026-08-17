// Preview editor. The captured PNG remains immutable; document geometry always
// uses original source-image pixels and only export flattens it to a canvas.

import { MSG } from '../shared/messages.js';
import { USER_MESSAGES, ERR } from '../shared/errors.js';
import { buildPngFilename } from '../shared/naming.js';
import { createEditorDocument, withCropRect, createRectangleAnnotation, withAddedAnnotation, withUpdatedAnnotation, withoutAnnotation, MIN_RECTANGLE_SIZE } from './editor-document.js';
import { createDocumentHistory, currentDocument, commitDocument, undoDocument, redoDocument, canUndo, canRedo } from './editor-history.js';
import { createEditorViewState, withCustomZoom, withFitZoom, withActiveTool, withSelectionId, ZOOM_MODE } from './editor-view-state.js';
import { createImageViewportTransform, imageRectToViewport, sourcePointFromViewport, normalizeSourceRect, finalizeSourceRect, isSourceRectValid, moveSourceRect, resizeSourceRect } from './editor-geometry.js';
import { renderEditorExport } from './editor-export.js';

const TOOL = Object.freeze({ SELECT: 'select', RECTANGLE: 'rectangle', CROP: 'crop' });
const HANDLES = ['top-left', 'top', 'top-right', 'right', 'bottom-right', 'bottom', 'bottom-left', 'left'];
const MIN_ZOOM = 0.05;
const MAX_ZOOM = 8;
const MIN_CROP_SIZE = 8;
const RECTANGLE_STROKE = '#ef4444';

const els = {
  viewport: document.getElementById('viewport'), editorStage: document.getElementById('editor-stage'), editorOverlay: document.getElementById('editor-overlay'), annotationLayer: document.getElementById('annotation-layer'), cropSelection: document.getElementById('crop-selection'), shot: document.getElementById('shot'),
  infoName: document.getElementById('info-name'), infoDims: document.getElementById('info-dims'),
  zoomIn: document.getElementById('zoom-in'), zoomOut: document.getElementById('zoom-out'), zoomFit: document.getElementById('zoom-fit'), zoomFull: document.getElementById('zoom-full'), zoomLevel: document.getElementById('zoom-level'),
  select: document.getElementById('btn-select'), rectangle: document.getElementById('btn-rectangle'), crop: document.getElementById('btn-crop'), undo: document.getElementById('btn-undo'), redo: document.getElementById('btn-redo'), deleteAnnotation: document.getElementById('btn-delete-annotation'), applyCrop: document.getElementById('btn-apply-crop'), cancelCrop: document.getElementById('btn-cancel-crop'), resetCrop: document.getElementById('btn-reset-crop'),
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

function visibleSourceRect() {
  if (cropModeActive()) return fullSourceRect();
  return currentEditorDocument()?.cropRect ?? fullSourceRect();
}

function selectedAnnotation() {
  const id = editorViewState.selectionId;
  return id ? currentEditorDocument()?.annotations.find((annotation) => annotation.id === id) ?? null : null;
}

function annotationIsFullyVisible(annotation, visible = visibleSourceRect()) {
  return annotation.x >= visible.x && annotation.y >= visible.y && annotation.x + annotation.width <= visible.x + visible.width && annotation.y + annotation.height <= visible.y + visible.height;
}

function rectanglesIntersect(a, b) {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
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
    if (rectanglesIntersect(presented, visible)) els.annotationLayer.append(createAnnotationElement(presented, visible, zoom));
  }
  if (!cropModeActive() && annotationDraft) els.annotationLayer.append(createAnnotationElement({ ...annotationDraft, id: 'draft', style: { strokeWidth: 4 } }, visible, zoom, true));
}

function createAnnotationElement(annotation, visible, zoom, draft = false) {
  const element = document.createElement('div');
  const selected = !draft && annotation.id === editorViewState.selectionId;
  const editable = selected && annotationIsFullyVisible(annotation, visible) && !cropModeActive();
  element.className = `annotation-rectangle${selected ? ' is-selected' : ''}${draft ? ' is-draft' : ''}`;
  element.dataset.annotationId = annotation.id;
  applyAnnotationPresentation(element, annotation, visible, zoom);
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
  element.style.setProperty('--annotation-stroke-width', `${annotation.style.strokeWidth * zoom}px`);
}

function renderAnnotationInteraction() {
  const interaction = annotationInteraction;
  if (!interaction) return;
  const visible = visibleSourceRect();
  const zoom = currentZoom();
  if (interaction.kind === 'create') {
    const element = [...els.annotationLayer.children].find((item) => item.dataset.annotationId === 'draft');
    if (element) applyAnnotationPresentation(element, { ...annotationDraft, style: { strokeWidth: 4 } }, visible, zoom);
    else renderAnnotations();
    return;
  }
  const element = [...els.annotationLayer.children].find((item) => item.dataset.annotationId === interaction.id);
  if (element) applyAnnotationPresentation(element, { ...selectedAnnotation(), ...interaction.currentRect }, visible, zoom);
  else renderAnnotations();
}

function startEditorInteraction(event) {
  if (event.button !== 0) return;
  if (cropModeActive()) startCropInteraction(event);
  else if (rectangleModeActive()) startRectangleInteraction(event);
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

function startRectangleInteraction(event) {
  event.preventDefault();
  const point = sourcePointFromOverlay(event, { round: false });
  annotationDraft = normalizeSourceRect(point, point, visibleSourceRect(), { round: false });
  annotationInteraction = { kind: 'create', start: point, pointerId: event.pointerId };
  els.editorOverlay.setPointerCapture(event.pointerId);
  renderAnnotations();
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
  const handle = event.target.closest('[data-annotation-handle]')?.dataset.annotationHandle;
  annotationInteraction = handle
    ? { kind: 'resize', id, handle, start: point, initialRect: annotation, currentRect: annotation, pointerId: event.pointerId }
    : { kind: 'move', id, start: point, initialRect: annotation, currentRect: annotation, pointerId: event.pointerId };
  els.editorOverlay.setPointerCapture(event.pointerId);
  updateEditorUi();
}

function continueAnnotationInteraction(event) {
  if (event.pointerId !== annotationInteraction.pointerId) return;
  const point = sourcePointFromOverlay(event, { round: false });
  const visible = visibleSourceRect();
  if (annotationInteraction.kind === 'create') annotationDraft = normalizeSourceRect(annotationInteraction.start, point, visible, { round: false });
  else if (annotationInteraction.kind === 'move') annotationInteraction.currentRect = moveSourceRect(annotationInteraction.initialRect, { x: point.x - annotationInteraction.start.x, y: point.y - annotationInteraction.start.y }, visible, { round: false });
  else annotationInteraction.currentRect = resizeSourceRect(annotationInteraction.initialRect, annotationInteraction.handle, point, visible, MIN_RECTANGLE_SIZE, { round: false });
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
    const draft = finalizeSourceRect(annotationDraft, imageBounds());
    annotationDraft = null;
    if (isSourceRectValid(draft, imageBounds(), MIN_RECTANGLE_SIZE)) {
      const id = `ann-${++annotationSequence}`;
      const annotation = createRectangleAnnotation({ id, ...draft, style: { strokeWidth: 4 } }, currentEditorDocument());
      documentHistory = commitDocument(documentHistory, withAddedAnnotation(currentEditorDocument(), annotation));
      setSelection(id);
    }
    editorViewState = withActiveTool(editorViewState, TOOL.SELECT); // one-shot Rectangle tool
  } else {
    const finalized = finalizeSourceRect(interaction.currentRect, imageBounds());
    if (isSourceRectValid(finalized, imageBounds(), MIN_RECTANGLE_SIZE)) {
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
  for (const annotation of doc.annotations) drawRectangle(context, annotation, offsetX, offsetY);
  const flattenedDataUrl = canvas.toDataURL('image/png');
  canvas.width = canvas.height = 0;
  return { dataUrl: flattenedDataUrl, rendered: true };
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

function updateImageInfo() {
  if (!meta) return;
  const doc = currentEditorDocument();
  const crop = doc?.cropRect;
  const count = doc?.annotations.length ?? 0;
  els.infoDims.textContent = `${crop?.width ?? meta.width} × ${crop?.height ?? meta.height} px · ${formatBytes(meta.bytes)}` + (crop ? ' · cropped' : '') + (count ? ` · ${count} rectangle${count === 1 ? '' : 's'}` : '') + (meta.segments > 1 ? ` · ${meta.segments} segments` : '') + (meta.durationMs ? ` · ${(meta.durationMs / 1000).toFixed(1)}s` : '');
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
