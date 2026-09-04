// Content bridge for PageCapture. Injected on demand by the service worker
// (chrome.scripting.executeScript) into the top frame of the tab being captured.
//
// Responsibilities (see CAPTURE_ENGINE_SPEC.md):
//   - measure the page
//   - preserve page state before capture (scroll position, inline scroll-behavior)
//   - force instant scrolling (CSS smooth scrolling breaks segment math)
//   - scroll to requested positions and report the ACTUAL position after settle
//   - restore the saved state afterwards
//
// Self-contained on purpose: classic content scripts cannot import ES modules
// (DECISIONS.md D003). The PC_* strings mirror src/shared/messages.js — keep in sync.

(() => {
  'use strict';

  if (window.__pageCaptureBridgeInstalled) return; // already injected (re-capture without navigation)

  const MSG = {
    PC_PING: 'PC_PING',
    PC_PREPARE: 'PC_PREPARE',
    PC_SCROLL_TO: 'PC_SCROLL_TO',
    PC_RESTORE: 'PC_RESTORE',
    PC_AREA_SELECT: 'PC_AREA_SELECT',
    PC_AREA_CANCEL: 'PC_AREA_CANCEL',
    PC_AREA_DONE: 'PC_AREA_DONE',
    PC_AREA_CANCELLED: 'PC_AREA_CANCELLED',
  };

  const SETTLE_STABILITY_TIMEOUT_MS = 400; // max wait for scroll position to stabilize
  const EXTRA_SETTLE_MS = 120; // grace for lazy content / repaint after stability
  const FRAME_TIMEOUT_MS = 300; // rAF fallback when the tab is backgrounded (rAF pauses)

  /** @type {{x:number,y:number,html:{v:string,p:string}|null,body:{v:string,p:string}|null}|null} */
  let savedState = null;
  let areaSelection = null;
  const AREA_MIN_SIZE_CSS = 8;
  const AREA_STATE = Object.freeze({ IDLE: 'idle', DRAWING: 'drawing', ADJUSTING: 'adjusting', CONFIRMING: 'confirming' });
  const AREA_HANDLES = Object.freeze(['top-left', 'top', 'top-right', 'right', 'bottom-right', 'bottom', 'bottom-left', 'left']);

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function nextFrame() {
    // requestAnimationFrame never fires in a backgrounded tab — race it with a timer.
    return new Promise((resolve) => {
      let done = false;
      const raf = requestAnimationFrame(() => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          resolve();
        }
      });
      const timer = setTimeout(() => {
        if (!done) {
          done = true;
          cancelAnimationFrame(raf);
          resolve();
        }
      }, FRAME_TIMEOUT_MS);
    });
  }

  function readMetrics() {
    const doc = document.scrollingElement || document.documentElement;
    const root = document.documentElement;
    const body = document.body;
    const pageWidth = Math.max(doc.scrollWidth, doc.clientWidth, body ? body.scrollWidth : 0);
    const pageHeight = Math.max(doc.scrollHeight, doc.clientHeight, body ? body.scrollHeight : 0);
    const viewportWidth = window.innerWidth;
    const contentViewportWidth = root?.clientWidth || viewportWidth;
    // CSSOM View includes a left-side scrollbar in clientLeft. Subtract an
    // author-provided root border so the stitcher trims only native gutter pixels.
    const rootBorderLeft = root ? Number.parseFloat(getComputedStyle(root).borderLeftWidth) || 0 : 0;
    const scrollbarGutterWidth = Math.max(0, viewportWidth - contentViewportWidth);
    const contentViewportLeft = Math.min(
      scrollbarGutterWidth,
      Math.max(0, (root?.clientLeft || 0) - rootBorderLeft),
    );
    return {
      pageWidth,
      pageHeight,
      viewportWidth,
      viewportHeight: window.innerHeight,
      contentViewportWidth,
      contentViewportLeft,
      visualViewportWidth: window.visualViewport?.width ?? null,
      scrollX: window.scrollX,
      scrollY: window.scrollY,
    };
  }

  function sameSelectionGeometry(a, b) {
    return ['viewportWidth', 'viewportHeight', 'contentViewportWidth', 'contentViewportLeft', 'scrollX', 'scrollY']
      .every((key) => Math.abs(Number(a?.[key] ?? 0) - Number(b?.[key] ?? 0)) <= 0.5);
  }

  function normalizeAreaSelection(start, end, metrics) {
    if (![start?.x, start?.y, end?.x, end?.y].every(Number.isFinite)) return null;
    const leftBound = Math.max(0, metrics.contentViewportLeft || 0);
    const rightBound = leftBound + Math.max(0, metrics.contentViewportWidth || 0);
    const bottomBound = Math.max(0, metrics.viewportHeight || 0);
    const left = Math.min(rightBound, Math.max(leftBound, Math.min(start.x, end.x)));
    const top = Math.min(bottomBound, Math.max(0, Math.min(start.y, end.y)));
    const right = Math.min(rightBound, Math.max(leftBound, Math.max(start.x, end.x)));
    const bottom = Math.min(bottomBound, Math.max(0, Math.max(start.y, end.y)));
    const width = right - left;
    const height = bottom - top;
    return width >= AREA_MIN_SIZE_CSS && height >= AREA_MIN_SIZE_CSS ? { x: left, y: top, width, height } : null;
  }

  function moveAreaSelection(rect, delta, metrics) {
    const leftBound = Math.max(0, metrics.contentViewportLeft || 0);
    const rightBound = leftBound + Math.max(0, metrics.contentViewportWidth || 0);
    const bottomBound = Math.max(0, metrics.viewportHeight || 0);
    return {
      x: Math.min(rightBound - rect.width, Math.max(leftBound, rect.x + delta.x)),
      y: Math.min(bottomBound - rect.height, Math.max(0, rect.y + delta.y)),
      width: rect.width,
      height: rect.height,
    };
  }

  function resizeAreaSelection(rect, handle, point, metrics) {
    const leftBound = Math.max(0, metrics.contentViewportLeft || 0);
    const rightBound = leftBound + Math.max(0, metrics.contentViewportWidth || 0);
    const bottomBound = Math.max(0, metrics.viewportHeight || 0);
    let left = rect.x; let top = rect.y; let right = rect.x + rect.width; let bottom = rect.y + rect.height;
    if (handle.includes('left')) left = Math.min(right - AREA_MIN_SIZE_CSS, Math.max(leftBound, point.x));
    if (handle.includes('right')) right = Math.max(left + AREA_MIN_SIZE_CSS, Math.min(rightBound, point.x));
    if (handle.includes('top')) top = Math.min(bottom - AREA_MIN_SIZE_CSS, Math.max(0, point.y));
    if (handle.includes('bottom')) bottom = Math.max(top + AREA_MIN_SIZE_CSS, Math.min(bottomBound, point.y));
    return { x: left, y: top, width: right - left, height: bottom - top };
  }

  function reportAreaMessage(payload) {
    // A completion/cancel message wakes a suspended MV3 service worker. It is
    // intentionally fire-and-forget: the overlay is already cleaned either way.
    try { chrome.runtime.sendMessage(payload).catch(() => {}); } catch { /* document is unloading */ }
  }

  function cleanupAreaSelection() {
    const state = areaSelection;
    if (!state) return;
    areaSelection = null;
    state.overlay.remove();
    window.removeEventListener('keydown', state.onKeyDown, true);
    window.removeEventListener('scroll', state.onScroll, true);
    window.removeEventListener('resize', state.onResize, true);
    document.removeEventListener('selectionstart', state.onSelectionStart, true);
    document.removeEventListener('dragstart', state.onDragStart, true);
  }

  function cancelAreaSelection(reason, notify = true) {
    const state = areaSelection;
    if (!state) return;
    const sessionId = state.sessionId;
    cleanupAreaSelection();
    if (notify) reportAreaMessage({ type: MSG.PC_AREA_CANCELLED, sessionId, reason });
  }

  async function finishAreaSelection(selection) {
    const state = areaSelection;
    if (!state) return;
    const { sessionId, metrics } = state;
    cleanupAreaSelection(); // remove every visual before the next paint
    await nextFrame();
    await nextFrame(); // two presentation opportunities, not an arbitrary delay
    if (!sameSelectionGeometry(metrics, readMetrics())) {
      reportAreaMessage({ type: MSG.PC_AREA_CANCELLED, sessionId, reason: 'geometry-changed' });
      return;
    }
    reportAreaMessage({ type: MSG.PC_AREA_DONE, sessionId, selection, geometry: metrics });
  }

  function startAreaSelection(sessionId) {
    cancelAreaSelection('replaced', false);
    const metrics = readMetrics();
    if (!(metrics.viewportWidth > 0 && metrics.viewportHeight > 0 && metrics.contentViewportWidth > 0)) {
      throw new Error('invalid viewport geometry');
    }
    const overlay = document.createElement('div');
    overlay.dataset.pagecaptureAreaOverlay = 'true';
    overlay.setAttribute('role', 'presentation');
    overlay.setAttribute('aria-label', 'Drag to capture an area. Press Escape to cancel.');
    Object.assign(overlay.style, {
      position: 'fixed', inset: '0', zIndex: '2147483647', cursor: 'crosshair',
      background: 'rgba(15, 23, 42, 0.38)', touchAction: 'none', userSelect: 'none',
    });
    const selectionBox = document.createElement('div');
    Object.assign(selectionBox.style, {
      position: 'absolute', display: 'none', border: '2px solid #ffffff',
      boxShadow: '0 0 0 1px #4f46e5, 0 0 0 99999px rgba(15, 23, 42, 0.38)',
      pointerEvents: 'none',
    });
    for (const handle of AREA_HANDLES) {
      const grip = document.createElement('span');
      grip.dataset.areaHandle = handle;
      Object.assign(grip.style, {
        position: 'absolute', width: '11px', height: '11px', borderRadius: '2px',
        background: '#ffffff', border: '2px solid #4f46e5', boxSizing: 'border-box',
        pointerEvents: 'none', zIndex: '1',
      });
      const pos = {
        'top-left': ['-6px', '-6px'], top: ['calc(50% - 5px)', '-6px'], 'top-right': ['calc(100% - 5px)', '-6px'],
        right: ['calc(100% - 5px)', 'calc(50% - 5px)'], 'bottom-right': ['calc(100% - 5px)', 'calc(100% - 5px)'],
        bottom: ['calc(50% - 5px)', 'calc(100% - 5px)'], 'bottom-left': ['-6px', 'calc(100% - 5px)'], left: ['-6px', 'calc(50% - 5px)'],
      }[handle];
      grip.style.left = pos[0]; grip.style.top = pos[1];
      selectionBox.append(grip);
    }
    const hint = document.createElement('div');
    hint.textContent = 'Drag to capture an area · Esc to cancel';
    Object.assign(hint.style, {
      position: 'fixed', left: '50%', top: '18px', transform: 'translateX(-50%)',
      padding: '7px 10px', borderRadius: '6px', background: 'rgba(15,23,42,.88)',
      color: '#fff', font: '13px/1.2 system-ui, sans-serif', pointerEvents: 'none',
    });
    const captureButton = document.createElement('button');
    captureButton.type = 'button';
    captureButton.textContent = 'Capture';
    Object.assign(captureButton.style, {
      position: 'fixed', display: 'none', zIndex: '2', padding: '7px 11px', border: '0', borderRadius: '6px',
      background: '#4f46e5', color: '#fff', font: '600 13px/1 system-ui, sans-serif', cursor: 'pointer', pointerEvents: 'auto',
    });
    overlay.append(selectionBox, hint, captureButton);
    (document.documentElement || document.body).append(overlay);

    const point = (event) => ({ x: event.clientX, y: event.clientY });
    const show = (rect, adjusting = false) => {
      if (!rect) { selectionBox.style.display = 'none'; captureButton.style.display = 'none'; overlay.style.background = 'rgba(15, 23, 42, 0.38)'; return; }
      overlay.style.background = 'transparent'; // box-shadow supplies the outside dim; interior stays clear
      selectionBox.style.display = 'block';
      selectionBox.style.left = `${rect.x}px`; selectionBox.style.top = `${rect.y}px`;
      selectionBox.style.width = `${rect.width}px`; selectionBox.style.height = `${rect.height}px`;
      for (const grip of selectionBox.children) grip.style.display = adjusting ? 'block' : 'none';
      captureButton.style.display = adjusting ? 'block' : 'none';
      if (adjusting) {
        const y = rect.y + rect.height + 10 + 34 <= metrics.viewportHeight ? rect.y + rect.height + 10 : Math.max(8, rect.y - 42);
        captureButton.style.left = `${Math.max(8, Math.min(metrics.viewportWidth - 82, rect.x + rect.width - 82))}px`;
        captureButton.style.top = `${y}px`;
      }
    };
    const state = {
      sessionId, metrics, overlay, state: AREA_STATE.IDLE, rect: null, interaction: null,
      onKeyDown: (event) => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancelAreaSelection('escape'); return; }
        if (event.key === 'Enter' && state.state === AREA_STATE.ADJUSTING) { event.preventDefault(); event.stopPropagation(); confirm(); return; }
        if ([' ', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End'].includes(event.key)) {
          event.preventDefault(); event.stopPropagation();
        }
      },
      onScroll: () => cancelAreaSelection('scroll-changed'),
      onResize: () => cancelAreaSelection('viewport-resized'),
      onSelectionStart: (event) => event.preventDefault(),
      onDragStart: (event) => event.preventDefault(),
    };
    areaSelection = state;
    const hitHandle = (point) => {
      if (!state.rect) return null;
      const x = state.rect.x; const y = state.rect.y; const r = x + state.rect.width; const b = y + state.rect.height;
      const hits = { 'top-left': [x, y], top: [(x + r) / 2, y], 'top-right': [r, y], right: [r, (y + b) / 2], 'bottom-right': [r, b], bottom: [(x + r) / 2, b], 'bottom-left': [x, b], left: [x, (y + b) / 2] };
      return AREA_HANDLES.find((handle) => Math.abs(point.x - hits[handle][0]) <= 10 && Math.abs(point.y - hits[handle][1]) <= 10) || null;
    };
    const cursorFor = (handle) => ({ top: 'ns-resize', bottom: 'ns-resize', left: 'ew-resize', right: 'ew-resize', 'top-left': 'nwse-resize', 'bottom-right': 'nwse-resize', 'top-right': 'nesw-resize', 'bottom-left': 'nesw-resize' })[handle] || 'move';
    const confirm = () => {
      if (state.state !== AREA_STATE.ADJUSTING || !state.rect) return;
      state.state = AREA_STATE.CONFIRMING;
      finishAreaSelection(state.rect);
    };
    captureButton.addEventListener('pointerdown', (event) => event.stopPropagation());
    captureButton.addEventListener('click', (event) => { event.preventDefault(); event.stopPropagation(); confirm(); });
    overlay.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      const current = point(event);
      if (state.state === AREA_STATE.IDLE) {
        state.state = AREA_STATE.DRAWING;
        state.interaction = { kind: 'draw', start: current };
      } else if (state.state === AREA_STATE.ADJUSTING) {
        const handle = hitHandle(current);
        if (handle) state.interaction = { kind: 'resize', handle, initialRect: state.rect };
        else if (current.x >= state.rect.x && current.x <= state.rect.x + state.rect.width && current.y >= state.rect.y && current.y <= state.rect.y + state.rect.height) state.interaction = { kind: 'move', start: current, initialRect: state.rect };
        else return;
      } else return;
      // Real pointer input always has an active id; tolerate synthetic/browser
      // edge cases without leaving the selection UI stuck.
      try { overlay.setPointerCapture(event.pointerId); } catch { /* pointer capture unavailable */ }
      if (state.interaction.kind === 'draw') show(normalizeAreaSelection(current, current, metrics));
    });
    overlay.addEventListener('pointermove', (event) => {
      const current = point(event);
      if (!state.interaction) {
        if (state.state === AREA_STATE.ADJUSTING && state.rect) overlay.style.cursor = cursorFor(hitHandle(current));
        return;
      }
      event.preventDefault();
      if (state.interaction.kind === 'draw') show(normalizeAreaSelection(state.interaction.start, current, metrics));
      else if (state.interaction.kind === 'move') { state.rect = moveAreaSelection(state.interaction.initialRect, { x: current.x - state.interaction.start.x, y: current.y - state.interaction.start.y }, metrics); show(state.rect, true); }
      else { state.rect = resizeAreaSelection(state.interaction.initialRect, state.interaction.handle, current, metrics); show(state.rect, true); }
    });
    overlay.addEventListener('pointerup', (event) => {
      if (!state.interaction) return;
      event.preventDefault();
      if (state.interaction.kind === 'draw') {
        const selection = normalizeAreaSelection(state.interaction.start, point(event), metrics);
        if (selection) { state.rect = selection; state.state = AREA_STATE.ADJUSTING; hint.textContent = 'Adjust selection · Enter to capture · Esc to cancel'; show(selection, true); }
        else show(null); // tiny gestures remain in initial drawing mode for another try
      }
      state.interaction = null;
    });
    overlay.addEventListener('pointercancel', () => { state.interaction = null; if (state.state === AREA_STATE.DRAWING) show(null); });
    overlay.addEventListener('wheel', (event) => event.preventDefault(), { passive: false });
    overlay.addEventListener('touchmove', (event) => event.preventDefault(), { passive: false });
    overlay.addEventListener('contextmenu', (event) => { event.preventDefault(); cancelAreaSelection('contextmenu'); });
    window.addEventListener('keydown', state.onKeyDown, true);
    window.addEventListener('scroll', state.onScroll, true);
    window.addEventListener('resize', state.onResize, true);
    document.addEventListener('selectionstart', state.onSelectionStart, true);
    document.addEventListener('dragstart', state.onDragStart, true);
    return metrics;
  }

  function saveInlineStyle(el, prop) {
    if (!el || !el.style) return null;
    return { v: el.style.getPropertyValue(prop), p: el.style.getPropertyPriority(prop) };
  }

  function restoreInlineStyle(el, prop, state) {
    if (!el || !el.style || !state) return;
    el.style.removeProperty(prop); // drops our forced value regardless of priority
    if (state.v) el.style.setProperty(prop, state.v, state.p || undefined);
  }

  async function restoreScrolledState() {
    if (!savedState) return;
    const { x, y, html, body } = savedState;
    try {
      window.scrollTo(x, y);
      await nextFrame();
    } finally {
      restoreInlineStyle(document.documentElement, 'scroll-behavior', html);
      restoreInlineStyle(document.body, 'scroll-behavior', body);
      savedState = null;
    }
  }

  async function prepare() {
    // If a previous job left state behind (worker died mid-capture), put it back first
    // so we do not bake a foreign scroll position into the new "original" state.
    if (savedState) await restoreScrolledState();

    const html = document.documentElement;
    const body = document.body;
    savedState = {
      x: window.scrollX,
      y: window.scrollY,
      html: saveInlineStyle(html, 'scroll-behavior'),
      body: saveInlineStyle(body, 'scroll-behavior'),
    };
    // 'important' so page stylesheets (html { scroll-behavior: smooth }) cannot win.
    html?.style?.setProperty('scroll-behavior', 'auto', 'important');
    body?.style?.setProperty('scroll-behavior', 'auto', 'important');
    return readMetrics();
  }

  async function waitForScrollSettle() {
    const deadline = Date.now() + SETTLE_STABILITY_TIMEOUT_MS;
    let last = window.scrollY;
    while (Date.now() < deadline) {
      await nextFrame();
      const current = window.scrollY;
      if (current === last) break; // position stable across a frame
      last = current;
    }
    await nextFrame(); // two presented frames after stability before the capture
    await nextFrame();
    await sleep(EXTRA_SETTLE_MS); // let lazy images / async layout begin
  }

  async function scrollToTarget(y) {
    window.scrollTo(0, y);
    await waitForScrollSettle();
    const metrics = readMetrics();
    return {
      actualY: window.scrollY, // the truth the stitcher must use (browser clamps at max scroll)
      pageHeight: metrics.pageHeight,
      viewportWidth: metrics.viewportWidth,
      viewportHeight: metrics.viewportHeight,
    };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    switch (msg?.type) {
      case MSG.PC_PING:
        sendResponse({ ok: true, metrics: readMetrics() });
        return false;
      case MSG.PC_PREPARE:
        prepare()
          .then((metrics) => sendResponse({ ok: true, metrics }))
          .catch((err) => sendResponse({ ok: false, error: String(err?.message ?? err) }));
        return true; // async response
      case MSG.PC_SCROLL_TO:
        scrollToTarget(msg.y)
          .then((r) => sendResponse({ ok: true, ...r }))
          .catch((err) => sendResponse({ ok: false, error: String(err?.message ?? err) }));
        return true;
      case MSG.PC_RESTORE:
        restoreScrolledState()
          .then(() => sendResponse({ ok: true }))
          .catch((err) => sendResponse({ ok: false, error: String(err?.message ?? err) }));
        return true;
      case MSG.PC_AREA_SELECT:
        try {
          sendResponse({ ok: true, metrics: startAreaSelection(msg.sessionId) });
        } catch (err) {
          sendResponse({ ok: false, error: String(err?.message ?? err) });
        }
        return false;
      case MSG.PC_AREA_CANCEL:
        cancelAreaSelection('background-cancelled', false);
        sendResponse({ ok: true });
        return false;
      default:
        return false; // not addressed to us
    }
  });

  window.__pageCaptureBridgeInstalled = true;
})();
