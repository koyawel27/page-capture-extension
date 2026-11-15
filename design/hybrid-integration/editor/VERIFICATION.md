# Editor hybrid integration: verification (phase 1)

Model: claude-sonnet-5-5.

## What changed
- `src/preview/preview.html`: bar buttons get `btn-bar`; Add to Guide / Copy / Export get a leading 14px icon (`svg.btn-glyph`, aria-hidden) and a `span.btn-label`; `#guide-controls` and `#step-edit-controls` now precede the Copy/Export group (visual order = DOM order: Add to Guide, Copy, Export). No id, aria attribute or visible text changed.
- `src/preview/preview.js`: label/glyph helpers (`setButtonLabel`, `resetButtonLabel`, `setButtonFeedback`): success check replaces the leading icon, restored after the unchanged 1.6 s; `is-current-zoom` class on Fit / 100% in `applyZoom` (derived from existing zoom mode, no new state). Copy's restore label is now the constant "Copy".
- `src/preview/preview.css`: Direction A bar (48px, grid >= 1100px, wrap below), quiet buttons, lined/primary variants, quiet strip chips and segmented subtypes (neutral selected state), labelled rail/dock, quiet menus, chooser anchored to the action row, ivory focus rings.
- `src/preview/editor-overview.css`: caption regular 11.5px, value 12.5px only.
- Removed the 90 ms dock button colour transition (no new animation anywhere).

## Results
Unit: `node --test` editor-keyboard, editor-overview-state, editor-overview-geometry, guide-nav: 73 pass, 0 fail (only guide-nav reads a preview.html URL, not the file).
Rendered (see measurements.txt): stage delta 0 px for every options/select/multi/Crop operation; Fit 24% / 90% unchanged (stage +2..+9 px because the bar is 5.5 px shorter); Copied/Exported shift 0 px (today 14.8 / 16.3 px); Export anchoring right-edge delta 0, gap 5 at 1366/560/420 and while resizing; scan of 24 mode x width combinations clean; text contrast >= 4.6 (smallest: rail shortcut 4.70), rings 11.5-14.9 against surrounding chrome; overview placeholder appears in the same task as the Redact commit, thumbnail returns in ~0.3 s, no transition/animation computed.

## Environment and input
Headless Edge 157, Windows 11, DPR 1, unpacked copy of the tree as a real extension, real chrome-extension:// editor page. GET_CAPTURE stubbed with design/finish-directions/assets/capture-tall.png (short capture: canvas-generated). Real CDP pointer/keyboard input for drawing, menus, Tab focus, clicks. Real guide store + real active-guide session record for guide mode; real saved Step for saved-Step editing. Script-forced: blur() calls, a synchronous pointer-event burst for the overview check, clipboard permission grant for Copied.

## Not verified
E2E harness not run (phase 1). Dark-interface captures only for matched, export menu, shapes menu. Hover-state of rail shortcut letters not captured at rest/hover separately (focus-within shown). No short-capture Fit visual. Saved-Step conflict notice bar, step-edit notice, message view not re-captured. Deviations: rail label 11px (reference 10.5); selected subtype also has a 1px faint inset line (fill alone is 1.6:1); toolbar guide mode keeps its two rows; Add to Guide chooser opens under the whole action row (right edge), not under its button.

## Phase 2: E2E (runner.js and harness handed to the Editor worker)
runner.js: dock label size assertion 12px -> 11px; added assertions in `export menu ui` (icon+label buttons, ids/names, visual = DOM order, Exported check swap, zero shift, restore), `context bar a11y` (centred clusters, `is-current-zoom`), `editor dock shell` (rail shortcut letters hidden at rest / shown on focus-within, hints kept, no overview transition/animation), `workbench subtypes` (selected segment not brass).
Run order (one instance at a time): menus 4, workbench 2, responsive 1, export-ui 2, editor-shortcuts 4, style-controls 1, multi-select 1, text 5, privacy 3, saved-step-edit 4, guide-steps 3, overview --parts=3 (3). Logs: e2e-<filter>.txt.
First pass: all green except `responsive` ("reduced-motion handling missing from preview.css"). Root cause: my source change, not the scenario: I had dropped the dock button 90 ms transition and with it the only `prefers-reduced-motion` block in preview.css, which the scenario checks statically. Fix: restored the transition on `.tool-dock .dock-btn` with its `@media (prefers-reduced-motion: reduce)` override (no new animation). Re-run: responsive 1/1 pass; then menus 4/4, workbench 2/2, export-ui 2/2 pass after the fix.
