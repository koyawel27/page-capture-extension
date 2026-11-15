# KNOWN_ISSUES

Honest inventory of what does not work or only partially works in V1 (Phase A).
None of these are hidden elsewhere; the preview surfaces truncation notices where
applicable.

## Hybrid finish direction (implemented 2026-11-15; owner acceptance pending)

- **Guide and Step titles are multi-line text areas** (were single-line
  inputs) so long titles wrap. Enter is swallowed and pasted line breaks
  become spaces. Ids, labels, length limit and autosave are unchanged.
- **Steps rail stability now comes from independently scrolling columns.**
  The sticky rail and viewport floor (item 20) are removed. Measured 0 px at
  1366x768 and 1024x768; not measured at other sizes or in headed Chrome.
- **Bar Tab order changed in the editor:** Add to Guide and the saved-Step
  actions now precede Copy and Export. The Guide chooser opens under the
  right edge of the action row rather than under its button.
- **Back control reads "Guides"**; accessible name stays "Back to My Guides".
- **Document serif depends on the operating system** (Sitka on Windows;
  Iowan, Charter, Cambria or Georgia elsewhere). Only Windows 11 rendered.
- **Sheet is narrow between 821 and 1100 px** and the column is capped at
  868 px on very wide windows.
- **My Guides cover is not a Tab stop** (the title link is); pointer users
  can click either.
- **Preview keeps the "Preview" eyebrow and "Step N — Title" headings**; the
  reference's number glyph was not adopted.
- **Eight editor E2E filters were not repeated after three late source
  fixes**; see HANDOFF. The full inventory and full unit suite were not run.

## Workbench finish polish (implemented 2026-11-13; owner acceptance pending)

- **Edit / Preview click bursts are one navigation.** The first click wins
  and later clicks in the burst are dropped (unchanged router behaviour).
- **View fade is unverified outside a visible headless page.** It is skipped
  in hidden tabs, so the E2E run only proves it leaves no class and full
  opacity behind.
- **Workspace step list appears after the shell.** The load order was not
  changed; the fade covers the shell only.
- **Preview slots reserve height only when the saved step document records
  its size.** Otherwise the slot grows when the image settles.
- **Resting borders were not softened**; only the selected Step border and
  the title focus ring changed. The popup's active-guide block and chip keep
  a brass stripe.
- **Guide title text moved about 8 px right** to align with the description.

## Workbench integration (implemented 2026-11-12, corrected 2026-11-13; owner acceptance pending)

- **Whole-page overview pauses above 50 megapixels** (about 1280x39,000).
  Its thumbnail comes only from the export flatten, which is synchronous:
  0.8 s at 38 MP, 2.5 s at 83 MP in a standalone harness. Above the guard the
  panel shows a neutral paused state. Lifting it needs a scaled flatten in
  `editor-flatten.js`, which was out of scope.
- **Overview is hidden at Fit and below 760 px.** It shows only when the
  capture at the current zoom is taller than two viewport heights. Wheel over
  the panel does not scroll the page.
- **Overview thumbnail is blank while it refreshes** (corrected 2026-11-13;
  it previously kept a dimmed old thumbnail for up to 1.5 s, which could show
  content just covered by a privacy annotation). Any document change clears
  the thumbnail and shows a neutral placeholder in the same task; privacy
  gestures keep it hidden from pointerdown until a render of the committed
  document completes. The refresh takes the 250 ms debounce plus render time
  (about 0.33 s at 10,500 px, 0.45 s at 30,000 px after pointerup). A plain
  click on a privacy annotation and a cancelled privacy gesture each cost
  one refresh. Proof is same-task DOM state in the hidden E2E page plus one
  visible-page frame check on a stubbed capture; not checked in headed
  Chrome or with a GPU canvas.
- **Fit scale is read twice in `applyZoom()`** (stage, then annotations). A
  baseline gap under the stage made the two differ when scrollbars toggled;
  that trigger is fixed (`vertical-align: top` on `.editor-stage`). The
  double read remains, so another scrollbar-toggling layout could bring the
  mismatch back until the next resize callback.
- **Escape is one press** to leave a drawing tool or clear a selection; the
  options strip can no longer be dismissed (D063).
