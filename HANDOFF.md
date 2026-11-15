# HANDOFF

## Current status (2026-11-15): Hybrid finish direction owner-accepted for local checkpoint

Built on `0f204e9` plus the accepted finish polish. The owner confirmed
hands-on testing and authorized a local checkpoint on 2026-11-15.
Release readiness is not established; no push is authorized. Decisions:
DECISIONS.md D066 (selection) and D067 (implementation choices). Spec, matched
screenshots and logs: `design/hybrid-integration/` (`SPEC.md`,
`guides/PAIRS.md`, `editor/PAIRS.md`, each folder's `VERIFICATION.md` and
`measurements.txt`).

**(a) Source implemented (working tree only).**
Guides: `src/guide/guide.css` (rewritten; print block kept verbatim),
`guide-chrome.js`, `views/workspace.js`, `views/my-guides.js`,
`views/preview.js`; `src/shared/tokens.css` (additive serif, faint and
soft-line tokens). Editor: `src/preview/preview.html`, `preview.css`,
`preview.js`, `editor-overview.css` (caption type only). Tests:
`tools/e2e/runner.js`. Not touched: popup HTML/JS, overview scripts, flatten,
export, document, geometry, history, Guide storage, manifest, background,
content.
- Guide Workspace (A): rail on the page stone and one paper sheet with an
  868 px column; serif guide title 32 px and step title 23 px; fields plain
  at rest with hover wash and focus ring; screenshot directly on the paper;
  no step card or mat; selected step by surface, border and weight.
- Edit / Preview (B): boxed switch with pencil and eye icons, identical
  position in Workspace and Preview. Back control (B): chevron "Guides"
  button, accessible name and tooltip still "Back to My Guides".
- My Guides (B): cover grid without card boxes; cover and title are separate
  links through the existing navigation; per-guide menu button with Open and
  Delete; Delete arms the existing inline confirmation in that tile.
- Editor (A): labelled rail (brass active tile, shortcut letters on rail
  hover or focus), quiet options strip (neutral selected segment, borderless
  chips), clustered zoom and history in a 48 px bar.
- Add to Guide, Copy, Export (B): icon and label, in that order in the DOM
  and on screen; ids, names, handlers and Export anchoring unchanged.
- Kept as before because not selected: narrow Steps toggle, popup, autosave
  status position, visible Delete guide, labels and casing, grips at rest.

**(b) Agent verification (headless Edge 157, Windows 11, DPR 1; both workers
`claude-sonnet-5-5`; the lead reviewed diffs and renders and checked E2E logs
and scenario counts, and did not re-run).**
- Unit, relevant files only: Guide and popup-entry 103/103; editor keyboard
  and overview files 73/73. The full unit suite was not run.
- E2E, names and counts confirmed: editor filters `menus` 4/4, `workbench`
  2/2, `responsive` 1/1, `export-ui` 2/2, `editor-shortcuts` 4/4,
  `style-controls` 1/1, `multi-select` 1/1, `text` 5/5, `privacy` 3/3,
  `saved-step-edit` 4/4, `guide-steps` 3/3, `overview` 3/3; Guide filters
  `guides-ui` 8/8 (includes the new `guides-ui library menu`),
  `guide-step-management` 3/3, `guide-preview` 9/9, `conflict` 3/3.
- Three failures were found and fixed in source, with no assertion weakened:
  the editor stylesheet had lost its only reduced-motion block; an
  outside-click close of the My Guides menu left focus on a hidden item; and
  visually hidden live regions made the Workspace page scroll by 58 px.
- Run order: eight editor filters (`editor-shortcuts`, `style-controls`,
  `multi-select`, `text`, `privacy`, `saved-step-edit`, `guide-steps`,
  `overview`) passed before the reduced-motion fix and before the two Guide
  fixes and were not repeated. The Guide filters were repeated after the
  Guide fixes. The full inventory (87 scenarios) was not run.
- Measured: Steps rail delta 0 px on tall-to-short switches at 1366x768 and
  1024x768, rapid five-row run 5/5; switch rect identical in Workspace and
  Preview at 1366, 1024 and 420; editor stage delta 0 px across option,
  selection, multi-select, Crop and menu changes; Fit unchanged (24% tall,
  90% short); Export anchoring held at 1366/560/420 and while resizing;
  toolbar shift during Copied / Exported now 0 px (measured 14.8 and 16.3 px
  before, not the 2.3 px recorded earlier); print PDFs identical before and
  after in light and dark; no overflow or clipped control in the scans;
  introduced text at least 4.5:1 and rings at least 3:1; overview placeholder
  still shown in the same task as a Redact commit, no transition on overview
  elements.
- Forced or stubbed: editor renders use a stubbed capture; guide-mode,
  saved-Step and chooser renders are partly forced; delete confirmations,
  corrupt records and the empty library were script-driven; the Preview
  loading render is script-slowed; dark and reduced motion are emulated.

**Not verified:** real headed Chrome with the extension loaded, the toolbar
popup, DPR above 1, GPU canvas, touch, a screen reader, other operating
systems' serif fallbacks, windows 1900 px and wider, drag-reorder visuals,
export hashes (no export module changed; not re-hashed).

**(c) Owner acceptance: PASS (2026-11-15).** The owner said, "I tested it
already too and it's working," and explicitly requested the checkpoint.
The exact device/browser and individual cases exercised were not specified;
the verification limits above remain recorded.

Owner feedback (2026-11-15): the owner accepted keeping the flatter My Guides
frame without B's rounded inset panel before the broader acceptance above.
Checkpoint scope: finish polish and hybrid source, associated tests, records
and text evidence. Prototypes, image/PDF evidence and owner prompts are
preserved outside the commit. No tests were re-run for this checkpoint;
whitespace and owner prompt hashes were checked.

## Historical record (2026-11-14): Hybrid finish direction selected (D066)

The owner selected a hybrid of the prototypes in `design/finish-directions/`:
- Overall preference: B (Bench), with the specific component choices below.
- Guide Workspace: A (Page), with B's boxed, icon-labelled Edit / Preview
  switch and B's back-arrow Guides control instead of A's breadcrumb.
- My Guides: B's cover grid, not A's list.
- Screenshot editor: A, including its labelled tool rail and quieter options,
  with B's icon-and-label Add to Guide, Copy and Export buttons in the top bar.

This is the next integration target (DECISIONS.md D066), not an implemented
or runtime-accepted hybrid. Unspecified prototype surfaces and interaction
proposals are not automatically selected. The warm palette and existing
functional safeguards remain the baseline. No application source changed
while recording this choice; no new checkpoint or push is authorized.

