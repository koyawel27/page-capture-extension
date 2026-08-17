# HANDOFF

Read this first. Written so a fresh engineering session (human or AI) can continue
without any prior conversation. Last updated: 2026-08-17, Stage 4 shared annotations.

**Phase A status: owner-accepted for the normal capture workflow.** All automated
tests green: **74/74 unit, 23/23 end-to-end** (headless Edge 151, Windows 10, DPR 1).
Real-Chrome owner validation has PASSED for extension loading, popup rendering,
the previously affected full-page capture, scrollbar removal, right-edge content,
stitching/final content, scroll restoration, Chrome 100%/80%/125% zoom, preview
controls, PNG download/open, clipboard copy/paste, and preview F5 refresh
(2026-08-17). The visible-area scrollbar cleanup is also owner-validated on a
real vertically scrollable Windows classic-scrollbar page at Chrome 100%, 80%,
and 125%: the native track/thumb is absent, right-edge content remains intact,
height/layout/scroll position are preserved, and the cleaned capture works through
preview zoom, Crop, Undo/Redo, Download, and Copy. HiDPI/DPR > 1 remains
unverified. **Phase B Editor Stage 1 and
Stage 2 Crop + document history have received owner manual validation in real
Google Chrome.** Crop validation covers creation in both directions, moving,
representative handle resizing, bounds, Cancel/Escape, Apply, editing an existing
crop, Reset/Remove, all supported Undo/Redo shortcuts and buttons, divergent-redo
invalidation, zoom independence, tall scrolled screenshots, exact cropped Download
and Copy, export UI exclusion, pristine export, and the Phase A capture regressions.
F5 intentionally restores the source capture while resetting crop/history. This is
not HiDPI/DPR > 1 evidence. **Stage 3 Rectangle/Object Interaction is now
owner-accepted in real Google Chrome.** Owner validation passed creation in both
directions, near-zero rejection, selection/deselection, one-shot Select return,
move, eight-handle resize, Delete/Escape, Create/Move/Resize/Delete Undo/Redo,
divergent-redo invalidation, Fit/100%/zoom alignment, tall/scrolled interaction,
Crop preservation/reset/clipping, Rectangle + Crop export, Download, Copy, and
Phase A regressions. The owner also confirmed the repaired continuous move/resize
interaction at Fit, 100%, 125%, with Crop, and on tall/scrolled screenshots; each
completed move/resize remains one Undo/Redo action and no pointer-up snap remains.
The original jump defect was fixed before this acceptance. This is not HiDPI/DPR
> 1 evidence.

**Stage 4 Arrow, Highlight, and Numbered Marker is now owner-accepted in real
Google Chrome.** Arrow creation, whole-object movement, both endpoint edits,
arrowhead appearance, and smooth Fit/100%/125% interaction passed. Highlight
creation in both directions, movement, representative corner/horizontal/vertical
resizing, and acceptable transparency passed. Marker placement/movement, stable
labels through zoom, non-renumbering `1,3,4` sequencing after deleting marker 2,
and Undo/Redo numbering restoration passed. Mixed annotation selection and
selected-only deletion, mixed Undo/Redo, non-destructive Crop/Reset and partial
clipping, tall/scrolled alignment, Fit/100%/125% geometry, Download/Copy flattening,
and editor-UI exclusion from exports passed. Existing Rectangle interaction and
visible/full-page capture with scrollbar cleanup remained working. This does not
validate physical HiDPI/DPR > 1.

## Current architecture (short version)

Manifest V3, no build step, no dependencies, loads as-is. Four contexts:

- **Popup** (`src/popup/`) — validates the active tab, sends `CAPTURE_START`, closes.
- **Service worker** (`src/background/service-worker.js` = routing only;
  `capture-job.js` = orchestration; `stitcher.js` = pixels via OffscreenCanvas;
  `capture-store.js` = artifact handoff buffer).