- **Tool-button popup semantics corrected 2026-11-13.** Highlight, Text,
  Numbers, Focus and Crop no longer declare `aria-haspopup`, `aria-expanded`
  or `aria-controls`; `aria-pressed` carries the active tool. Their titles
  still say "options" (for example "Highlight options (H)"). Not tested with
  a screen reader.
- **`--focus=overview` needs `--parts=3`.** In one session the hidden runner
  page throttles timers after about two minutes and the three overview
  scenarios stall.
- **Rail scrolls vertically** in windows too short for nine tools. At 760 px
  wide with the overview shown, the viewport is about 537 px wide.
- **Guides:** a true "Save failed" state was not rendered; the page top bar is
  hidden in Workspace and Preview (the view bar carries the brand).
- Unchanged: dark Text-editing readability; 2.3 px toolbar shift during the
  Copied / Exported label.

## Export dropdown anchoring (fixed and owner-accepted 2026-11-11)

- The owner reported the Export menu displaced to the left of the Export
  button. Reproduced in headless Edge 157 (DPR 1) before the fix: at 1366 px
  the menu's right edge sat 129 px left of the button's (the viewport inset
  from the right edge), at 420 px it was clipped 5.7 px off-screen in ordinary
  editing and 103.8 px in saved-Step editing, and its labels wrapped.
- Cause (confirmed): `positionExportMenu()` in `src/preview/preview.js`
  assigned a viewport-relative inset as `style.right` on `.export-menu`,
  which is absolutely positioned inside the `.export-anchor-wrap`, so the
  value was applied in the wrong coordinate system.
- Fix: the viewport-space target (right edges aligned, shifted only to stay 8 px
  inside the viewport) is converted to the wrap's coordinates before it is
  applied; `.export-menu` gets `width: max-content` (capped to the viewport)
  so labels no longer wrap; an open menu re-anchors on window resize and when
  the toolbar, its secondary group or the menu itself resizes. Export actions,
  presets, keyboard handling, dismissal and focus return are unchanged.
- Remaining limits: after the fix the gap below Export is 5 px and the right
  edges match (0 px) in 17 headless measurements (ordinary and saved-Step
  editing at 1366/560/420, resizing while open, and a forced toolbar content
  change that wraps the secondary group, where the menu clamps to the left
  viewport margin, measured at 7.6 px because the offset is rounded to whole
  pixels). Agent verification excludes DPR above 1, real headed Chrome and
  RTL. The owner subsequently approved checkpointing the fix; browser,
  viewport, DPR and exact manual checks were not recorded. Evidence:
  `design/slice-1b-export-anchoring/`.

## Fixed during hardening (kept for the record)

- **Preview stuck on "Loading capture…" forever (first real-Chrome report, fixed).**
  Author CSS (`display: flex`) overrode the UA's `[hidden] { display: none }`, so the
  loading overlay could never dismiss even though the capture pipeline had fully
  succeeded. Fixed via a `[hidden] { display: none !important }` reset, explicit
  overlay management, bounded claim retries + watchdog (D021), and an e2e
  regression test that loads the real preview page.
- **Handoff lost if the service worker was terminated before the preview claimed
  the artifact (fixed).** Artifacts now mirror to `chrome.storage.session`
  (memory-backed, TTL-bounded; D020), verified by an e2e test that kills the
  worker via CDP and then renders the preview from the session mirror.
- **Repeated native vertical scrollbar in full-page output (fixed and owner-
  validated).** On Windows classic-scrollbar pages,
  `captureVisibleTab` included the root scrollbar in every bitmap and the stitcher
  copied that column unchanged. Full-page stitching now derives the CSS content
  rectangle from root viewport geometry and crops that source rect only when the
  bitmap itself spans the wider `innerWidth` viewport. It never hides the scrollbar
  or mutates layout; overlay/no-width and already-content-width bitmaps are left
  unchanged. Owner validation on the exact affected webpage passed at Chrome
  100%, 80%, and 125% zoom with intact right-edge content, correct stitching, and
  restored scroll position. See D023 and M-20.
