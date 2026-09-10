# ARCHITECTURE

## Overview

PageCapture is a Manifest V3 Chrome extension with four execution contexts and no
build step. All screenshot processing is local.

```mermaid
flowchart LR
    subgraph Browser UI
        P[Popup<br/>src/popup]
        V[Preview page<br/>src/preview]
    end
    subgraph Extension
        SW[Service worker<br/>src/background]
        CB[Content bridge<br/>src/content]
    end
    T[Web page tab]

    P -- "CAPTURE_START" --> SW
    SW -- "executeScript" --> CB
    SW <-- "PC_PREPARE / PC_SCROLL_TO / PC_RESTORE" --> CB
    CB -- scrolls --> T
    SW -- "captureVisibleTab (segments)" --> T
    SW -- "OffscreenCanvas stitch" --> SW
    SW -- "open tab + GET_CAPTURE" --> V
    V -- "download anchor / clipboard" --> User
```

## Modules

| Module | Context | Responsibility |
|---|---|---|
| `src/popup/popup.{html,js,css}` | popup | User-facing capture commands; fast inline validation of the active tab URL; progress display while open |
| `src/background/service-worker.js` | service worker | Message routing, including MV3-safe Capture Area completion/cancellation, storage-backed selection status, and stale-badge cleanup on startup |
| `src/background/capture-job.js` | service worker | Capture orchestration: synchronous job reservation, per-attempt active-tab checks, injection, scroll/capture loop, pacing, state restore, error taxonomy, preview hand-off |
| `src/background/capture-store.js` | service worker | Capture artifact buffer: memory Map + `chrome.storage.session` mirror (survives worker restarts), TTL/capacity bounds, release-on-preview-close (D020) |
| `src/background/preview-tracking.js` | service worker | Preview-tab-to-capture ownership for exact close-to-release cleanup; no arbitrary tracking eviction |
| `src/background/stitcher.js` | service worker | Pixel work: decode segment PNGs, derive scale, stitch on `OffscreenCanvas`, encode PNG data URL |
| `src/background/area-selection-store.js` | service worker | One small expiring `chrome.storage.session` Capture Area token/geometry record; never image data |
| `src/shared/area-capture.js` | shared | Pure viewport-CSS selection normalization and cleaned-content bitmap mapping |
| `src/content/capture-bridge.js` | content script (injected on demand) | Measure page; preserve/restore scroll state; force instant scrolling; scroll-and-settle with actual-position reporting |
| `src/preview/preview.{html,js,css}` | extension page | Render capture; zoom/fit/100%; fixed toolbar, Shapes and Privacy menus, contextual properties, Crop, Rectangle/Ellipse/Line/Arrow, Highlight, Marker, Text, Blur/Pixelate/Redact overlays; PNG/JPEG Export menu; PNG clipboard copy; saved-Step-safe output-only export; notices |
| `src/preview/jpeg-export.js` | extension page + Node tests | M-EXP1 JPEG encoder: white-background flattening of privacy-safe flattened pixels + `image/jpeg` Blob encoding at the D055 preset quality; no DOM/Chrome/storage concerns |
| `src/preview/editor-document.js` | extension page + Node tests | Immutable semantic document in original image pixels (`cropRect`, styled annotations); canonical palette/style validation; never owns bitmap data |
| `src/preview/editor-tool-defaults.js` | extension page + Node tests | Session-only, per-annotation-type last-used creation styles; intentionally separate from document/history |
| `src/preview/editor-text-layout.js` | extension page + Node tests | Shared source-pixel Text-box wrapping and automatic-height semantics for preview geometry and Canvas export |
| `src/preview/editor-history.js` | extension page + Node tests | Linear immutable snapshots of document state only; no image/view/draft data |
| `src/preview/editor-view-state.js` | extension page + Node tests | Ephemeral fit/zoom, active-tool, selection, and pointer-draft state, separate from the document |
| `src/preview/editor-geometry.js` | extension page + Node tests | Central image-pixel ↔ viewport coordinate transforms plus normalized/clamped source-geometry move/resize math for boxes, Ellipses, Line/Arrow endpoints, markers, and Text anchors/bounds |
| `src/preview/editor-export.js` | extension page + Node tests | Export boundary; pristine documents return the original PNG data URL without decode/canvas work; any crop or annotation delegates to one flattened renderer |
| `src/preview/editor-focus-sampler.js` | extension page + Node tests | Stage 11 privacy-safe Focus Zoom region composition; replays the shared privacy renderer per annotation-aligned rect so Blur/Pixelate/Redact can never be bypassed through a lens and no callout can magnify another |
| `src/preview/editor-privacy-renderer.js` | extension page + Node tests | Pure local RGBA Blur, Pixelate, and opaque Redact transforms used by preview and export; never mutates captured source pixels |
| `src/preview/editor-render-order.js` | extension page + Node tests | Stable three-group partition: privacy first, Stage 11 Focus Zoom second, normal annotations last; insertion order preserved within each group |
| `src/shared/messages.js` | all extension contexts | Message type constants |
| `src/shared/capture-plan.js` | SW + Node tests | Pure planning math (scroll targets, canvas size, limits) |
| `src/shared/errors.js` | all | `CaptureError` taxonomy + user-facing messages + Chrome error classifiers |
| `src/shared/pages.js` | popup + SW | Restricted-page policy |
| `src/shared/naming.js` | preview + tests | Filename construction |
| `src/shared/export-format.js` | all (pure, no DOM/Chrome) | M-EXP1 export policy: PNG/JPEG MIME + extension (`.jpg`, never `.jpeg`), JPEG quality presets (High 0.92 / Medium 0.80 / Compact 0.60), Export menu action ids + action→preset mapping |