The owner also accepted the preceding finish polish in chat ("Yeah they look
fine bro"). It remains uncommitted on top of `0f204e9`; the broader request for
a more finished visual direction does not revoke acceptance of those fixes.

## Previous implementation (2026-11-13): Workbench finish polish; subsequently owner-accepted

Built on checkpoint `0f204e9` (accepted Workbench integration and review
fixes). Uncommitted. Owner-accepted in chat; release readiness is not
established, and no push is authorized.
Decision: DECISIONS.md D065. Evidence: `design/workbench-polish/`
(`VERIFICATION.md`, `measurements.txt`, 35 before/after pairs, logs).

**(a) Source implemented (working tree only).** `src/shared/tokens.css` (one
additive token, `--tall-radius-small: 6px`), `src/guide/guide.css`,
`src/guide/guide.js`, `src/guide/views/preview.js`, `src/guide/guide-ui.js`
(pure helper `previewShotSize`), `src/preview/preview.css`,
`src/popup/popup.css`, `tests/unit/guide-ui.test.js`, `tools/e2e/runner.js`.
Not touched: editor scripts and HTML, the overview files, flatten, export,
document, geometry, history, Guide storage, manifest, background, content.
- Corners: one radius set by element size (6 small controls and nested
  items, 8 buttons/inputs/title fields, 10 menus/popovers/notices/segmented
  switches, 12 cards); stray 7 and 9 px literals removed in editor, popup and
  Guides. Captured pixels, annotations, crop handles, thumbnails, step and
  Preview images and the overview are unchanged.
- Borders: resting hairlines were left as they were (judged already light);
  only the selected Step border and the title focus treatment changed.
- Guide and Step titles: rounded 8 px fields with a faint wash. Pointer focus
  shows wash plus a darker underline and no ring; keyboard and programmatic
  focus add a 2 px rounded ring in the muted text colour (5.07 to 7.78:1
  against page, paper and wash in light and dark; it was a near-black
  rectangle at 13 to 16:1). The Guide title text sits about 8 px further
  right, aligned with the description. `data-focus-mode` logic is unchanged.
- Selected Step: the inset brass stripe is removed; the row is marked by a
  paper surface, a soft border and a 600-weight title. Row box identical
  selected or not; `aria-current` unchanged.
- Edit / Preview: Workspace and Preview bars share one grid, so the switch
  no longer moves between views (420 px: was +117.3 / -43.5 px, now 0 / 0).
  Incoming view content fades in by opacity only over 120 ms after it is
  built and focused; no fade-out, no delay, none under reduced motion, in a
  hidden tab or in print; removed on animation end, cancel, visibility
  change or a 400 ms timer. Preview mounts its title at once, reserves each
  image slot's saved aspect ratio with "Rendering…" text, sets `aria-busy`
  on the document until settled, and a disposed Preview no longer writes
  status, datasets or Print state. Print gating, autosave flush, conflict
  guards, dispose order and history code were not edited.

**(b) Agent verification (headless Edge 157, Windows 11, DPR 1; worker
`claude-sonnet-5-5`; the lead reviewed the diff and renders and did not
re-run).** Unit, three groups only (Guide files, popup entry, editor
keyboard): 130/130. E2E, names confirmed first: `guide-preview` 9/9 (8
existing plus the new `guide-preview polish` scenario), `guides-ui` 7/7,
`guide-step-management` 3/3, `workbench` 2/2, `menus` 4/4. Run order:
`guides-ui`, `workbench` and `menus` ran before two late CSS-only changes
(the reduced-motion selector fix and the ring colour) and were not re-run;
`guide-preview` ran after the first, `guide-step-management` after both.
Measured: Steps rail delta 0 px on a tall-to-short switch at 1366 and 1024;
editor stage delta 0 px across 14 option, menu, palette and crop states;
print PDFs 6 pages and identical bytes before and after in light and dark;
no overflow at 1366/560/420 on the five surfaces; fade computed `none` under
reduced-motion emulation.

**Not run:** full unit suite, full E2E inventory, `saved-step-edit`,
`overview`, `responsive`, `privacy`, export-hash matrix (no file they depend
on changed, by the worker's reasoning; unproven by execution).

**Limitations.** A burst of Edit/Preview clicks is one navigation (first
click wins), as before. The fade was observed only in a visible headless
page and is skipped in the hidden E2E page by design. The Workspace step
list still builds after the view shows. The Preview loading screenshot is
script-slowed; editor screenshots boot on a stubbed capture; some editor
focus shots are script-forced after a real Tab. The new scenario was not
run against the old code. The popup active-guide block and chip keep their
brass stripe (out of the stated scope). `popup.css` is LF in the working
copy and Git will convert it to CRLF. Not verified: real headed Chrome, the
loaded toolbar popup, DPR above 1, touch, a screen reader.

**(c) Owner acceptance: accepted in chat; recorded 2026-11-14.** The owner
reported that the finish polish looks fine. This does not establish additional
test coverage or verification of every environment listed above.

## Historical record (2026-11-13): Workbench functionality accepted and checkpointed as `0f204e9`; visual polish requested

Built on the uncommitted Workbench integration below (base `3fa5ef3`).
Owner accepted working functionality and authorized a local Git checkpoint
on 2026-11-13. Release readiness is not established; no push is authorized.
Decisions: DECISIONS.md D064.
Evidence: `design/workbench-integration/corrections/`. The 2026-11-12 results
in the next section are historical and were NOT repeated, except where listed
here.

**(a) Source changed in this round.** `src/preview/editor-overview.js`,
`editor-overview.css`, new `editor-overview-state.js`; `preview.js` (hold
wiring, ARIA writes removed); `preview.html` (ARIA attributes only);
`tools/e2e/runner.js`; new `tests/unit/editor-overview-state.test.js`.
- Overview privacy concealment: every document change now clears the
  thumbnail canvas and shows the neutral placeholder synchronously, in the
  same task as the change. The dimmed-stale path and its 1.5 s timer are
  deleted. Privacy-changing gestures (creating, moving or resizing Blur,
  Pixelate or Redact; a group move containing one; a style adjustment
  targeting one) hold the thumbnail hidden from pointerdown until the gesture
  ends and a render of the committed document completes. A render reveals
  only if its generation is still current and no hold is active, checked
  after every await and again at the reveal. Cancel paths re-render the
  committed document. The hold is derived from live editor state at each
  pointer event, keydown and UI update, so a missed end path self-heals.
- Strip accessibility: Highlight, Text, Numbers, Focus and Crop no longer
  carry `aria-haspopup`, `aria-expanded` or `aria-controls`; their state is
  `aria-pressed` only. Shapes, Privacy, Export, the colour palette trigger
  and the Guide chooser keep their popup semantics. Titles, accessible
  names, `aria-keyshortcuts`, shortcuts and focus recovery are unchanged.

**(b) Agent verification after these corrections (headless Edge
157.0.4341.46, Windows 11, DPR 1, software canvas; worker
`claude-sonnet-5-5`; lead reviewed the diff and evidence, did not re-run).**
- E2E, scenario names confirmed first: `--focus=overview --parts=3` 3/3
  (`editor overview`, `editor overview privacy`, `editor overview rapid`);
  `privacy` 3/3; `workbench` 2/2; `menus` 4/4; `multi-select` 1/1.
- Unit (three files only): overview geometry, overview state and editor
  keyboard, 62/62.
- New scenarios assert, from synchronous DOM state in the same task as the
  event: placeholder up and canvas cleared at pointerdown, through the drag
  and at pointerup for Redact, Blur and Pixelate creation; the same for
  move, resize and group move; Escape and pointercancel recover the
  committed render; Undo and Redo each hide at once and then show correct
  pixels; three commits inside the debounce plus one injected while a render
  is in flight never expose outdated pixels at any 8 ms sample and end on
  the final document; an obsolete render is discarded; 0 flatten and 0
  canvas calls on the pointer path; the ARIA attributes above.
- Visible-page timeline (non-hidden headless tab, real mouse, stubbed
  capture): placeholder up in the pointerdown task (about +1.3 to +2.7 ms)
  and still up at the next animation frame; thumbnail back about 330 to
  340 ms after pointerup at 1280x10,500 and about 450 ms at 1280x30,000.

**Not run in this round:** the full unit suite, the full E2E inventory, the
`focus` filter, Guide filters and the export-hash matrix. No export, flatten,
document, geometry, history or Guide file changed in this round.

**Remaining limitations.** The E2E page is hidden, so "before the next
paint" is proven there by same-task DOM state; the frame-time check comes
only from the visible-page script on a stubbed capture. A plain click on a
privacy annotation also blanks and refreshes the thumbnail once. Every
privacy gesture, including a cancelled one, costs one re-render. The
`overview` filter must be run with `--parts=3`: in one session the hidden
page throttles timers after about two minutes and the run stalls (a single-
session attempt timed out and was discarded). Not verified: real headed
Chrome, GPU canvas, DPR above 1, a screen reader. All "Not verified" items in
the section below still apply.

**(c) Owner acceptance: working functionality accepted (2026-11-13).**
The owner reported that the integrated features are working fine. This is
owner feedback, not confirmation that every checklist case or unverified
environment above was exercised.

**Requested next pass (not implemented): Workbench finish polish.**
- Soften and coordinate corners and borders on UI containers and buttons
  across Guides, the editor and popup, including the hard rectangular Guide
  title focus treatment. Preserve clear keyboard focus and the accepted palette.
- Remove the brass left stripe on selected Step rows; retain a clear selected
  state through the surface, border and title weight.
- Smooth Edit / Preview switching and loading while preserving autosave,
  conflict guards, focus recovery and print readiness. Respect reduced motion.
- Keep screenshot pixels, annotation geometry, exported output, storage and
  the overview privacy concealment contract unchanged.

**Checkpoint scope (2026-11-13).** Accepted Workbench integration and review
corrections, associated unit/E2E changes, project records and text evidence.
No tests were re-run for this checkpoint. Prototype files, image/PDF/JSON
evidence and both owner prompt files remain outside the commit and preserved
on disk. The requested finish polish is recorded above, not implemented.

## Historical record (2026-11-12): Workbench integration as first delivered; superseded in part by the corrections above

Built on checkpoint `3fa5ef3`. Uncommitted. Not accepted, not release-ready.
Three evidence classes, kept separate. Decisions: DECISIONS.md D063. Evidence
index and the owner checklist: `design/workbench-integration/README.md`.

**(a) Source implemented (working tree only).**
Editor: `src/preview/preview.html`, `preview.css`, `preview.js`; new
`editor-overview.js`, `editor-overview-geometry.js`, `editor-overview.css`.
Guides: `src/guide/guide.css`, `views/my-guides.js`, `views/workspace.js`,
`views/preview.js`; new `guide-chrome.js`. Tests: `tools/e2e/runner.js`, new
`tests/unit/editor-overview-geometry.test.js`. Not touched: flatten, export,
privacy renderer, document, geometry, history, manifest, permissions, storage,
tokens, popup, background, content.
- Editor: permanent fixed-height options strip under the top bar (capture
  moves 0 px when options change); left tool rail at 760 px and wider, bottom
  dock below; Shape and Privacy subtypes as segmented controls in the strip
  (S and P still open their menus; no shortcut added); whole-page overview at
  the right when the capture at the current zoom is taller than two viewport
  heights (so not at Fit) and never below 760 px.
- Guides: Charcoal chrome, Ivory / warm-dark reading surfaces, one brass
  primary per screen, local SVG icons, Edit / Preview switch over the existing
  routes and guards, visible Edit Screenshot button, Delete All Local Guides
  in a quiet library footer row.
- Behaviour changes to confirm with the owner: Escape is one press instead of
  two (the strip can no longer be dismissed); the Preview back button reads
  "Edit"; Fit zoom values shift slightly because the viewport box changed
  (1280x2600 at 1366x768: 23% to 24%).

**(b) Agent verification (headless Edge 157, Windows 11, DPR 1; workers were
`claude-sonnet-5-5`).**
- Unit: 461/461 (full suite, run after integration and again at the end).
- E2E, one full run `--parts=8`: 82 passed, 1 failed of 83. The failure
  (`stage11 ring contrast`) was a real layout defect, not an export
  regression: a baseline gap under the inline-block stage toggled viewport
  scrollbars at an exact Fit, so one `applyZoom()` pass used two Fit scales
  and annotations were laid out at the stale one. Fixed with
  `vertical-align: top` on `.editor-stage`. After the fix: focus 3/3,
  workbench 2/2, responsive 1/1, text 5/5, multi-select 1/1, privacy 3/3,
  rect 2/2, menus 4/4, overview 1/1. The full suite was NOT re-run after
  the fix; the other 61 scenarios have only their pre-fix pass.
- Export: 40/40 SHA-256 pairs identical, checkpoint against working tree
  (10 documents built from identical data: plain, annotated, privacy, Focus
  Zoom, cropped; light and dark; PNG and JPEG 92/80/60). PNG with the
  overview shown equals PNG with it hidden.
- Editor layout: stage rect delta 0.00 px across 20 option, selection,
  multi-select and Crop steps (up to 100 px before); Export anchoring
  unchanged at 1366/560/420; no overflow or clipped control at
  1366/1024/760/759/560/420.
- Overview: thumbnail equals a downscale of the real PNG export, Redact
  interior solid; indicator within 0.25 thumbnail px; 0 canvas calls during
  200-event drag and wheel; refresh after a Redact 0.34 s at 1280x10,500 and
  0.55 s at 1280x30,000 in the editor; frame times unaffected (max 16.8 ms).
  Above 50 MP the overview is paused by design (see KNOWN_ISSUES).
- Guides: print PDFs 6 pages and identical size before and after in light
  and dark; Steps rail delta 0 px on tall-to-short step switch; no overflow
  in 116 scenes; lowest used text contrast 5.67:1.
- Script-forced or stubbed: guide-mode and saved-Step chrome in the editor
  screenshots, some focus-ring states, the stubbed capture in screenshot and
  measurement scripts, the 30,000 px capture, and the Guides "save failed"
  screenshot (it shows the conflict notice; a true save failure was not
  reproduced). The E2E scenarios use the real capture handoff.

**Not verified:** real headed Chrome, the loaded toolbar popup, DPR above 1,
GPU canvas, touch, screen readers, high-contrast mode, reduced-motion
emulation on the new Guide styles, a 65,000 px capture inside the editor,
native scroll-event delivery to the overview (the hidden E2E page dispatches
it by hand), drag-reorder visuals. No interaction recording exists.

**(c) Owner acceptance: PENDING.** Nothing here has been reviewed by the owner.

Housekeeping: no commit, push or version bump. Both owner prompt files and
the untracked prototype are unchanged. `TEST_MATRIX.md` was not updated for
the three new scenarios (`workbench layout`, `workbench subtypes`, `editor
overview`; filters `workbench`, `overview`). An unknown `--focus` value runs
the whole inventory: confirm scenario names before any run. Some `tall-ev-*`
throwaway browser profile folders may remain in the temp directory.

## Historical Slice 2B checkpoint (2026-11-12): popup visual integration owner-accepted

Built on checkpoint `43627da`. The owner approved continuing and explicitly
requested this checkpoint on 2026-11-12. This is scoped acceptance of the
popup visual integration, not release readiness.

**(a) Source implemented (CSS only, included in this checkpoint):** `src/popup/popup.css`. The popup's local names now map onto the existing
`--tall-wb-*` tokens; Warm Charcoal header (ink-900 light, ink-950 dark), ivory / warm dark reading surfaces, brass Capture
full page (inactive-primary look when disabled), secondary treatment with distinct hover, pressed and focus for the other
buttons and Exit guide mode, inset status and error surfaces, and an active-guide block with a brass edge. Width 248px,
spacing, labels, content order, IDs, ARIA, status role and keyboard order are unchanged. No HTML, JavaScript, token, editor or
Guide change; icons kept as they were.

**(b) Agent verification (headless Edge 157.0.4341.42, DPR 2):** 24 matched before/after views (light and dark: normal, hover,
pressed, focus, long-title active guide, Exit guide mode states, error, busy) with identical geometry, status text, disabled
state and tab order and no overflow at 248px; `popup-guides-entry` unit test 2/2; computed contrast pairs recorded.
Script-forced states are labelled in the file names and in `design/slice-2b-popup/VERIFICATION.md`: the
normal/busy states stub the tab query and status message; a real capture was not run.

**Gap:** no popup E2E filter exists and the wider Guide filter was not run, so live capture start, My Guides opening and Exit
guide mode were not re-exercised in a browser. Not verified: the real toolbar-popup surface, DPR 1, high-contrast mode, screen readers.

**(c) Owner acceptance: PASS (2026-11-12).** The owner approved checkpointing
after the visual review and disclosure of the live-popup gap. Browser,
viewport, DPR and exact manual checks were not recorded; acceptance does
not establish that those unverified browser flows were exercised.

Codex inspected the CSS diff and selected supplied screenshots. No tests,
browser runs, process-cleanup checks or contrast calculations were repeated
for this checkpoint. The worker's results above remain agent evidence.

The text verification report and contrast table are included in this
checkpoint. Prototype and rendered screenshots remain untracked; both owner
prompt files remain unchanged and unstaged. No push or release action is
authorized. Next proposed slice: My Guides library colors, icons and button
hierarchy, preserving its behavior and leaving Workspace/Preview integration
for later slices. Keep checks proportional, validate any E2E filter before
use, and stop task-owned runners, servers and browsers before finishing.

## Historical Slice 2A checkpoint (2026-11-12): accepted editor icons

Built on checkpoint `26871ab`; implementation and agent evidence are dated
2026-11-11. The owner accepted Slice 2A and explicitly requested this
checkpoint on 2026-11-12. This is scoped acceptance, not release readiness.

**(a) Source implemented (included in this checkpoint):** `src/preview/preview.html`, `src/preview/preview.css`, `src/preview/preview.js`. Zoom and
Undo/Redo glyphs are now local SVG line icons (one 16-unit, 1.5-stroke, round-cap family, `currentColor`); the dock keeps its
icons, with Numbers redrawn as a clear circled 1 and Text matched to the 1.5 stroke; Shapes and Privacy menu items gain
small line icons; the text check glyph in the transient Copied / Exported labels is an SVG mark via `setButtonFeedback()`.
IDs, labels, ARIA, shortcuts, resting control dimensions, hierarchy (Export / Save primary, brass active tools, red Delete,
blue Crop) and export anchoring are unchanged. No permanent action icons were added to text buttons. Popup and Guide are untouched.

**(b) Agent verification (headless Edge 157.0.4341.42, DPR 1):** 24 matched before/after views at 1366 and 420 px with
identical geometry for pre-existing elements (the Copied/Exported states shift the zoom group 2.3px for 1.6s, as the label is
wider than the old glyph label) and no overflow or overlap; dynamic labels checked; 2 touching unit files 14/14; E2E `menus`
(4), `responsive` (1), `export-ui` (2) all passed. Full suite and export-hash matrix not rerun (no export or rendering code
changed). Evidence: `design/slice-2a-editor-icons/`.

**(c) Owner acceptance: PASS (2026-11-12).** The owner approved checkpointing
after review of the disclosed result and limitations. Browser, viewport,
DPR and exact manual checks were not recorded. Agent verification excludes
DPR above 1, real headed Chrome, high-contrast mode and screen readers;
hover and pressed were captured at 1366 only.

Codex reviewed the source diff, selected supplied screenshots and the E2E
logs. Tests and browser checks were not re-run for this checkpoint. The
extra 2.3px shift of the zoom/Undo group during the 1.6s Copied/Exported
feedback remains a documented minor polish follow-up, not fixed here.

This checkpoint includes the text verification report, label-state record
and three targeted E2E logs. The prototype and rendered screenshots remain
untracked; both owner prompt files remain unchanged and unstaged. No push
or release action is authorized. Next proposed work is the popup portion
of the icons/button-hierarchy refinement. Keep verification proportional,
confirm E2E filters before use, and stop task-owned runners, servers and
browser instances before finishing. Dark Text-editing readability remains
a separate open limitation.

## Historical 1A/1B checkpoint (2026-11-11): accepted editor polish and Export anchoring

Built on checkpoint `fe72023`. The owner accepted Slice 1A with the Export
anchoring follow-up, then accepted Slice 1B and explicitly requested this
combined checkpoint. This is scoped acceptance, not release readiness.

**(a) Source implemented (included in this checkpoint):** `src/preview/preview.js` (`positionExportMenu()` now converts the
viewport target into the anchor wrap's coordinates; an open menu re-anchors on window resize and via a
`ResizeObserver` on the toolbar, its secondary group and the menu) and `src/preview/preview.css`
(`.export-menu` `width: max-content`, `max-width: calc(100vw - 16px)`). Export actions, presets, keyboard handling,
dismissal, focus return and Slice 1A styling are untouched. Issue: KNOWN_ISSUES.md "Export dropdown anchoring".

**(b) Agent verification (headless Edge 157.0.4341.42, Windows 11, DPR 1):** the displacement was reproduced before the
fix (menu 129 px left of the button at 1366 px, clipped at 420 px). After: 17 of 17 measured cases anchor 5 px below
Export with matching right edges or a viewport-margin clamp, in ordinary and saved-Step editing at 1366/560/420,
resizing while open (1366 to 560 to 420 to 900 to 1366), and a forced toolbar content change; no wrapped labels.
Existing `export-ui` E2E filter (confirmed to select exactly the two "export menu" scenarios): 2 passed, 0 failed. Evidence: `design/slice-1b-export-anchoring/`. Per the owner's instruction, the full unit suite and the
export-hash matrix were not repeated for this positioning-only change.

**(c) Owner acceptance: PASS (2026-11-11).** The owner approved checkpointing
after the Slice 1B review. Browser, viewport, DPR and exact manual checks
were not recorded. Agent verification still excludes DPR above 1 and headed
Chrome. The E2E keyboard checks exercise scripted keyboard logic; they do
not establish real Tab/focus-leave behavior (see the runner's documented
headless limitation).

Checkpoint review by Codex: inspected the source changes, selected supplied
screenshots, measurements and the existing 2/2 E2E log. No new tests,
browser runs, export comparisons or process-cleanup checks were performed
for this checkpoint. The Slice 1A E2E run remains incomplete as recorded
below; Slice 1B's two passing scenarios do not close that wider gap.

The text verification records, contrast/export hashes, anchoring measurements
and targeted E2E log are included. Prototype and rendered screenshots remain
untracked; both owner prompt files remain unchanged and unstaged. No push or
release action is authorized. Next proposed work is the planned icons and
button-hierarchy refinement; dark Text-editing readability remains a separate
open limitation. Keep checks proportional, confirm E2E filters before use,
and clean up task-owned runners, browsers and servers before finishing.

## Slice 1A record (2026-11-11): owner-accepted; Export follow-up delivered by Slice 1B above

Checkpoint base `fe72023`; included in the combined 1A/1B checkpoint. This does not establish release readiness.

**(a) Slice 1A source implemented (CSS only):** `src/preview/preview.css` (+72/-6). (1) Save as Step / Save Step
take primary emphasis while visible and Export becomes secondary (existing `hidden` states via `:has()`);
disabled primaries (Save as Step, Save Step, Add Step, Apply Crop) look inactive rather than dimmed brass. (2) Crop
boundary and handles use selection blue with white companion lines; geometry unchanged. (3) Delete uses the
destructive color in rest, hover, pressed and disabled states (cascade fix; focus keeps the ivory ring). No HTML, JS,
token, test, popup or Guide change. The dark Text-editing readability limitation is untouched and still tracked separately.

**(b) Agent verification (headless Edge 157.0.4341.42, Windows 11, DPR 1), finished:** units 435/435; layout rectangles
identical in 47 matched before/after views (1366, 560, 420) with no overflow, clipping or overlap; PNG and JPEG
92/80/60 exports byte-identical (20 of 20 SHA-256) on 5 fixed documents; popup and Guide screenshots unchanged (the two
My Guides shots differ only by a seeded timestamp); contrast table recorded. Evidence: `design/slice-1a-editor-polish/`.

**Incomplete:** the focused E2E run was stopped by request after 32 scenarios passed and 0 failed (it reached #33 of the
full inventory); the other planned focused runs (text, multi-select, saved-step-edit, export-ui, responsive, privacy,
Guide chooser) were not started. Disabled Delete and disabled Save as Step were checked via forced state only.
Not verified: DPR above 1, real headed Chrome, touch, screen readers.

**(c) Owner acceptance: PASS with a disclosed follow-up (2026-11-11).** The
owner reported that the Export dropdown opens far to the left of its button,
supplied a loaded-extension screenshot, and approved continuing with that
fix included in the next slice. This acceptance covers the Slice 1A color
and action-hierarchy polish; it does not accept the dropdown displacement
or complete the interrupted E2E run. At that point no checkpoint was
requested; the subsequent 1B acceptance authorizes this combined checkpoint.

Historical next-slice brief (subsequently delivered by 1B): fix Export anchoring, then proceed with the planned icons and
button-hierarchy refinement. Source inspection found that
`positionExportMenu()` computes a viewport-relative right inset but applies
it to an absolutely positioned menu inside `.export-anchor-wrap`; this
explains the reported leftward displacement. Open-menu resize/toolbar-wrap
handling must also be checked. See KNOWN_ISSUES.md. This is source diagnosis
plus the owner's screenshot, not a new runtime reproduction or implemented
fix. Keep verification focused, confirm any E2E filter exists before running,
and clean up task-owned browsers, runners and servers before finishing.

## Historical Slice 1 checkpoint (2026-11-11): accepted warm editor surfaces

Three evidence classes, kept separate. The owner reported PASS and requested
a Git checkpoint on 2026-11-11. This is scoped acceptance of Slice 1 and does
not establish release readiness or acceptance of later Workbench changes.

**(a) Source implemented (CSS only, checkpointed with this entry):**
`src/preview/preview.css` (editor chrome, mat, brass, blue selection, focus
colors) and `src/shared/tokens.css` (additions only, new `--tall-wb-*`
namespace; no existing token value changed). No HTML, JS, test, manifest,
popup, or Guide file was edited. Charcoal chrome applies in light and dark;
reading surfaces (message card, notices, saved-Step notice strip) follow
`prefers-color-scheme`. Crop box/handles intentionally keep their pre-slice
gold. Evidence and the full mapping: `design/slice-1-warm-editor/`.

**(b) Automated/agent verification (headless Edge 157.0.4341.42, Windows 11,
DPR 1):** unit 435/435; focused E2E (text, multi-select, context-bar, menus,
export-ui, editor-shortcuts, responsive, privacy, focus, numbers,
saved-step-edit, style-controls, ring, rect, jpeg) 35/35, no harness stall;
PNG and JPEG 92/80/60 exports byte-identical (SHA-256) between `41cc9f8` and the
restyled build on 5 light/dark documents, including annotated ones with Text,
blur/pixelate/redact and Focus Zoom; 68 matched before/after editor screenshot
pairs with identical layout rectangles and no overflow/clipping/overlap;
popup and Guide (My Guides, Workspace, Preview) screenshots byte-identical.
Details and computed interface-color contrast pairs are recorded in
`design/slice-1-warm-editor/VERIFICATION.md`. These are worker-reported
results; Codex did not re-run the tests or export comparison for this
checkpoint. Codex reviewed the source diff and selected supplied screenshots.
The dark Text-editing screenshot shows dark annotation text on a dark edit
surface in both builds: a pre-existing readability limitation, excluded from
the interface-color contrast claim and not fixed by this slice.

**(c) Owner acceptance: PASS (2026-11-11).** The owner said "it's a pass" and
requested this checkpoint. Browser, viewport, DPR and exact manual checks
were not recorded. This does not close the disclosed follow-ups below.

Not verified: DPR above 1, real headed Chrome, other browser versions, touch,
the owner's runtime configuration; the saved-Step conflict notice was checked
only as a script-forced state.

Follow-ups (not done): Export and Save as Step / Save
Step can both be brass primaries (saved-Step editing shows Export plus Save
Step; the Guide chooser's disabled Add Step is also primary), so "one brass
primary at rest" is not met there; the crop box still uses gold and should
join the selection or brass system; Delete in the context bar is not red
because `.btn` follows `.context-delete` in the cascade (same as before);
the Guide chooser is styled as charcoal chrome, not a paper dialog. Crop
colors and Delete styling can be addressed in CSS; the existing saved-Step
visibility state also provides a CSS route for action hierarchy. These do
not inherently require JS/DOM/layout changes. Track the pre-existing dark
Text-editing readability issue separately, preserving annotation colors and
export output.

Next proposed slice: a small Sonnet implementation task for action hierarchy,
Crop colors and Delete styling, followed by Fable review and owner acceptance.
No follow-up source change is included in this checkpoint. The prototype and
rendered screenshots remain untracked and are not part of this commit; the
text verification report is included as worker evidence.

## Historical decision brief (2026-11-11): Workbench direction and warm palette selected

The owner selected **Warm Charcoal / Ivory / Brass** after reviewing the
isolated Fable Workbench and palette explorations (D062). The design reference
is `design/fable-product-exploration/`, especially `PALETTES.md` and
`palettes.css`. The owner likes the Workbench layout and UX; implementation
will proceed in reviewed slices, beginning with editor colors and surfaces.

Application baseline remains `41cc9f835be46eed7104c86fb03e44e3b6290e65`
on `brand/m-brand1-tall-identity`. No new application implementation or
runtime validation accompanies this decision record. The prototype is
untracked; its rendered evidence is not loaded-extension verification.

Next Fable task: apply Charcoal chrome, the warm mat, Brass action/active-tool
states, blue canvas selection, and surface-appropriate focus colors to the
existing editor using CSS only. Keep the bottom dock, geometry, spacing,
tool behavior, annotation colors, saved data, and export pixels unchanged.
Shared tokens may be added, but existing popup/Guide appearance must not
change incidentally. Layout moves, icons, overview, popup/Guide integration,
and new interactions remain later slices. No commit, push, version bump,
release, or change to either owner prompt file is authorized by this record.
The implemented first slice will still require runtime evidence and owner
acceptance; selecting the proposal does not establish either.

## Historical checkpoint (2026-11-10): accepted editor usability baseline and exploration brief

Branch: `brand/m-brand1-tall-identity`. This checkpoint includes the accepted
Text resize/alignment and long-word editing fixes, multi-selection, expanded
color/thickness controls, and options-bar spacing. The owner accepted the
Text/multi-selection result on 2026-11-08, approved the controls and spacing
on 2026-11-10, and explicitly requested this Git checkpoint. Before committing,
Codex corrected the narrow property-gap override ordering so the intended
16px horizontal gap applies below 600px. This is scoped product acceptance;
it does not imply release readiness or verification on untested devices.

Checkpoint verification by Codex on 2026-11-10: 435/435 unit tests passed;
18 rendered tool-options layouts at 1366/560/420px had no page overflow,
clipped controls, or overlapping labels (headless Edge 156, DPR 1). The
narrow property groups use the intended 16px horizontal gap. Git whitespace
checks passed. The previously reported full E2E totals below are historical
agent evidence, not a new full-suite run for this checkpoint.

Next authorized direction: prepare a Fable 5.2 brief for a product plan and
isolated, high-fidelity interactive mockup. The owner wants broader design
freedom to make Tall feel finished, including addressing the predominantly
white editor. Explore layout, hierarchy, surfaces, typography, icons, and
workflow improvements across the popup, editor, and Guides. Preserve this
working implementation as the reference; a proposed mockup is not authority
to replace live behavior, migrate data, or publish. Define the aspiration of
"90% finished" as observable product-quality criteria, not a verified score.

M-EXP1 is closed and merged (PR #7). M-REL1 is paused before final release
completion while Tall branding is finalized (no version bump, tag, merge,
publish, or deploy). Tall is the current user-facing product identity (D058,
superseding only D057's PageCapture naming clause). The visual direction is
the accepted P3 warm Canvas, Stone, and Ink system, with existing Tall tokens
(`src/shared/tokens.css`) as the working baseline. The owner's 2026-11-10
request permits broader visual exploration in the next isolated mockup;
integration of a new direction requires review of that concrete proposal.
Logo/icon selection remains unresolved. Do not present 0.2.0 as released.

M-BRAND1 progress, kept in three separate evidence classes:

- **Source implemented (committed on this branch):** A0 identity/UI audit;
  A2 Tall popup identity (`fc343d4`); A3 Tall name reconciliation
  (`9932ccf`); Tall editor visual system (`9f9e494`); Tall Guide design
  system including the Guide Workspace slices A5.1I/I-R1/P1/P2/P3
  (`97b63ba`, baseline before this checkpoint). A5.1P3 = scoped Ink (not Gold)
  focus ring on the Guide-title and Step-title fields, borderless
  card-radius Steps rail and main Step surface, and Step-switch stability
  (`settleStepSwitch`: transient min-height pin + one bounded anchor
  compensation) with a restrained 6px fade-settle disabled under
  `prefers-reduced-motion`.
- **Owner acceptance recorded:** A0 complete; A2 owner-approved. On
  2026-11-07 the owner reported that the current A5.1P3 follow-up looks fine
  and requested a checkpoint before improvements based on further usage
  observations. This scoped acceptance includes the title-focus and rail
  fixes and the disclosed extra scrolling beneath short Steps. The owner's
  browser and viewport were not recorded. It does not establish acceptance
  of A3, the editor visual system, or the remaining earlier A5.1 work.
- **Automated / agent evidence (2026-11-07, at `97b63ba`, no source change):**
  units 403/403; focused E2E `--focus=guides-ui` 7/7 and
  `--focus=guide-step-management` 2/2 (headless Edge 156). Agent runtime
  review of A5.1P3 in headless Edge 156.0.4314.58 at a 1366×768 viewport,
  DPR 1, with a seeded Guide of 3600/240/1400/200 px screenshots: no Gold
  on either title field (mouse or keyboard; Ink 2px ring, other controls
  keep the Gold `--pc-focus` ring); rail and main surface borderless,
  shadowless, 12px `--tall-radius-card`; Step swaps are single-frame
  (no transient height collapse) with the anchor held exactly wherever
  the old scroll position stays reachable; latest selection won 5/5 for
  rapid three-click runs (40 ms) with fresh pointer positions and for DOM
  clicks; reduced motion removes the animation while stability still
  holds. This is agent headless evidence, NOT owner acceptance. That review
  also found two unfinished P3 concerns: a mouse click into either title
  field drew a full 2px Ink rectangle (the P3 brief asks for a quiet
  underline during pointer editing), and a bottom-of-page tall → short
  switch moved the sticky Steps rail 183px, so clicks aimed at the old row
  positions missed the intended final selection 5/5 times (re-aimed and
  DOM clicks passed). Its "mid-page" case was not a genuine middle (it
  started at scrollY 11).
- **Owner acceptance recorded (2026-11-08, scoped).** The owner confirmed that
  the current Text fixes and multi-selection work correctly. In this branch
  that covers the Text resize slice and its follow-up (preview/
  editor/export alignment, boundary handles), the long-word editing fix, the
  real double-click into Text editing, and the Select-tool multi-selection
  described below. The owner's browser, viewport, and DPR were not recorded.
  It does not extend to the color/thickness controls slice that follows.
- **Text resize slice (2026-11-07, implemented on top of `2cc73c4`, source
  fix — owner-accepted 2026-11-08, see above).** Owner report: resizing enlarged the box but
  not the text, and release made the box revert. Reproduced with trusted CDP
  mouse input in headless Edge 156: a bottom-right/right/bottom drag showed the
  larger box live, then snapped back to 281×94 CSS px on release. Root cause:
  `editor-history.js` `sameDocument` compared Text by x/y/text/style only, so a
  resize that kept x/y was deduped as a no-op commit and discarded. Fixes: Text
  equality includes width/height; corners scale font size + box about the
  anchored opposite corner; left/right rewrap only; no top/bottom Text
  handles; resize is a delta from pointer-down to the exact corner (pressing a
  handle is a no-op); live results are already integer, so release keeps them;
  Escape cancels an active Text resize even while the context bar is open;
  bounded integer font sizes 8–256 px (D059); preview Text no longer inherits
  `.canvas-wrap` centering (export always drew it left-aligned). Evidence:
  units 416/416; E2E `--focus=text` 4/4 including the new
  `stage5 text resize` scenario; agent CDP run 49/50 (capture editor at Fit
  and custom zoom, crop bounds, saved-Step save/reopen, PNG/JPEG) — the one
  failure was the then pre-existing preview-vs-export vertical Text offset
  (fixed in the follow-up below).
  - *Owner status.* The owner reports having tested the resizing behavior and
    asked to continue (2026-11-07). That is the owner's report on resizing
    only; it is not recorded as acceptance of the follow-up below.
  - *Follow-up (2026-11-07; subsequently owner-accepted 2026-11-08).* (1) Preview and
    native inline-editor Text now align with export: root cause, measured
    per-font/size metrics, and evidence are in KNOWN_ISSUES.md ("Text
    preview/export alignment"). Stored coordinates and export placement are
    unchanged; no migration. (2) Boundary handles: at the image/crop top or
    left edge three handles were outside the clipping stage and could not be
    grabbed (real-pointer probe 16/29 before, 29/29 after); handles are now
    kept inside the stage, editor-only. A box whose empty space extended past
    the crop bottom could not be resized; it now resizes inside the crop.
    Evidence: units 417/417; E2E `--focus=text` 4/4 (the resize scenario now
    also hit-tests all six handles at the image corner); agent CDP resize
    suite 50/50 including the previously failing Fit-zoom preview/export
    check; `git diff --check` clean.
- **Editor usability slice: long-word editing + multi-selection (2026-11-07,
  source — owner-accepted 2026-11-08, see above).**
  - *Source.* (A) Inline editor height follows the native editor's rendered
    content (layout/export unchanged; see KNOWN_ISSUES.md "Text editing and
    multi-selection"). (B) Select tool beside Move with marquee,
    Shift/Ctrl-click toggles, group move clamped as one unit (all types incl.
    Focus Zoom lens+callout, privacy, Numbers, Text), multi-delete, selection
    count in the context bar, no handles for multi; temporary view state only
    (D060). Also fixed: real double-click into Text editing (pre-existing),
    Escape in Select clears before leaving the tool, Focus Zoom live sampling
    uses the moved privacy positions during a group drag, dock menus scroll
    their trigger into reach in narrow windows.
  - *Automated / agent evidence (headless Edge 156, DPR 1).* Units 426/426.
    Focused E2E all passing: text 5/5 (incl. exact long-word reproduction),
    multi-select 1/1, context-bar 1/1, editor-shortcuts 4/4, menus 4/4,
    responsive 1/1, numbers 2/2, privacy 3/3, focus 3/3, saved-step-edit 4/4,
    export-ui 2/2, guides-ui 7/7, guide-step-management 3/3; full E2E suite 79/79 in 6 parts.
    Real-pointer CDP suites: multi-selection 44/44 (marquee, modifier
    toggles with jitter, mixed types, group move live == committed, Escape
    and no-op, image/crop boundaries, partly cropped refusal, Delete/
    Backspace/button, tool switching, double-click Text edit, saved-Step
    save/reopen, PNG export, capture mode); long-word cases all visible or
    reachable; Text resize regression 50/50; boundary handles 29/29;
    typography 32/32 (preview ≤ 0.5 px, editor ≤ 2 px vs PNG). `git diff
    --check` clean. Evidence JSON/PNG in the session scratchpad
    (`evidence/`), not in the repository.
  - *Owner status.* Confirmed working by the owner on 2026-11-08 (scoped
    acceptance above).
- **Color and thickness controls slice (2026-11-08, included in this checkpoint;
  controls and spacing owner-accepted 2026-11-10).**
  - *Source.* Compact color trigger + anchored 32-swatch palette (selected
    ring + check, accessible names, arrow-key grid, Escape returns focus);
    native thickness slider 1-32 px with value and sample stroke; one Undo
    step per completed gesture against its original target; Escape/
    pointercancel/no-op add none; slider never rebuilt mid-gesture; palette
    joins the one-transient-panel rule and stays anchored on resize/scroll.
    Expanded style contract in D061 (creation, strict parsing, defaults,
    preview, export); no migration; Redact/Blur/Pixelate/Highlight/Numbers
    semantics unchanged; multi-selection still count + Delete.
  - *Automated / agent evidence (headless Edge 156, DPR 1).* Units 435/435. Full E2E 80/80 in 6 parts (incl. the new 'editor style controls' scenario); one earlier full run had a single intermittent capture-pipeline failure ('tab switch mid-capture', CAPTURE_FAILED) that did not reproduce, and no capture code changed. Real-input CDP suite 35/35 (palette open/anchor/keyboard/Enter pick, next-object defaults, selected edits, slider live preview, release = one Undo step, Escape and pointer no-op, Undo/Redo, held-key repeat = one step, Home/End endpoints 1/32, keyboard Escape, selection change resolves to the original target, Shapes closes the palette, Escape order, 560/420 px narrow layouts and resize anchoring, Focus Zoom/Text/Redact/Blur controls, PNG/JPEG pixels incl. opaque white redact, Save Step/reopen). Accepted-behavior regressions: multi-selection 44/44, Text resize 50/50, boundary handles 29/29, long-word 8/8 cases.
    Existing E2E sites that drove the replaced dropdowns or the old 8-swatch
    inline grid were updated to the new controls with the same or stricter
    behavioral assertions. Evidence JSON/PNG in the session scratchpad
    (`evidence/stylectl-*`), not in the repository.
  - *Owner status.* On 2026-11-10 the owner said the new color and thickness
    controls look fine and asked for more breathing room in the tool options
    bar (Rectangle/Ellipse felt crowded: context label too close to the
    properties, groups not clearly separated, uneven labels from mixed control
    heights, slider/value/sample compressed). The owner subsequently said the
    revised spacing looks good and requested this checkpoint on 2026-11-10.
    The owner's browser, viewport, and DPR were not recorded.
  - *Spacing refinement (2026-11-10, CSS only, preview.css; owner-accepted).*
    Context bar padding 14px 22px and a 32px gap between the
    context label and the properties; ~24px between property groups; every
    property is an 8px-gapped label row over one 36px control row (selects,
    color triggers, and the slider row all 36px), so labels share a baseline
    and control bottoms align; slider, value, and sample 12px apart. At
    ≤600px the bar tightens (padding 12px 14px, 16-18px gaps) so it wraps
    into as few rows as possible. Toolbar/dock buttons unchanged. Agent
    layout check (headless Edge 156, DPR 1) at 1366/560/420px for Rectangle
    Fill None/Solid, Arrow, Text, Focus Zoom, and multi-selection: no page
    overflow, no clipped controls, no label overlaps; label tops within 1px
    and identical control bottoms per row (before: the Fill label sat 7px
    lower on a 30px select).
- **A5.1P3 follow-up corrections (2026-11-07, included in this checkpoint, presentation
  only):**
  - *Title mouse focus.* Root cause: text inputs match `:focus-visible` on
    pointer focus too, so a CSS-only ring could not tell pointer from
    keyboard. `workspace.js` now stamps `data-focus-mode`
    (`pointer` | `keyboard`) on the Guide-title and Step-title inputs. The
    mode comes from the latest interaction recorded by the existing document
    `pointerdown`/`keydown` handlers; a lone modifier key does not count,
    and pointerdown on an already-focused field switches it to pointer. The
    stamp is set on focus and removed on blur. `guide.css` drops the outline
    only for `[data-focus-mode="pointer"]` on those two fields, so pointer
    editing shows just the Ink `:focus` underline. Keyboard focus, and
    programmatic focus with no prior interaction (for example the router
    focusing the Guide title on load), keeps the Ink ring. Every other
    control keeps the Gold `--pc-focus` ring. Editing, values, autosave,
    and Tab order are unchanged.
  - *Rail movement.* Root cause: the rail is `position: sticky; top: 12px`.
    Sticky only holds while the document can still scroll past the header
    (~217px at 1366). When a short Step replaced a tall one at the bottom of
    the page, the max scroll fell below that, the rail lost its stuck
    position, and it fell back to its in-flow position 183px lower. Fix: at
    ≥821px (where the rail is sticky), `.workspace-grid` gets a viewport
    floor of `100vh − 12px sticky top − main's bottom padding` (32px, or
    24px at 821–1100px). This keeps that scroll reachable, so the rail stays
    pinned, and at max scroll the main surface aligns with the rail. The
    floor is viewport-based, not derived from the tallest Step. Steps keep
    natural heights, the main surface does not stretch, and nothing is
    cropped or re-rendered.
  - *Anchor jitter.* Secondary cause found while testing: the switch anchor
    was measured on the host while its ≤6px enter transform was still
    running, so rapid switches nudged the scroll and rail by up to 6px.
    `switchAnchorViewportTop()` now measures the untransformed
    `.workspace-main` surface instead.
  - *Tradeoff (owner-accepted for this slice).* A Guide whose selected Step is short can
    now scroll by about the header height (217px at 1366×768), which leaves
    warm canvas below the short Step at max scroll. Before this change it
    did not scroll.
  - *Remaining, separate from the rail:* the browser scroll clamp is
    unchanged by design (no jump to the top). Switching from deep inside a
    long Step to a shorter one still clamps the scroll position, so a
    medium Step can open showing its lower part (for example tall 3600 at
    the bottom → medium 1400 lands at scrollY 809). A short Step opens
    aligned with the rail.
- **Follow-up evidence (2026-11-07, agent, pre-checkpoint working tree):** headed
  Microsoft Edge 156.0.4314.58 (Google Chrome is not installed on this
  machine). Disposable fixtures in a throwaway profile; the owner's saved
  Guides were not touched. 1366×768 via device-metrics override, DPR 1.
  Steps of 3600/240/1400/200/3000 px.
  - Title focus: pointer → no outline, Ink underline; keyboard return →
    Ink 2px ring. Pointerdown on an already-focused field removes the ring;
    keyboard return was tested by tabbing away and back, not by switching
    to keyboard while focus stayed in place. Native typing works, and
    autosave shows "Saved locally ✓".
  - Rail: rail delta 0 px in every case: top, genuine middle (scrollY
    1200 and 600, reachable, anchor held exactly), bottom, reduced motion,
    and also at 1000px width.
  - Rapid switching: the final saved report records 28/28 runs: 18 pre-aimed
    pointer runs (including 3 with reduced motion), 5 re-aimed pointer runs,
    and 5 DOM-click runs. No stale screenshots or leaked min-height pins
    were recorded, and pointer-events remained intact. This replaces the
    earlier unsupported claim of 43/43 pre-aimed runs.
  - Reduced motion: zero animation frames during switches.
  - Persistence: the Step instruction survives a switch and is persisted.
  - Suites: units 403/403. Focused E2E `guide-step-management` 3/3,
    including the new scenario "A5.1P3 title focus modality, Steps rail
    stays put on bottom tall→short switch"; with the floor rule temporarily
    removed, that scenario failed with "Steps rail moved 183px".
    `guides-ui` 7/7. `git diff --check` clean.
  - These measurements are agent evidence. The owner's subsequent scoped
    A5.1P3 acceptance is recorded separately above.

M-EXP1 runtime implementation through Slice C is at `0fd42f2` on branch
`export/m-exp1-foundation`; Slice D evidence PASS; Slice F is documentation
closure (this file's updates are uncommitted pending owner review).

M-EXP1 delivered the locked D054–D056 Export Expansion: format-neutral
`flattenEditorDocument` authority with PNG pristine bypass retained; JPEG
(`image/jpeg`, `.jpg`, High 0.92 / Medium 0.80 / Compact 0.60, white
flatten, output-only, no persisted quality); Export menu of four immediate
actions (PNG — Lossless, JPEG — High/Medium/Compact); Copy stays separate
and PNG-only; saved-Step export is read-only toward Guide persistence; no
new permissions, dependencies, storage preferences, or schema changes.

Evidence: units 402/402; 75-scenario E2E inventory fully covered on the
current branch through partitioned + focused runs (61 direct PASS before the
known ordering-dependent Guide conflict harness stall, remainder via focused
runs including conflict and saved-fallback isolation; zero deterministic
product failures); owner 15/15 real-browser PASS (2026-09-09, issues none).
D039 remains the historical Phase B deferral; D054–D056 govern current
export behavior. Current export flow: Capture → Preview/Edit → Copy PNG or
Export PNG/JPEG.

M-PROD1 remains CLOSED AND MERGED through PR #6 (merge commit 7bd7dbf);
its 375/375 + 70/72 evidence below is historical at its close.

Read this first. Written so a fresh engineering session (human or AI) can continue
without any prior conversation. **Historical snapshot below (2026-08-26, Phase B
Closure & Editor Hardening):** its "next preferred milestone" and its 139/139
unit / 35/35 E2E counts are as of that date only. Since then the Guide Creator
milestones were delivered — M-G3, M-G4, and M-G5 are CLOSED (see their sections
below) — followed by M-UX1, M-PROD1, and M-EXP1 (all closed; see ROADMAP.md), and
the current status is the block above. Stages 1–11 are owner-accepted in real Google Chrome
(M-34/M-35/M-36/M-37); the **Phase B Closure & Editor Hardening** milestone is
**PASS (owner, real Google Chrome, M-38, 2026-08-26)** — see its section below.
**Phase B is functionally complete / closed.** Next preferred milestone:
Guide Creator Planning & Locked Decisions (not started).

**Phase A status: owner-accepted for the normal capture workflow.** Current full
unit result: **139/139**. The latest complete E2E result is **35/35** (2026-08-25,
six fresh-browser parts) in headless Microsoft Edge/Chromium 151 on Windows, DPR 1.
The prior Stage 5 Text core
continuous-move failure was a test-harness state-synchronization issue: selecting
an unselected Text reveals the Delete control and changes Fit zoom, so the corrected
harness settles selection before dragging. The test-only launch uses
`--headless=new --disable-gpu --no-sandbox` because this managed Windows runtime
otherwise terminates its GPU process before DevTools/CDP startup. This is automated
evidence only; owner real-Chrome validation now also covers Stage 5 Text Box, the
refined Stage 6 Editor UI + Style Foundation, Stage 7 Line + Ellipse, and Stage 8
Privacy Tools. Physical HiDPI/DPR > 1 remains unverified.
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

**Stage 5 Text Box and refined Stage 6 Editor UI + Style Foundation are now
owner-accepted in real Google Chrome.** The owner confirmed that existing Text
can be physically double-clicked into inline editing; Text creation, editing,
outside-click commit, Escape cancel, movement, the full 2D bounding box, all
eight resize handles, width-driven wrapping without font-size scaling, manual
extra Text-box height, minimum content height, and Text style controls all pass.
Tool-owned compact popovers, Shapes/Highlight/Marker/Text menus, viewport
containment, accessible color swatches, and clear active/current-tool state also
pass. Rectangle, Arrow, Highlight, Marker, Crop, Undo/Redo, Copy, Download, and
mixed styled-annotation export remain functional. This is browser-zoom evidence
only; physical HiDPI/DPR > 1 remains unverified. Stage 7 Line and Ellipse are
owner-accepted in real Google Chrome.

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
  hosts the non-destructive editor: source-pixel Crop, Rectangle, Ellipse, Line,
  Arrow, rectangular Highlight, Numbered Marker, Text, Blur, Pixelate, and Redact
  document objects; separate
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

## Proven automatically (112 unit; 31/31 E2E; see TEST_MATRIX.md)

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
resize/delete, Arrow and Line endpoint/minimum-length geometry, Ellipse bounds and
resize, Highlight rectangle geometry, Numbered Marker numbering/center geometry,
fixed-style Text source anchors/explicit newlines/editing geometry, document-only history, reset/redo
invalidation, and pristine/edited export boundaries. The real-preview E2E covers
Crop → Apply → export → 100% → Undo → Redo; Rectangle
creation/selection/history/crop clipping/export; a mixed Arrow/Highlight/Marker
workflow including Crop/Reset, marker deletion/recreation numbering, Undo/Redo, and
flattened export. It also covers Fit/125% intermediate draft positions, pointer
delivery outside the object, and creation plus continuous movement after scrolling a
tall full-page preview; Text creation, multiline keyboard isolation, edit/move,
history, Crop/Reset, tall scrolling, and flattened export; Stage 7 Shapes menu,
Line/Ellipse interaction, crop/reset, tall source alignment, and mixed export; and
Stage 8 privacy semantic geometry/style/history/render-order/opaque-redaction unit
coverage. The expanded real-preview E2E run passes Privacy menu/local effect/export
and tall privacy alignment coverage. The Text core harness now settles the selection
layout transition before its continuous-move gesture; the full suite is green.
Owner manual validation now confirms Phase A through the owner-accepted Stage 8
foundation, including Stage 5 Text Box behavior, the Line/Ellipse Shapes family,
and Blur/Pixelate/Redact privacy behavior.
Physical HiDPI/DPR > 1 remains unverified.

## Manually verified in real Chrome (owner, latest report)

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

**Stage 5 Text Box and refined Stage 6 Editor UI + Style Foundation:** the owner
confirmed physical double-click editing of existing Text in real Google Chrome,
along with Text creation, editing, outside-click commit, Escape cancel, movement,
full 2D bounding-box interaction, all eight resize handles, wrapping without
font-size scaling, manual extra height, minimum content height, and Text style
controls. Compact tool-owned popovers, Shapes/Highlight/Marker/Text menus,
viewport containment, accessible swatches, and clear active/current-tool state
also passed. Rectangle, Arrow, Highlight, Marker, Crop, Undo/Redo, Copy,
Download, and mixed styled-annotation export remained functional. Physical
HiDPI/DPR > 1 remains unverified.

Stage 7 Straight Line and Ellipse are implemented, passed the prior 104/104 unit
and 29/29 E2E suites, and are owner-accepted in real Google Chrome (M-32). Owner
validation covered the four-item Shapes menu, Line creation/move/endpoint editing/
styles, reverse Ellipse creation/move/eight-handle resizing/styles, independent
defaults, selected-object editing, Undo/Redo, Crop/Reset, mixed export, compact
popover containment, active-tool state, and existing annotation regressions.
Physical HiDPI/DPR > 1 remains unverified.

**Stage 8 Blur + Pixelate + Redact is owner-accepted in real Google Chrome (M-33).**
The owner confirmed Blur creation/move/resize and strength behavior; Pixelate
creation/move/resize and block-size behavior; Redact creation/move/resize and
Black/White appearance; non-destructive Crop/Reset; sharp normal annotations above
privacy regions; Download and Clipboard Copy output; opaque Redact output with no
selection handles or editor controls; and tall screenshot privacy interaction.
Existing Text Box movement and Stage 5/6/7 behavior remained functional. Blur and
Pixelate are visual obscuration, not secure redaction. Redact is flattened as opaque
replacement pixels in exported/copied output, while the immutable local source
remains available inside the editor until export. Physical HiDPI/DPR > 1 remains
unverified.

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
node --test "tests/unit/*.test.js"   # unit tests (402 at M-EXP1 closure; 403 at the 2026-11-07 M-BRAND1 checkpoint) — run from repo root
node tools/e2e/run-e2e.js --parts=8  # full E2E suite (75 scenarios; M-EXP1 closure used partitioned + focused evidence — see top status) — needs Edge or Chrome installed
node tools/e2e/run-e2e.js --focus=privacy  # focused privacy live-resize regression
node tools/generate-icons.js         # regenerate icons/ (rarely needed)
```

## Load / reload the unpacked extension

`chrome://extensions` → Developer mode → **Load unpacked** → select the repo folder.
After ANY change to `manifest.json` or files under `src/`, press the extension's
reload (↻) icon on its card. Test artifacts live in `tests/e2e/.artifacts/`
(generated, gitignored) — the shipping build is the repo root itself.

## Phase B — Editor Stage 8 (owner-accepted, committed) and Stage 9 Capture Area (owner-accepted; intentionally uncommitted)

The Stage 6 owner review requested a compact revision: styles now live in compact,
tool-anchored popovers rather than a permanent second row or generic Options button.
The popovers use vertical form rows, an 4-by-2 shared-color grid, and viewport-margin
collision placement (below their trigger where possible, otherwise above/clamped).
The active tool stays highlighted after a popover closes. Text is now a source-pixel
width-bounded box `{x, y, width, text, style}` with automatic wrapped height;
width changes reflow text without scaling its font. A delegated two-click pointer
candidate replaces reliance on native `dblclick` after selection rerendering, and
the owner has now confirmed that candidate's physical double-click editing of
existing Text in real Chrome.

Phase A's normal capture workflow and Editor Stages 1–3 are owner-accepted in real
Chrome. Stages 1–4 are owner-accepted. Stage 5 Text Box and refined Stage 6 Editor
UI + Style Foundation are now owner-accepted in real Chrome. Stage 7 Line + Ellipse
are also owner-accepted in real Chrome. Physical HiDPI/DPR > 1 remains unverified.
`editor-document.js`
stores immutable source-pixel `cropRect` plus typed annotation objects;
`editor-history.js` stores tiny document snapshots only; `editor-view-state.js`
keeps zoom/tool/selection/drafts out of history; `editor-geometry.js` centralizes box,
Ellipse, Line/Arrow endpoint, marker, and Text-anchor geometry; and `editor-export.js` keeps pristine exports direct while
the preview creates one temporary flattened canvas for every edited Download/Copy.

Arrow stores endpoints; Highlight stores a normalized rectangle with fixed translucent
fill; Marker stores a center, radius, and immutable number. New marker numbers are
`max(existing markers) + 1`, so deleting a marker does not renumber the others. Crop
drafts and annotation drafts are not document edits. Crop Apply/Reset and every
completed annotation create/move/resize/delete add exactly one history entry.
Rectangle, Arrow, and Highlight are one-shot tools that return to Select with the new
object selected; Marker placement also returns to Select. Text uses a top-left
source-pixel anchor and explicit `\n` line breaks. Its real inline textarea is
draft-only: Enter creates a newline, Ctrl+Enter commits, Escape cancels, and outside
pointer commits; typing never creates history. Empty new text cancels; committing an
empty existing Text deletes it. Text has an explicit source-pixel bounding box with
eight resize handles; width reflows wrapped lines while manual extra height is retained.
Crop never changes source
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

Stage 6 established the accessible Shapes menu and compact contextual options beside
the selected tool; Stage 7 extends that menu to contain Rectangle, Ellipse, Line,
and Arrow. Selected annotations edit document style and receive one
Undo/Redo snapshot per discrete selection; an active styleable tool with no selection
edits only its independent session-lifetime next-object default. The shared palette is
Red `#ef4444`, Orange `#f97316`, Yellow `#facc15`, Green `#22c55e`, Blue `#2563eb`,
Purple `#8b5cf6`, Black `#111827`, and White `#ffffff`. Rectangle supports stroke,
None/Solid fill, and 2/4/6/8 px stroke; Arrow color and 2/4/6/8 px stroke; Highlight
color with fixed 0.36 alpha; Marker color with deterministic black/white number
contrast; and Text Arial/Verdana/Georgia/Courier New, 16/20/24/32/40/48/64 px, and
color. Preview and the shared flattened export renderer use the same document style.
Tool-default changes never edit a document or invalidate pristine direct-PNG export.

### Stage 7 — Straight Line + Ellipse (owner-accepted)

Stage 7 adds Straight Line and Ellipse as Shapes subtypes without changing the
capture, background, content-bridge, permission, or privacy contracts. Line stores
immutable source-pixel endpoints and supports creation, continuous movement, start
and end endpoint editing, hit-tolerant selection, independent color/thickness
defaults, Crop clipping, history, and shared export. Ellipse stores a normalized
source-pixel bounding box and supports reverse creation, continuous movement,
all eight resize handles, Rectangle-style stroke/fill/thickness controls, independent
defaults, Crop clipping, history, and shared export. Both use the existing stable
overlay/pointer-capture path, one history snapshot per completed gesture, and the
single flattened renderer; their tool defaults remain session-only and independent.
Shift-drag circle constraint is intentionally omitted as a future convenience, not
a Stage 7 completion requirement.

The Stage 7 baseline automated evidence is **104/104 unit** and **29/29 E2E** in headless
Edge/Chromium 151 at DPR 1, including Shapes menu state, mixed Line/Ellipse
workflows, Crop/Reset, tall-editor source alignment, and flattened export. The
owner has also accepted Stage 7 in real Google Chrome (M-32). Physical HiDPI/DPR > 1
remains unverified.

### Stage 8 — Blur + Pixelate + Redact (owner-accepted, committed)

Stage 8 adds only the top-level Privacy menu and three non-destructive source-pixel
box annotations: Blur (Light/Medium/Strong), Pixelate (Small/Medium/Large), and
opaque Black/White Redact. Creation uses the established reverse-drag, move, and
eight-handle resize path; geometry, Crop/Reset, Undo/Redo, selected-object styles,
and session-only next-object defaults use the existing document/history seams.
Blur and Pixelate build only the selected source-region raster for preview; they are
visual obscuration, not secure redaction. Redact fills the covered area opaquely in
the flattened PNG/clipboard export, and privacy annotations render before normal
annotations so later markup remains sharp on top. The immutable captured PNG remains
the editor source until Download/Copy. Capture/background/content/manifest/
permissions/persistence behavior is unchanged.

Stage 8 is committed at `765e56c` and owner real-Google-Chrome review is accepted at
**M-33**. Physical HiDPI/DPR > 1 remains
unverified. Blur and Pixelate remain visual obscuration rather than secure redaction;
Redact is reversible inside the editor because the original local source remains
immutable, while exported/copied Redact pixels are flattened opaque replacements.

The latest current unit result is 123/123 and the fresh complete E2E result is
**34/34** (2026-08-22, headless Edge/Chromium 151, DPR 1). The earlier combined-suite
timeout was diagnosed with per-scenario progress beacons and a runner heartbeat: the
runner page stays hidden (fixture tabs must be active for captures), and headless
Chromium intensively throttles hidden pages' timers to ~1/min — or suspends them
entirely — after a couple of minutes, stalling any single-session run of the grown
34-scenario suite. This was purely a harness condition; no scenario or shipping code
hangs. Fix (test harness only): `node tools/e2e/run-e2e.js --parts=6` runs the
unchanged scenario list as six contiguous parts, each in a fresh browser session
(short enough to finish before throttling engages), and merges the reports — every
scenario still executes exactly once. A CDP keepalive (background throttling off +
periodic active-lifecycle nudge) and live progress beacons remain in the harness for
diagnosability. Owner real-Chrome validation accepts Stage 5 Text Box and refined
Stage 6 UI + Style Foundation, Stage 7 Line + Ellipse, Stage 8 Privacy Tools, and the
Stage 8 privacy live-resize refinement (M-35, 2026-08-22). Physical HiDPI/DPR > 1
remains unverified; browser zoom is not equivalent evidence.

### Stage 9 — Capture Area (owner-accepted in real Google Chrome, M-34 2026-08-22; intentionally uncommitted; do not commit)

Popup **Capture Area** closes into a lightweight fixed page overlay. The bridge owns
Pointer Events, blocks page input/scrolling, supports reverse drag, rejects selections
under 8 CSS pixels, and uses explicit drawing → adjusting → confirming states. Initial
pointer-up keeps the selection visible; its body moves, eight handles resize, Enter or
the Capture button confirms, and Escape removes all UI/session state. Confirmation
removes all UI, waits two animation frames, and then sends one token-bearing completion message. The worker persists only the token,
originating tab/window/URL, and viewport/content/scroll geometry in
`chrome.storage.session`; completion revalidates all of it, consumes the token before
starting the normal single capture, and refuses an inactive tab.

The direct source crop maps viewport CSS pixels through actual bitmap dimensions and
the existing left/right native-scrollbar content rectangle. It floors left/top and
ceils right/bottom (with floating-point-noise tolerance), then clamps. The selected PNG
is the editor's immutable source: editor Crop can only crop further within it. This is
not Focus Zoom, screen capture, or a scrolling-area feature. No permission, network,
or permanent screenshot storage was added. Owner checks M-34 in `TEST_MATRIX.md`
**PASSED in real Google Chrome on 2026-08-22**, covering the full checklist: initial
draw, draw → adjust → explicit confirm, selection move, all eight resize handles,
Enter and Capture-button confirmation, Escape cancellation, reverse drag,
80%/100%/125% browser zoom, a scrolled page, native/root scrollbar edge behavior,
editor handoff/integration, Crop, Undo/Redo, Copy, and Download. Browser zoom is
not physical-HiDPI evidence: DPR > 1 remains unverified.

The Stage 9 refinement also fixes live Blur/Pixelate resize presentation. Root
cause: live drafts are intentionally fractional (`round: false`), but the shared
privacy renderer requires integer raster dimensions, so every pointermove threw
after applying geometry and before replacing the raster — historically this abort
also emptied the rebuilt annotation layer (the disappearing-handles defect), and
in the interrupted state it left geometry live while the raster stayed stale.
Fix: the raster boundary now samples the covering integer source-pixel region
(identity for committed integer rects, so export/render output is unchanged),
while the stable effect shell with its nested selection border and eight handles
follows the live draft as one unit — only the raster canvas is replaced per
pointermove, with one document/history commit at pointerup. Focused E2E asserts
mid-pointermove geometry, raster refresh, selection-node stability, and the
unchanged committed document. **Owner retested this in real Google Chrome on
2026-08-22 and PASSED it** (M-35): Blur and Pixelate resize follows the cursor
continuously, bounding box and all eight handles track the live draft, and there
is no snap/teleport on pointer release.

### Stage 10 — Capture & Editor Hardening (implemented; owner-accepted M-36, real Google Chrome, 2026-08-25; changes intentionally uncommitted)

A bounded hardening pass closing the read-only current-state audit's findings.
No new features; no interaction redesign. All changes remain intentionally
uncommitted (no commit has been made); owner validation is complete (M-36 in
`TEST_MATRIX.md`).

- **Wrong-tab capture race closed** (`capture-job.js`): `capturePaced` now
  re-fetches and revalidates the originating tab's active state immediately
  before EVERY `captureVisibleTab` attempt — including retries after pacing or
  quota backoff — instead of relying on an earlier assertion. A PNG-IHDR
  dimension probe acts as secondary defense per full-page segment; on mismatch
  one bridge ping distinguishes a real window resize (`WINDOW_RESIZED`) from
  foreign pixels (`TAB_NOT_ACTIVE`). New E2E: switching tabs mid-capture aborts
  with `TAB_NOT_ACTIVE` rather than stitching another tab's pixels.
- **Synchronous capture reservation** (`capture-job.js`): the job slot is
  reserved before the first `await` (phase `starting` → `running`), so two
  interleaved starts cannot both proceed; every failure path releases the
  reservation (unit-tested: no permanent stuck-busy state).
- **Badge lifecycle** (`service-worker.js`): worker startup clears any busy
  badge stranded by a mid-job termination.
- **Capture Area status UX**: `GET_STATUS` reports `{busy: true, mode:
  'area-selection'}` while a selection session is pending (the storage-backed
  pending record, not worker memory, is the source of truth — the Stage 9
  token architecture is unchanged). The popup then disables competing captures
  with wording that describes the active selection instead of a generic
  "capture running" error. E2E asserts the new status during adjustment and
  `busy:false` again after Escape.
- **Preview artifact ownership** (`preview-tracking.js`): the preview-tab →
  capture map now lives exactly as long as each preview tab; the arbitrary
  8-entry eviction (which silently disabled close-to-release for old tabs) is
  gone. Artifact lifetime stays governed solely by the store's TTL/capacity
  bounds, so an open preview never loses F5/session recovery to a tracking cap.
- **Small UX corrections**: Undo/Redo accessible names are no longer
  "Undo crop"/"Redo crop"; the manifest description now includes Capture Area;
  the popup disables capture for `file://` tabs only when
  `chrome.extension.isAllowedFileSchemeAccess()` is actually false (normal
  http/https untouched; no permission change).
- **New tests**: bridge/module geometry parity (the classic content script is
  executed against identical fixtures — normalize/move/resize/clamp/min-size/
  reverse/fractional), preview-tracking lifecycle, capture-start reservation,
  and systematic fractional scale × gutter fixtures (1/1.25/1.5/2) for the
  area bitmap planner. Pure geometry only — physical HiDPI/DPR > 1 remains
  unverified.

Fresh automation totals: 139/139 unit, 35/35 complete E2E (six fresh-browser
parts, the recommended complete-suite method), 24/24 focused Stage 10, syntax
and `git diff --check` clean. Owner checks: M-36 PASSED in real Google Chrome
(2026-08-25). Physical HiDPI/DPR > 1 remains unverified.

### Stage 11 — Focus Zoom (owner-accepted in real Google Chrome, M-37 PASS; committed at Stage 11 closure)

One new editor annotation: a circular magnifier callout. The document stores
two independent integer source-pixel squares — the source lens
(`sourceX/sourceY/sourceSize`) and the display callout
(`calloutX/calloutY/calloutDiameter`) — and derives magnification as
`calloutDiameter / sourceSize` (default 2×, clamped 1.25–8). No zoom value,
shape field, connector, or raster is stored. The lens supports move only; the
callout supports move plus eight-handle resize that stays square. Creation is a
one-shot drag (dominant-extent square normalization; tiny clicks make a default
84 px lens) with deterministic right→left→below→above→corner callout placement;
the object is selected and the tool returns to Select.

- **Privacy-safe sampling** (`editor-focus-sampler.js`, new module): a lens is
  never composed from raw pixels or from another callout. The sampler takes
  base bytes plus the document's privacy annotations and replays the SAME pure
  `renderPrivacyPixels` transform per annotation over its own canonical
  covering rect (identical inputs to the primary privacy presentation, so blur
  boundaries and pixelate block phase match exactly), compositing in document
  order. Preview and export share this single path.
- **Render order** (`editor-render-order.js`) is now privacy → Focus Zoom →
  normal annotations in both pipelines; ordinary annotations stay sharp above
  callouts and are never magnified by them.
- **Non-nesting**: because export never samples its own output canvas, a later
  callout can never magnify an earlier one; insertion order cannot change what
  a lens samples.
- **Pristine lockout**: any Focus Zoom makes the document non-pristine, so
  Download/Copy always use the edited renderer.
- **Editor integration**: three-group partition, union lens+callout bounds for
  crop visibility policy (no rebasing), one history entry per completed gesture,
  session-only border color/thickness defaults with selected-object style edits
  entering history, keyboard-reachable toolbar button between Text and Crop.
- **New tests**: `tests/unit/editor-stage11-focus.test.js` includes mandatory
  pixel proofs — opaque Redact through a lens at tolerance 0, byte-exact Blur
  composition including boundary context outside naive intersections, Pixelate
  block-phase parity for lenses starting mid-region, overlapping-privacy
  document-order composition, structural refusal to compose non-privacy
  annotations, and the pristine-bypass lockout. E2E scenario "stage11 focus
  zoom" drives creation/placement/move/live-resize/Undo/Redo/Crop/Delete and
  downloads an export whose circle samples must all be opaque redacted at
  tolerance 0.

**Owner-feedback refinement (candidate fix; uncommitted):** real-Chrome
testing (2026-08-25) confirmed the feature works but Focus Zoom interaction
itself lags clearly even when it is the only active tool, and asked for two
UX refinements — a softer source indicator and visible lens↔callout pairing.
Profiling the code paths confirmed the root cause: every pointermove rebuilt
BOTH circle subtrees (canvas, rim, eight grips) via `replaceWith`, and lens
moves additionally recomposed the privacy-safe region once per event (each
rounded lens position produced a fresh cache key). The refinement introduces:

- One stable `.focus-shell` group per annotation (derived connector SVG →
  source indicator → callout with canvas/rim/handles). Pointermoves update
  styles/canvas/handles in place; no subtree recreation mid-gesture.
- Callout move/resize never invoke the privacy-safe sampler (the lens does
  not change). Lens moves warm the sample at pointerdown and coalesce
  recomposition to at most one per animation frame holding ONLY the latest
  pointer draft; geometry still updates immediately and history stays
  pointerup-only (one entry per gesture).
- The composed-region cache is a bounded Map (8 entries) keyed by the shared
  pure `focusRegionCacheKey` — lens geometry plus document-order privacy
  state ONLY; callout position/diameter and border style cannot invalidate
  it, and multiple lenses no longer evict each other within one render pass.
- Source indicator restyled secondary (thin dashed ring, reduced alpha,
  shared border color) in both editor and flattened export; the callout rim
  keeps its solid prominence.
- A derived connector joins the two circle circumferences along the center
  line (S + dir·rSource → C − dir·rCallout), hidden when circles touch,
  overlap, or share a center, drawn below the rims, included in exports,
  excluded from hit-testing, and NEVER stored in the document model, history,
  or any new persistent field. Multiple Focus Zooms each pair their own
  lens/callout/connector inside their own shell.

**Live-preview magnification fix (second owner finding, same candidate):
after the performance work landed, the owner still saw an effectively
TRANSPARENT live callout while export was correct.** Two causes were proven:
(1) the interaction repaint flag had been inverted for source moves — pixels
only reached the canvas inside requestAnimationFrame, which never fires for
hidden pages and left stale interiors after interrupted sessions; and
(2) recomposition and repaint were conflated into one cache decision, so a
diameter change could skip the rescale while a fresh sample could skip its
own paint. Fixes: SAMPLE CACHE KEY (lens geometry + privacy state) and
PRESENTATION PAINT STATE (`focusPaintState`: sample stamp + bitmap size) are
now separate — diameter always rescales the cached sample, a new sample stamp
always repaints even when geometry did not move, callout position repaints
nothing, and the rAF flush explicitly composes once and paints the stable
canvas. New E2E "stage11 focus magnification" reads the LIVE canvas bitmap:
initial interior must be opaque, and with the lens parked on a fixture
sentinel the black stripe must occupy roughly twice its unmagnified share of
the callout (genuine 2×), excluding both pass-through (~half) and transparent
(~0%). Behavior counters now track `focusCanvasPaints` alongside compositions:
callout move = 0/0, resize = 0 recompositions + ≥1 guarded repaint, source
move = rAF-deferred composition + post-release repaint, all without subtree
recreation.

**Owner acceptance (M-37 PASS, real Google Chrome):** the owner retested after
the live-preview fix and PASSED every area — creation, live magnified preview,
callout movement, callout resize, source movement, performance/smoothness,
connector behavior, multiple Focus Zoom annotations, privacy-safe behavior,
Download output, and Copy output. Both earlier findings (interaction lag;
transparent live callout) are resolved. Stage 11 is accepted. One minor visual
polish item is explicitly deferred as non-blocking: the source-region dashed
ring can be difficult to see on white/light screenshot backgrounds; improve its
contrast/visibility later in the consolidated minor UI/visual polish pass,
without making it compete visually with the magnified callout. It is recorded
in `KNOWN_ISSUES.md` and must not be fixed piecemeal before that pass.
Physical HiDPI/DPR > 1 remains unverified.

Fresh totals for the refinement candidate: 157+4=161/161 unit, 36+1=37/37
complete E2E (six fresh-browser parts; the new part is "stage11 focus
magnification"), both focused Stage 11 E2E scenarios PASS, syntax checks and
`git diff --check` clean. Two earlier complete runs hit unrelated Stage 10
capture-timing flakes in part 4 (a different scenario each time; both pass in
isolation and in later clean runs) — noted for honesty, not worked around.
Final closure run results are recorded in `TEST_MATRIX.md`; owner checks:
M-37 PASSED in real Google Chrome (see M-37 in `TEST_MATRIX.md` for the full
acceptance checklist).

### Phase B Closure & Editor Hardening (PASS — owner-accepted in real Google Chrome, M-38, 2026-08-26)

Formal closure of the Phase B screenshot editor, not a feature stage. The
complete accepted workflow is: Capture (Full Page / Visible Area / Capture
Area) → Edit/Explain (Crop, Rectangle, Ellipse, Line, Arrow, Highlight,
Marker, Text Box, Focus Zoom, selection/move/resize, Undo/Redo/Delete) →
Protect (Blur/Pixelate/Redact) → Export (PNG Download + Clipboard Copy).
Scope decisions are recorded in D039: Freehand stays deferred; JPEG moves to a
later Export Expansion effort; PDF moves to the Guide Creator /
document-export context. None of these are defects — they are deliberate
postponements.

Changes in this milestone:

- **Source-ring contrast treatment** (the one deferred Stage 11 polish item):
  the dashed source indicator keeps its size/hierarchy but is now clearly
  visible on white and dark content — live preview adds a hairline surface-
  colored halo outside plus a faint dark veil inside the stroke and raises
  opacity 0.55 → 0.85; flattened export draws two hairline veils hugging the
  same dashed stroke. New E2E "stage11 ring contrast" captures a pure-white
  fixture (`tests/fixtures/white.html`), asserts the live ring stays dashed/
  backed/thinner-than-rim, proves the exported boundary band is non-white,
  and confirms the connector is untouched.
- **Keyboard accessibility**: every toolbar/menu/swatch button now shows a
  consistent visible focus ring via `:focus-visible` (pointer users see no
  change); the Shapes and Privacy menu triggers gained explicit
  `aria-haspopup="menu"` + accessible names. Unit-tested by reading the real
  HTML/CSS.
- **M-38 owner-finding fixes (first review failed menu anchoring + keyboard;
  retest confirmed Privacy fixed but Shapes still mis-anchored and a Privacy +
  Highlight overlap)**: root cause of the anchoring defect was structural —
  the absolutely-positioned menus need a containing block that CONTAINS their
  own trigger. Both dropdowns now use one shared pattern: a
  `.shapes-anchor-wrap` / `.privacy-anchor-wrap` (position:relative) holding
  the trigger button AND its menu, with the inner menu wrapper static. A full
  keyboard menu contract ships alongside: ArrowDown/ArrowUp on a closed trigger
  open the menu focusing its first/last enabled item; open menus rove focus
  with wrap-around plus Home/End; Escape closes and restores trigger focus;
  Tab keeps normal flow (no trap). The second finding was a transient-UI rule:
  the Privacy menu survived Highlight's options opening and the panels
  overlapped. All toolbar openers now funnel through one
  `closeToolbarTransientUI` seam so at most ONE panel — Shapes menu, Privacy
  menu, or options popover — is ever open; opening any category closes both
  others (no z-index masking). New E2E "stage6 menu anchoring" proves on a
  wrapped narrow toolbar that each dropdown anchors within its OWN trigger's
  horizontal span (explicitly failing if it sits closer to the next control),
  each options popover anchors to its own trigger, the whole keyboard contract
  holds via document.activeElement, and a transition matrix (Privacy→Highlight/
  Marker/Text/Focus Zoom, Shapes↔Privacy, Shapes→Highlight, Highlight→Privacy)
  always leaves exactly one panel open.
- **Manual-matrix truth-up**: historical rows M-07/M-08/M-13/M-14/M-15/M-17
  reclassified with honest evidence notes (automated coverage or superseded),
  M-09/M-12/M-16 remain explicit pending spot-checks, M-10 HiDPI remains an
  open non-blocking accepted gap per owner decision.

Status: **Phase B CLOSED.** M-38 = PASS (owner, real Google Chrome,
2026-08-26): source-ring contrast on light and dark screenshots, toolbar
wrapping at narrower widths with Shapes/Privacy dropdowns anchoring under
their own triggers, full mouse + keyboard menu contract (ArrowDown/ArrowUp,
Home/End, Escape focus restoration), tool option popovers anchored to their
own triggers, one-toolbar-transient-panel-at-a-time (Privacy closes when
Highlight/Marker/Text/Focus Zoom options open; Shapes closes when another
transient tool panel opens), ordinary annotation / privacy-tool / Focus Zoom
regression clean, Clipboard Copy + PNG Download verified. HiDPI item E was not
run (no suitable hardware) and remains an explicitly documented non-blocking
accepted gap. Automation evidence: 163/163 unit, 39/39 complete E2E. Nothing
here changes capture, permissions, persistence, or any Stage 1–11 interaction
contract. Next preferred milestone: Guide Creator Planning & Locked Decisions
(NOT started).

### M-G3 — Guide Creator core (CLOSED — owner final acceptance PASS, real Google Chrome)

M-G1 (persistence foundation, committed `a6c2051`) and M-G2 (My Guides
workspace shell, committed `5f040d6`) are closed. M-G3 builds the complete v1
Guide Creator workflow on top, in slices — all implemented and verified on
branch `guide-creator/v1`, owner-accepted, committed as the M-G3 closure
commit on top of `5f040d6`:

- **Slice A — Real Step Reading & Rendering:** workspace reads real persisted
  steps (`listStepsByGuide`, `stepOrder` authority), derived `Step N`
  numbering, persisted thumbnails + placeholders, corruption placeholders,
  covers, canonical `?guide=<id>&step=<id>` URLs, reload-stable selection,
  flattened privacy-safe renders (never raw source), ObjectURL/Bitmap cleanup.
- **Slice B — Active Guide + Guide-First Save as Step:** session-only Active
  Guide (`chrome.storage.session`, D044), Capture Next Step, Guide Mode chip +
  Exit, switch confirm, popup Active block, isolated `preview-guide.js` DI
  owner, fail-open editor, submit-time revision with typed conflict + Retry.
- **Slice C — Capture-First Add to Guide:** capture → Add to Guide →
  existing/new target via anchored chooser; atomic `createGuideWithStep`
  (guide+step+source+thumbnail in one mutate, no empty-guide residue); New
  Guide never auto-activates; M-38 one-transient-panel rule extended to the
  chooser.
- **Slice D — Step Management (+ owner corrections):** title/instruction
  keyed autosave (`guide` + `step:<id>` channels, snapshot identity, live
  revision, typed conflicts block switching); ID-based selection with
  `Step N — <title>` derived heading, both fields above the screenshot;
  Keep-like reorder — dedicated 36px Move handle owns pointer drag (Pointer
  Events + capture + threshold, 1:1 transform follow, live sibling gap,
  exactly one CAS mutation on drop, centralized cleanup), card body only
  selects, keyboard Move Up/Down untouched; ⋮ step menu (Move/Delete,
  Escape/outside-close, focus return); delete with confirm + failure paths.
- **Slice E — Hardening & UX Closure:** stable selected-step shell (no
  teardown/rebuild shake; shell installed synchronously, screenshot swapped
  when ready, generation-guarded, scroll preserved); popup stale-Active-Guide
  defect fixed (clears ONLY the session, never the tab registry — D045);
  two-row editor toolbar (editing row + Export-left/Guide-right action row,
  guide controls out of the crowded row, chooser anchored to the relocated
  button); storage-full mapped to a non-destructive message; document-level
  listeners removed on workspace dispose; save-fallback button no longer
  accumulates; `:focus-visible` ring extended to step-menu controls.

Current capability: Guide → Capture Next Step → edit → Save as Step →
Workspace; capture → Add to Guide (existing/new); Active Guide session with
Exit; step title/instruction autosave; drag/keyboard reorder; ⋮ menu; delete
with confirm; reload-stable canonical URLs. Preview/Print stay
disabled/non-functional until M-G5; saved-step → editor roundtrip is M-G4.

Locked semantics: Active Guide is session-only (D044/D045); saved renders are
flattened privacy-safe pixels, raw source never shown; step identity is
ID-based everywhere, `Step N` is derived display-only and never persisted;
autosave drafts survive failures; conflicts block switching until resolved.

Automation evidence (closure): **262/262 unit, 51/51 complete E2E** (six
parts; part 3 executed in smaller foreground groups — 5 slow-editor + 2
rectangle + 2 stage6 — because the combined session exceeds the
environment/tool foreground time cap; every scenario executed exactly once);
focused guide/popup/privacy/focus/menus suites green; capture pipeline
(`src/background`, `src/content`, `src/shared`, `manifest.json`) zero-diff;
`git diff --check` clean. Known environmental harness flakes (background-run
`stdin is not a tty`, one isolation-only capture-timing miss that passed
clean on rerun, one part-4 time-cap overrun that passed clean on rerun) were
disclosed per policy with no product-code changes. Owner real-Chrome final
acceptance PASS covers guide-first/capture-first, Active Guide, Add to
Guide, atomic New Guide, autosave, step identity after reorder, Keep-like
pointer reorder usability, keyboard reorder, ⋮ menu, delete, reload
persistence, privacy-safe rendering, toolbar hierarchy, responsive sanity,
shake fix, tab reuse, and stale-Active-Guide handling. Accepted gaps carried
forward: physical HiDPI/DPR > 1 still unverified.

### M-G4 — Existing Saved-Step Editor Roundtrip (CLOSED — Slice C + Slice D owner acceptance PASS, real Google Chrome)

Workspace → ⋮ Edit Screenshot → the existing editor loads the immutable
source plus the persisted semantic document as its initial history →
annotate → Save Step / Cancel → same Guide + same Step return. Shipped on
branch `guide-creator/m-g4-step-editing`, uncommitted pending owner final
sanity gate:

- **Slice A — Strict saved-Step boot:** mutually exclusive `?id=` capture
  vs `?guide=&step=` contexts (`INVALID_BOOT_CONTEXT` otherwise); strict
  loader (guide → step → ownership → immutable source → strict doc parse);
  persisted doc is the INITIAL editor document via the `render(reply,
  {initialDocument})` seam — no render-then-swap; unavailable-source/doc
  cards instead of silent capture mode.
- **Slice B — Saved-Step mode + dirty shell:** explicit `bootMode`
  authority; capture Guide actions (Save as Step, Add to Guide, Active
  Guide UI) suppressed, Copy/Download PNG kept non-persisting; Save Step
  enabled only when dirty + idle; canonical serialized-document dirty
  comparison; dirty-only `beforeunload`; native dirty-Cancel discard
  confirm; Active Guide untouched.
- **Slice C — Save/Cancel roundtrip + Workspace entry:** ⋮ Edit Screenshot
  (preferred hierarchy, flush-first text autosave so the editor loads the
  freshest revision); atomic doc+thumbnail save via `saveStepDocument` CAS;
  post-save revision/baseline adoption before navigation; same-Guide/Step
  return with tab reuse; source/digest/dims never rewritten; title/
  instruction and guide order/revision preserved.
- **Slice D — Conflict/failure/privacy/immutability hardening:** typed
  `REVISION_CONFLICT` keeps the editor open with edits visible over a slim
  non-covering notice bar (`This step changed elsewhere.` → Reload saved
  version / Return to Guide / dismiss-to-keep-editing; no silent retry,
  no auto-merge — D046); reload adopts the persisted document as a fresh
  baseline; pre-persistence failures (serialize/thumb/store/quota) preserve
  session state and stay retryable; saved-but-navigation-failed shows Saved
  with a navigation-only retry that never resaves; SHA-256 source proof
  across save/cancel/conflict/reload/repeat/privacy; store-level atomicity
  abort test (prior doc/thumb/source untouched); Redact/Blur/Pixelate/Focus
  Zoom roundtrip with opaque flattened workspace/thumbnail renders.
- **Annotation-ID fix (found by repeated-edit testing):**
  `annotationSequence` previously restarted per editor boot, so persisted
  IDs could collide in later sessions; centralized `nextAnnotationId()`
  now skips already-used IDs. Capture behavior unchanged.

Current capability: everything M-G3 could do, plus full saved-screenshot
re-editing with shared-revision protection, explicit conflict recovery,
and privacy-safe refresh. M-G5 Preview/Print remains NEXT.

Automation evidence (closure): **299/299 unit**; **55/55 E2E** in
deterministic foreground groups (`--parts=8`, parts 1–7 × 7 plus the final
6 proven via required focused gates — combined-session runs exceed the
environment/tool foreground time cap; every scenario executed exactly
once, no failures); focused conflict/privacy/saved-fallback/roundtrip +
guide/idb/focus/menus suites green; capture pipeline (`src/background`,
`src/content`, `src/shared`, `manifest.json`) zero-diff; `git diff --check`
clean. Known environmental harness behavior (hidden-page timer throttle on
long combined sessions; two time-cap overruns that passed clean split per
policy) disclosed with no product-code changes. Owner real-Chrome
acceptance PASS covers normal edit/save, F5 persistence, cancel/discard,
conflict/reload, title preservation, and repeated-edit flows.

Known limitations / deferred: unsaved editor-session changes are lost on
F5 after the native warning; Undo/Redo history is not persisted; conflict
requires explicit reload (no merge); no source replacement/recapture; no
native Guide PDF yet; physical HiDPI/DPR > 1 still unverified; full visual
design/polish still deferred.

Technical debt (non-blocking): `preview.js` orchestration grew across M-G4
and should be modularized after the editor + Guide workflow stabilizes —
do NOT refactor it as part of closure.

### M-G5 — Guide Preview / Print (CLOSED — Slice C + Slice D owner acceptance PASS, real Google Chrome; final owner PDF retest PASS)

Workspace → Preview → full ordered privacy-safe Guide → Print →
browser/system Save as PDF → Back to same Guide + Step. Shipped on branch
`guide-creator/m-g5-preview-print`, uncommitted pending owner final sanity
gate:

- **Slice A — Preview route/read model/shell:** third Guide-shell view in
  the existing `guide.html` (no second app, no `preview.js` coupling);
  canonical `?guide=<id>&view=preview[&step=<returnId>]` via
  `buildPreviewUrl`/`parseGuideLocation`; read-only model from persisted
  `stepOrder` (`buildPreviewModel`, missing Steps keep numbering,
  unreferenced Steps never inserted, bare `Step N` headings, omission
  rules); Workspace Preview button stayed disabled.
- **Slice B — Privacy-safe full rendering:** single DOM-free
  `preview-render.js` path (source → strict `resolveStepRenderPlan` →
  bitmap → `flattenEditorDocument` → PNG Blob object-URL `<img>`,
  thumbnails never authoritative); bounded failure taxonomy
  (`missing-step`/`missing-source`/`missing-document`/`invalid-document`/
  `render-failed`, never raw-source fallback); sequential render with
  settled/gaps state (`derivePreviewSummary`); bitmap/canvas/URL cleanup
  on dispose — D047.
- **Slice C — Workspace entry + return:** existing Preview button enabled
  iff non-empty; click only `navigate(buildPreviewUrl(...))` (same tab,
  no manual writes); flush-FIRST `dispose()` correction (blocked flush
  renders existing failure UI and preserves Workspace/drafts/screenshot);
  Back via `buildWorkspaceUrl` + browser history; same-Step return;
  Active Guide + tab registry neutral — D049.
- **Slice D — Print readiness + browser Print:** Print primary/Back
  secondary in the existing bar; enabled iff settled + non-empty
  (`previewPrintAvailability`, click-time recheck, no timeouts);
  Ready-with-gaps warning; `window.print()` seam only, zero writes;
  print CSS scoped to `body[data-guide-view='preview']` (chrome/eyebrow/
  status hidden, printable document, shots keep aspect with
  `print-color-adjust` presentation-only); owner-accepted pagination is
  intro + Step 1 sharing page 1 with Step 2+ each starting fresh
  (`.preview-step + .preview-step` → `break-before: page` + legacy
  fallback; no whole-Step avoidance, no JS pagination — first correction's
  cover-only page was rejected by owner PDF, second correction retest
  PASS); stale-guide redirects reset the print-scope hook to `my-guides`
  (Slice E §13 fix, 2 lines) — D048.
- **Slice E — Closure:** this section + D047–D049; full regression below.

Automation evidence (closure): **324/324 unit**; **63/63 E2E** (full
current suite: 55 inherited + 8 guide-preview) in deterministic foreground
groups — `--parts=8` parts 1, 2, 5, 6 whole plus split pairs/triples for
the ranges that hit the environment/tool foreground cap or the known
full-session stalls (`rectangle editor`, `stage6 menu anchoring`,
step-edit heavies; each proven green in smaller groups or the permanent
`rect`/`conflict`/`privacy`/`saved-step-edit` isolation focuses — every
scenario executed exactly once, no failures); required focused gates all
green in Slice E (guide-preview 8/8, guide-steps 3/3,
guide-step-management 2/2, guides-ui 6/6, guide-idb 1/1, privacy 3/3,
focus 3/3, menus 2/2, saved-fallback 1/1); print-media gate is
deterministic CSSOM + structural asserts (CDP media emulation proved
racy: OOPIF vs in-process frame placement varies per launch — removed,
no product change); capture pipeline (`src/background`, `src/content`,
`src/shared`, `manifest.json`) and editor core (`preview.js`,
`preview-guide.js`, `preview-step-edit.js`, `editor-flatten.js`)
zero-diff; `git diff --check` clean. Background execution is unusable in
this environment (any background task dies with `stdin is not a tty`);
all runs are foreground. Owner real-Chrome acceptance PASS covers
Workspace → Preview entry, same-Step Back, Print → PDF appearance,
Redact privacy, zero-Step disabled Preview, both pagination corrections'
PDF retests, and fresh-capture regression.

Known limitations / deferred: browser owns final PDF pagination (very
long instructions/tall screenshots may span pages; no repeated Step
heading on continuations); no native PDF/JPEG/HTML/ZIP/long-PNG export;
no page-size/orientation/margin controls or persisted print settings; no
cover designer/themes; Preview is a point-in-time snapshot (no live
watcher); large Guides retain flattened Blobs/URLs while open; physical
HiDPI/DPR > 1 still unverified; full visual polish still deferred.

Technical debt (non-blocking): Workspace view and `preview.js`
orchestration remain large; Guide Preview orchestration is separate but
correctly shares the flatten/document seams — do NOT refactor as closure.

No next milestone is named in ROADMAP.md; the next milestone is
owner-directed.

## Files to read first (in order)

1. `HANDOFF.md` (this file) → `PROJECT_BRIEF.md` → `DECISIONS.md` (D001–D036)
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
