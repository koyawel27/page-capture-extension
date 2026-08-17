// Preview page: claims the capture artifact from the service worker (GET_CAPTURE),
// renders it with zoom controls, and exports via download anchor / clipboard.

import { MSG } from '../shared/messages.js';
import { USER_MESSAGES, ERR } from '../shared/errors.js';
import { buildPngFilename } from '../shared/naming.js';
import { createEditorDocument } from './editor-document.js';
import { createEditorViewState, withCustomZoom, withFitZoom, ZOOM_MODE } from './editor-view-state.js';
import { createImageViewportTransform, imageRectToViewport } from './editor-geometry.js';
import { renderEditorExport } from './editor-export.js';

const els = {
  viewport: document.getElementById('viewport'),
  editorOverlay: document.getElementById('editor-overlay'),
  shot: document.getElementById('shot'),
  infoName: document.getElementById('info-name'),
  infoDims: document.getElementById('info-dims'),
  zoomIn: document.getElementById('zoom-in'),
  zoomOut: document.getElementById('zoom-out'),
  zoomFit: document.getElementById('zoom-fit'),
  zoomFull: document.getElementById('zoom-full'),
  zoomLevel: document.getElementById('zoom-level'),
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
let editorDocument = null;
let editorViewState = createEditorViewState();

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
  if (naturalWidth === 0 || cw <= 0 || ch <= 0) return 1;
  // Fit both dimensions; never upscale past 100%.
  return Math.min(cw / naturalWidth, ch / naturalHeight, 1);
}

function currentZoom() {
  return editorViewState.zoomMode === ZOOM_MODE.FIT ? fitScale() : editorViewState.customZoom;
}

function applyZoom() {
  const z = currentZoom();
  const transform = createImageViewportTransform({ zoom: z });
  const bounds = imageRectToViewport({ x: 0, y: 0, width: naturalWidth, height: naturalHeight }, transform);
  els.shot.style.width = `${Math.max(1, Math.round(bounds.width))}px`;
  // Kept on the host for future overlay interaction; no tool is active in Stage 1.
  els.editorOverlay.dataset.imageScale = String(transform.zoom);
  els.zoomLevel.textContent = `${Math.round(z * 100)}%`;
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
    if (e.ctrlKey && (e.key === '+' || e.key === '=')) {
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
  const exported = renderEditorExport({ document: editorDocument, originalDataUrl: dataUrl });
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

function render({ dataUrl: url, meta: m }) {
  dataUrl = url;
  meta = m;
  editorDocument = createEditorDocument({ imageWidth: m.width, imageHeight: m.height });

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
      applyZoom();
    },
    { once: true },
  );
  els.shot.addEventListener('error', () => showMessage('The captured image could not be displayed.', { detail: 'decode failed' }));

  const filename = buildPngFilename({ host: m.host });
  els.infoName.textContent = m.title || m.host || 'Screenshot';
  els.infoName.title = m.url || '';
  els.infoDims.textContent =
    `${m.width} × ${m.height} px · ${formatBytes(m.bytes)}` +
    (m.segments > 1 ? ` · ${m.segments} segments` : '') +
    (m.durationMs ? ` · ${(m.durationMs / 1000).toFixed(1)}s` : '');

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
  wireExportControls();
  render(reply);
}

init();
