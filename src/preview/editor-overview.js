// Whole-page overview for the screenshot editor.
//
// Navigation only. The module owns the children and the `hidden` state of its
// root element and observes the viewport; it never reads or changes the
// editor document, history, selection or tool state. Its only writes outside
// its own DOM are viewport.scrollLeft / viewport.scrollTop.
//
// Pixel source: the canvas returned by renderDocument(), which the editor
// produces through flattenEditorDocument (the export contract), so Blur,
// Pixelate and Redact are already applied. The module downsamples that canvas
// once into a bounded thumbnail and releases it. It never draws the source
// image or any other pixel source.
//
// Pointer move and scroll never touch a canvas: they only move the indicator
// (transform) and update text.

import {
  thumbnailSize,
  overviewShouldShow,
  axisModel,
  drawnIndicator,
  scrollForTrackClick,
  scrollForDrag,
  grabOffsetFor,
  centerGrabOffset,
  scrollForKey,
  visibleRange,
  rulerTicks,
} from './editor-overview-geometry.js';
import { createRevealGate } from './editor-overview-state.js';

// Layout constants shared with editor-overview.css (.overview-* selectors).
const RULER_WIDTH = 34;
const RULER_GAP = 4;
const MAX_CSS_HEIGHT = 6000;
const MAX_BACKING_PIXELS = 4_000_000;
const MAX_DPR = 2;
const INDICATOR_OUTSET = 2;
const FRAME_FALLBACK_MS = 100;
const MIN_VIEWPORT_MEDIA = '(min-width: 760px)';

export const OVERVIEW_DEFAULTS = Object.freeze({
  /** Trailing debounce after documentChanged(), ms. */
  debounceMs: 250,
  /** Above this many source pixels (width x height) no thumbnail is rendered (the
   *  flatten is synchronous: ~0.8 s blocked at 38 MP, ~2.5-3.5 s at 83-166 MP). */
  maxRenderPixels: 50_000_000,
  /** Show above this many viewport heights; once shown, hide below hideRatio. */
  showRatio: 2,
  hideRatio: 1.5,
  /** 'auto' (= 'single', falling back to 'halving') | 'halving' | 'bitmap' | 'single' */
  downsample: 'auto',
});

const numberFormat = new Intl.NumberFormat('en-US');
const fmt = (value) => numberFormat.format(Math.round(value));
/** Compact ruler label: 9,500 stays whole, 10,000 and above read 10k, 12.5k. */
const fmtTick = (value) => (value >= 10000 ? `${Math.round(value / 100) / 10}k`.replace('.0k', 'k') : fmt(value));

function makeCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function release(canvas) {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

/**
 * Downsample `source` into `dest` (already sized to the final pixel size) with
 * area-averaging quality. 'halving' draws repeated 2:1 reductions (each step
 * is an exact 2x2 average) and one final reduction; 'single' is one
 * drawImage with high-quality smoothing; 'bitmap' uses createImageBitmap's
 * resizer. Returns the method used.
 */
export async function downsampleCanvas(source, dest, method = 'halving') {
  const pw = dest.width;
  const ph = dest.height;
  const context = dest.getContext('2d');
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  if (method === 'bitmap' && typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(source, { resizeWidth: pw, resizeHeight: ph, resizeQuality: 'high' });
    context.clearRect(0, 0, pw, ph);
    context.drawImage(bitmap, 0, 0, pw, ph);
    bitmap.close?.();
    return 'bitmap';
  }
  if (method === 'single') {
    context.clearRect(0, 0, pw, ph);
    context.drawImage(source, 0, 0, source.width, source.height, 0, 0, pw, ph);
    return 'single';
  }
  let current = source;
  let cw = source.width;
  let ch = source.height;
  while (cw / 2 >= pw && ch / 2 >= ph) {
    const nw = Math.max(pw, Math.ceil(cw / 2));
    const nh = Math.max(ph, Math.ceil(ch / 2));
    const step = makeCanvas(nw, nh);
    const stepContext = step.getContext('2d');
    stepContext.imageSmoothingEnabled = true;
    stepContext.imageSmoothingQuality = 'high';
    stepContext.drawImage(current, 0, 0, cw, ch, 0, 0, nw, nh);
    if (current !== source) release(current);
    current = step;
    cw = nw;
    ch = nh;
  }
  context.clearRect(0, 0, pw, ph);
  context.drawImage(current, 0, 0, cw, ch, 0, 0, pw, ph);
  if (current !== source) release(current);
  return 'halving';
}

function el(tag, className, attributes) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (attributes) for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
}

