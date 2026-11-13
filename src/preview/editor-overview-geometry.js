// Pure geometry for the whole-page overview. No DOM, no canvas, no I/O.
//
// Vocabulary
//   stage      the presented document at the current zoom, as a box inside the
//              scroll content of the viewport (it can be smaller than the
//              viewport and centered, or larger in one or both axes; the
//              scroll content also carries padding around it).
//   thumb      the overview thumbnail's CSS box. It represents the whole stage.
//   track      the visible window onto the thumb. When the thumb is taller
//              than the track the thumb is panned proportionally with the
//              scroll position, so the indicator behaves exactly like the
//              thumb of a scrollbar whose track is the overview track.
//
// Every axis function takes plain numbers so the horizontal and vertical axes
// share one implementation. All sizes are CSS px unless a name says "source".

export const MIN_INDICATOR_SIZE = 6;

const clamp = (value, min, max) => (value < min ? min : value > max ? max : value);
const finite = (value, fallback = 0) => (Number.isFinite(value) ? value : fallback);

// ---- Thumbnail sizing -----------------------------------------------------

/**
 * Size of the thumbnail for a document.
 *
 * CSS size: fits maxCssWidth x maxCssHeight, never larger than the source.
 * Backing store: CSS size x min(dpr, maxDpr), never more than one backing pixel
 * per source pixel, then scaled down uniformly so width*height <= maxPixels.
 * Always at least 1x1.
 */
export function thumbnailSize({
  docWidth,
  docHeight,
  maxCssWidth,
  maxCssHeight,
  dpr = 1,
  maxDpr = 2,
  maxPixels = 4_000_000,
}) {
  const w = Math.max(1, finite(docWidth, 1));
  const h = Math.max(1, finite(docHeight, 1));
  const cssScale = Math.min(Math.max(0, maxCssWidth) / w, Math.max(0, maxCssHeight) / h, 1);
  const cssWidth = Math.max(1, Math.round(w * cssScale));
  const cssHeight = Math.max(1, Math.round(h * cssScale));

  let pixelScale = Math.min(Math.max(1, finite(dpr, 1)), maxDpr);
  pixelScale = Math.min(pixelScale, cssScale > 0 ? 1 / cssScale : 1);
  let pixelWidth = Math.max(1, Math.round(cssWidth * pixelScale));
  let pixelHeight = Math.max(1, Math.round(cssHeight * pixelScale));
  const area = pixelWidth * pixelHeight;
  if (area > maxPixels) {
    const shrink = Math.sqrt(maxPixels / area);
    pixelWidth = Math.max(1, Math.floor(pixelWidth * shrink));
    pixelHeight = Math.max(1, Math.floor(pixelHeight * shrink));
  }
  return { cssWidth, cssHeight, pixelWidth, pixelHeight };
}

// ---- Show / hide ----------------------------------------------------------

export const SHOW_RATIO = 2;
export const HIDE_RATIO = 1.5;

/**
 * Whether the overview should be visible. It shows when the stage is taller
 * than showRatio viewport heights and, once shown, stays until the stage drops
 * below hideRatio viewport heights. The gap is hysteresis: showing the panel
 * narrows the viewport, which at Fit zoom shrinks the stage, and without the
 * gap that would hide the panel again and flip-flop.
 */
export function overviewShouldShow({
  stageHeight,
  clientHeight,
  shown = false,
  showRatio = SHOW_RATIO,
  hideRatio = HIDE_RATIO,
}) {
  if (!(clientHeight > 0) || !(stageHeight > 0)) return false;
  return stageHeight > clientHeight * (shown ? hideRatio : showRatio);
}

// ---- Axis model -----------------------------------------------------------

/** How far the thumb may pan inside the track. Degenerate (indicator would not
 * move on a track that small): no pan. */
function effectivePanRange(thumb, track, scale, maxScroll) {
  const range = Math.max(0, thumb - Math.max(1, finite(track, thumb)));
  if (maxScroll > 0 && scale - range / maxScroll < scale * 0.05) return 0;
  return range;
}