- **Native vertical scrollbar gutter in visible-area output (fixed and owner-
  validated).** Visible captures now use the same geometry-derived source crop
  as full-page stitching after a read-only bridge measurement. The crop runs only
  when the bitmap itself spans `innerWidth`; it retains overlay/no-width and
  already-content-width bitmaps exactly, does not hide a scrollbar, and never
  changes the page layout. Headless E2E verifies content-width output, intact right
  edge, unchanged viewport height/scroll position, and preview Crop/export handoff.
  Owner validation on a real Windows classic-scrollbar page passed at Chrome 100%,
  80%, and 125%, including Fit/100%, Crop, Undo/Redo, Download, and Copy. Physical
  HiDPI/DPR > 1 remains unverified. See D026 and M-27.
- **Rectangle move/resize visibly snapped during active interaction (fixed;
  owner-validated).** The initial Stage 3 code updated
  the interaction's draft geometry but kept rendering the committed annotation,
  making the completed pointer-up document commit appear as a jump. Active drafts
  now update the stable editor-overlay presentation continuously under pointer
  capture, retain fractional live coordinates, and canonicalize to source pixels
  only for the single pointer-up history commit. Unit and headless E2E cover
  immutable origins, Fit/125% zoom, Crop-local interactions, pointer capture, and
  tall scrolled previews. Owner real-Chrome validation then confirmed continuous
  move and resize at Fit, 100%, and 125%, with Crop, and on tall/scrolled
  screenshots; no pointer-up snap remained. Physical HiDPI/DPR > 1 is separate and
  remains unverified.

- **Stage 5 Text Box and refined Stage 6 Editor UI + Style Foundation owner
  validation (now accepted).** Real Chrome owner validation confirmed the
  delegated two-click pointer candidate's physical double-click editing of
  existing Text, plus Text creation/editing, outside-click commit, Escape cancel,
  movement, full 2D bounding-box interaction, all eight resize handles,
  width-driven wrapping without font-size scaling, manual extra height, minimum
  content height, Text style controls, compact tool-owned popovers,
  Shapes/Highlight/Marker/Text menu behavior, viewport containment, accessible
  swatches, active-tool clarity, and continued Rectangle/Arrow/Highlight/Marker/
  Crop/Undo/Redo/Copy/Download/mixed styled export. Physical HiDPI/DPR > 1
  remains unverified. Stage 7 Line and Ellipse are also owner-accepted in real
  Google Chrome; physical HiDPI/DPR > 1 remains unverified.

- **Stage 8 Privacy Tools owner validation (now accepted).** Real Google Chrome
  owner validation confirmed Blur, Pixelate, and Redact creation, movement, and
  resize; Blur strength, Pixelate block-size, and Redact Black/White behavior;
  non-destructive Crop/Reset; sharp normal annotations above privacy regions;
  Download and Clipboard Copy output; opaque Redact output without selection
  handles or editor controls; tall screenshot interaction; and Stage 5/6/7
  regressions. Blur and Pixelate are visual obscuration, not secure redaction.
  Redact becomes an opaque replacement only in flattened exported/copied pixels;
  the original local source remains immutable inside the editor until export.
  Physical HiDPI/DPR > 1 remains unverified.

## Known limitations (by design for V1)

1. **Sticky headers / fixed footers / floating buttons repeat in every segment.**
   They are viewport-positioned, so each captured segment contains a copy. Fixing
   this reliably (capture once, then hide) is Phase C clean-capture work
   (DECISIONS.md D014). Automated e2e covers the "capture succeeds, geometry
   correct" part; the repetition itself is visible in the output.
2. **Horizontal overflow: only the viewport-width slice is captured.** Pages wider
   than the viewport are stitched vertically only. A horizontal scrollbar also
   shrinks the scrollable range slightly, which can mark the result truncated
   (`scroll-limited`) even though the missing strip is only the scrollbar height.
3. **Custom scroll containers** (body locked to viewport height, inner `div` with
   `overflow: auto`): the window cannot scroll, so only the outer viewport is
   captured; the result is marked `scroll-limited` when content remains. Proper
   support would require detecting and scrolling the inner container.
4. **Segment cap = 50.** Extremely tall/infinite-scroll pages are captured up to
   the cap and marked truncated (`segment-cap`).
