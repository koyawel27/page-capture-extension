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
  };

  const SETTLE_STABILITY_TIMEOUT_MS = 400; // max wait for scroll position to stabilize
  const EXTRA_SETTLE_MS = 120; // grace for lazy content / repaint after stability
  const FRAME_TIMEOUT_MS = 300; // rAF fallback when the tab is backgrounded (rAF pauses)

  /** @type {{x:number,y:number,html:{v:string,p:string}|null,body:{v:string,p:string}|null}|null} */
  let savedState = null;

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
      default:
        return false; // not addressed to us
    }
  });

  window.__pageCaptureBridgeInstalled = true;
})();