The content bridge is deliberately self-contained (content scripts injected via
`chrome.scripting` cannot use ES module imports; DECISIONS.md D003) and mirrors the
`PC_*` message constants with a keep-in-sync comment.

## Capture flow (full page)

1. Popup resolves the active tab, checks the page policy inline, sends
   `CAPTURE_START {mode:'fullpage', tabId}`, closes. (activeTab was granted when
   the user opened the popup.)
2. Service worker `startCaptureJob` synchronously reserves one `starting` slot
   before its first await, then re-validates URL policy and starts the job. A
   rejected start releases the reservation; a running job sets the toolbar badge.
3. Job injects `capture-bridge.js` into the tab and pings it.
4. `PC_PREPARE`: bridge saves `{scrollX, scrollY, inline scroll-behavior of
   html/body}` and forces `scroll-behavior: auto !important`; returns page metrics
   (page size, viewport size).
5. Scroll/capture loop (see CAPTURE_ENGINE_SPEC.md for the math):
   - request scroll to the next target; bridge scrolls, waits for settle
     (stability + 2 presented frames + lazy-load grace), replies with the **actual**
     scroll position and the **live** viewport dimensions;
   - viewport change > 1px → abort `WINDOW_RESIZED`;
   - page height growth is adopted (lazy load / infinite scroll) up to 50 segments;
   - no forward progress (custom scroll containers) → stop, mark `scroll-limited`
     truncation;
   - immediately before every real `tabs.captureVisibleTab` call, including a
     retry after pacing or quota backoff, re-fetch and verify the originating
     foreground tab; capture is paced ≥ 600 ms and quota errors retry with backoff.
6. `PC_RESTORE`: bridge scrolls back to the saved position and restores inline
   styles (this happens before stitching, so the user gets their page back ASAP).
7. Stitcher decodes segments, derives `scale = firstSegmentHeight / viewportCssHeight`
   (D007), draws each segment at `round(yCss * scale)` on an `OffscreenCanvas`
   (canvas clipping handles the final partial segment), encodes PNG.
8. Artifact goes to the capture store (`capture-store.js`, D020): service-worker
   memory + a `chrome.storage.session` mirror so the handoff survives MV3 worker
   termination. Bounded: ≤ 3 captures and a 10-minute TTL. Preview-tab tracking
   holds close-to-release ownership until that tab closes; store TTL/capacity
   remains the artifact-lifetime authority and startup purges expired artifacts.
9. Preview tab opens; preview claims the artifact via `GET_CAPTURE` with bounded
   retries and a 12 s watchdog (D021) — a failed/missing claim becomes an error
   card, never an infinite "Loading…"; `JOB_DONE` is broadcast.

Visible-area capture injects the bridge only for a read-only `PC_PING`, captures
once, and applies the same geometry-derived root-scrollbar source crop when the
bitmap includes that gutter. It does not prepare, scroll, or alter page layout.

## Preview / export flow

- Preview reads `?id=<captureId>` (or `?error=<code>`), claims the artifact,
  creates a neutral editor document, and renders it with zoom (fit/100%/±/keyboard),
  shows dimensions, size, source, and duration. Crop and annotation drafts
  (Rectangle, Ellipse, Line, Arrow, Highlight, Numbered Marker, Text, Blur, Pixelate, and Redact) are manipulated in original-
  image pixels; Crop Apply/Reset and each completed annotation create/move/resize/
  delete add one document snapshot. Selection, tool choice, and drafts stay out of
  history. Active annotation drafts are rendered directly against the stable
  overlay under pointer capture, retaining fractional live coordinates through
  Fit/custom zoom and finalizing to integer source pixels only at commit. A
  committed crop clips the source image and annotations without rebasing either
  object's stored coordinates. Text uses a temporary native textarea for keyboard
  editing only; its source anchor/content/style are committed once. Stage 6 uses a
  compact tool-anchored options popover: selected-object changes update document state and
  history, while no-selection changes update only session tool defaults. Its vertical
  form keeps the shared palette in a 4-by-2 grid and uses viewport-margin collision
  placement (below the trigger where possible, otherwise above/clamped). The DOM and
  Canvas renderer share the same canonical annotation styles and line breaks.