5. **Very tall pages beyond canvas limits** (side > 65,535 px or area > 2²⁸ px at
   device resolution) fail with `PAGE_TOO_LARGE` instead of downscaling. A
   downscaling or tiling strategy is Phase C.
6. **Pacing is quota-bound:** Chrome allows 2 `captureVisibleTab` calls/second, so
   full-page captures take ≈ 1 s per viewport segment (10,500 px page ≈ 10 s in
   the automated environment). Not fixable from the extension; progress is shown.
7. **Animations/videos may differ between segments.** CSS animations keep running;
   each segment shows its own moment in time. Videos show a captured frame (or
   black, depending on DRM/compositing). Pausing is Phase C.
8. **Active-tab API boundary:** the originating tab is re-fetched and verified active
   immediately before every real `captureVisibleTab` call, including a retry after
   pacing or quota backoff. The headless E2E mid-capture tab-switch regression aborts
   `TAB_NOT_ACTIVE` rather than stitching the decoy tab. Chrome does not provide an
   atomic tab-id-specific `captureVisibleTab` API, so a switch in the irreducible gap
   between that check and the browser capture remains an API-level residual risk.
9. **Mid-capture page shrink:** the loop keeps the largest observed page height,
   so a page that shrinks may be over-marked truncated. Never produces gaps.
10. **No explicit cancel button** in V1. Switching tabs, resizing the window, or
    navigating away cancels with a clear error. (Intentional cancel is Phase C.)
11. **PDF viewer pages are rejected** (content scripts cannot run there).
12. **HiDPI/DPR > 1 remains unverified.** Browser zoom at 80%, 100%, and 125% is
    owner-validated, but browser zoom is not equivalent to physical/device-pixel-
    ratio validation (see TEST_MATRIX.md M-10/M-11).
13. **Oversized captures (> 10 MB PNG data URL) are not mirrored to session
    storage** (quota). If the service worker happens to be terminated between
    capture and preview, such a capture is lost and the preview shows a clear
    "capture again" card. Memory handoff otherwise works normally.
14. **Reloading the preview after its tab was closed** (or after the 10-minute
    TTL / browser restart) shows "capture no longer available" — captures are not
    persisted as history by design; take a new capture.
15. **Very large PNGs over extension messaging**: claims near the message-size
    ceiling could fail; the preview shows the bounded error card instead of a
    partial image.
16. **Crop/annotation edits and Undo/Redo are preview-tab ephemeral.** Reloading
    the preview can reclaim the original capture artifact while its handoff TTL
    remains valid, but it intentionally starts a fresh editor document with no
    crop, annotation, or history. This avoids turning the temporary screenshot
    handoff into an editor-history store.
17. **An annotation partly hidden by a committed crop is selectable but not
    movable/resizable or text-editable until fully visible.** This intentional Stage
    3–8 policy applies to Rectangle, Ellipse, Line, Arrow, Highlight, Numbered Marker, Text, Blur, Pixelate, and Redact; it preserves the
    object's unmodified source-pixel geometry rather than applying an ambiguous
    cropped-local constraint. Reset or expand the crop to edit it.
18. **Blur and Pixelate are visual obscuration, not secure redaction.** They alter
    only their local preview/export region; Redact is the opaque replacement tool
    for flattened output. Because the editor keeps the original source immutable,
    Redact remains reversible inside the editor until Download/Copy.
19. **Focus Zoom's source-region dashed ring had low contrast on white/light
    screenshot backgrounds** (owner feedback, M-37 acceptance, 2026-08-26).
    RESOLVED during Phase B Closure & Editor Hardening: the ring keeps its
    dashed, thinner-than-rim form but now carries a restrained contrast
    backing — a hairline light/dark halo just outside the stroke and a faint
    dark veil just inside (live preview via box-shadow; export via two
    hairline canvas veils), with live opacity raised 0.55 → 0.85. An E2E
    proof on a pure-white fixture (`white.html`) verifies visibility,
    subordination to the callout rim, and an untouched connector.
    **RESOLVED CONFIRMED: PASS (owner, real Google Chrome, M-38, 2026-08-26)** —
    ring visible on light backgrounds, still subordinate to the callout.