- **Content bridge** (`src/content/capture-bridge.js`) — injected per capture only;
  measures, preserves/restores scroll state, forces instant scrolling, reports the
  ACTUAL settled scroll position per segment.
- **Preview page** (`src/preview/`) — claims the artifact, zoom/fit/100 %, and
  hosts the non-destructive editor: source-pixel Crop, Rectangle, Arrow,
  rectangular Highlight, and Numbered Marker document objects; separate
  tool/selection view state; centralized image-pixel geometry; interaction overlays;
  and document-only history. The original PNG remains immutable; pristine PNG
  download/copy remains direct, while any crop or annotation flattens through one
  temporary canvas.

Full detail: ARCHITECTURE.md (flows, diagram) and CAPTURE_ENGINE_SPEC.md (the
capture math: scroll targets, settle handshake, scale derivation, stitch + clip).

Key implementation assumptions (do not "simplify" these — each is load-bearing):

- Scale is derived from the **first segment bitmap height ÷ CSS viewport height**
  (self-corrects for zoom/fractional DPR/scrollbars; D007).
- Full-page and visible-area capture crop only a root scrollbar gutter when the
  bitmap actually spans `innerWidth`; the crop maps `documentElement.clientWidth`
  to the bitmap's real pixel width and leaves the page DOM untouched (D023/D026).
  Overlay/no-width and already-content-width bitmaps retain their original pixels.
- Stitching draws segments at `round(yCss × scale)` and lets the canvas clip the
  final partial segment (no final-crop math; D006).
