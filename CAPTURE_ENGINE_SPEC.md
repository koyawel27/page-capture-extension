# CAPTURE_ENGINE_SPEC

This document describes the capture subsystem precisely enough to rebuild or
review it. Code: `src/background/capture-job.js` (orchestration),
`src/content/capture-bridge.js` (page-side), `src/background/stitcher.js` (pixels),
`src/shared/capture-plan.js` (pure math, unit-tested).

## Lifecycle

```
full page: reserve → validate → inject bridge → PC_PREPARE (save state, metrics)
        → [ scroll → settle → guard-checks → active-tab revalidate → captureVisibleTab ] × N
        → PC_RESTORE → stitch → cache → open preview → JOB_DONE

visible area: validate → inject bridge → PC_PING (read-only metrics)
        → captureVisibleTab → optional geometry-derived output crop
        → cache → open preview → JOB_DONE
```

Any failure at any step jumps to: broadcast JOB_DONE (ok:false) + open preview
error view + attempt PC_RESTORE if the bridge was ever prepared.

## State preservation (content bridge)

Saved before scrolling:

- `window.scrollX`, `window.scrollY`
- inline `scroll-behavior` value + priority of `document.documentElement` and
  `document.body` (usually absent)

The bridge forces `scroll-behavior: auto` **with `important`** on both elements,
because page stylesheets (`html { scroll-behavior: smooth }`) animate programmatic
scrolls and break segment positioning. On restore: `scrollTo(savedX, savedY)`, then
remove the forced inline property and re-apply the saved inline value if there was
one. The bridge never mutates anything else — no overlays, no element hiding — so
the restoration surface is auditable (DECISIONS.md D012).

## Measurement

- `pageHeight/pageWidth = max(scrollingElement.scrollHeight/Width, clientHeight/Width, body.scrollHeight/Width)`
- `capture viewport = window.innerWidth/innerHeight` (`innerWidth` includes a
  rendered root scrollbar); `content viewport width =
  document.documentElement.clientWidth` (excludes that rendered scrollbar)
- `contentViewportLeft` is the left root scrollbar gutter, when present, inferred
  from `documentElement.clientLeft` less the root's CSS left border; it is normally
  0 on Windows LTR pages
- `visualViewport.width` is reported for diagnostics only. It can differ from the
  layout/content viewport during visual or pinch zoom, so it is not used to crop.
- `scrollingElement = document.scrollingElement || document.documentElement`

## Scroll calculations

For a static page of `H` CSS px with viewport height `V`:

- full-step targets: `0, V, 2V, …` while `y + V ≤ H` (segment at `y` covers `[y, y+V)`)
- if a remainder remains, one final segment at `maxScroll = H − V` (the browser
  clamps; overlapping pixels of the final segment overwrite earlier ones — by design,
  freshest pixels win)
- `H ≤ V` → single segment at 0

The runtime loop (`capture-job.js`) does not precompute this list; it iterates:

```
requestY = lastActualY === null ? 0 : min(lastActualY + V, maxScroll)
```

using the **actual** settled position (`actualY`) reported by the bridge after each
scroll. Termination conditions, checked at the top of each iteration:

1. coverage complete: `lastActualY + V ≥ pageHeight − 0.5`
2. segment cap (50): stop, mark `truncated: 'segment-cap'`
3. no forward progress (`actualY ≤ lastActualY + 0.5`): stop, mark
   `truncated: 'scroll-limited'` if content remains uncovered

`pageHeight` updates to the maximum reported so far, so pages that grow while
scrolled (lazy load, infinite scroll) are followed. Pages that **shrink** keep the
larger height for the coverage check (conservative: may over-report truncation,
never produces gaps).

## Settle handshake (why actualY matters)

`PC_SCROLL_TO {y}` → bridge: `window.scrollTo(0, y)` → wait for the scroll position
to be stable across a frame (deadline 400 ms, rAF raced against a 300 ms timer so
backgrounded tabs cannot hang it) → two more presented frames → 120 ms grace for
lazy content → reply `{actualY, pageHeight, viewportWidth, viewportHeight}`.

`captureVisibleTab` captures the compositor's presented frame, so the settle wait
is what prevents "captured the previous position" defects.

## Guard checks (per segment, before capture)

- the originating tab is freshly re-fetched and active in its window immediately
  before every real `captureVisibleTab` call, including retries after pacing or
  quota backoff (`TAB_NOT_ACTIVE` / `PAGE_UNLOADED`)
- viewport dimensions unchanged within 1 px (`WINDOW_RESIZED` — mismatched segment
  sizes cannot be stitched)
- pacing: ≥ 600 ms since the last successful capture (Chrome quota: 2 calls/s),
  quota errors retried twice with 1.2 s / 2.5 s backoff

## DPR / scaling

`captureVisibleTab` returns bitmaps at device resolution. The stitcher derives:

```
scale = firstSegmentBitmap.height / viewportCssHeight
bitmapCssWidth = firstSegmentBitmap.width / scale
canvasHeight = round(coveredHeightCss × scale)
```