20. **Guide Workspace: bottom-of-page tall → short Step switch moved the
    Steps rail 183px** (agent review, Edge 156, 1366×768, 2026-11-07,
    M-BRAND1 A5.1P3). The sticky rail fell back to its in-flow position
    once the shorter document could no longer scroll past the header. Clicks
    aimed at the old row positions missed the intended selection 5/5 times;
    selection logic itself was correct.
    FIXED (A5.1P3 follow-up, owner-accepted 2026-11-07): a viewport floor on the
    desktop `.workspace-grid` keeps that scroll reachable. Rail delta is
    0px in every reviewed case, and the final saved report records 18/18
    rapid pointer runs aimed before the layout changed passing. Covered by
    the E2E scenario "guide-step-management: A5.1P3 … Steps rail stays put".
    **Still present, separate from the rail:** the browser scroll clamp
    when the new Step is much shorter (no auto-scroll to top, by design). A
    medium Step can open showing its lower part, and short-Step Guides can
    now scroll by about the header height.
21. **Guide-title / Step-title mouse focus drew a full Ink rectangle**
    (text inputs match `:focus-visible` on pointer focus, so the P3 Ink
    ring also showed while editing with the mouse). FIXED IN SOURCE
    (A5.1P3 follow-up, owner-accepted 2026-11-07): `data-focus-mode` stamping gives pointer
    editing the Ink underline only, while keyboard focus keeps the Ink ring.
    Programmatic focus with no prior interaction (for example the Guide
    title on load) still shows the ring, which is the accessibility-safe
    default.

## Text preview/export alignment (fixed 2026-11-07; owner-accepted 2026-11-08)

- **Preview and inline-editor Text sat lower than exported Text (fixed).**
  Root cause: export (`editor-flatten.js` `drawText`) draws each line with
  Canvas `textBaseline = 'top'`, whose baseline is about 0.78 em below the
  line top, while CSS puts the baseline at half-leading + font ascent. The
  gap depends on family and size (measured −0.08 em for Courier New 12 px to
  −0.23 em for Verdana 160 px, DOM pixel-snapped), so no constant could fix
  it. The preview now measures both distances from real font metrics per
  family/size/zoom and shifts only the rendered glyphs; the native editor
  uses the same shift, positions its content box from its real padding and
  border, wraps at the semantic width (`pre-wrap`), and never scrolls.
  Stored coordinates, export placement, and saved documents are unchanged
  (no migration). Agent evidence (headless Edge 156, DPR 1; four families ×
  12/37/64/120 px × single/multiline, saved-Step fixture): preview vs PNG
  ≤ 0.5 source px and editor vs PNG ≤ 2 px at 100% zoom (was up to 29.5 px);
  ≤ 2.2 px at 125%; identical line counts and wrap points; JPEG vs PNG ≤ 1 px;
  reopen identical. The previously failing Fit-zoom capture check now reads
  preview y159.4 vs PNG y160.
- **Remaining limits.** The inline editor soft-wraps with CSS at display size
  while the committed layout wraps with Canvas metrics at source size; they
  matched in every measured case, but a line ending within a fraction of a
  pixel of the wrap width could wrap differently while typing (the committed
  and exported layout are authoritative). Verified in headless Edge on
  Windows at DPR 1 only; other DPRs, platforms, and font installations are
  not measured.
- **Boundary handles (fixed).** A Text touching the image or crop's top or
  left edge drew its top-left, left, and bottom-left handles outside the
  clipping stage, so they could not be seen or grabbed (real-pointer probe:
  16/29 reachable). Handles are now kept inside the stage (editor-only); the
  resize delta still applies to the exact geometric corner. Real-pointer
  probe after: 29/29 at image and crop corners. Resizing a box whose empty
  space extended past the crop bottom was also impossible; it now resizes
  inside the crop.

## Text editing and multi-selection (owner-accepted 2026-11-08)

- **Long unbroken words hid while editing (fixed).** Reproduced exactly
  (40 × "A", 32 px, box 80×40, 100% zoom): the inline editor was sized from the
  semantic layout, which keeps an over-wide first token on one line, while the
  editor soft-wrapped it into 14 lines, so it scrolled to the last character
  (clientHeight 48, scrollHeight 568, scrollTop 520). The editor now sizes
  itself to its rendered content (568/568, scrollTop 0). The committed box
  height, saved coordinates, and export are unchanged.
