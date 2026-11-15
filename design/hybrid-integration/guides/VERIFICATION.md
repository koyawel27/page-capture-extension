# Guides worker: hybrid finish verification (phase 1, no E2E harness)

Model: claude-sonnet-5-5. Branch `brand/m-brand1-tall-identity`, working tree on
`0f204e9` plus the accepted uncommitted work; nothing reset, stashed, staged or
committed.

## What changed

Files: `src/shared/tokens.css` (additive tokens only), `src/guide/guide.css`
(rewritten: bar, Workspace, My Guides, Preview screen styles; print block and the
view-enter block kept verbatim), `src/guide/guide-chrome.js` (back, trash and
horizontal-dots icons, `backToGuidesButton`), `src/guide/views/workspace.js`,
`views/my-guides.js`, `views/preview.js`, `tools/e2e/runner.js` (Guide and popup
scenarios only). `guide.html`, `guide.js`, `guide-ui.js` untouched by this task.

- One 48 px charcoal bar for the three views; B's back-arrow "Guides" button
  (accessible name and title stay "Back to My Guides") and B's boxed Edit / Preview
  switch with pencil and eye icons, in a fixed-width box so its rect is identical
  in both views. Preview gained the Guides button (same `navigate()` path).
- Workspace = Direction A: quiet rail + one paper sheet with an 868 px column,
  serif Guide title (32 px) and Step title (23 px), no step card, no mat, capture
  directly on paper (hairline + soft shadow), hover wash and focus treatment
  (pointer = wash, keyboard = wash + 2 px muted ring) on the four document fields.
  The rail and the sheet each scroll; the page does not.
- My Guides = B's cover grid with per-guide menu (Open, Delete), count beside the
  heading, quiet corrupt / unreadable tiles, same footer.
- Preview: A's document typography inside `@media screen`; the status line and the
  document now live in a `.preview-scroll` region so the bar keeps full width.

## Results

- Unit: `node --test "tests/unit/guide-*.test.js" tests/unit/popup-guides-entry.test.js`
  -> 103 tests, 103 pass, 0 fail. `node --check` passes for `runner.js`,
  `workspace.js`, `my-guides.js`, `preview.js`, `guide-chrome.js`.
- Measurements: see `measurements.txt` (rail delta 0 px at 1366x768 and 1024x768 in
  every tall-to-short switch, rapid 5-row run 5/5 hits; switch rect delta 0/0/0/0 at
  1366, 1024 and 420; no page overflow and no control outside the viewport at
  1366/1024/560/420 for all three views including open menus and the Steps drawer;
  every introduced text pair at least 4.5:1 and every ring at least 3:1 in light and
  dark; reduced motion computes `transition none` and `animation none` on the
  Workspace rows, fields and step host; Print PDF identical before and after in
  light and dark: 5 pages, 239,694 bytes, same content hash).
- Real keyboard run of the My Guides menu (CDP key events): Tab reaches the menu
  button, Enter opens with focus on Open, ArrowDown moves to Delete, Escape closes
  and returns focus, Enter on Delete arms exactly one tile with focus on the
  confirm button, Tab reaches Cancel, Enter on Cancel returns focus to the menu
  button; a real mouse click opens, a real click outside closes.

## Environment

Headless Edge 157.0.4341.46 on Windows 11, DPR 1, unpacked copy of the working
tree (`manifest.json`, `src`, `icons`) loaded with `--load-extension`, real
`chrome-extension://` pages, data seeded through the Guide store with the sample
content of `design/finish-directions/assets/manifest.json` (the five step PNGs are
used as the saved source images with an empty edit document; display dates set with
one raw put per guide as before). Own profile per run under the scratchpad, remote
debugging port 0, closed with CDP `Browser.close`. Profile and PID record:
`guides-process-log.txt` in the scratchpad; after the runs three lingering `msedge`
processes whose command line carried my exact profile paths (pids 11436, 11200,
11888) were stopped by pid, and a final scan found 0 `msedge` processes with
`g-profile-` in the command line.

## Real input vs script-forced vs stubbed

Real (CDP input events): Tab / Enter / Escape / ArrowDown key presses (focus shots,
menu run), mouse clicks on rows, the step menu button, the Steps toggle, the
Edit/Preview switch, the tile menu button, New Guide, outside clicks, rapid row
clicks. Real conflict: two tabs on the same guide through the real store.
Script-driven: `blur()` and mouse move before calm shots, the Delete menu items
(step and guide) clicked by script, the long-title
shot (value set by script, not saved), corrupt/unreadable records injected with raw
IndexedDB puts, library emptied through `deleteAllGuides()`. Script-slowed: the
Preview loading shot (`createImageBitmap` delayed). Emulated: `prefers-color-scheme`,
`prefers-reduced-motion`. Stubbed: nothing else (no capture, popup or editor path).

## Not verified

- The E2E harness was not run (phase 1). The runner edits are statically checked only
  (`node --check`); the new scenario `guides-ui library menu` has never executed.
- Real headed Chrome, DPR above 1, RTL, and screen readers.
- Browser-pane (non-headless) scrollbar appearance; the shots show the headless
  classic scrollbar.
- The view-enter fade and step-switch settle animation (skipped in hidden tabs).
- Drag reorder visuals after the grip moved into the row (handlers and DOM order are
  unchanged; the E2E reorder scenarios have not run against it).
- The 1900 px and wider layouts (the old wide-screen overrides were dropped; the
  sheet column is capped at 868 px).

## Phase 2: E2E harness results (headless Edge 157, `node tools/e2e/run-e2e.js --focus=<name>`)

Run order, one instance at a time, scenario names and counts confirmed from the START lines:
1. `guides-ui` (8: six 'guides-ui ...' incl. the new 'guides-ui library menu', two 'popup ...'): first run 7 pass, 1 fail.
2. `guide-step-management` (3): first run 2 pass, 1 fail.
3. `guide-preview --parts=3` (9, three parts of 3; the flag runs all parts in one invocation): pass.
4. `conflict` (3: 'guides-ui autosave + conflict', 'guide-step-edit conflict ...', 'guide-preview-blocked ...'): pass.
5. After the two fixes below: `guides-ui` 8/8, `guide-step-management` 3/3, `guide-preview` 9/9 re-run and passed; Guide unit files 103/103.
Logs: `e2e-guides-ui.txt`, `e2e-guide-step-management.txt`, `e2e-guide-preview.txt`, `e2e-conflict.txt`.

Fixes (both were real defects in Guide source, not old-presentation assertions):
- 'guides-ui library menu' failed "closed menu kept focus inside itself": closing the menu by an outside click left `document.activeElement` on the now-hidden item. `closeMenu(false)` in `views/my-guides.js` now blurs the focused item before hiding the menu.
- 'guide-step-management p3 presentation stability' (my own page-must-not-scroll assertion) failed: the page's scrollHeight was 818 against a 760 viewport because the absolutely positioned visually-hidden live regions escaped the scrolling sheet. `.workspace-sheet` and `.steps-sidebar` are now `position: relative` in `guide.css`.
No other assertion was changed in this phase; no editor scenario or `src/preview` file touched.

Cleanup: the harness launches and closes its own browser per run; no E2E process left running. `runner.js` and the harness are released.
