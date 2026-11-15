# TEST_MATRIX

Verification levels used throughout (per spec §29 — never claim more than was run):

- **UT** — unit test, automated (`node --test "tests/unit/*.test.js"`)
- **E2E** — automated end-to-end in headless Edge (`node tools/e2e/run-e2e.js`),
  driving the real extension pipeline over loopback-served fixtures
- **Manual** — requires a human in a real browser; instructions below

Current full run: **402/402 UT** and a **75-scenario E2E inventory** on headless
Edge/Chromium, Windows, DPR 1 (M-EXP1 closure, 2026-09-10). The E2E harness uses
`--headless=new --disable-gpu --no-sandbox`
in this managed Windows runtime so Edge reaches DevTools/CDP reliably; this remains
automated evidence. M-EXP1 closure E2E is partitioned + focused, NOT one
uninterrupted 75/75 run: 61 scenarios passed directly in partitioned runs before
the known ordering-dependent guide-step-edit conflict harness stall (zero scenario
FAILs — a harness stall at scenario-start, not a product failure), and the remainder
was covered by focused current-branch runs: conflict PASS in dedicated isolation,
saved-fallback 1/1 PASS in dedicated isolation, jpeg core 1/1, export-ui 2/2 (incl.
saved-Step export isolation), privacy 3/3. Owner real-Chrome validation now also
accepts the M-EXP1 Export menu + JPEG download UX (M-42, 2026-09-09, 15/15, issues
none). M-PROD1 shortcuts/Backspace/commands are owner-accepted in real
Chromium/Brave (M-39/M-40/M-41). The prior Stage 5 Text core continuous-move failure was a
harness state-synchronization issue: selecting an unselected Text reflows the compact
toolbar and changes Fit zoom, so the corrected test settles selection before the
drag. No shipping interaction change was needed. Owner real-Chrome validation now
also accepts Stage 5 Text Box, the refined Stage 6 Editor UI + Style Foundation,
Stage 7 Line + Ellipse, and Stage 8 Privacy Tools. **Stage 10 Capture & Editor
Hardening is owner-accepted in real Google Chrome (M-36, 2026-08-25).**
Physical HiDPI/DPR > 1 remains explicitly unverified.

**Owner manual validation (real Google Chrome, 2026-08-17): PASSED** — extension
loads unpacked (M-01), popup renders (M-02), the previously affected real webpage
now completes full-page capture without native scrollbar artifacts, preserves its
legitimate right edge, stitches without gaps/seams/duplicated strips/missing final
content, and restores the original source scroll position (M-03/M-20). Chrome
100%, 80%, and 125% browser zoom all passed. Preview Fit/100%/zoom controls (M-04),
PNG download and opening (M-05), clipboard copy and paste (M-06), and preview F5
refresh (M-19) also passed. **Visible-area native scrollbar cleanup owner
validation (M-27, latest report): PASSED.** On a real vertically scrollable page
with a Windows classic root scrollbar, Chrome 100%, 80%, and 125% produced a
cleaned visible capture with no native track/thumb, intact far-right content,
correct viewport height, and unchanged page layout/scroll position. Fit and 100%,
Crop creation/move/resize/Apply, Undo/Redo, cropped PNG download, and clipboard
Copy all remained correct. This validates browser zoom, not HiDPI/DPR > 1.
Stage 1 editor-foundation regression validation was also owner-completed in real
Chrome before Stage 2 began. **Stage 2 Crop + document history owner validation
(real Google Chrome, latest owner report): PASSED.** Crop creation works in both
drag directions; moving and representative corner/horizontal-edge/vertical-edge
resizing work; bounds remain clamped; Cancel and Escape preserve the committed
document; Apply commits; existing crops can be edited; Reset/Remove works; Undo,
Redo, Ctrl+Z, Ctrl+Y, and Ctrl+Shift+Z work; divergent edits invalidate the old
redo path; Fit/100%/other zoom preserves crop geometry; Undo/Redo after zoom restores
the same source region; tall full-page crops work while the editor is scrolled;
cropped Download and Copy contain the same exact region; dimming, handles, and
controls are absent from exports; pristine export still works; visible/full-page
capture, the existing full-page native-scrollbar cleanup, scroll restoration, and preview handoff remain
working; F5 restores the source capture and intentionally resets crop/history; and
the owner reports the Crop UX feels natural. This does not validate HiDPI/DPR > 1.
**Stage 3 Rectangle/Object Interaction owner validation (real Google Chrome,
latest owner report): PASSED.** Rectangle creation in both drag directions,
near-zero gesture rejection, selection/deselection, one-shot tool return to Select,
move, eight-handle resize (corner, horizontal-edge, and vertical-edge examples),
Delete, Escape, Create/Move/Resize/Delete Undo/Redo, divergent-redo invalidation,
Fit/100%/zoom alignment, tall/scrolled screenshots, Crop preservation/reset,
partially cropped clipping, Rectangle + Crop export, Download, Clipboard Copy,
and the Phase A capture regressions all passed. During validation, the owner found
and the implementation fixed a live-interaction defect in which internal draft
geometry changed while the overlay still rendered committed geometry. The owner
confirmed continuous move and resize at Fit, 100%, 125%, and with Crop and tall
scrolled screenshots; one completed move/resize remains one Undo/Redo action and
no pointer-up snap remains. This does not validate HiDPI/DPR > 1. All further
owner reports are treated as authoritative validation evidence.

**Stage 4 Arrow, Highlight, and Numbered Marker owner validation (real Google
Chrome, latest owner report): PASSED.** Arrow creation in multiple directions,
whole-object movement, start/end endpoint editing, smooth Fit/100%/125% interaction,
and arrowhead direction/appearance all passed. Highlight creation in both drag
directions, movement, representative corner/horizontal/vertical resizing, and
acceptable preview transparency passed. Marker placement, movement, stable labels
through zoom/move, non-renumbering `1,2,3 → delete 2 → create 4` sequencing, and
Undo/Redo number restoration passed. Mixed Rectangle/Arrow/Highlight/Marker selection,
selected-only deletion, mixed-type Undo/Redo, non-destructive Crop/Reset and partial
clipping, tall/scrolled alignment, Fit/100%/125% geometry, flattened Download and
Clipboard Copy, and exclusion of handles, crop dimming, and editor UI from exports
all passed. Existing Rectangle smooth interaction and visible/full-page capture plus
scrollbar cleanup remained working. This is browser-zoom evidence only; it does not
validate physical HiDPI/DPR > 1.