/**
 * Indicator and pan for one axis.
 *
 *   scroll, client, scrollSize   viewport.scrollTop/clientHeight/scrollHeight
 *   stageStart, stageSize        stage offset inside the scroll content, and size
 *   thumbSize                    thumb CSS size on this axis
 *   trackSize                    visible track size on this axis (<= thumbSize pans)
 *
 * Returns, in thumb coordinates (0 = thumb start):
 *   start, size       the true (virtual) indicator, possibly extending past the
 *                     thumb when the viewport shows padding around the stage
 *   visibleStart/End  the same clipped to the thumb
 *   lo, hi            fraction of the stage in view, 0..1
 *   pan               how far the thumb is shifted toward its start inside the track
 *   maxScroll
 */
export function axisModel({ scroll, client, scrollSize, stageStart, stageSize, thumbSize, trackSize }) {
  const stage = Math.max(1, finite(stageSize, 1));
  const thumb = Math.max(1, finite(thumbSize, 1));
  const maxScroll = Math.max(0, finite(scrollSize) - finite(client));
  const s = clamp(finite(scroll), 0, maxScroll || finite(scroll));
  const scale = thumb / stage;
  const start = (s - finite(stageStart)) * scale;
  const size = finite(client) * scale;
  const lo = clamp((s - stageStart) / stage, 0, 1);
  const hi = clamp((s + client - stageStart) / stage, 0, 1);
  const panRange = effectivePanRange(thumb, trackSize, scale, maxScroll);
  const pan = maxScroll > 0 ? panRange * clamp(s / maxScroll, 0, 1) : 0;
  return {
    start,
    size,
    visibleStart: clamp(start, 0, thumb),
    visibleEnd: clamp(start + size, 0, thumb),
    lo,
    hi,
    pan,
    panRange,
    maxScroll,
    scale,
  };
}

/**
 * The indicator rectangle to draw on one axis, in thumb coordinates, with a
 * minimum size so a very small share of a very tall page stays grabbable. The
 * minimum grows the rectangle around its center and stays inside the thumb.
 */
export function drawnIndicator(model, thumbSize, minSize = MIN_INDICATOR_SIZE) {
  let a = model.visibleStart;
  let b = model.visibleEnd;
  if (b - a < minSize) {
    const center = (a + b) / 2;
    a = clamp(center - minSize / 2, 0, Math.max(0, thumbSize - minSize));
    b = Math.min(thumbSize, a + minSize);
  }
  return { start: a, size: Math.max(0, b - a) };
}

/**
 * Scroll value that places the virtual indicator's start at `desiredStart`
 * measured in TRACK coordinates (0 = track start, i.e. thumb coordinates minus
 * the pan). Because the pan itself depends on the scroll value, the mapping is
 * linear in scroll and is inverted in closed form:
 *
 *   trackStart(s) = (s - stageStart) * scale - panRange * s / maxScroll
 *
 * Result is clamped to [0, maxScroll].
 */
export function scrollForIndicatorStart({ desiredStart, client, scrollSize, stageStart, stageSize, thumbSize, trackSize }) {
  const stage = Math.max(1, finite(stageSize, 1));
  const thumb = Math.max(1, finite(thumbSize, 1));
  const maxScroll = Math.max(0, finite(scrollSize) - finite(client));
  if (maxScroll <= 0) return 0;
  const scale = thumb / stage;
  const panRange = effectivePanRange(thumb, trackSize, scale, maxScroll);
  const slope = scale - panRange / maxScroll;
  const scroll = (finite(desiredStart) + scale * finite(stageStart)) / slope;
  return clamp(scroll, 0, maxScroll);
}

/**
 * Indicator start in TRACK coordinates for a scroll value (what
 * scrollForIndicatorStart inverts). Uses the same degenerate-pan rule.
 */
export function indicatorStartInTrack({ scroll, client, scrollSize, stageStart, stageSize, thumbSize, trackSize }) {
  const stage = Math.max(1, finite(stageSize, 1));
  const thumb = Math.max(1, finite(thumbSize, 1));
  const maxScroll = Math.max(0, finite(scrollSize) - finite(client));
  const scale = thumb / stage;
  const panRange = effectivePanRange(thumb, trackSize, scale, maxScroll);
  const s = clamp(finite(scroll), 0, maxScroll);
  const pan = maxScroll > 0 ? panRange * (s / maxScroll) : 0;
  return (s - finite(stageStart)) * scale - pan;
}