Deriving the scale from the **height** ratio self-corrects for browser zoom,
fractional DPR, and vertical-scrollbar width (a vertical scrollbar changes the
captured *width*, not the height — DECISIONS.md D007). For full-page and visible-
area captures, when the bitmap's CSS-equivalent width matches `innerWidth` more
closely than the content viewport, the service worker maps the CSS content rectangle
to that bitmap's pixel width and uses the resulting source width as the output width.
If the bitmap already maps to the content viewport, it is not cropped. Zoom levels
are reflected in the bitmap automatically; no direct DPR or fixed-scrollbar-width
calculation is used.

## Stitching

Segments are drawn on an `OffscreenCanvas` in ascending order at
`drawImage(bitmap, sourceX, 0, sourceWidth, bitmapHeight, 0,
round(yCss × scale), sourceWidth, bitmapHeight)` for full-page capture. The source
and destination widths are identical, so this is a pixel crop—not resampling.
For visible-area capture, the same source rect is applied once to an otherwise
viewport-height output bitmap only when the geometry proves that a root gutter is
present. It first obtains `PC_PING` metrics, which are read-only: it never calls
`PC_PREPARE`, changes scroll behavior, scrolls, hides a scrollbar, or changes layout.
Consequences:

- root classic-scrollbar pixels are excluded from every full-page source bitmap and
  from a visible bitmap when present, without injecting CSS or altering page layout;
  zero-width overlay and already-content-width paths retain their entire original PNG
- the final partial segment is clipped by the canvas automatically — there is no
  final-crop math to get wrong
- intentional overlaps (final segment) repaint with the freshest pixels
- covered height: `canvasCssHeight = min(pageHeight, lastActualY + V)`, so
  truncation never leaves a blank bottom

Limits are checked before allocation: side ≤ 65,535 px and area ≤ 2²⁸ px
(`PAGE_TOO_LARGE` otherwise). Decoded bitmaps are closed immediately after use;
the canvas is zero-sized after encoding.

## Cleanup

- Success: `PC_RESTORE` before stitching.
- Failure: `PC_RESTORE` in the `finally` (guarded by a `restored` flag; the bridge
  is itself idempotent — `savedState = null` after restore).
- Page navigated/closed mid-capture: `PC_RESTORE` reply fails; nothing further is
  possible (and nothing is left modified that we caused).
- If the service worker dies mid-capture (no observed case; the 1 Hz activity keeps
  it alive), the injected page state self-heals: the bridge restores prior state at
  the start of the next `PC_PREPARE`.

## Failure taxonomy

`src/shared/errors.js` — every code has exactly one concise user message:
`UNSUPPORTED_PAGE`, `NO_ACTIVE_TAB`, `CAPTURE_IN_PROGRESS`, `INJECTION_FAILED`,
`COMMS_TIMEOUT`, `PAGE_UNLOADED`, `TAB_NOT_ACTIVE`, `WINDOW_RESIZED`,
`CAPTURE_PERMISSION`, `CAPTURE_FAILED`, `PAGE_TOO_LARGE`, `STITCH_FAILED`,
`CAPTURE_UNAVAILABLE`, `CLIPBOARD_FAILED`, `INTERNAL`.

## Cancellation

V1 has no explicit cancel button. Implicit cancellation: closing/switching the tab,
resizing the window, or navigating away all abort the job with a clear error and a
restore attempt. A cancel affordance is Phase C work.

## Memory considerations

- Segments are kept as PNG data URLs during the loop (a 10,500 px page ≈ 16
  segments ≈ a few MB total).
- The stitch canvas is the dominant allocation (1176 × 10564 ≈ 50 MB at the e2e
  viewport); the area guard bounds it at ~1 GB worst case before the check rejects.
- The final artifact (data URL) is retained in the bounded capture store: at most
  three captures, a 10-minute TTL, and a `chrome.storage.session` mirror when it
  fits. A preview tab retains its close-to-release ownership until that tab closes;
  store TTL/capacity remains the lifetime authority.

## Known limitations

See KNOWN_ISSUES.md (repeated sticky/fixed elements, horizontal overflow, videos,
iframes-as-viewport, etc.).

## Capture Area (visible viewport only)

`CAPTURE_START(area)` injects the bridge and starts a temporary fixed overlay. The
bridge records `innerWidth`, `innerHeight`, root content width/left gutter, and page
scroll position. Pointer capture normalizes all drag directions in viewport CSS pixels;
the result is clamped to the content viewport and must be at least 8 × 8 CSS pixels.
Initial pointer-up enters adjustment rather than capturing: the selected rect can move
or resize through eight handles, Enter/Capture confirms, and Escape cancels without a
capture. Wheel/touch/key scrolling, scroll events, resize,
navigation, stale tokens, and inactive originating tabs cancel rather than guessing an
offset. The overlay is removed before two `requestAnimationFrame` opportunities, then
the completion message wakes the worker. The pending session record also makes
`GET_STATUS` report busy `area-selection` until confirmation or Escape, even after an
MV3 worker restart.

At confirmation the worker captures exactly once, derives the existing root-content bitmap rect, and
maps the CSS selection into it. Left/top use floor and right/bottom use ceil (with an
epsilon only to suppress IEEE rounding noise), then bounds are clamped. The selected
PNG itself—not the complete viewport plus an editor Crop—is stored and opened in the
ordinary preview handoff. Capture Area never scrolls, uses no screen/window API, adds
no permission, and has no Focus Zoom behavior.