- **Remaining limit (by design for compatibility).** A paragraph that STARTS
  with a token wider than the box (a long URL, for example) is shown wrapped
  while editing but renders and exports as one overflowing line after commit,
  exactly as such saved Text always has. Re-wrapping it would silently change
  existing saved output. Near the image bottom the editor is capped at the
  stage edge and scrolls; while capped, its scrollbar narrows the editor, so
  it can wrap slightly differently (all text stays reachable).
- **Real double-click on Text did not open the editor (pre-existing, fixed).**
  Reproduced at checkpoint `2cc73c4` in the Move tool: the first press selects
  the Text and opens the context bar, which shifts the stage under the still
  pointer; double-press detection compared source coordinates (9.4 px apart,
  threshold 8). Stillness is now measured in screen pixels.
- **Multi-selection notes.** Escape keeps its existing priority: it first
  closes an open context bar, then clears the selection (in the Select tool,
  before leaving the tool). Undo/Redo that removes a selected annotation
  prunes it from the selection; Redo does not restore selection. A Focus Zoom
  lens ring covering another annotation receives clicks there, so that
  annotation is reachable by marquee. Live group-move frames render on
  animation frames, so hidden/background pages show only the committed
  result. When a dock menu would not fit beside its trigger in a narrow
  window, the dock now scrolls so the menu opens under its own trigger.

## Color and thickness controls (implemented 2026-11-08; controls and spacing owner-accepted 2026-11-10)

- **Keyboard adjustment granularity.** Each key press (or a held key with
  auto-repeat) previews live and becomes one Undo step on key release; two
  separate presses are two steps. Leaving the slider (Tab, a click elsewhere,
  a selection or tool change) resolves a pending adjustment immediately
  against its original target.
- **Color picks are immediate.** Choosing a swatch commits at once (one Undo
  step) and closes the palette; there is no "preview on hover".
- **Very thick strokes on small shapes.** Widths up to 32 px are allowed on
  any size: a 32 px stroke can fill an 8 px rectangle or most of a minimum
  48 px Focus Zoom callout, exactly as drawn in preview and export.
- **Dismissed bar stays dismissed.** Re-clicking an already-selected object
  does not reopen a context bar the user closed (existing rule); select
  something else or click empty space first.
- **Not verified:** DPR > 1, touch input, screen readers beyond accessible
  names/roles/states, and parity with the Snipping Tool reference beyond its
  trigger-plus-palette interaction pattern.

## Not-yet-tested (owner/manual gaps)

- HiDPI / DPR 1.5 / 2 in a real browser (the crop's fractional-scale math is
  unit-tested; visual validation is still pending). Owner decision 2026-08-26:
  desirable, explicitly NOT a Phase B closure blocker; run when suitable
  hardware exists (M-10, M-38 item E)
- file:// pages with "Allow access to file URLs" ENABLED (the disabled-gating
  half was owner-validated in M-36; the enabled capture itself needs an owner
  spot-check, M-09)
- WebGL/canvas-heavy pages, DRM video, cross-origin iframe pixels (captureVisibleTab
  captures composited output, so these *should* be fine; unverified)
- SPA route changes during capture (M-12)
- **Capture Area scope.** Owner-validated in real Google Chrome (M-34 PASS,
  2026-08-22) across the full checklist, including reverse drag, Escape,
  80%/100%/125% browser zoom, native/root scrollbar edges, and selected-source
  editor integration; physical HiDPI/DPR > 1 remains unverified (browser zoom is
  not equivalent evidence). It is intentionally visible-viewport only: no
  auto-scroll, full-page region selection, element snapping, screen capture, or
  Focus Zoom.

## Verified non-issues (checked by automated e2e)

- Exact-fit and 1 px remainder pages (final partial segment)
- Pages growing mid-capture (lazy load / infinite-scroll simulation)
- CSS smooth-scrolling pages (forced instant scrolling + style restoration)
- Scroll position restoration and inline-style cleanup after every capture
- Window resize mid-capture → clean abort with restore
- Mid-capture tab switch → `TAB_NOT_ACTIVE`, without stitching the decoy tab
- Concurrent captures rejected
- Restricted pages rejected
