// Preview page: claims the capture artifact from the service worker (GET_CAPTURE),
// renders it with zoom controls, and exports via download anchor / clipboard.

import { MSG } from '../shared/messages.js';
import { USER_MESSAGES, ERR } from '../shared/errors.js';
import { buildPngFilename } from '../shared/naming.js';
import { createEditorDocument, withCropRect } from './editor-document.js';
import { createDocumentHistory, currentDocument, commitDocument, undoDocument, redoDocument, canUndo, canRedo } from './editor-history.js';
import { createEditorViewState, withCustomZoom, withFitZoom, withActiveTool, ZOOM_MODE } from './editor-view-state.js';
import {
  createImageViewportTransform,
  imageRectToViewport,
  sourcePointFromViewport,
  normalizeCropRect,
  isCropRectValid,
  moveCropRect,
  resizeCropRect,
} from './editor-geometry.js';
import { renderEditorExport } from './editor-export.js';

const els = {
  viewport: document.getElementById('viewport'),
  editorStage: document.getElementById('editor-stage'),
  editorOverlay: document.getElementById('editor-overlay'),
  cropSelection: document.getElementById('crop-selection'),
  shot: document.getElementById('shot'),
  infoName: document.getElementById('info-name'),
  infoDims: document.getElementById('info-dims'),
  zoomIn: document.getElementById('zoom-in'),
  zoomOut: document.getElementById('zoom-out'),
  zoomFit: document.getElementById('zoom-fit'),
  zoomFull: document.getElementById('zoom-full'),
  zoomLevel: document.getElementById('zoom-level'),
  crop: document.getElementById('btn-crop'),
  undo: document.getElementById('btn-undo'),
  redo: document.getElementById('btn-redo'),
  applyCrop: document.getElementById('btn-apply-crop'),
  cancelCrop: document.getElementById('btn-cancel-crop'),
  resetCrop: document.getElementById('btn-reset-crop'),
  copy: document.getElementById('btn-copy'),
  download: document.getElementById('btn-download'),
  truncatedNote: document.getElementById('truncated-note'),
  messageView: document.getElementById('message-view'),
  messageText: document.getElementById('message-text'),
  messageDetail: document.getElementById('message-detail'),
};

const MIN_ZOOM = 0.05;
const MAX_ZOOM = 8;

let naturalWidth = 0;
let naturalHeight = 0;
let meta = null;
let dataUrl = null;
let documentHistory = null;
let editorViewState = createEditorViewState();
let cropDraft = null;
let cropInteraction = null;

const MIN_CROP_SIZE = 8;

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

function fitScale() {
  const cw = els.viewport.clientWidth - 32;
  const ch = els.viewport.clientHeight - 32;
  const visible = visibleSourceRect();
  if (visible.width === 0 || cw <= 0 || ch <= 0) return 1;
  // Fit both dimensions; never upscale past 100%.
  return Math.min(cw / visible.width, ch / visible.height, 1);
}

function currentZoom() {
  return editorViewState.zoomMode === ZOOM_MODE.FIT ? fitScale() : editorViewState.customZoom;
}

function applyZoom() {
  const z = currentZoom();
  const visible = visibleSourceRect();
  const transform = createImageViewportTransform({ zoom: z });
  const stageBounds = imageRectToViewport({ x: 0, y: 0, width: visible.width, height: visible.height }, transform);
  els.editorStage.style.width = `${Math.max(1, Math.round(stageBounds.width))}px`;
  els.editorStage.style.height = `${Math.max(1, Math.round(stageBounds.height))}px`;
  els.shot.style.width = `${Math.max(1, Math.round(naturalWidth * z))}px`;
  els.shot.style.height = `${Math.max(1, Math.round(naturalHeight * z))}px`;
  els.shot.style.transform = `translate(${-visible.x * z}px, ${-visible.y * z}px)`;
  els.editorOverlay.dataset.imageScale = String(transform.zoom);
  els.zoomLevel.textContent = `${Math.round(z * 100)}%`;
  renderCropOverlay();
}

function setCustomZoom(z) {
  editorViewState = withCustomZoom(editorViewState, Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z)));
  applyZoom();
}