**Stage 5 Text Box and refined Stage 6 Editor UI + Style Foundation owner validation
(real Google Chrome, latest owner report): PASSED.** Existing Text physical
double-click enters inline editing; Text creation, editing, outside-click commit,
Escape cancel, movement, full 2D bounding box, all eight resize handles,
width-driven wrapping without font-size scaling, manual extra Text-box height,
minimum content height, and Text style controls passed. Tool-owned compact popovers,
Shapes/Highlight/Marker/Text menus, viewport containment, accessible color swatches,
and clear active/current-tool state passed. Rectangle, Arrow, Highlight, Marker,
Crop, Undo/Redo, Copy, Download, and mixed styled-annotation export remained
functional. This is browser-zoom evidence only; physical HiDPI/DPR > 1 remains
unverified.

**Stage 7 Straight Line + Ellipse owner validation (real Google Chrome, latest owner
report): PASSED.** The Shapes menu contains Rectangle, Ellipse, Line, and Arrow.
Line creation in multiple directions, whole-object movement, start/end endpoint
editing, color/thickness controls, and tool defaults passed. Ellipse creation,
including reverse drags, movement, all eight resize handles, stroke/fill/thickness
controls, and independent defaults passed. Selected-object style editing,
Undo/Redo, non-destructive Crop/Reset, mixed annotation/export behavior,
viewport-contained compact Shapes popovers, active-tool state, Text Box physical
double-click editing, and prior annotation regressions remained functional.
This is browser-zoom evidence only; physical HiDPI/DPR > 1 remains unverified.

**Stage 8 Blur + Pixelate + Redact owner validation (real Google Chrome, latest owner
report): PASSED.** Blur creation, movement, resize, and Light/Medium/Strong behavior
passed. Pixelate creation, movement, resize, and Small/Medium/Large block-size
behavior passed. Redact creation, movement, resize, and Black/White appearance
passed, including opaque flattened/copy output with no selection handles or editor
controls. Crop/Reset remained non-destructive; normal annotations remained sharp
above privacy regions; Download and Clipboard Copy preserved the privacy effects;
tall screenshot privacy interaction passed; and existing Text Box movement plus
Stage 5/6/7 behavior remained functional. Blur and Pixelate are visual obscuration,
not secure redaction; the immutable local source remains available inside the editor
until export. This is browser-zoom evidence only; physical HiDPI/DPR > 1 remains
unverified.

> Harness gap closed: the original suite never loaded `preview.html`, which is how
> the "Loading capture…" CSS defect shipped (it was masked — everything up to and
> including `GET_CAPTURE` was tested, the preview UI itself was not). The suite now
> loads the real preview page (same-origin iframe) and asserts rendering, overlay
> dismissal, bounded error states, and service-worker-restart rehydration.

## Automated unit tests (UT)

| Area | Covered | Result |
|---|---|---|
| Scroll target math | shorter/exact/slightly-taller/exact-multiple/1px-remainder/10,000 px pages; contiguity+completeness invariants; invalid inputs | pass |
| Canvas planning | scale mapping, rounding, side/area limits; shared geometry-derived root-scrollbar source rect for classic, zero-width overlay, left-side, fractional-scale, and pre-cropped bitmap paths | pass |
| Estimation | segment estimates incl. defensive zero viewport | pass |
| Page policy | allowed http/https/file, restricted schemes, stores, PDF, empty | pass |
| Naming | filename format, host sanitizing | pass |
| Errors | every code has a user message; classification (instance, cross-realm, quota/access/permission strings, comms-failure → PAGE_UNLOADED vs COMMS_TIMEOUT) | pass |
| Capture store | store/peek; worker-restart rehydration from session mirror (fresh module instance); unknown ids; release cleanup; TTL expiry; capacity eviction (≤3); oversized-payload quota skip; storage-less degradation | pass |
| Editor Stage 1 | neutral document and independent view state; fractional-zoom coordinate round-trip on a tall image; pristine export preserves the exact original data URL without invoking an edited renderer | pass |
| Editor Stage 2 | reverse-drag normalization, bounds/minimum-size clamping, source-coordinate stability at fit/100%/fractional zoom, move/resize bounds, document-only undo/redo and reset, divergent-redo invalidation, and cropped-export boundary | pass |
| Editor Stage 3 | Rectangle model validation, reverse creation, source bounds/minimum size, immutable-origin live move/resize, fractional Fit/zoom coordinate math, final integer-source canonicalization, crop-preserving geometry, document-only create/move/resize/delete history, redo invalidation, selection/tool view-state isolation, and pristine/annotated export boundary | pass |
| Editor Stage 4 | Arrow endpoint/minimum-length validation, immutable-origin move and endpoint resize, translucent rectangular Highlight geometry, Numbered Marker center/radius/`max(existing)+1` numbering, mixed-document history and divergent redo, Crop clipping, Fit/fractional scale mapping, tall-image geometry, and shared edited-export boundary | pass |
| Editor Stage 5 | Text semantic validation and fixed typography, explicit multiline geometry, Fit/fractional-zoom and Crop source mapping, clamped movement, create/edit/move/delete history, divergent redo, draft cancellation, mixed annotations, and pristine/edited export boundary | pass |
| Editor Stage 6 | Canonical shared palette and invalid fallback; Rectangle fill/stroke, Arrow, Highlight, Marker contrast, Text family/size/color; per-tool isolated defaults; immutable style copies; style Undo/Redo and divergent history | pass |
| Editor Stage 7 | Straight Line source endpoints, minimum-length validation, move and start/end endpoint editing; Ellipse source-pixel bounds, reverse creation, eight-handle resize, and bounds; independent styles/defaults; mixed history, Crop clipping, tall source mapping, and shared export boundary | pass |
| Editor Stage 8 | Blur/Pixelate/Redact source rectangles and canonical styles; generic move/resize/Crop/history/defaults; privacy-before-normal render order; deterministic local Blur/Pixelate transforms; opaque Black/White Redact pixel replacement; shared export boundary | pass |
| Capture Area geometry/session | draw/adjust/confirm states, four-direction normalization, move/eight-handle bounds/minimum area, final-adjusted bitmap mapping, fractional and DPR-like scales, scrollbar paths, expiry and stale-token consumption | pass (automated; physical HiDPI remains unverified) |
| Stage 10 hardening | synchronous capture-start reservation/release, service-worker stale-badge cleanup, preview close-to-release tracking without eviction, content-bridge/shared geometry parity, and 1/1.25/1.5/2 fractional-scale bitmap mapping | pass (automated; owner-accepted in real Google Chrome, M-36 2026-08-25) |
| Stage 11 Focus Zoom | frozen lens/callout square model with derived-only magnification clamps, dominant-extent square drag normalization, deterministic right→left→below→above→corner placement, union bounds, one-entry-per-gesture history, three-group render order, pristine-bypass lockout, and pixel-level privacy proofs: opaque Redact through a lens (tolerance 0), byte-exact Blur composition incl. boundary context, Pixelate block-phase parity, document-order overlap composition, structural refusal to sample non-privacy annotations (non-nesting); plus the owner-lag refinement: stable-shell in-place pointermove updates, zero sampler work during callout move/resize, rAF-coalesced source-move recomposition (work counts, not wall-clock), derived circumference-to-circumference connector geometry (separated/touching/overlapping/shared-center), cache-key invalidation proofs, and secondary dashed source indicator; plus the live-preview magnification fix: separate sample-cache vs presentation-paint state, opaque initial paint, diameter-rescale without recomposition, fresh-sample repaint after source moves, and a live-canvas bitmap proof of genuine 2× (sentinel stripe ratio); plus the Phase B closure ring-contrast treatment (halo/veil backing live + export) with the white-fixture visibility proof | pass (owner-accepted in real Google Chrome, M-37 PASS: all gestures smooth, live magnified preview correct; ring contrast delivered in Phase B closure — owner-confirmed PASS in M-38) |
| M-PROD1 editor shortcuts | V/R/H/T/N/B/F/C tool dispatch, S/P menu opening (never a remembered child), R/B direct-child canonical actions, unmapped-letter inertness, INPUT/TEXTAREA/SELECT + contenteditable + text-transaction suppression, IME composition, key-repeat suppression, Ctrl/Meta/Alt/Shift suppression, transient-owner suppression (Shapes/Privacy menus, Guide chooser, Crop, active drafts), popover-focus nuance, Numbers continuity (D050 unchanged), one-shot exits, tooltip + aria-keyshortcuts discovery, Meta history parity | pass (automated; owner-accepted in real Chromium/Brave) |
| M-PROD1 Backspace parity | plain non-repeat Backspace shares the generic Delete-selected path outside editable/Crop contexts; modified/repeat Backspace stays native; editable undo/delete/backspace native; Crop blocks annotation deletion; history undo restores without renumbering | pass (automated; owner-accepted in real Chromium/Brave) |
| M-PROD1 browser commands | exact three-command manifest (Alt+Shift+V visible, Alt+Shift+F full page, Area unbound, no global/_execute_action, permissions unchanged); explicit command→MODE mapping incl. unknown/malformed→null; callback tab id with active/currentWindow fallback and safe no-tab failure; busy-job and live-Area preflight for all three commands; start-failure propagation without badge writes; shared popup/command routing | pass (automated 30/30; owner registration + runtime gate PASS in real Chromium/Brave) |