export function createEditorOverview({
  root,
  viewport,
  stage,
  getDocumentSize,
  renderDocument,
  isAvailable,
  options = {},
}) {
  const config = { ...OVERVIEW_DEFAULTS, ...options };
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  // ---- DOM (owned) --------------------------------------------------------

  const title = el('span', 'overview-title');
  title.textContent = 'Whole page';
  const sizeLabel = el('span', 'overview-size');
  const head = el('div', 'overview-head');
  head.append(title, sizeLabel);

  const thumb = el('canvas', 'overview-thumb', { 'aria-hidden': 'true' });
  const placeholder = el('div', 'overview-placeholder', { 'aria-hidden': 'true' });
  const placeholderText = el('span', 'overview-placeholder-text');
  placeholder.append(placeholderText);
  const ruler = el('div', 'overview-ruler', { 'aria-hidden': 'true' });
  const indicator = el('div', 'overview-indicator', {
    role: 'scrollbar',
    tabindex: '0',
    'aria-label': 'Page position',
    'aria-orientation': 'vertical',
    'aria-valuemin': '0',
    'aria-valuemax': '100',
    'aria-valuenow': '0',
  });
  if (viewport.id) indicator.setAttribute('aria-controls', viewport.id);
  const map = el('div', 'overview-map');
  map.append(thumb, placeholder, ruler, indicator);
  const track = el('div', 'overview-track');
  track.append(map);

  const cueRange = el('span', 'overview-cue overview-cue-range');
  const cuePercent = el('span', 'overview-cue overview-cue-percent');
  const cueWidth = el('span', 'overview-cue overview-cue-width');
  const cues = el('div', 'overview-cues', { 'aria-hidden': 'true' });
  cues.append(cueRange, cuePercent, cueWidth);

  root.replaceChildren(head, track, cues);
  root.hidden = true;
  root.dataset.state = 'idle';

  // ---- State --------------------------------------------------------------

  let destroyed = false;
  let visible = false;
  // Reveal gate: pixels are shown only by a render for the CURRENT generation that
  // completes while no privacy hold is active (see editor-overview-state.js).
  const gate = createRevealGate();
  let thumbHasPixels = false;
  let inFlight = false;
  let rerun = false;
  let renderTimer = 0;
  let frame = 0;
  let frameTimer = 0;
  let layoutDirty = true;
  let drag = null;
  let lastStats = null;
  let lastDownsampleEnd = 0;
  const toggles = [];

  const layout = {
    stageLeft: 0, stageTop: 0, stageW: 0, stageH: 0,
    clientW: 0, clientH: 0, trackH: 0, trackW: 0,
    thumbW: 0, thumbH: 0, // current CSS size of the map
  };
  const applied = { // last values written to the DOM, to skip redundant writes
    pan: NaN, ix: NaN, iy: NaN, iw: NaN, ih: NaN, mapW: NaN, mapH: NaN,
    range: '', percent: '', width: '', now: NaN, text: '', size: '', tickKey: '',
  };

  const mediaQuery = typeof matchMedia === 'function' ? matchMedia(MIN_VIEWPORT_MEDIA) : null;

  // ---- Helpers ------------------------------------------------------------

  function docSize() {
    let size = null;
    try { size = getDocumentSize(); } catch { size = null; }
    if (!size || !(size.width > 0) || !(size.height > 0)) return null;
    return { width: size.width, height: size.height };
  }

  const sameSize = (a, b) => !!a && !!b && a.width === b.width && a.height === b.height;

  function setState(state, label = '') {
    root.dataset.state = state;
    placeholderText.textContent = label;
  }

  function showPlaceholder(label, state) {
    thumb.hidden = true;
    placeholder.hidden = false;
    setState(state, label);
  }

  // Drops the pixels themselves (canvas released, not merely covered) and shows
  // the neutral placeholder. O(1) DOM work, safe to call repeatedly.
  function clearThumbnail() {
    release(thumb);
    thumb.hidden = true;
    thumbHasPixels = false;
  }

  /** Outdated pixels disappear synchronously, in the calling task, before any paint. */
  function hideOutdated(label = 'Updating', state = 'updating') {
    clearThumbnail();
    placeholder.hidden = false;
    if (root.dataset.state !== state || placeholderText.textContent !== label) setState(state, label);
  }

  function readLayout() {
    const viewportRect = viewport.getBoundingClientRect();
    const stageRect = stage.getBoundingClientRect();
    layout.stageLeft = stageRect.left - viewportRect.left - viewport.clientLeft + viewport.scrollLeft;
    layout.stageTop = stageRect.top - viewportRect.top - viewport.clientTop + viewport.scrollTop;
    layout.stageW = stageRect.width;
    layout.stageH = stageRect.height;
    layout.clientW = viewport.clientWidth;
    layout.clientH = viewport.clientHeight;
  }

  function mediaAllows() {
    return !mediaQuery || mediaQuery.matches;
  }

  // ---- Visibility ---------------------------------------------------------

  function evaluateVisibility() {
    let available = false;
    try { available = !!isAvailable(); } catch { available = false; }
    const size = available ? docSize() : null;
    let want = !!size && mediaAllows()
      && overviewShouldShow({
        stageHeight: layout.stageH, clientHeight: layout.clientH, shown: visible,
        showRatio: config.showRatio, hideRatio: config.hideRatio,
      });
    if (want !== visible) {
      // Safety net against a layout feedback loop the hysteresis did not cover:
      // after 4 flips in one second, hold the current state.
      const t = now();
      while (toggles.length && t - toggles[0] > 1000) toggles.shift();
      if (toggles.length >= 4) want = visible;
      else toggles.push(t);
    }
    if (want === visible) return;
    visible = want;
    root.hidden = !visible;
    if (visible) {
      layoutDirty = true;
      if (!thumbHasPixels) hideOutdated();
      requestRender(0);
    } else {
      cancelRender();
      clearThumbnail();
      root.dataset.state = 'idle';
    }
  }

  // ---- Sizing the map -----------------------------------------------------

  function applyThumbSizing() {
    const size = docSize();
    if (!size) return null;
    layout.trackW = track.clientWidth;
    layout.trackH = track.clientHeight;
    const maxCssWidth = Math.max(24, layout.trackW - RULER_WIDTH - RULER_GAP);
    const t = thumbnailSize({
      docWidth: size.width,
      docHeight: size.height,
      maxCssWidth,
      maxCssHeight: MAX_CSS_HEIGHT,
      dpr: typeof devicePixelRatio === 'number' ? devicePixelRatio : 1,
      maxDpr: MAX_DPR,
      maxPixels: MAX_BACKING_PIXELS,
    });
    layout.thumbW = t.cssWidth;
    layout.thumbH = t.cssHeight;
    if (applied.mapW !== t.cssWidth || applied.mapH !== t.cssHeight) {
      const previousW = applied.mapW;
      const previousH = applied.mapH;
      applied.mapW = t.cssWidth;
      applied.mapH = t.cssHeight;
      map.style.width = `${t.cssWidth + RULER_GAP + RULER_WIDTH}px`;
      map.style.height = `${t.cssHeight}px`;
      thumb.style.width = `${t.cssWidth}px`;
      thumb.style.height = `${t.cssHeight}px`;
      placeholder.style.width = `${t.cssWidth}px`;
      placeholder.style.height = `${t.cssHeight}px`;
      // The thumbnail's pixels no longer match its box (panel width changed
      // without a document change): refresh it.
      if (thumbHasPixels && Number.isFinite(previousW) && (previousW !== t.cssWidth || previousH !== t.cssHeight)) {
        requestRender(config.debounceMs);
      }
    }
    return { size, t };
  }

  function buildRuler(size) {
    const ticks = rulerTicks({ docHeight: size.height, thumbHeight: layout.thumbH });
    const key = `${size.height}|${layout.thumbH}`;
    if (applied.tickKey === key) return;
    applied.tickKey = key;
    const fragment = document.createDocumentFragment();
    for (const tick of ticks.ticks) {
      const label = el('span', 'overview-tick');
      label.style.top = `${tick.y}px`;
      label.textContent = fmtTick(tick.value);
      fragment.append(label);
    }
    ruler.replaceChildren(fragment);
    ruler.style.left = `${layout.thumbW + RULER_GAP}px`;
    ruler.style.width = `${RULER_WIDTH}px`;
    if (ticks.minorSpacing) ruler.style.setProperty('--overview-minor', `${ticks.minorSpacing}px`);
    else ruler.style.removeProperty('--overview-minor');
    ruler.toggleAttribute('data-minor', !!ticks.minorSpacing);
  }

  // ---- Per-frame update (no canvas work) ------------------------------------

  function axisInputs() {
    const sw = viewport.scrollWidth;
    const sh = viewport.scrollHeight;
    return {
      v: {
        scroll: viewport.scrollTop, client: layout.clientH, scrollSize: sh,
        stageStart: layout.stageTop, stageSize: layout.stageH,
        thumbSize: layout.thumbH, trackSize: layout.trackH,
      },
      h: {
        scroll: viewport.scrollLeft, client: layout.clientW, scrollSize: sw,
        stageStart: layout.stageLeft, stageSize: layout.stageW,
        thumbSize: layout.thumbW, trackSize: layout.thumbW,
      },
    };
  }

  function updateIndicator() {
    const size = docSize();
    if (!size || !(layout.thumbH > 0)) return;
    const { v, h } = axisInputs();
    const vm = axisModel(v);
    const hm = axisModel(h);
    const dv = drawnIndicator(vm, layout.thumbH);
    const dh = drawnIndicator(hm, layout.thumbW);

    const pan = Math.round(vm.pan);
    if (pan !== applied.pan) {
      applied.pan = pan;
      map.style.transform = pan ? `translate3d(0, ${-pan}px, 0)` : '';
    }
    const fullWidth = dh.size >= layout.thumbW - 0.5;
    const outset = fullWidth ? INDICATOR_OUTSET : 0;
    const ix = Math.round((dh.start - outset) * 2) / 2;
    const iy = Math.round(dv.start * 2) / 2;
    const iw = Math.round((dh.size + outset * 2) * 2) / 2;
    const ih = Math.round(dv.size * 2) / 2;
    if (ix !== applied.ix || iy !== applied.iy) {
      applied.ix = ix;
      applied.iy = iy;
      indicator.style.transform = `translate3d(${ix}px, ${iy}px, 0)`;
    }
    if (iw !== applied.iw) { applied.iw = iw; indicator.style.width = `${iw}px`; }
    if (ih !== applied.ih) { applied.ih = ih; indicator.style.height = `${ih}px`; }

    const range = visibleRange(vm, size.height);
    const rangeText = `${fmt(range.from)}–${fmt(range.to)} px`;
    if (rangeText !== applied.range) { applied.range = rangeText; cueRange.textContent = rangeText; }
    const percentText = `${range.fromPercent}–${range.toPercent}% of page`;
    if (percentText !== applied.percent) { applied.percent = percentText; cuePercent.textContent = percentText; }

    const xr = visibleRange(hm, size.width);
    const widthText = xr.fraction < 0.995 ? `Width ${fmt(xr.from)}–${fmt(xr.to)} px` : '';
    if (widthText !== applied.width) { applied.width = widthText; cueWidth.textContent = widthText; cueWidth.hidden = !widthText; }

    const sizeText = `${fmt(size.height)} px`;
    if (sizeText !== applied.size) { applied.size = sizeText; sizeLabel.textContent = sizeText; }

    const valueNow = vm.maxScroll > 0 ? Math.round((v.scroll / vm.maxScroll) * 100) : 0;
    const valueText = `Viewing ${fmt(range.from)} to ${fmt(range.to)} of ${fmt(size.height)} pixels, ${range.fromPercent} to ${range.toPercent} percent of the page`;
    if (valueNow !== applied.now) { applied.now = valueNow; indicator.setAttribute('aria-valuenow', String(valueNow)); }
    if (valueText !== applied.text) { applied.text = valueText; indicator.setAttribute('aria-valuetext', valueText); }
  }

  function runFrame() {
    if (frame) cancelAnimationFrame(frame);
    clearTimeout(frameTimer);
    frame = 0;
    frameTimer = 0;
    if (destroyed) return;
    if (layoutDirty) {
      layoutDirty = false;
      readLayout();
      evaluateVisibility();
    }
    if (!visible) return;
    const sized = applyThumbSizing();
    if (!sized) return;
    buildRuler(sized.size);
    updateIndicator();
  }

  function scheduleFrame(dirty = false) {
    if (dirty) layoutDirty = true;
    if (frame || destroyed) return;
    frame = requestAnimationFrame(runFrame);
    // requestAnimationFrame never fires in a hidden document (background tab,
    // headless harness page); a short timer keeps the panel correct there.
    frameTimer = setTimeout(runFrame, FRAME_FALLBACK_MS);
  }

  // ---- Thumbnail pipeline -----------------------------------------------------

  function cancelRender() {
    clearTimeout(renderTimer);
    renderTimer = 0;
    rerun = false;
  }

  function requestRender(delay) {
    if (destroyed || !visible || gate.held) return;
    clearTimeout(renderTimer);
    renderTimer = setTimeout(startRender, delay);
  }

  function startRender() {
    renderTimer = 0;
    if (destroyed || !visible || gate.held) return;
    if (inFlight) { rerun = true; return; }
    renderThumbnail();
  }

  async function renderThumbnail() {
    const token = gate.start();
    if (token === null) return;
    inFlight = true;
    let source = null;
    try {
      const size = docSize();
      if (!size) return;
      if (size.width * size.height > config.maxRenderPixels) {
        if (!gate.canReveal(token)) return;
        clearThumbnail();
        showPlaceholder('Overview paused for a very large page', 'paused');
        return;
      }
      const t0 = now();
      source = await renderDocument();
      const t1 = now();
      if (destroyed || !gate.canReveal(token)) return; // obsolete or held: never reveal
      if (!source || !(source.width > 0) || !(source.height > 0)) throw new Error('empty render');
      const current = docSize();
      if (!sameSize(current, size)) { requestRender(config.debounceMs); return; }
      if (!visible) return;

      const sized = applyThumbSizing();
      if (!sized) return;
      const { t } = sized;
      const method = config.downsample === 'auto' ? 'single' : config.downsample;
      const staging = makeCanvas(t.pixelWidth, t.pixelHeight);
      let usedMethod;
      try {
        try {
          usedMethod = await downsampleCanvas(source, staging, method);
        } catch (error) {
          // A browser that cannot do the fast path: fall back to exact 2:1 halving.
          if (method === 'halving') throw error;
          usedMethod = await downsampleCanvas(source, staging, 'halving');
        }
        // Force the deferred raster now so the thumbnail is really ready (and the
        // timings are honest) before it is swapped in.
        staging.getContext('2d').getImageData(0, 0, 1, 1);
        const t2 = now();
        if (destroyed || !gate.canReveal(token) || !visible) return;
        // Swap into the visible canvas in one synchronous block (no empty frame).
        thumb.width = t.pixelWidth;
        thumb.height = t.pixelHeight;
        thumb.getContext('2d').drawImage(staging, 0, 0);
        lastDownsampleEnd = t2;
      } finally {
        release(staging);
      }
      const t2 = lastDownsampleEnd;
      // Final check in the same task as the reveal: nothing may have invalidated
      // or held since the swap above (the swap itself is synchronous, so this is
      // belt and braces).
      if (!gate.reveal(token)) { clearThumbnail(); return; }
      thumbHasPixels = true;
      thumb.hidden = false;
      placeholder.hidden = true;
      setState('ready');
      lastStats = {
        renderMs: t1 - t0,
        downsampleMs: t2 - t1,
        totalMs: t2 - t0,
        sourceWidth: source.width,
        sourceHeight: source.height,
        pixelWidth: t.pixelWidth,
        pixelHeight: t.pixelHeight,
        method: usedMethod,
      };
      scheduleFrame(true);
    } catch (error) {
      if (!destroyed && gate.canReveal(token)) {
        clearThumbnail();
        showPlaceholder('Overview unavailable', 'error');
      }
      lastStats = { error: String(error?.message ?? error) };
    } finally {
      if (source) release(source);
      inFlight = false;
      if (rerun && !destroyed) { rerun = false; requestRender(0); }
    }
  }

  // ---- Public API ---------------------------------------------------------------

  /**
   * Any change to the presented pixels (commit, undo, redo, crop, ...): the
   * pixels on screen are outdated NOW. Hide them synchronously (same task, no
   * dimming, no timer), then schedule a debounced render. A render already in
   * flight is obsolete (generation moved on) and can never reveal.
   */
  function invalidate() {
    if (destroyed) return;
    gate.invalidate();
    hideOutdated();
    scheduleFrame(true);
  }

  function documentChanged() {
    if (destroyed) return;
    invalidate();
    if (visible) requestRender(config.debounceMs);
  }

  /** A privacy-affecting gesture started: hide now and stay hidden until endHold() and a safe refresh. */
  function beginHold() {
    if (destroyed) return;
    cancelRender();
    gate.beginHold();
    hideOutdated();
  }

  /** Idempotent. Schedules the refresh of the committed document. */
  function endHold() {
    if (destroyed) return;
    if (gate.endHold() && visible) requestRender(config.debounceMs);
  }

  function viewChanged() {
    if (destroyed) return;
    scheduleFrame(true);
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    cancelRender();
    if (frame) cancelAnimationFrame(frame);
    clearTimeout(frameTimer);
    viewport.removeEventListener('scroll', onScroll);
    resizeObserver?.disconnect();
    mediaQuery?.removeEventListener?.('change', onMedia);
    track.removeEventListener('pointerdown', onPointerDown);
    track.removeEventListener('pointermove', onPointerMove);
    track.removeEventListener('pointerup', endDrag);
    track.removeEventListener('pointercancel', endDrag);
    track.removeEventListener('lostpointercapture', endDrag);
    indicator.removeEventListener('keydown', onKeyDown);
    release(thumb);
    root.replaceChildren();
    root.hidden = true;
    delete root.dataset.state;
  }

  function getState() {
    return {
      visible,
      state: root.dataset.state,
      held: gate.held,
      thumbnailShown: thumbHasPixels && !thumb.hidden,
      generation: gate.generation,
      revealedCurrent: gate.current,
      inFlight,
      thumbWidth: layout.thumbW,
      thumbHeight: layout.thumbH,
      thumbPixelWidth: thumb.width,
      thumbPixelHeight: thumb.height,
      stats: lastStats,
    };
  }

  // ---- Scroll + resize observation ------------------------------------------------

  function onScroll() { scheduleFrame(false); }
  viewport.addEventListener('scroll', onScroll, { passive: true });

  const resizeObserver = typeof ResizeObserver === 'function'
    ? new ResizeObserver(() => scheduleFrame(true))
    : null;
  resizeObserver?.observe(viewport);
  resizeObserver?.observe(stage);
  resizeObserver?.observe(root);

  function onMedia() { scheduleFrame(true); }
  mediaQuery?.addEventListener?.('change', onMedia);

  // ---- Pointer: click and drag only set scroll ----------------------------------------

  function pointerCoords(event) {
    const trackRect = track.getBoundingClientRect();
    const mapRect = map.getBoundingClientRect();
    return { y: event.clientY - trackRect.top, x: event.clientX - mapRect.left };
  }

  function scrollTo(x, y) {
    if (y != null && y !== viewport.scrollTop) viewport.scrollTop = y;
    if (x != null && x !== viewport.scrollLeft) viewport.scrollLeft = x;
    scheduleFrame(false);
  }

  function onPointerDown(event) {
    if (!visible || event.button !== 0 || event.isPrimary === false) return;
    event.preventDefault();
    readLayout();
    layout.trackH = track.clientHeight;
    const { v, h } = axisInputs();
    const { x, y } = pointerCoords(event);
    const onIndicator = indicator.contains(event.target);
    const canX = Math.max(0, h.scrollSize - h.client) > 0;
    let grabY;
    let grabX;
    if (onIndicator) {
      grabY = grabOffsetFor({ ...v, pointer: y });
      grabX = canX ? grabOffsetFor({ ...h, pointer: x }) : 0;
    } else {
      grabY = centerGrabOffset(v);
      grabX = centerGrabOffset(h);
      scrollTo(
        canX ? scrollForTrackClick({ ...h, pointer: x }) : null,
        scrollForTrackClick({ ...v, pointer: y }),
      );
    }
    drag = { id: event.pointerId, grabY, grabX, canX };
    try { track.setPointerCapture(event.pointerId); } catch { /* pointer already gone */ }
    root.classList.add('is-dragging');
    indicator.focus({ preventScroll: true });
  }

  function onPointerMove(event) {
    if (!drag || event.pointerId !== drag.id) return;
    const { v, h } = axisInputs();
    const { x, y } = pointerCoords(event);
    scrollTo(
      drag.canX ? scrollForDrag({ ...h, pointer: x, grabOffset: drag.grabX }) : null,
      scrollForDrag({ ...v, pointer: y, grabOffset: drag.grabY }),
    );
  }

  function endDrag(event) {
    if (!drag || (event && event.pointerId !== undefined && event.pointerId !== drag.id)) return;
    const id = drag.id;
    drag = null;
    root.classList.remove('is-dragging');
    try { if (track.hasPointerCapture?.(id)) track.releasePointerCapture(id); } catch { /* already released */ }
  }

  track.addEventListener('pointerdown', onPointerDown);
  track.addEventListener('pointermove', onPointerMove);
  track.addEventListener('pointerup', endDrag);
  track.addEventListener('pointercancel', endDrag);
  track.addEventListener('lostpointercapture', endDrag);

  // ---- Keyboard: scrollbar keys only, only while the indicator has focus -----------------

  function onKeyDown(event) {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const { v, h } = axisInputs();
    const vertical = scrollForKey({ key: event.key, scroll: v.scroll, client: v.client, scrollSize: v.scrollSize });
    if (vertical !== null) {
      event.preventDefault();
      event.stopPropagation();
      scrollTo(null, vertical);
      return;
    }
    const horizontal = scrollForKey({ key: event.key, scroll: h.scroll, client: h.client, scrollSize: h.scrollSize, horizontal: true });
    if (horizontal !== null && h.scrollSize > h.client) {
      event.preventDefault();
      event.stopPropagation();
      scrollTo(horizontal, null);
    }
  }
  indicator.addEventListener('keydown', onKeyDown);

  // Initial pass: nothing is shown until the editor reports a document.
  scheduleFrame(true);

  return { documentChanged, invalidate, beginHold, endHold, viewChanged, destroy, getState };
}