- Stage 7 adds Ellipse and Line as Shapes subtypes. Ellipse reuses the normalized
  source-pixel box path and Rectangle's stroke/fill controls; Line stores source-pixel
  endpoints and reuses Arrow's move/endpoint interaction with a forgiving SVG hit
  target. Both are rendered by the lightweight overlay and the same flattened export
  canvas, so Crop clips them without rebasing their source geometry and history records
  one snapshot per completed gesture. Their creation defaults stay independent and
  session-only. This extension does not alter capture, background, content-bridge,
  permissions, or privacy behavior.
- Stage 8 adds a top-level Privacy menu with Blur, Pixelate, and Redact source-pixel
  boxes. Blur and Pixelate rasterize only the selected source region for the preview;
  Redact is an opaque Black or White fill. The immutable source image is never changed:
  privacy objects render before normal annotations in both the overlay and one
  flattened Download/Copy canvas, so normal markup remains sharp above privacy regions.
  Blur and Pixelate are visual obscuration, not secure removal; flattened Redact pixels
  contain no original source pixels in the covered area. This stage changes no capture,
  background, content-bridge, permission, or persistence behavior.
- Export menu (M-EXP1, D056): four immediate actions — PNG — Lossless plus
  JPEG — High (92%) / Medium (80%) / Compact (60%). No format/quality state,
  no radio/slider, no persistence, no second Download control.
- PNG Download: `<a download>` with the data URL (no `downloads` permission,
  D011). Pristine documents return the exact original bytes; edited documents
  use the shared flattened renderer (D054).
- JPEG Download: the same flattened pixels pass through
  `src/preview/jpeg-export.js` (opaque white behind transparent pixels, then
  `canvas.toBlob(..., 'image/jpeg', presetQuality)`); even a pristine document
  is decoded/rendered/encoded — there is no source-byte bypass (D054/D055).
  The Blob is downloaded via a temporary object URL + anchor; the anchor is
  removed and the URL revoked after the click.
- Copy: `navigator.clipboard.write` with a PNG `ClipboardItem` (requires the
  `clipboardWrite` permission for reliability without focus quirks). Copy stays
  PNG-only and separate from Export.
- Before either export action, the editor export boundary is consulted. With a
  pristine document it returns the original data URL byte-for-byte; no second
  full-size canvas or decoded bitmap is allocated. With a crop or annotation, it
  draws the visible source rectangle and all clipped annotations into one temporary
  PNG canvas, then releases it after encoding (D024/D025/D027/D029).

## Error flow

Every failure maps to one `CaptureError` code (`src/shared/errors.js`): the user
sees a concise message (popup inline or the preview error view); the technical
detail goes to the service-worker console. Errors after the popup has closed open
the preview page in error mode. Failed jobs always attempt state restore.

## Permission model

See PRIVACY_SECURITY.md for the permissions table with justifications.
Summary: `activeTab` + `scripting` + `clipboardWrite` + `storage` (session handoff
buffer only, D020); no host permissions; nothing persistent except user-saved
Guide records in local IndexedDB (see PRIVACY_SECURITY.md). Content script is injected only into the tab the user invoked, only for
the duration of a capture.

## Service-worker lifetime

MV3 workers are idle-killed after ~30 s. During a capture, messaging and API calls
occur at least once per second, keeping the worker alive in practice. A new worker
also clears any badge stranded by a terminated job. Capture artifacts additionally
survive worker termination via the `chrome.storage.session`
mirror (D020) — a restarted worker rehydrates the artifact from session storage on
the next claim (verified by automated e2e that kills the worker via CDP). If the
artifact is expired, released, or was too large for the session quota, the preview
shows a bounded "capture unavailable" error.

## Capture Area (Stage 9; owner-accepted in real Google Chrome, M-34 2026-08-22)

Capture Area is a visible-viewport capture operation, not the editor's Crop tool.
The popup asks the service worker to inject a fixed, pointer-owning selection overlay;
the popup then closes. The bridge records viewport/content/scroll geometry, prevents
page interaction and scrolling, and follows explicit `drawing → adjusting → confirming`
states. Initial pointer-up enters adjustment; move/eight-handle resize stay in viewport
CSS pixels, Enter or Capture confirms, and Escape cancels. Only confirmation removes
the overlay and awaits two animation frames before it sends completion. The service worker stores only an
expiring token, tab id, URL, and geometry in `chrome.storage.session`, so completion
can wake a new MV3 worker without retaining a human-interaction promise or pixels.
While that record is pending, `GET_STATUS` reports a busy `area-selection` pseudo-mode,
so a reopened popup describes the active selection and disables competing captures;
Escape clears the record and returns the popup to idle.