## Automated end-to-end (E2E)

Pixel-level verification uses deterministic fixtures (496 px color band + 4 px black
sentinel = 500 px cycle; `tests/fixtures/`).

| # | Scenario | Expected | Result |
|---|---|---|---|
| 1 | Visible capture, short page | viewport-sized PNG, correct center pixel | pass |
| 2 | Visible capture, scrollable classic-root-gutter fixture | content-width PNG with unchanged viewport height and scroll position; right content edge remains intact | pass |
| 3 | Full page, shorter than viewport | 1 segment, exact height | pass |
| 4 | Full page, exactly one viewport | 1 segment, height == innerHeight | pass |
| 5 | Full page, viewport + 300 px | 2 segments (full step + clamped final), content-width geometry; right content edge stays correct in the first and final partial segments | pass |
| 6 | Medium 4,000 px, 8 bands | all band colors at exact rows, all sentinels black at ±2 px, height exact, scroll restored, inline style clean | pass |
| 7 | **Tall 10,564 px (acceptance)** | 16 segments, pixel-verified bands/sentinels end-to-end, height exact, state restored | pass |
| 8 | Page grows +2,000 px mid-capture | follows growth, full coverage, truncated=false | pass |
| 9 | CSS `scroll-behavior: smooth` | overridden during capture, restored after | pass |
| 10 | Sticky header | succeeds; repetition tolerated (limitation #1) | pass |
| 11 | Fixed footer + floating button | succeeds; repetition tolerated | pass |
| 12 | Horizontal overflow | succeeds; decodable; height within tolerance; no corruption | pass |
| 13 | Lazy-loaded slots | slots turn green as the capture scrolls; last slot verified green | pass |
| 14 | Restricted page (about:blank) | rejected `UNSUPPORTED_PAGE` | pass |
| 15 | Concurrent capture | second request rejected `CAPTURE_IN_PROGRESS` | pass |
| 16 | Window resized mid-capture | aborts `WINDOW_RESIZED`, state restored | pass |
| 17 | **Real preview page handoff** (regression for the "Loading capture…" defect and Stage 1 shell): loads the actual `preview.html` after a capture, asserts the screenshot renders with pixels, the loading overlay's computed `display` is `none`, and the inert editor host matches the image bounds | renders, overlay dismissed, host aligned | pass |
| 18 | Preview with unknown capture id | bounded error card ("no longer available"), never infinite loading | pass |
| 19 | **Service worker killed after capture** (CDP `Target.closeTarget`, verified gone) | claim rehydrates from `chrome.storage.session` (`source=session`); real preview page still renders | pass |
| 20 | **Real preview Crop + history**: cleaned visible capture → Crop drag → Apply → PNG export | crop preview/export dimensions agree; exported center pixel matches source region; Undo restores full image without changing 100% zoom; Redo restores crop | pass |
| 21 | **Real preview Rectangle + history + crop/export**: create/select/move/resize/delete → Undo/Redo → crop that hides/intersects annotations → export | at Fit and 125%, active move/resize drafts follow intermediate and final pointer positions without cumulative delta; stable-overlay pointer capture survives leaving the object; one history entry per completed edit; Crop preserves source geometry/clips editor-export output; no overlay controls export | pass |
| 22 | **Tall full-page Rectangle while preview is scrolled**: full-page capture → 100% → scroll editor → create then move Rectangle | creation and continuous move stay aligned to the original-image source location and Rectangle returns to Select | pass |
| 23 | **Stage 4/6 mixed annotations**: Shapes → Rectangle/Arrow, contextual Arrow color/thickness change + Undo/Redo; create/move/resize Highlight and Marker; Crop → Reset; export | Shapes menu is operable; selected Arrow reflects property changes; source-pixel geometry remains stable; styles and annotations clip non-destructively; flattened PNG has no editor UI | pass |
| 24 | **Stage 6 compact tool popovers**: Shapes chooser, Rectangle/Arrow controls, Highlight/Marker/Text palettes, viewport-edge placement, Escape, active-tool/history state | tool-owned popovers remain compact, contained, correctly anchored/flipped, style controls retain the shared eight-color/four-column contract, and opening/closing is history-free | pass |
| 25 | **Stage 5 Text core**: create → outside-click commit → move → delegated double-click from unselected Text → edit → Ctrl+Enter → Undo/Redo → export | double-click immediately focuses the native editor without a duplicate history entry; Text follows the stable source-pixel draft path and exports without editor UI | pass |
| 26 | **Stage 5 Text keyboard and Crop**: multiline entry, textarea shortcut isolation, Escape, empty-existing delete/Undo, Crop → Reset | explicit newlines persist; text-editor keystrokes do not run document commands; Crop hides without mutating Text and Reset restores it | pass |
| 27 | **Stage 5 tall Text**: full-page capture → scroll preview → create/move/edit multiline Text → zoom → export | source anchors remain aligned through scroll/zoom; movement is continuous and the export path remains shared | pass |
| 28 | **Stage 7 Shapes menu + Line/Ellipse core**: open the four-subtype Shapes menu; create/select/move/resize Ellipse; style Ellipse; create/move/style Line; edit both Line endpoints; reject near-zero drafts and Escape; Crop → Reset; mixed export | Rectangle, Ellipse, Line, and Arrow remain discoverable with active subtype state; Ellipse exposes Rectangle-style controls, Line omits Fill; source geometry, history, clipping, viewport hit targets, and shared flattened export remain correct | pass |
| 29 | **Stage 7 tall Line/Ellipse source alignment**: full-page capture → 100% → scroll editor → create/move/endpoint-edit Line and create/resize Ellipse | Line endpoints and Ellipse bounds stay aligned to original source pixels after scrolling and interactions | pass |
| 30 | **Stage 8 Privacy core**: Privacy → Blur/Pixelate/Redact; style/default controls; create/select/move/eight-handle resize; live Blur/Pixelate handles; Crop → Reset; Undo/Redo; normal annotation above privacy; flattened export pixel | local privacy rasters and opaque Redact compose below normal annotations; during live resize (mid-pointermove) the border, all eight handles, and a freshly sampled raster follow the draft while the committed document stays unchanged and one commit lands at pointerup; Crop does not rebase; exported Redact pixel is opaque replacement with no source pixel | pass (owner live-resize retest M-35 PASS, real Google Chrome 2026-08-22) |
| 31 | **Stage 8 tall privacy alignment**: full-page capture → 100% → scroll editor → create/move/resize Pixelate | privacy region remains source-aligned through scroll and the shared interaction path | pass |
| 32 | **Capture Area draw/adjust/confirm/reverse/Escape**: temporary overlay → initial drag → move/resize → Enter or reverse → Enter; reopen popup during adjustment; Escape during adjustment | initial pointer-up does not capture; `GET_STATUS` reports busy `area-selection`; final adjusted rect drives PNG; Capture UI/handles never leak; Escape clears the pending session and returns status to idle | pass (fresh complete suite 35/35, 2026-08-25, six fresh-browser parts) |
| 33 | **Stage 10 active-tab guard**: switch to a decoy tab after the first full-page segment | the next per-attempt foreground revalidation aborts `TAB_NOT_ACTIVE` rather than stitching decoy pixels | pass (fresh complete suite 35/35, 2026-08-25, six fresh-browser parts) |
| 34 | **Stage 11 Focus Zoom lifecycle + privacy export proof**: Focus Zoom tool → drag lens → auto-placed ~2× circular callout right of the lens, selected, tool returns to Select; derived connector visible and pointer-transparent inside one stable shell; live canvas interior verified OPAQUE immediately after creation; live square-normalized callout resize before pointerup with bitmap/CSS size parity and a guarded rescale (zero recompositions); five-point callout move keeps the SAME shell/source/canvas/rim/connector/handle nodes with ZERO privacy-safe recompositions and ZERO canvas paints; source lens move leaves the callout fixed, compositions stay rAF-deferred mid-drag, post-release refresh composes+paints once; a second Focus Zoom pairs independently (moving its lens leaves A untouched); Redact over the lens region; Download; decode PNG and sample five points inside the exported circle; Undo removes / Redo restores the Redact; inclusive Crop keeps a re-selectable, editable object; Reset Crop restores; Delete removes both circles | one-shot creation with deterministic placement and selection; live resize stays square with no stale-then-teleport; callout motion never resamples or repaints; every sampled callout pixel in the flattened export is opaque redacted (tolerance 0) with no raw leakage; history/crop/delete semantics match the shared editor contract | pass |
| 34b | **Stage 11 Focus Zoom LIVE-canvas magnification parity**: exact zoom control → create Focus Zoom → read the LIVE `.focus-canvas` bitmap directly: center column fully opaque right after creation; park the lens on a fixture sentinel line via source move; re-read the bitmap — the black stripe must occupy roughly twice its unmagnified share of the callout (~10% at 2× vs ~5% pass-through, 0% transparent) | proves the live editor shows genuinely magnified privacy-safe pixels matching export semantics, not a transparent circle over the screenshot | pass |
| 34c | **Phase B closure: source-ring visibility on a white/light screenshot**: capture `white.html` (pure white, near-invisible content) → create Focus Zoom entirely inside the white area → live `.focus-source` must keep its dashed style, contrast backing (box-shadow), and a border no thicker than the callout rim; exported PNG boundary band must be clearly non-white along the ring; connector unaffected | proves the deferred light-background ring polish landed: the lens stays findable on white without becoming a second callout | pass |
| 34d | **M-38 fix: menu/popover anchoring, keyboard menu contract, and one-panel-at-a-time exclusion**: narrow wrapped toolbar → Shapes/Privacy menus must anchor WITHIN their own trigger's horizontal span (fails if closer to the next control); ArrowDown/ArrowUp open with DOM focus on first/last item; arrows wrap; Home/End; Escape restores trigger focus (`document.activeElement` assertions); each options popover anchors to its own trigger; transition matrix (Privacy→Highlight/Marker/Text/Focus Zoom, Shapes↔Privacy both directions, Shapes→Highlight, Highlight→Privacy) always leaves exactly ONE toolbar panel open | proves both M-38 retest findings fixed structurally (shared trigger-containing anchors) and by state rule (closeToolbarTransientUI), without z-index masking or toolbar redesign | pass |

Report artifact: `tests/e2e/.artifacts/e2e-report.json` (written by each run).

### Workbench integration scenarios (2026-11-12, corrected 2026-11-13; agent evidence, owner acceptance pending)

Headless Edge 157, DPR 1. Filters: `workbench`, `overview` (run with
`--parts=3`), `overview-privacy`. An unknown `--focus` value runs the whole
inventory. Inventory is 85 scenarios with these five; the one full run on
2026-11-12 covered 83 (82 passed, 1 failed and since fixed) and predates the
two added on 2026-11-13.

| Scenario | Expected | Result |
| --- | --- | --- |
| `workbench layout` | Capture and strip rectangles unchanged across options open/change/close, select/deselect, multi-select, Delete, Crop in and out; rail at 760 px and wider, dock at 759 px; DOM order | pass (2026-11-13, focused run) |
| `workbench subtypes` | Strip segments switch Shape and Privacy tools exactly like the menu items with no history entry; radiogroup semantics, roving tabindex, arrow/Home/End; S/P/R/B unchanged; no conversion for a selected annotation | pass (2026-11-13, focused run) |
| `editor overview` | Hidden at Fit and below 760 px, shown at 100%; track click and indicator drag scroll the viewport with document, history, zoom and Undo state unchanged; indicator matches the visible fraction incl. committed crop and reset; thumbnail equals a downscale of the real PNG export, Redact interior solid; indicator keys do not leak; no overview node inside the stage; PNG identical with panel shown or hidden | pass (2026-11-13) |
| `editor overview privacy` | Placeholder up and thumbnail canvas cleared in the same task as pointerdown, during the drag and at pointerup for Redact, Blur and Pixelate creation, move, resize and group move; Escape and pointercancel recover the committed render; Undo and Redo hide at once then show correct pixels | pass (2026-11-13) |
| `editor overview rapid` | Three commits inside the debounce plus one injected during an in-flight render never expose outdated pixels and end on the final document; obsolete render discarded; 0 flatten and 0 canvas calls on indicator drag and scroll; Highlight/Text/Numbers/Focus/Crop have no `aria-haspopup`/`aria-expanded`/`aria-controls`, `aria-pressed` tracks the tool; Shapes/Privacy/Export `aria-expanded` track their menus | pass (2026-11-13) |

Unit: `editor-overview-geometry.test.js` (26) and `editor-overview-state.test.js`
(9) pass. The full unit suite last ran on 2026-11-12 (461/461), before the
state tests existed.

### Workbench finish polish scenario (2026-11-13; agent evidence, owner acceptance pending)

Joins the `guide-preview` filter (now 9 scenarios; inventory 86).

| Scenario | Expected | Result |
| --- | --- | --- |
| `guide-preview polish: selected row, rapid switching, loading feedback, disposed guard` | Opacity-only fade rule and reduced-motion rule present; selected Step row has no inset stripe and the same box as an unselected row; Edit/Preview round trips, a click burst and a history burst each end with one live view matching the URL, no fade class and full opacity; slowed Preview shows loading state, `aria-busy`, "Rendering…" slots with reserved aspect ratios, Print disabled and the title focused; a Preview left mid-render writes nothing afterwards; a fresh Preview settles with `aria-busy=false` | pass (2026-11-13) |

`guides-ui visual alignment` now asserts the selected row differs from an
unselected one by surface and border colour with no inset shadow (it used to
assert a fixed border colour and a leading marker).

### Hybrid finish direction (2026-11-15; agent evidence, owner acceptance pending)

Inventory is 87 scenarios. New: `guides-ui library menu` (joins `guides-ui`,
now 8): separate cover and title links, menu button semantics, focus in and
return, arrows/Home/End, Escape, outside click, one menu at a time, Open,
keyboard Delete with scoped deletion, Cancel and completion focus, count
update. Result: pass (2026-11-15).

Existing scenarios extended, all passing on 2026-11-15: `export menu ui`
(icon and label on Add to Guide / Copy / Export, DOM and visual order,
Exported feedback glyph, no bar shift), `context bar a11y` (centred clusters,
zoom-mode state), `editor dock shell` (shortcut letters on rail focus, no
overview transition), `workbench subtypes` (neutral selected segment).
Guide scenarios updated for the new structure (menu-based delete, bar button
set "Guides, Edit, Print", sheet scrolling in the rail-stability check).

## Manual test matrix (needs a human on real Chrome)

Priority order. For each: load the unpacked extension, open the page, click the
Tall toolbar button, choose **Capture full page**, and observe.

| ID | Scenario | Where | Expected | Observed | Pass? |
|---|---|---|---|---|---|
| M-01 | Install unpacked in Chrome | `chrome://extensions` → Developer mode → Load unpacked → this folder | extension loads, no errors | **PASS (owner, real Chrome, 2026-08-17)** | ✅ |
| M-02 | Popup on a normal site | any https page | two enabled buttons | **PASS (owner, real Chrome, 2026-08-17)** | ✅ |
| M-03 | Full page, exact affected real webpage | the webpage that previously showed the artifact | complete PNG, no seams or repeated root scrollbar, right-edge content intact, preview opens, page restored | **PASS (owner, real Chrome, 2026-08-17)** | ✅ |
| M-04 | Preview controls | after any capture | zoom in/out/fit/100 %, keyboard Ctrl +/-, 0, 1 | **PASS (owner, real Chrome, 2026-08-17)** | ✅ |
| M-05 | Download PNG | preview → Download | file saved as `PageCapture-…_<host>.png`, opens correctly | **PASS (owner, real Chrome, 2026-08-17)** | ✅ |
| M-06 | Copy to clipboard | preview → Copy → paste into an editor | PNG pastes | **PASS (owner, real Chrome, 2026-08-17)** | ✅ |
| M-07 | chrome:// page | `chrome://settings` | popup shows "cannot be captured" inline | automated evidence now sufficient: the same restricted-page policy (`src/shared/pages.js`) is unit-covered for every browser-internal scheme and E2E-verified on about:blank (scenario 14); the inline popup message path is unchanged since owner validation of the popup. Optional owner spot-check only | — |
| M-08 | Chrome Web Store page | any store listing | blocked as restricted | superseded: store pages are covered by the same policy as M-07 (unit + E2E scenario 14); a dedicated manual row adds no information. Retired 2026-08-26 | — |
| M-09 | Local HTML file | `file://` to a fixture (enable "Allow access to file URLs") | capture works; without the setting a clear error appears | still needs owner spot-check (requires toggling the file-access setting; not automatable in this harness). The Stage 10 gating half was owner-validated in M-36; the enabled-file:// capture itself remains untested manually | _pending_ |
| M-10 | DPR > 1 display (laptop HiDPI) | any long page | sharp native-resolution output, no seams | accepted limitation / deferred: physical HiDPI hardware has not been available; explicitly NOT blocked by browser-zoom passes (M-11 etc.). Owner decision 2026-08-26: desirable, not a Phase B closure blocker; run when suitable hardware exists | _open (non-blocking)_ |
| M-11 | Zoomed browser (Ctrl+wheel) at 80 %/100 %/125 % | long page | correct output dimensions, no scaling artifacts | **PASS (owner, real Chrome, 2026-08-17)** | ✅ |
| M-12 | SPA (React/Vue app) | any SPA route | captures current view; scroll restored | still needs owner spot-check: SPA route changes during capture remain an untested manual gap (KNOWN_ISSUES "Not-yet-tested"). Automation cannot easily simulate a real SPA here; core scroll/restore mechanics are covered by scenarios 8–9 | _pending_ |
| M-13 | Switch tab mid-capture | start capture, click another tab quickly | error surfaced, page state restored on return | automated evidence now sufficient: E2E scenario "tab switch abort" proves `TAB_NOT_ACTIVE` without stitching decoy pixels; the per-attempt foreground revalidation (Stage 10) strengthened it further and is unit-covered. Superseded by automation 2026-08-26 | — |
| M-14 | Navigate mid-capture | start capture, press a link mid-scroll | clean error, no stuck state | automated evidence now sufficient: navigation abort shares the bridge/SW error paths covered by the tab-switch E2E and the restore-always-runs contract (unit-tested); residual risk documented in KNOWN_ISSUES #8 | — |
| M-15 | Video page (YouTube etc.) | video playing | frame or black area where video is (documented limitation) | accepted limitation: outcome is inherently non-deterministic (DRM/compositing) and already documented (KNOWN_ISSUES #7); a manual pass would assert nothing actionable. Retired as a test 2026-08-26 | — |
| M-16 | WebGL/canvas page (e.g. three.js demo) | any WebGL demo | content appears in output | still needs owner spot-check (low priority): captureVisibleTab captures composited output so WebGL *should* appear; remains formally unverified (KNOWN_ISSUES "Not-yet-tested") | _pending_ |
| M-17 | Very tall page (e.g. 50,000 px generator or long feed) | long real page | capture completes or truncation notice shown | automated evidence now sufficient: E2E covers 10,500 px acceptance stitching (16 segments), growth mid-capture to the 50-segment cap, canvas-limit rejection (`PAGE_TOO_LARGE`), and horizontal overflow; a longer real page exercises the same code paths | — |
| M-18 | **Regression retest of the reported defect**: visible-area capture on a normal page | any page | preview shows the screenshot within a couple of seconds (NOT stuck on "Loading capture…"); SW console shows `[PageCapture:handoff] stored/claimed` lines | **PASS (owner, real Chrome, 2026-08-17)** | ✅ |
| M-19 | Reload preview while its tab is still open | after a capture, press F5 in the preview tab | screenshot renders again (artifact still within TTL) | **PASS (owner, real Chrome, 2026-08-17)** | ✅ |
| M-20 | **Classic root-scrollbar regression** | exact long page that showed the defect, Windows Chrome with a visible classic vertical scrollbar | no repeated thumb/track on the final image's right edge; rightmost page content remains; original scroll restored | **PASS (owner, real Chrome, 2026-08-17)** | ✅ |
| M-21 | Stage 2 Crop creation and adjustment | preview Crop mode; normal and reverse drags; move; representative corner, horizontal-edge, and vertical-edge handles; tall scrolled screenshot | selection stays within source bounds and remains natural across the supported zoom levels | **PASS (owner, real Chrome, latest report)** | ✅ |
| M-22 | Stage 2 Crop commit/cancel/reset | existing crop and new crop | Apply commits; Cancel/Escape restore the prior committed document; editing an existing crop and Reset/Remove work | **PASS (owner, real Chrome, latest report)** | ✅ |
| M-23 | Stage 2 Undo/Redo | buttons, Ctrl+Z, Ctrl+Y, Ctrl+Shift+Z; divergent edit | document edits undo/redo; divergent edit clears the old redo path; zoom is not undone | **PASS (owner, real Chrome, latest report)** | ✅ |
| M-24 | Stage 2 cropped export | Download and Copy after Apply | exact cropped region is produced; dimming, handles, and controls are excluded | **PASS (owner, real Chrome, latest report)** | ✅ |
| M-25 | Stage 2 pristine and capture regressions | uncropped export plus visible/full-page capture | pristine export, visible capture, full-page capture, full-page scrollbar cleanup, and scroll restoration remain correct | **PASS (owner, real Chrome, latest report)** | ✅ |
| M-26 | Stage 2 preview reload behavior | F5 after a crop | source capture returns; crop/history reset remains intentional | **PASS (owner, real Chrome, latest report)** | ✅ |
| M-27 | Visible-area classic root-scrollbar regression | exact affected page or any scrollable Windows Chrome page with a visible classic root scrollbar; choose **Visible area** | no native track/thumb at the right edge; legitimate right-edge content remains; screenshot height remains viewport height; source layout/scroll position are unchanged; preview Fit/100%, Crop, Undo/Redo, Download, and Copy use that cleaned source | **PASS (owner, real Chrome, 2026-08-17)** | ✅ |
| M-28 | Stage 3 Rectangle interaction and export | use a normal and a tall full-page screenshot; draw top-left→bottom-right and reverse; select/move and resize representative corner, horizontal-edge, and vertical-edge handles while crossing outside the object; Delete/Escape; Undo/Redo + divergent edit; Crop then Reset; Download/Copy at Fit/100%/zoom | Rectangle follows the pointer continuously without jumps/snaps; Rectangle remains source-aligned and clamped; one-shot tool returns Select; Crop clips without destroying it and Reset reveals it; exports contain only the selected source/crop plus annotation (never editor UI) | **PASS (owner, real Chrome, latest report)** | ✅ |
| M-29 | Stage 4 Arrow, Highlight, and Numbered Marker | use a normal and tall full-page screenshot; create/select/move/resize Arrow and Highlight at Fit/100%/125%; edit both Arrow endpoints; create/delete/recreate/move markers; Crop then Reset; mixed selection/delete and Undo/Redo; Download/Copy | all objects remain source-aligned and smooth; arrowheads remain correct; marker labels remain stable (`1,3,4`) and restore through history; Crop is non-destructive with documented partial clipping; tall/scrolled and Fit/100%/125% geometry stays correct; exports contain the flattened annotations but never editor UI | **PASS (owner, real Chrome, latest report)** | ✅ |
| M-30 | Stage 5 Text Box existing-object editing | use normal and tall full-page screenshots: create, type multiline text, outside-click/Ctrl+Enter commit, Escape cancel; single-click select then double-click both selected and unselected Text; Enter edit shortcut; move; empty existing deletion; Undo/Redo; Crop/Reset; Fit/100%/125%; Download/Copy | new Text focuses immediately; ordinary outside-click commits; double-click focuses preloaded native editing without duplicate history; Ctrl+Enter remains optional; exports flatten Text but never editor UI | **PASS (owner, real Chrome, latest owner report)** | ✅ |
| M-31 | Refined Stage 6 Editor UI + Style Foundation | normal and tall screenshots: keyboard/open Shapes → Rectangle/Arrow; selected-object and no-selection property modes; each style control; per-tool remembered defaults; style Undo/Redo; mixed Crop/Reset; Download/Copy | no overlap/clip at narrow width; selected styles update only that object, defaults affect only new matching objects; preview/export match; direct pristine export remains after defaults-only changes | **PASS (owner, real Chrome, latest owner report)** | ✅ |
| M-32 | Stage 7 Straight Line + Ellipse owner review | normal and tall screenshots: open Shapes → Rectangle/Ellipse/Line/Arrow; create, select, move, resize Ellipse; edit Line start/end endpoints; verify Line hit target and no Fill control; change independent Line color/thickness and Ellipse stroke/fill defaults; Crop/Reset; Undo/Redo; Download/Copy and mixed export at Fit/100%/zoom | source-pixel geometry remains aligned and continuous; reverse and near-zero gestures behave correctly; styles affect the selected object or only the matching next-object default; crop is non-destructive; exports contain Line/Ellipse but no editor UI | **PASS (owner, real Chrome, latest owner report)** | ✅ |
| M-33 | Stage 8 Privacy owner review | normal and tall screenshots: Privacy → Blur/Pixelate/Redact; reverse create, move, eight-handle resize; Light/Medium/Strong and Small/Medium/Large defaults/selected styles; Black/White Redact; Crop/Reset; Undo/Redo; mixed sharp annotations; Download/Copy | Blur/Pixelate use visibly local effects; Redact is opaque in the final export; normal annotations stay sharp/on top; source geometry remains stable, crop is non-destructive, and editor UI never exports | **PASS (owner, real Google Chrome, latest owner report)** | ✅ |
| M-34 | Stage 9 Capture Area owner review | normal/reverse selection on a scrollable real page; Escape; 80%/100%/125%; classic scrollbar; selection then Rectangle/Text/Redact/Crop/Undo/Redo/Copy/Download | selected image only, no dim/border leak, no scrollbar gutter, correct source dimensions, Escape leaves page interactive, editor source starts at selected top-left | **PASS (owner, real Google Chrome, 2026-08-22)** — full checklist covered: initial draw, draw → adjust → explicit confirm, move, all eight handles, Enter and Capture-button confirmation, Escape, reverse drag, 80%/100%/125% browser zoom, scrolled page, native/root scrollbar edges, editor handoff, Crop, Undo/Redo, Copy, Download. Browser zoom is not physical-HiDPI evidence: DPR > 1 remains unverified | ✅ |
| M-35 | Stage 8 privacy live-resize owner retest | normal screenshot: select Blur, resize from representative handles; repeat with Pixelate; watch during the drag, not only after release | resize follows the cursor continuously; bounding box and all eight handles track the live draft; raster refreshes live; no snap/teleport on pointer release; Capture Area still works | **PASS (owner, real Google Chrome, 2026-08-22)** | ✅ |
| M-36 | Stage 10 Capture & Editor Hardening owner review | start a long capture then switch tabs; start Capture Area, reopen the popup, then Escape; confirm Capture Area again; close and F5-reload a preview inside its handoff lifetime; open a `file://` page with file access disabled | switched capture reports a clear error and restores the page; popup names the active selection and returns idle after Escape; valid selection still hands off correctly; preview reload works until its TTL/store bound; only the disabled local-file page is gated with the enablement message | **PASS (owner, real Google Chrome, 2026-08-25)** — all five checks covered: mid-capture tab switch aborts safely with no decoy-tab pixels stitched; reopening the popup during an active Capture Area session shows the area-selection/busy state; Escape cancels the selection and a reopened popup shows normal idle state; a valid Capture Area selection still hands off to the editor correctly; preview F5/reload works within its normal handoff lifetime; only the file:// page with extension file access disabled is gated while normal https:// pages remain capturable. Browser zoom evidence only: physical HiDPI/DPR > 1 remains unverified | ✅ |
| M-37 | Stage 11 Focus Zoom owner review | create Focus Zoom by drag (and by tiny click); verify auto-placed ~2× circular callout and return to Select; move the source lens; move and resize the callout at Fit/100%/125%; change border color/thickness; Undo/Redo/Delete; Crop over and Reset; magnify regions covered by Blur, Pixelate, and Redact; Download/Copy and inspect the exported circle pixels. **Owner real-Chrome feedback:** performance refinement CONFIRMED smooth (all gestures); source ring and connector render; the live-preview transparency finding from 2026-08-25 was fixed (explicit sample-cache vs paint-state separation) and retested. **PASS (owner, real Google Chrome):** creation, live magnified preview, callout movement, callout resize, source movement, performance/smoothness, connector behavior, multiple Focus Zoom annotations, privacy-safe behavior, Download output, Copy output | callout is placed inside the visible region and selected; the LIVE circle visibly contains magnified content at all times (no transparency, no plain pass-through); lens move does not disturb the callout; resize stays square within 1.25×–8× without moving the lens; styles persist through history; crop never rebases geometry; Blur/Pixelate appear equally obscured inside the lens, Redact stays fully opaque inside the lens, and no raw hidden pixels are ever visible in preview or export; interaction remains smooth with no snap on release. Deferred non-blocking polish: source dashed ring can be hard to see on white/light backgrounds (consolidated minor UI/visual pass later). Physical HiDPI/DPR > 1 remains unverified | ✅ PASS |
| M-38 | Phase B Closure & Editor Hardening owner review | A. Focus Zoom source ring on a white/light screenshot AND a dark screenshot: source stays easy to find, still clearly secondary to the callout, no second-callout look. B. Toolbar at normal desktop width and a narrower window: no overlap/clipping/wrap chaos, active tool state understandable. C. Popovers/menus: open/close via mouse and keyboard, Escape closes and returns focus, nothing renders off-screen. D. Core regression: capture → one ordinary annotation → one privacy tool → Focus Zoom → Copy → PNG Download. E. Physical HiDPI/DPR > 1 checklist only if suitable hardware exists (otherwise stays an explicitly unverified accepted gap) | ring visible on light backgrounds without competing with the callout; toolbar usable and legible at narrow widths; keyboard-only operation reaches every tool with a visible focus ring; Escape behaves consistently; capture/edit/export workflow unchanged; no regression in any Stage 1–11 behavior. Phase B formally closes on this PASS | **FINAL: PASS (owner, real Google Chrome, 2026-08-26).** A. Source-ring contrast on light AND dark screenshots PASS — ring easy to find, clearly subordinate to the callout, no second-callout look. B. Toolbar at normal and narrower widths PASS — wrapping clean, no overlap/clipping; Shapes dropdown anchors under Shapes; Privacy dropdown anchors under Privacy. C. Mouse + keyboard PASS — Shapes ArrowDown/ArrowUp navigation, Privacy keyboard navigation, Home/End menu navigation, Escape close with focus restoration, tool option popovers anchor to their own trigger, Privacy menu closes when Highlight/Marker/Text/Focus Zoom options open, Shapes menu closes when another transient tool panel opens, exactly one toolbar transient panel visible at a time. D. Core regression PASS — ordinary annotation, privacy-tool, and Focus Zoom regression all clean; Clipboard Copy and PNG Download verified. E. Physical HiDPI/DPR > 1 checklist NOT run (no suitable hardware) — remains the explicitly documented non-blocking accepted gap (M-10). **History:** RETEST 1 (2026-08-26) was PARTIAL — ring contrast PASS, narrow-width wrapping PASS, Privacy anchoring PASS, core regression PASS; still FAILING then: Shapes anchoring under the next control and a Privacy-menu/Highlight-options overlap; corrected via shared trigger-containing anchor wrappers and the single closeToolbarTransientUI seam before this final retest | ✅ PASS |
| M-39 | M-PROD1 editor tool shortcuts owner review | any screenshot: press V/R/H/T/N/B/F/C; S and P open menus; Caps Lock words; Shift+letter; held key repeat; type letters inside Text editing and INPUT popover focus; open Shapes/Privacy menu then press a tool letter; start Crop then press a tool letter; N → place 1,2,3 → V | letters switch tools only in safe canvas context; S/P open menus without activating a child; uppercase works; Shift/repeat fire nothing; typing never switches tools; menu/Crop ownership blocks letters; Numbers stays continuous with stable labels; other tools one-shot back to Move | **PASS (owner, real Chromium/Brave)** | ✅ |
| M-40 | M-PROD1 Backspace parity owner review | select an annotation and press Backspace vs Delete; Backspace inside Text editing; Ctrl/Shift+Backspace; Backspace during Crop; Undo after delete | plain Backspace deletes exactly like Delete outside editable/Crop contexts; editable and modified/repeat Backspace stay native; Crop blocks deletion; Undo restores with numbering intact (D050) | **PASS (owner, real Chromium/Brave)** | ✅ |
| M-41 | M-PROD1 browser capture commands owner review | `chrome://extensions/shortcuts`: confirm Visible = Alt+Shift+V, Full = Alt+Shift+F, Area = Not set. Popup CLOSED: Alt+Shift+V on a normal page; Alt+Shift+F on a long page; temporarily bind Area → overlay → Escape, then again → select + Enter; Visible during a Full run; Visible/Full during an Area selection; command on an unsupported page; popup Visible/Full/Area | shortcuts registered as listed; popup-closed Visible/Full capture to Preview with page restored; Area overlay cancels/confirms through the existing flow; busy commands start nothing and Area survives; unsupported page fails with no crash or bogus Preview; popup capture unchanged | **PASS (owner, real Chromium/Brave)** — Alt+Shift+V PASS, Alt+Shift+F PASS, Area unbound PASS, Area runtime PASS, full-busy PASS, area-busy PASS, unsupported PASS, popup regression PASS, editor regression PASS | ✅ |
| M-42 | M-EXP1 Export menu + JPEG download UX owner review (real Google Chrome, 2026-09-09) | capture → editor: open the Export menu; download PNG, JPEG High, JPEG Medium, JPEG Compact; edited-screenshot JPEG; Crop → JPEG; Redact/Blur/Focus JPEG; active-Text export; menu keyboard (arrows/Enter/Escape); letter shortcut with menu open; Shapes/Privacy/Export panel interplay; outside-click/focus-leave; Copy paste; 380px-narrow window; saved-Step JPEG without saving the step | Export menu shows exactly PNG Lossless + JPEG High/Medium/Compact as immediate actions; all four downloads open with correct format/extension; edited/Crop/privacy/Focus JPEG pixels correct; active Text commits on export; keyboard contract holds; tool letters suppressed while menu owns interaction and restored after; one-panel rule holds; Copy still pastes PNG; menu usable at narrow width; saved-Step revision unchanged by export | **PASS (owner, real Google Chrome, 2026-09-09) — 15/15, issues none.** Manual real-browser evidence, not automated. Physical HiDPI/DPR > 1 remains unverified | ✅ |

### What to send back after manual testing

1. Which M-IDs passed/failed
2. For failures: console errors from the page (F12), service-worker errors
   (`chrome://extensions` → Tall → "service worker" link), and the produced
   screenshot if it looks wrong
3. The URL of any problematic page (public pages only)

## Static review coverage

All shipped code was written and re-reviewed in one pass; the self-audit
(DECISIONS.md D017–D019 record its fixes) covered DPR math, off-by-one risks,
final-segment handling, races, interruption, restoration, memory, permissions, and
UX states. Unreviewed-by-human code paths: none known.