/**
 * A click on the track: scroll so the indicator is centered on the pointer.
 * `pointer` is the pointer position along the axis in TRACK coordinates.
 */
export function scrollForTrackClick({ pointer, ...axis }) {
  const indicatorSize = (axis.client * axis.thumbSize) / Math.max(1, axis.stageSize);
  return scrollForIndicatorStart({ ...axis, desiredStart: pointer - indicatorSize / 2 });
}

/**
 * A drag: keep the point of the indicator that was grabbed under the pointer.
 * `grabOffset` is (pointer - indicatorStartInTrack) captured at pointerdown.
 */
export function scrollForDrag({ pointer, grabOffset, ...axis }) {
  return scrollForIndicatorStart({ ...axis, desiredStart: pointer - grabOffset });
}

/** Grab offset for a pointerdown on the indicator at `pointer` (track coords). */
export function grabOffsetFor({ pointer, ...axis }) {
  return pointer - indicatorStartInTrack(axis);
}

/** Grab offset used when a track click starts a drag: the indicator center. */
export function centerGrabOffset(axis) {
  return (axis.client * axis.thumbSize) / Math.max(1, axis.stageSize) / 2;
}

// ---- Keyboard -------------------------------------------------------------

/**
 * Next scroll value for a scrollbar key, or null when the key is not handled.
 * `horizontal` selects which arrow keys apply.
 */
export function scrollForKey({ key, scroll, client, scrollSize, horizontal = false }) {
  const maxScroll = Math.max(0, scrollSize - client);
  const line = Math.max(40, Math.round(client * 0.1));
  const page = Math.max(line, Math.round(client * 0.9));
  let next;
  switch (key) {
    case 'ArrowUp': if (horizontal) return null; next = scroll - line; break;
    case 'ArrowDown': if (horizontal) return null; next = scroll + line; break;
    case 'ArrowLeft': if (!horizontal) return null; next = scroll - line; break;
    case 'ArrowRight': if (!horizontal) return null; next = scroll + line; break;
    case 'PageUp': if (horizontal) return null; next = scroll - page; break;
    case 'PageDown': if (horizontal) return null; next = scroll + page; break;
    case 'Home': if (horizontal) return null; next = 0; break;
    case 'End': if (horizontal) return null; next = maxScroll; break;
    default: return null;
  }
  return clamp(next, 0, maxScroll);
}

// ---- Cues -----------------------------------------------------------------

/**
 * Position cue values for one axis: the range of the document in view in
 * source px and as a zoom-independent percentage.
 */
export function visibleRange(model, docSize) {
  const doc = Math.max(1, finite(docSize, 1));
  return {
    from: Math.round(model.lo * doc),
    to: Math.round(model.hi * doc),
    fromPercent: Math.round(model.lo * 100),
    toPercent: Math.round(model.hi * 100),
    fraction: model.hi - model.lo,
  };
}

// ---- Ruler ----------------------------------------------------------------

const NICE_STEPS = [100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000, 25000, 50000, 100000, 200000];

/**
 * Labelled ruler ticks along the thumb height. Picks the smallest "nice" step
 * (source px) whose labels are at least minLabelGap apart, and also reports a
 * minor step (a fifth of the major) when its marks are at least minMinorGap
 * apart. Ticks run from 0 to docHeight inclusive of 0.
 */
export function rulerTicks({ docHeight, thumbHeight, minLabelGap = 40, minMinorGap = 6 }) {
  const doc = Math.max(1, finite(docHeight, 1));
  const thumb = Math.max(1, finite(thumbHeight, 1));
  const pxPerUnit = thumb / doc;
  let step = NICE_STEPS[NICE_STEPS.length - 1];
  for (const candidate of NICE_STEPS) {
    if (candidate * pxPerUnit >= minLabelGap) { step = candidate; break; }
  }
  const ticks = [];
  for (let value = 0; value <= doc && ticks.length < 500; value += step) {
    ticks.push({ value, y: value * pxPerUnit });
  }
  const minorStep = step / 5;
  const minor = minorStep * pxPerUnit >= minMinorGap ? minorStep : null;
  return { step, minorStep: minor, minorSpacing: minor ? minor * pxPerUnit : null, ticks };
}