function wireZoomControls() {
  els.zoomIn.addEventListener('click', () => setCustomZoom(currentZoom() * 1.25));
  els.zoomOut.addEventListener('click', () => setCustomZoom(currentZoom() / 1.25));
  els.zoomFit.addEventListener('click', () => {
    editorViewState = withFitZoom(editorViewState);
    applyZoom();
  });
  els.zoomFull.addEventListener('click', () => setCustomZoom(1));

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && cropModeActive()) {
      e.preventDefault();
      setCropMode(false);
    } else if (e.ctrlKey && !e.altKey && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
    } else if (e.ctrlKey && !e.altKey && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      redo();
    } else if (e.ctrlKey && (e.key === '+' || e.key === '=')) {
      e.preventDefault();
      setCustomZoom(currentZoom() * 1.25);
    } else if (e.ctrlKey && e.key === '-') {
      e.preventDefault();
      setCustomZoom(currentZoom() / 1.25);
    } else if (e.key === '0') {
      editorViewState = withFitZoom(editorViewState);
      applyZoom();
    } else if (e.key === '1') {
      setCustomZoom(1);
    }
  });

  const ro = new ResizeObserver(() => {
    if (editorViewState.zoomMode === ZOOM_MODE.FIT) applyZoom();
  });
  ro.observe(els.viewport);
}

function exportDataUrl() {
  const exported = renderEditorExport({
    document: currentEditorDocument(),
    originalDataUrl: dataUrl,
    renderEditedDocument: renderCroppedDocument,
  });
  return exported.dataUrl;
}

function wireExportControls() {
  els.download.addEventListener('click', () => {
    const a = document.createElement('a');
    a.href = exportDataUrl();
    a.download = buildPngFilename({ host: meta?.host });
    document.body.appendChild(a);
    a.click();
    a.remove();
  });

  els.copy.addEventListener('click', async () => {
    const label = els.copy.textContent;
    try {
      const blob = await (await fetch(exportDataUrl())).blob();
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      els.copy.textContent = 'Copied ✓';
    } catch (err) {
      console.error('[PageCapture preview] clipboard write failed:', err);
      els.copy.textContent = 'Copy failed';
    } finally {
      setTimeout(() => (els.copy.textContent = label), 1600);
    }
  });
}

