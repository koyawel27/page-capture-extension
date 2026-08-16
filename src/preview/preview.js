// Preview page: claims the capture artifact from the service worker (GET_CAPTURE),
// renders it with zoom controls, and exports via download anchor / clipboard.

import { MSG } from '../shared/messages.js';
import { USER_MESSAGES, ERR } from '../shared/errors.js';
import { buildPngFilename } from '../shared/naming.js';

const els = {
  viewport: document.getElementById('viewport'),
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
let zoomMode = 'fit';
let customZoom = 1;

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
  return zoomMode === 'fit' ? fitScale() : customZoom;
}

function applyZoom() {
  const z = currentZoom();
  els.shot.style.width = `${Math.max(1, Math.round(naturalWidth * z))}px`;
  els.zoomLevel.textContent = `${Math.round(z * 100)}%`;
}

function setCustomZoom(z) {
  zoomMode = 'custom';
  customZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
  applyZoom();
}

function wireZoomControls() {
  els.zoomIn.addEventListener('click', () => setCustomZoom(currentZoom() * 1.25));
  els.zoomOut.addEventListener('click', () => setCustomZoom(currentZoom() / 1.25));
  els.zoomFit.addEventListener('click', () => {
    zoomMode = 'fit';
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
      zoomMode = 'fit';
      applyZoom();
    } else if (e.key === '1') {
      setCustomZoom(1);
    }
  });

  const ro = new ResizeObserver(() => {
    if (zoomMode === 'fit') applyZoom();
  });
  ro.observe(els.viewport);
}

function wireExportControls() {
  els.download.addEventListener('click', () => {
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = buildPngFilename({ host: meta?.host });
    document.body.appendChild(a);
    a.click();
    a.remove();
  });

  els.copy.addEventListener('click', async () => {
    const label = els.copy.textContent;
    try {
      const blob = await (await fetch(dataUrl)).blob();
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

async function init() {
  const params = new URLSearchParams(location.search);

  const errorCode = params.get('error');
  if (errorCode) {
    showMessage(USER_MESSAGES[errorCode] ?? USER_MESSAGES[ERR.INTERNAL]);
    return;
  }

  const captureId = params.get('id');
  if (!captureId) {
    showMessage(USER_MESSAGES[ERR.INTERNAL]);
    return;
  }

  let reply;
  try {
    reply = await chrome.runtime.sendMessage({ type: MSG.GET_CAPTURE, captureId });
  } catch (err) {
    console.error('[PageCapture preview] GET_CAPTURE failed:', err);
    reply = { ok: false, code: ERR.CAPTURE_UNAVAILABLE };
  }

  if (!reply?.ok) {
    showMessage(USER_MESSAGES[reply?.code] ?? USER_MESSAGES[ERR.CAPTURE_UNAVAILABLE], {
      detail: 'Capture id ' + captureId,
    });
    return;
  }

  wireZoomControls();
  wireExportControls();
  render(reply);
}

init();
