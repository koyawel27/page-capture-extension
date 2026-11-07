# KNOWN_ISSUES

Honest inventory of what does not work or only partially works in V1 (Phase A).
None of these are hidden elsewhere; the preview surfaces truncation notices where
applicable.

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