- Captures are paced ≥ 600 ms (Chrome's hard 2/sec `captureVisibleTab` quota; D008).
- Scroll handshake uses the bridge's **actual** settled position, never the
  requested one (D009).
- Page state is restored **before** stitching (D017); window resize mid-capture
  aborts (D018); a mid-capture closed/navigated tab is `PAGE_UNLOADED` (D022).

## Proven automatically (23 e2e + 74 unit; see TEST_MATRIX.md)

Visible & full-page capture incl. a pixel-verified 10,564 px acceptance page,
exact-fit and 1 px-remainder pages, mid-capture page growth, CSS smooth-scroll
override, lazy-load triggering, sticky/fixed/horizontal partial support, scroll +
inline-style restoration after every capture, restricted-page and concurrent-capture
rejection, window-resize abort, **real preview page rendering + overlay dismissal**,
bounded error card for unknown ids, and **handoff survival across a CDP-killed
service worker** (rehydration from `chrome.storage.session`), plus root-scrollbar
source-rect geometry: normal classic gutters, zero-width/overlay behavior,
fractional DPR/scale math, a bitmap API that already excludes the gutter, and the
right content edge of a final partial segment. A visible scrollable fixture also
proves output-content width, native right-edge exclusion, preserved visible height
and scroll position, and editor Crop/export handoff.

The editor is unit-verified for neutral document state, separate fit/custom view
state, actual-size identity and fractional-zoom transforms on tall images, crop
normalization/clamping/move/resize, Rectangle creation/continuous move/eight-handle
resize/delete, Arrow endpoint/minimum-length geometry, Highlight rectangle geometry,
Numbered Marker numbering/center geometry, document-only history, reset/redo
invalidation, and pristine/edited export boundaries. The real-preview E2E covers
Crop → Apply → export → 100% → Undo → Redo; Rectangle
creation/selection/history/crop clipping/export; and a mixed Arrow/Highlight/Marker
workflow including Crop/Reset, marker deletion/recreation numbering, Undo/Redo, and
flattened export. It also covers Fit/125% intermediate draft positions, pointer
delivery outside the object, and creation plus continuous movement after scrolling a
tall full-page preview. Owner manual validation now confirms Phase A through Stage 4;
physical HiDPI/DPR > 1 remains unverified.

## Manually verified in real Chrome (owner, 2026-08-17)

Extension loads unpacked; popup renders; visible-area capture and preview render;
the previously affected real webpage passes full-page capture with no native
scrollbar artifact, intact right-edge content, correct stitching, restored source
scroll position, and no missing final content. Visible-area capture on a real
scrollable page with a Windows classic root scrollbar also passes at Chrome 100%,
80%, and 125%: no native track/thumb appears, the far-right page content remains,
the viewport height/layout/scroll position remain correct, and Fit, 100%, Crop,
Undo/Redo, PNG download, and clipboard Copy remain correct. Preview Fit/100%/zoom
controls, PNG download/open, clipboard copy/paste, and preview F5 refresh all pass.
This is browser-zoom evidence only; it is not HiDPI/DPR > 1 evidence. Stage 4
Arrow, Highlight, and Numbered Marker owner validation also passed: creation,
selection, movement, endpoint/handle editing, stable marker numbering, mixed-type
history, Crop clipping/reset, tall/scrolled alignment, Fit/100%/125% behavior,
Download, Copy, and editor-UI exclusion from exports.

## Manually UNVERIFIED (highest-priority next tests, in order)

1. **M-10: HiDPI/DPR > 1 display** — browser zoom is validated, but it is not
   equivalent to physical/device-pixel-ratio validation.
2. M-09 (file://), M-12 (SPA), M-13/M-14 (tab switch / navigation mid-capture),
   M-15/M-16 (video, WebGL), and M-17 (very tall real page)

## Known limitations (full list: KNOWN_ISSUES.md)

Sticky/fixed elements repeat per segment (Phase C); horizontal overflow captures
the viewport-width slice only; custom scroll containers → `scroll-limited`
truncation; 50-segment cap; canvas limits → `PAGE_TOO_LARGE`; ~1 s/segment pacing;
animations/videos differ between segments; oversized captures (> 10 MB) are not
session-mirrored (worker restart loses them → clear error); preview reload after
tab-close/TTL shows "no longer available" (no history by design).

## Permissions (why each exists — full table in PRIVACY_SECURITY.md)

`activeTab` (temporary per-invocation tab access; the least-privilege mechanism),
`scripting` (inject the bridge), `clipboardWrite` (preview Copy reliability),
`storage` (ONLY `chrome.storage.session` — the memory-backed handoff buffer).
No host permissions, no `tabs`, no `downloads`, no analytics.

## Temporary capture storage (D020)

Artifacts: service-worker memory + `chrome.storage.session` mirror. Bounds: ≤ 3
captures, 10-minute TTL, released when the preview tab closes, purged at worker
startup and on every store, cleared automatically when the browser exits. Session
mirror is skipped for payloads over the ~10 MB quota (memory-only then). This is a
handoff buffer — never turn it into history/cloud.

## Large-image behavior

Chromium canvas limits are enforced before allocation (side ≤ 65,535 px, area ≤
2²⁸ px → clear `PAGE_TOO_LARGE` error). The dominant memory allocation is the
stitch canvas (bounded by those limits); decoded segment bitmaps are closed
immediately after drawing. Extremely large PNGs may exceed the extension message
size on claim → bounded error card, never partial output.

## Commands

```bash
node --test "tests/unit/*.test.js"   # unit tests (74) — run from repo root
node tools/e2e/run-e2e.js            # e2e suite (23) — needs Edge or Chrome installed
node tools/generate-icons.js         # regenerate icons/ (rarely needed)
```

## Load / reload the unpacked extension

`chrome://extensions` → Developer mode → **Load unpacked** → select the repo folder.
After ANY change to `manifest.json` or files under `src/`, press the extension's
reload (↻) icon on its card. Test artifacts live in `tests/e2e/.artifacts/`
(generated, gitignored) — the shipping build is the repo root itself.

## Phase B — Editor Stage 4 (current state)

Phase A's normal capture workflow and Editor Stages 1–3 are owner-accepted in real
Chrome. Stage 4 adds fixed-style Arrow, rectangular translucent Highlight, and
Numbered Marker annotations downstream of the claimed artifact. `editor-document.js`
stores immutable source-pixel `cropRect` plus typed annotation objects;
`editor-history.js` stores tiny document snapshots only; `editor-view-state.js`
keeps zoom/tool/selection/drafts out of history; `editor-geometry.js` centralizes box,
arrow, and marker geometry; and `editor-export.js` keeps pristine exports direct while
the preview creates one temporary flattened canvas for every edited Download/Copy.

Arrow stores endpoints; Highlight stores a normalized rectangle with fixed translucent
fill; Marker stores a center, radius, and immutable number. New marker numbers are
`max(existing markers) + 1`, so deleting a marker does not renumber the others. Crop
drafts and annotation drafts are not document edits. Crop Apply/Reset and every
completed annotation create/move/resize/delete add exactly one history entry.
Rectangle, Arrow, and Highlight are one-shot tools that return to Select with the new
object selected; Marker placement also returns to Select. Crop never changes source
geometry: it clips annotations in preview/export; an object partly hidden by a crop
is selectable but intentionally non-editable until the crop is expanded or reset.
The capture-to-preview/editor contract remains unchanged: visible-area root-gutter
cleanup occurs upstream as a natural source PNG, so a pristine editor export remains
direct and editor coordinates use the cleaned image. Active annotation interactions
keep an immutable pointer-down geometry snapshot, derive each draft from the current
pointer against that snapshot, and present it in the stable `editorOverlay` under
pointer capture. Drafts can use fractional source coordinates for smooth Fit/custom-
zoom motion; source-pixel rounding happens only at the single pointer-up
document/history commit.

Stage 4 passed the complete automated suite (74 unit, 23 E2E) and is now owner-
validated in real Chrome. Treat physical HiDPI/DPR > 1 as unverified for all editor
stages; browser zoom is not equivalent evidence. Do not begin Stage 5 without
explicit direction.

## Files to read first (in order)

1. `HANDOFF.md` (this file) → `PROJECT_BRIEF.md` → `DECISIONS.md` (D001–D029)
2. `CAPTURE_ENGINE_SPEC.md` → `src/background/capture-job.js`
3. `src/content/capture-bridge.js` → `src/background/stitcher.js`
4. `src/background/capture-store.js` → `src/preview/preview.js` → `src/preview/editor-document.js` → `src/preview/editor-geometry.js`
5. `tools/e2e/runner.js` (what automation actually asserts)
6. `TEST_MATRIX.md` (evidence ledger), `KNOWN_ISSUES.md`

## Do NOT casually change

- The shipping manifest's permission set (least privilege is a product guarantee;
  every addition needs a DECISIONS entry and a PRIVACY_SECURITY justification)
- The `activeTab`-only capture model (never add `<all_urls>` to the shipping build;
  it exists only in the generated test build, D013)
- `CAPTURE_MIN_INTERVAL_MS = 600` (real Chrome quota; lowering it causes
  intermittent, hard-to-debug failures)
- Scale-from-first-segment-height and actualY-based stitching (D007/D009)
- The geometry-derived root-scrollbar source crop (D023): never replace it with a
  fixed pixel crop or CSS scrollbar hiding; the browser's DPR, zoom, and scrollbar
  mode decide its size.
- The `[hidden] { display: none !important }` resets in both stylesheets and
  explicit overlay show/hide in code (D021 — this exact bug shipped once)
- The `PC_*` constants duplicated in `capture-bridge.js` (content scripts cannot
  import ESM; change both sides together, keep the sync comments)
- Fixture geometry (496 px band + 4 px sentinel = 500 px cycle, 64 px headers) —
  `tools/e2e/runner.js` asserts pixels against it
- The e2e harness's CDP navigation, SW-kill, and edge:// first-run-tab sweep
  mechanisms (workarounds for real headless quirks, documented in D013 and
  run-e2e.js comments)
- Do not run two e2e suites concurrently (headless browser/loopback contention
  produces a spurious failure; sequential runs are reliably green)
