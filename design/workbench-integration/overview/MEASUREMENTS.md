# Overview module: measurements

Machine: Windows 11 Pro 10.0.22621, Intel i7 (7th gen), Microsoft Edge 157.0.4341.42 headless (`--headless=new --disable-gpu --no-sandbox`, so **software canvas, no GPU**), DPR 1 for timings (DPR 2 only for the legibility screenshot; DPR changes only the thumbnail's backing size, never the flatten cost). Standalone harness, not the integrated editor: `.viewport > .canvas-wrap > .editor-stage > img` with the checkpoint `preview.css` rules, real `flattenEditorDocument` and `editor-document.js` over a local static server. The synthetic capture document holds Blur, Pixelate, Redact (small and large), Rectangle, Text and Focus Zoom. Harness scripts live in the session scratchpad, not the repo. Numbers are single runs unless a range is given.

## 1. Tall captures (documentChanged() to thumbnail visible)

Module defaults: 250 ms debounce, `downsample: 'single'`, thumbnail width 73 px (132 px panel). "Flatten" = `renderDocument()` (synchronous `flattenEditorDocument`, includes deferred raster); "downsample" = one high-quality `drawImage` into the bounded thumbnail plus forced flush. Size guard disabled for this table (`maxRenderPixels: Infinity`).

| Capture | MP | Flatten | Downsample | documentChanged() to visible (incl. 250 ms debounce) | Thumbnail px | Result |
| --- | --- | --- | --- | --- | --- | --- |
| 1280x2,600 | 3.3 | 35 ms (first 198) | 9 ms | 300 ms | 73x148 | ok |
| 1280x10,500 | 13.4 | 111 ms (first 314) | 36 ms | 436 ms | 73x599 | ok |
| 1280x30,000 | 38.4 | 786 ms (first 716) | 124 ms | 1,188 ms | 73x1711 | ok |
| 1280x65,000 | 83.2 | 2,492 ms (first 3,504) | 412 ms | 3,218 ms | 73x3707 | ok |
| 2560x20,000 | 51.2 | 296 ms (first 1,151) | 76 ms | 650 ms | 73x570 | ok |
| 2560x65,000 (extra worst case) | 166 | 3,212 ms (first 5,221) | 844 ms | 4,400 ms | 73x1854 | ok |

No allocation failure, no tab crash, JS heap under 10 MB in every case (canvas memory is outside the JS heap). The cost is the **synchronous flatten blocking the main thread**: about 0.8 s at 38 MP, 2.5-3.5 s at 83-166 MP, on every refresh. That is not acceptable as an edit-time refresh above roughly 50 MP, so the module ships a size guard: above `maxRenderPixels` (default 50,000,000 source px) it never calls `renderDocument()` and shows the neutral "Overview paused for a very large page" placeholder (screenshot `harness-placeholder-paused-size-guard.png`, forced with a low limit). The 2560x20,000 page (51 MP) flattens quickly because its content is simple, so the guard is by pixel count, not by time.

Downsample method choice (flatten + downsample forced flush, 74 px target):

| Method | 10,500 | 30,000 | 65,000 |
| --- | --- | --- | --- |
| single high-quality drawImage | 23-27 ms | 65-98 ms | 246-283 ms |
| createImageBitmap resizeQuality high | 20-28 ms | 59-77 ms | 246-256 ms |
| stepwise 2:1 halving | 427-439 ms | 1,319-1,491 ms | 2,970-4,925 ms |

`single` and `bitmap` produce identical pixels here, so `single` (synchronous, no extra API) is the default; `halving` is kept as the automatic fallback if `single` throws. Not measured: a GPU-backed canvas.

Proposal for the lead (not implemented): above the guard, a scaled flatten (draw the base image once at thumbnail scale, render only privacy regions at full resolution) would cut the 83-166 MP cost to roughly the downsample column, but needs a change to `editor-flatten.js`, which this phase may not touch. Alternative: leave the guard as is.

## 2. Pointer path (1280x10,500 at 100%, panel shown, 200 real CDP events each)

| Path | Canvas draw/get/put calls | renderDocument calls | scroll events | Frame time |
| --- | --- | --- | --- | --- |
| 200-event drag of the indicator (ends at max scroll 9,780) | 0 | 0 | 178 | p50 16.7, p95 16.7, max 200 ms |
| 200-event wheel over the viewport | 0 | 0 | 200 | p50 16.7, p95 16.8, max 2,417 ms |
| 200 synthetic pointermoves (in page) | 0 | 0 | | handler p50 0.2, p95 0.3, max 0.6 ms |

Counted: drawImage, putImageData, getImageData, fillRect, fillText, toDataURL, createImageBitmap, getContext. Caveat, stated plainly: the occasional long frames are real. A control (200-wheel run with the panel on vs off, two orders, plus a long-animation-frame observer) showed slow frames only with the panel on in 3 of 4 panel-on runs (max 583-2,417 ms, 5-10 frames over 50 ms) and none with it off, but the long-animation-frame entries had blockingDuration 0 and no script attribution, and a repeat panel-on run was clean (max 16.8 ms). So it is a rendering/raster stall (software rasterizer, viewport narrowed by the panel so a horizontal scrollbar appears), not JS in the module, but I cannot rule out a compositing cost of the panel. Re-measure in the integrated editor.

## 3. Mapping accuracy

Indicator rectangle (DOM rect) vs the on-screen fraction of the stage visible in the viewport, mapped onto the thumbnail. 1280x10,500, thumbnail 73x599.

| Case | Max error, thumbnail px | Max error, source px |
| --- | --- | --- |
| Fit (panel force-shown; indicator spans the thumbnail), top/middle/bottom | 0.00 | 0 |
| 100% top / middle / bottom | 0.23 / 0.24 / 0.11 | 4.0 / 4.1 / 0.2 |
| 100% scrolled fully right | 0.11 | 0.2 |
| 200% top / middle / bottom | 0.20 / 0.23 / 0.20 | 2.4 / 3.9 / 0.1 |
| Cropped 900x6,000 at 100%, top / middle / bottom (thumbnail 73x487) | 0.14 / 0.09 / 0.04 | 1.7 / 1.1 / 0.5 |

The residual is the 0.5 px rounding of the indicator position. At Fit the overview is hidden by the show rule (the whole page already fits); the Fit row used `showRatio: 0` only to measure. 30,000 px page (thumbnail taller than the track, so the thumbnail pans): indicator stays inside the track and sits within 0.6 px of ideal scrollbar-thumb position at top/middle/bottom.

Pointer targets (real mouse events):

- Track click centers the indicator on the pointer: scrollTop vs expected 0-1 source px at 10-80% of the thumbnail; at 97% it clamps to the max scroll (9,780), centre error 3 px by design.
- Drag with a 9 px grab offset at deltas of +50, +150, +300 and -100 px: indicator top minus pointer = -9.00 each time.
- Drag far below / above the track: scrollTop 9,780 (max) / 0.
- 30,000 px panning drag to 20% / 50% / 75% of the track: scroll fraction 0.1996 / 0.5006 / 0.7493 (12-21 source px, about one track pixel = 49 source px).

(A first drag run used CDP moves with `button: none`, which made Chrome release pointer capture; that was a harness artifact, fixed by sending the left button on moves. Pointer capture holds in the final runs.)

## 4. Privacy

Thumbnail = one downsample of the `renderDocument()` canvas; the only `drawImage` into the thumbnail canvas is that canvas's staging copy (observed: one call, source HTMLCanvasElement 73x599). Samples are interior pixels of each region (1 px inset), 1280x10,500.

| Region | Thumbnail vs downsample(flatten output) | Thumbnail vs downsample(raw source) |
| --- | --- | --- |
| Whole thumbnail | mean 0, max 0 | mean 2.45, max 244 |
| Blur small 520x70 | 0 / 0 | mean 5.3, max 9 |
| Pixelate small | 0 / 0 | mean 9.4, max 13 |
| Redact small | 0 / 0, 0 of 27 pixels non-black | mean 206, max 224 |
| Blur large 520x250 | 0 / 0 | mean 1.5, max 8 |
| Pixelate large | 0 / 0 | mean 4.9, max 15 |
| Redact large | 0 / 0, 0 of 297 pixels non-black | mean 175, max 244 |

Redact is solid and differs entirely from raw. Blur and Pixelate are local-averaging operations, so at a 17:1 reduction the thumbnail differs from a raw downsample only slightly (they preserve the local mean); that is inherent, which is why the equality to the flatten output, not the difference from raw, is the privacy evidence. Full-resolution flatten vs raw in the same regions differs strongly (mean 9-33 for Blur/Pixelate, 177-198 for Redact), so the operations are applied in what the thumbnail is made from.

Stale-thumbnail bound (Redact added over visible content): `data-stale` set at 0 ms (thumbnail dimmed), pixels updated at 347 ms (250 ms debounce + 65 ms flatten + 22 ms downsample). Slow-render test (renderDocument delayed 4 s): dimmed at 11 ms, replaced by the neutral placeholder at 1,521 ms (staleLimitMs 1,500), thumbnail shown at 4,355 ms. A document-size change (crop) shows the placeholder immediately (state `updating`, not stale). Bound: previous thumbnail visible for at most debounce plus render time and never beyond 1.5 s (the cap timer cannot fire while a synchronous flatten blocks the main thread, but nothing repaints during that block either, and the swap occurs in the same task).

## 5. Keyboard and shortcuts

Tab from the viewport reaches the indicator (`role=scrollbar`, name "Page position", `:focus-visible` true). ArrowDown (+76 px = 10% of viewport), PageDown, End, Home, PageUp, ArrowUp scroll and do not reach a document keydown listener. v, s, c, p, 0, Escape, Delete and Ctrl+Z are not handled and do reach the document. No page errors.

## 6. Writes and history

The module has no access to the editor document, history, selection or tool state. Its writes are `viewport.scrollLeft/scrollTop` and its own DOM (children of `root`, `root.hidden`, `root.dataset.state`/`data-stale`, `is-dragging` class). Verified by reading the code; the only external call besides scroll writes is `renderDocument()` / `getDocumentSize()` / `isAvailable()`.

## Screenshots (all labelled HARNESS, not the integrated editor)

`harness-light-top|middle|bottom.png`, `harness-dark-top|middle|bottom.png`, `harness-keyboard-focus.png`, `harness-keyboard-focus-panel-zoom.png`, `harness-placeholder-updating.png`, `harness-placeholder-paused-size-guard.png`, `harness-30000px-panning-thumbnail.png`, `harness-dpr2-panel.png`. The harness viewport shows the raw image (the editor draws annotations as DOM overlays); the thumbnails show privacy applied.

## Integrated editor

Real editor (`preview.html` + `preview.js` wiring) in headless Edge 157.0.4341.46, Windows 11, DPR 1, software canvas, 1366x768, unpacked copy of the working tree, capture delivered through a stubbed `GET_CAPTURE` reply (synthetic 1280-wide capture; the real service-worker handoff was used only by the E2E scenario, on the 10,500 px `tall-10000.html` fixture). Edits made with real mouse events through CDP.

| Capture | Show at 100% to thumbnail | Redact pointer-up to stale mark | Redact pointer-up to fresh thumbnail | Thumbnail px |
| --- | --- | --- | --- | --- |
| 1280x10,500 | 231 ms | 3 ms | 344 ms | 73x599 |
| 1280x30,000 (38 MP, below the 50 MP guard) | 636 ms | 1 ms | 550 ms | 73x1711 |

Larger captures (65,000 px) were not run through the editor; the standalone harness numbers above apply (3.2 s synchronous flatten, over the guard so the panel shows the paused placeholder).

Pointer path in the editor (1280x10,500, panel shown, no annotations): 200-event indicator drag (ends at scrollTop 9,893) and 200 wheel events: drawImage, getImageData, putImageData, toDataURL, fillRect and new canvas creations all 0; no flatten (no canvas is created, and the flatten always creates one).

Wheel long-frame question, 5 repeats each, alternating order, 200 real wheel events, frame times from a requestAnimationFrame recorder: panel on, max frame 16.8 ms in all five runs, 0 frames over 50 ms; panel hidden by CSS, same (max 16.8 ms, 0 over 50 ms). **The harness stalls do not reproduce in the real editor.** They were a harness artifact (software raster of the standalone layout with a horizontal scrollbar), not module work. What the panel does cost: per wheel event about 0.17 ms script, 0.43 ms layout and 0.07 ms style, about 2.3 ms main-thread task per event vs 0.55 ms with the panel hidden, one layout per scroll frame (Performance.getMetrics, 3 repeats). The CDP round trip per wheel event doubles (about 36 ms vs 19 ms) because each event now needs a main-thread frame; frame cadence stays at 60 fps. `contain: layout paint style` was added to `.overview-panel`; layout count per event did not change (the layout comes from the viewport-scroll-driven indicator writes), so it is harmless but not a measured improvement.

Hidden-page note for the E2E: the runner page is `visibilityState: hidden`, where `requestAnimationFrame` never fires and scroll events are not dispatched. The module now falls back to a 100 ms timer when no animation frame runs (module change), and the scenario dispatches the `scroll` event after programmatic scrolls, as a visible browser would.

Screenshots (integrated editor, 100%): `integrated-light.png`, `integrated-dark.png`, `integrated-privacy.png` (Redact, Blur and a Rectangle on the first screen; the thumbnail shows the black Redact bar).