The selected CSS rectangle is normalized and clamped to the content viewport. After
the active originating tab is revalidated, one `captureVisibleTab` bitmap is decoded
and cropped directly to the selected source rectangle. Mapping uses the actual bitmap
dimensions and the existing root-scrollbar plan: floor left/top, ceil right/bottom
(with tiny floating-point-noise tolerance), then clamp to the content rect. Thus a
left or right classic gutter cannot enter the selected PNG. The selected PNG is handed
to the ordinary capture store/preview flow; source coordinate `(0,0)` is its selected
top-left, and later editor Crop can only further crop that source.

During Blur/Pixelate interaction, the local privacy raster may be replaced but its
editor-only selected outline/handles are retained in a separate elevated DOM layer;
that decoration is never part of flattened Download/Copy output.

## Focus Zoom (Stage 11; implemented, automated coverage only)

Focus Zoom is an editor annotation — not a capture mode and not browser/editor
zoom. It stores two independent circles as integer source-pixel squares: the
source lens (`sourceX/sourceY/sourceSize`) that is magnified, and the callout
(`calloutX/calloutY/calloutDiameter`) that displays the magnified pixels.
Magnification is derived geometry only — `calloutDiameter / sourceSize` (V1
range 1.25–8, default 2) — so no zoom value exists that can fall out of sync.
The lens supports move only; the callout supports move plus eight-handle resize
that stays square. A document containing any Focus Zoom is never pristine.

Render order becomes source → privacy → Focus Zoom → normal annotations in both
the DOM preview and the Canvas export (three-group partition). Ordinary
annotations stay sharp above callouts and are never magnified by them.

Privacy safety is structural, not conventional: a lens never samples raw
pixels or another callout. `editor-focus-sampler.js` composes each lens region
from base bytes plus the document's privacy annotations by replaying the SAME
pure `renderPrivacyPixels` transform per annotation over its own canonical
covering rect — identical inputs to the primary privacy presentation, so blur
boundaries and pixelate block phase match exactly — then composites results in
document order. Preview paints the live canvas from this composed buffer
(ephemeral cache keyed on privacy state + lens geometry); export uses the same
sampler path against the immutable `<img>` before any callout is drawn. The
flattened output also draws an exported circular source indicator at reduced
opacity; editor selection chrome is never exported. Crop never rebases Focus
Zoom geometry, and `annotationBounds` is the union of lens + callout squares,
following the established partially-hidden select-but-not-editable policy.

Interaction model (owner-lag refinement): every committed Focus Zoom renders
as ONE stable `.focus-shell` group — derived connector SVG, subtle dashed
source indicator, then the solid-rimmed callout — and pointermove updates
styles, canvas pixels, and handle visibility IN PLACE instead of replacing
the subtree. Callout move/resize never resample (sampled pixels are
unchanged); source moves recompose only the small lens region, coalesced to
at most one composition per animation frame holding the latest pointer
draft, with geometry still updating live and history committing once per
gesture. The composed-region cache is a bounded Map keyed by the shared pure
`focusRegionCacheKey` (lens geometry + document-order privacy state only).
A straight circumference-to-circumference connector is derived on every
render — never stored — and is omitted when the circles touch or overlap;
it appears identically in the flattened export, where the source indicator
is drawn as a thin dashed ring below the callout rim.

Live-paint contract (owner transparency fix): recomposition (SAMPLE CACHE
KEY: lens geometry + privacy state) and presentation painting
(`focusPaintState`: sample stamp + bitmap size) are separate decisions.
Diameter changes rescale the cached sample with zero recomposition; a new
sample stamp always repaints even when geometry did not move; callout
position never repaints; the rAF flush composes once per frame (latest
draft) and explicitly paints the stable canvas; creation paints immediately.
A dedicated E2E reads the live canvas bitmap to prove an opaque interior and
genuine 2x magnification (sentinel stripe ≈ double its unmagnified share).

Phase B closure polish: the source indicator keeps its dashed, thinner-than-rim
hierarchy but gains a restrained contrast backing so it stays visible on white
or dark screenshots — live preview uses a hairline surface-colored halo plus a
faint dark veil around the stroke (`box-shadow`, opacity 0.85); the flattened
export draws two hairline dark veils hugging the same dashed stroke. The
connector and all interaction/performance contracts are unchanged, and an E2E
on a pure-white fixture proves live visibility, export visibility, and
subordination to the callout rim.