function wireEditorControls() {
  els.crop.addEventListener('click', () => setCropMode(true));
  els.applyCrop.addEventListener('click', applyCrop);
  els.cancelCrop.addEventListener('click', () => setCropMode(false));
  els.resetCrop.addEventListener('click', resetCrop);
  els.undo.addEventListener('click', undo);
  els.redo.addEventListener('click', redo);

  els.editorOverlay.addEventListener('pointerdown', startCropInteraction);
  els.editorOverlay.addEventListener('pointermove', continueCropInteraction);
  els.editorOverlay.addEventListener('pointerup', endCropInteraction);
  els.editorOverlay.addEventListener('pointercancel', endCropInteraction);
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

function cropModeActive() {
  return editorViewState.activeTool === 'crop';
}

function visibleSourceRect() {
  if (cropModeActive()) return fullSourceRect();
  return currentEditorDocument()?.cropRect ?? fullSourceRect();
}

function setCropMode(enabled) {
  cropInteraction = null;
  cropDraft = enabled ? cloneCrop(currentEditorDocument()?.cropRect) : null;
  editorViewState = withActiveTool(editorViewState, enabled ? 'crop' : null);
  updateEditorUi();
}

function applyCrop() {
  const bounds = imageBounds();
  if (!isCropRectValid(cropDraft, bounds, MIN_CROP_SIZE)) return;
  documentHistory = commitDocument(documentHistory, withCropRect(currentEditorDocument(), cropDraft));
  setCropMode(false);
}

function resetCrop() {
  const doc = currentEditorDocument();
  if (!doc?.cropRect) return;
  documentHistory = commitDocument(documentHistory, withCropRect(doc, null));
  updateEditorUi();
}

function undo() {
  if (cropModeActive()) return;
  documentHistory = undoDocument(documentHistory);
  updateEditorUi();
}

function redo() {
  if (cropModeActive()) return;
  documentHistory = redoDocument(documentHistory);
  updateEditorUi();
}

function updateEditorUi() {
  const cropMode = cropModeActive();
  const doc = currentEditorDocument();
  els.crop.hidden = cropMode;
  els.applyCrop.hidden = !cropMode;
  els.cancelCrop.hidden = !cropMode;
  els.resetCrop.hidden = cropMode || !doc?.cropRect;
  els.undo.disabled = cropMode || !canUndo(documentHistory);
  els.redo.disabled = cropMode || !canRedo(documentHistory);
  els.applyCrop.disabled = !isCropRectValid(cropDraft, imageBounds(), MIN_CROP_SIZE);
  els.editorOverlay.hidden = !cropMode;
  els.editorOverlay.setAttribute('aria-hidden', String(!cropMode));
  updateImageInfo();
  applyZoom();
}

function renderCropOverlay() {
  const cropMode = cropModeActive();
  if (!cropMode || !cropDraft) {
    els.cropSelection.hidden = true;
    return;
  }
  const bounds = imageRectToViewport(cropDraft, createImageViewportTransform({ zoom: currentZoom() }));
  els.cropSelection.hidden = false;
  els.cropSelection.style.left = `${bounds.x}px`;
  els.cropSelection.style.top = `${bounds.y}px`;
  els.cropSelection.style.width = `${Math.max(0, bounds.width)}px`;
  els.cropSelection.style.height = `${Math.max(0, bounds.height)}px`;
}

function startCropInteraction(event) {
  if (!cropModeActive() || event.button !== 0) return;
  event.preventDefault();
  const point = cropPointFromEvent(event);
  const handle = event.target.closest('[data-crop-handle]')?.dataset.cropHandle;
  if (cropDraft && handle) {
    cropInteraction = { kind: 'resize', handle, initialRect: cropDraft };
  } else if (cropDraft && els.cropSelection.contains(event.target)) {
    cropInteraction = { kind: 'move', start: point, initialRect: cropDraft };
  } else {
    cropDraft = normalizeCropRect(point, point, imageBounds());
    cropInteraction = { kind: 'create', start: point };
  }
  els.editorOverlay.setPointerCapture(event.pointerId);
  updateEditorUi();
}

function continueCropInteraction(event) {
  if (!cropInteraction || !cropModeActive()) return;
  const point = cropPointFromEvent(event);
  if (cropInteraction.kind === 'create') {
    cropDraft = normalizeCropRect(cropInteraction.start, point, imageBounds());
  } else if (cropInteraction.kind === 'move') {
    cropDraft = moveCropRect(cropInteraction.initialRect, {
      x: point.x - cropInteraction.start.x,
      y: point.y - cropInteraction.start.y,
    }, imageBounds());
  } else {
    cropDraft = resizeCropRect(cropInteraction.initialRect, cropInteraction.handle, point, imageBounds(), MIN_CROP_SIZE);
  }
  updateEditorUi();
}

function endCropInteraction(event) {
  if (!cropInteraction) return;
  if (els.editorOverlay.hasPointerCapture(event.pointerId)) els.editorOverlay.releasePointerCapture(event.pointerId);
  cropInteraction = null;
  updateEditorUi();
}

function cropPointFromEvent(event) {
  const rect = els.editorOverlay.getBoundingClientRect();
  return sourcePointFromViewport(
    { x: event.clientX, y: event.clientY },
    createImageViewportTransform({ zoom: currentZoom(), offsetX: rect.left, offsetY: rect.top }),
    imageBounds(),
  );
}

function cloneCrop(crop) {
  return crop ? { ...crop } : null;
}

function renderCroppedDocument({ document: doc }) {
  const crop = doc.cropRect;
  if (!crop) return { dataUrl, rendered: false };
  const canvas = document.createElement('canvas');
  canvas.width = crop.width;
  canvas.height = crop.height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(els.shot, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height);
  const croppedDataUrl = canvas.toDataURL('image/png');
  canvas.width = canvas.height = 0; // release the temporary cropped backing store eagerly
  return { dataUrl: croppedDataUrl, rendered: true };
}

function updateImageInfo() {
  if (!meta) return;
  const visible = currentEditorDocument()?.cropRect;
  const width = visible?.width ?? meta.width;
  const height = visible?.height ?? meta.height;
  els.infoDims.textContent =
    `${width} × ${height} px · ${formatBytes(meta.bytes)}` +
    (visible ? ' · cropped' : '') +
    (meta.segments > 1 ? ` · ${meta.segments} segments` : '') +
    (meta.durationMs ? ` · ${(meta.durationMs / 1000).toFixed(1)}s` : '');
}

function render({ dataUrl: url, meta: m }) {
  dataUrl = url;
  meta = m;
  documentHistory = createDocumentHistory(createEditorDocument({ imageWidth: m.width, imageHeight: m.height }));

  // Dismiss the loading/error overlay explicitly — never rely on the [hidden]
  // attribute alone (see the CSS reset note in preview.css).
  els.messageView.hidden = true;

  els.shot.hidden = false;
  els.shot.src = url;
  els.shot.addEventListener(
    'load',
    () => {
      naturalWidth = els.shot.naturalWidth;
      naturalHeight = els.shot.naturalHeight;
      updateEditorUi();
    },
    { once: true },
  );
  els.shot.addEventListener('error', () => showMessage('The captured image could not be displayed.', { detail: 'decode failed' }));

  const filename = buildPngFilename({ host: m.host });
  els.infoName.textContent = m.title || m.host || 'Screenshot';
  els.infoName.title = m.url || '';
  updateImageInfo();

  els.truncatedNote.hidden = !m.truncated;
  if (m.truncated) {
    els.truncatedNote.textContent =
      m.truncatedReason === 'scroll-limited'
        ? 'This page could not be scrolled any further (custom scroll container or overflow layout) — only the top portion could be captured.'
        : 'The page exceeded the maximum capture size — the top portion is shown.';
  }
  document.title = `${filename} — PageCapture`;
}

/**
 * Claim the capture from the service worker with bounded retries and a hard
 * watchdog. The result is stored before this tab is created, so retries only
 * guard against cold-start timing; the watchdog guarantees the preview can
 * never sit on "Loading capture…" indefinitely.
 */
const CLAIM_RETRY_DELAYS_MS = [600, 2500];
const CLAIM_WATCHDOG_MS = 12000;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function claimWithRetry(captureId) {
  const startedAt = performance.now();
  let lastReply = null;
  for (let attempt = 0; ; attempt++) {
    try {
      lastReply = await chrome.runtime.sendMessage({ type: MSG.GET_CAPTURE, captureId });
    } catch (err) {
      console.error('[PageCapture preview] GET_CAPTURE transport error:', err);
      lastReply = { ok: false, code: ERR.INTERNAL, detail: String(err?.message ?? err) };
    }
    if (lastReply?.ok) {
      console.info(
        `[PageCapture preview] claimed ${captureId} from ${lastReply.source ?? 'unknown'} ` +
          `on attempt ${attempt + 1} after ${Math.round(performance.now() - startedAt)}ms`,
      );
      return lastReply;
    }
    if (attempt >= CLAIM_RETRY_DELAYS_MS.length) {
      console.error(`[PageCapture preview] claim failed for ${captureId}: ${lastReply?.code}`);
      return lastReply;
    }
    console.warn(`[PageCapture preview] claim attempt ${attempt + 1} failed (${lastReply?.code}), retrying…`);
    await sleep(CLAIM_RETRY_DELAYS_MS[attempt]);
  }
}

async function init() {
  const params = new URLSearchParams(location.search);

  const errorCode = params.get('error');
  if (errorCode) {
    console.warn('[PageCapture preview] opened in error mode:', errorCode);
    showMessage(USER_MESSAGES[errorCode] ?? USER_MESSAGES[ERR.INTERNAL]);
    return;
  }

  const captureId = params.get('id');
  if (!captureId) {
    showMessage(USER_MESSAGES[ERR.INTERNAL], { detail: 'no capture id in URL' });
    return;
  }

  const watchdog = setTimeout(() => {
    console.error(`[PageCapture preview] claim watchdog fired after ${CLAIM_WATCHDOG_MS}ms for ${captureId}`);
    showMessage('The capture took too long to load. Please capture again.', {
      detail: `capture id ${captureId}`,
    });
  }, CLAIM_WATCHDOG_MS);

  let reply;
  try {
    reply = await claimWithRetry(captureId);
  } finally {
    clearTimeout(watchdog);
  }

  if (!reply?.ok) {
    showMessage(USER_MESSAGES[reply?.code] ?? USER_MESSAGES[ERR.CAPTURE_UNAVAILABLE], {
      detail: `capture id ${captureId}`,
    });
    return;
  }

  wireZoomControls();
  wireEditorControls();
  wireExportControls();
  render(reply);
}

init();
