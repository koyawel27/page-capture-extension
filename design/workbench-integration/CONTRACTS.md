# Workbench integration: shared contracts

Base: `3fa5ef3` on `brand/m-brand1-tall-identity`. Written by the lead before
dispatch; workers follow it and report any needed change to the lead instead
of diverging.

Baseline copy of the checkpoint (for "before" screenshots and export hashes;
read-only, outside the repo):
`C:\Users\I77THG~1\AppData\Local\Temp\claude\ee69683e2fdc6387\de37764e-168b-4c1f-aa90-8eca4285c5b4\scratchpad\baseline`

## Rules for every worker

- No commits, pushes, stashes, branch switches, version bumps, `git add`,
  `git checkout --`/`restore` or `git clean`. Other workers have uncommitted
  work in the same tree.
- Never touch the two owner prompt files in the repo root or anything under
  `design/` except your own folder in `design/workbench-integration/`.
- No new dependency, framework, remote asset, font file, permission, manifest
  change, storage/schema change or migration. System fonts, existing logo and
  icon assets. Icons are local inline SVG, `currentColor`, 16-unit grid,
  1.5 stroke, round caps (the family already in `preview.html`).
- Do not touch `editor-flatten.js`, `editor-privacy-renderer.js`,
  `editor-export.js`, `jpeg-export.js`, `editor-document*.js`,
  `editor-geometry.js`, `editor-history.js` or anything under
  `src/background`, `src/content`, `src/shared` (except as listed below).
- No new features outside the brief: no capture cancel, arrow-key nudge,
  settings, previous/next step, new global shortcuts.
- Keep `[hidden] { display: none !important }` resets and explicit show/hide.
- Reduced motion: any transition you add is disabled under
  `prefers-reduced-motion: reduce`.
- Colors: use the existing `--tall-wb-*` tokens in `src/shared/tokens.css`.
- Do not spawn sub-agents. Do not write planning documents.
- Process hygiene: use headless browsers with a throwaway `--user-data-dir`;
  record the PIDs you start; stop your runners, servers and browsers before
  you finish and confirm they are gone. Never kill a browser you did not
  start (the owner has other Edge/Chrome sessions open).

## File ownership (one writer per file)

| Owner | Files |
| --- | --- |
| Guides worker | `src/guide/guide.css`, `src/guide/guide.html`, `src/guide/guide.js`, `src/guide/views/*.js`, `src/guide/guide-ui.js` (only if unavoidable), `src/shared/tokens.css` (additions only; never change an existing value), Guide unit tests, `design/workbench-integration/guides/` |
| Editor worker | `src/preview/preview.html`, `src/preview/preview.css`, `src/preview/preview.js`, `src/preview/editor-keyboard.js` (only if unavoidable), editor unit tests, `tools/e2e/runner.js` during the parallel phase, `design/workbench-integration/editor/` |
| Overview worker | new `src/preview/editor-overview.js`, `src/preview/editor-overview-geometry.js`, `src/preview/editor-overview.css`, new `tests/unit/editor-overview*.test.js`, `design/workbench-integration/overview/` |
| Lead | `HANDOFF.md`, `DECISIONS.md`, `KNOWN_ISSUES.md`, `TEST_MATRIX.md`, this file, top-level evidence |

`tools/e2e/runner.js` is handed from worker to worker by the lead in the
integration phase. Nobody else edits it until told.

## E2E harness

- Command: `node tools/e2e/run-e2e.js --focus=<name>` from the repo root.
- **An unknown `--focus` value silently runs the full 80-scenario inventory.**
  Valid names (see the `FOCUS ===` chain near the end of `runner.js`):
  privacy, menus, context-bar, editor-shortcuts, numbers, responsive, focus,
  ring, guide-steps, guide-step-management, saved-step-edit, conflict,
  saved-fallback, guides-ui, guide-preview, guide-idb, rect, text,
  multi-select, style-controls, jpeg, export-ui. Before a run, read the
  filter and write down the scenario names and count you expect; stop the run
  if the first `START` lines do not match.
- Never run two harness instances at once. During the parallel phase only the
  **Editor worker** may run it. Guides and Overview workers use unit tests and
  their own headless screenshot/measurement scripts, and get harness time from
  the lead afterwards.
- If the harness stalls, diagnose from the last `START`/`RESULT` beacon and
  report. Do not relaunch a large run blindly.

## Cross-area decisions

1. **S and P keep opening the Shapes and Privacy menus** (D052 unchanged).
   Subtypes are also visible as a segmented control in the options strip when
   a Shape or Privacy tool is active. No shortcut is added, removed or changed.
2. **Options strip is permanent.** `#options-popover` keeps its id and moves
   out of the dock into a fixed-height strip directly under the top bar. It is
   never hidden while a capture is loaded: with no tool options it shows the
   active tool name and a one-line hint. This retires the "dismissed bar stays
   dismissed" behavior; opening, changing or closing options moves the capture
   by 0 px.
3. **Tool rail** on the left at widths of 760 px and above; the existing
   bottom dock arrangement below 760 px. Same buttons, ids, labels, order.
4. **Overview panel** on the right at desktop widths, shown only when the
   presented document is taller than about two viewport heights at the
   current zoom; hidden below 760 px. It is navigation only.
5. **Guides:** Edit and Preview become two views of one guide through a
   shared top-bar switch that uses the existing routes and guards. "Edit
   Screenshot" becomes a visible button on the step; "Delete All Local Guides"
   moves away from "New Guide" to a quiet row at the bottom of the library,
   same confirmation. No previous/next step control.
6. Known limitations that stay as they are: dark Text-editing readability and
   the 2.3 px toolbar shift during the Copied/Exported label.

## Editor ⇄ Overview contract

The Editor worker reserves the slot and wires the module; the Overview worker
builds the module against this API and a standalone harness.

Markup slot (Editor worker adds it to `preview.html`, as a sibling of
`#viewport` inside the main layout area):

```html
<aside id="overview-panel" class="overview-panel" aria-label="Whole page overview" hidden></aside>
```

Stylesheet: `<link rel="stylesheet" href="editor-overview.css" />` after
`preview.css`. The panel's outer width is the custom property
`--overview-width` (default 132px) defined by `editor-overview.css` on
`.overview-panel`; `preview.css` only places the slot in the layout and must
not style its inside. Everything inside `.overview-panel` is styled by
`editor-overview.css` using `.overview-*` class names only.

Module `src/preview/editor-overview.js`:

```js
export function createEditorOverview({
  root,        // the #overview-panel element; the module owns its children and its `hidden` state
  viewport,    // the #viewport scroll container
  stage,       // #editor-stage, the element whose box is the presented document at current zoom
  getDocumentSize,   // () => ({ width, height }) presented document in source px (crop applied the same way the stage shows it)
  renderDocument,    // () => HTMLCanvasElement | Promise<HTMLCanvasElement>
                     //   full-resolution, privacy-safe render of the presented document, produced by the
                     //   editor through flattenEditorDocument (the export contract). The overview downsamples
                     //   it into its bounded thumbnail and then releases it (canvas.width = 0).
  isAvailable,       // () => boolean; false while no capture is loaded or a message view is shown
}) => ({
  documentChanged(), // editor calls after any change to the presented pixels: load, commit, undo, redo, crop
                     // apply/reset, entering/leaving Crop mode, live group-move end. Debounced inside.
  viewChanged(),     // editor calls after zoom or layout changes. Scroll is observed by the module itself.
  destroy(),
})
```

Rules:

- The overview navigates only by setting `viewport.scrollLeft/scrollTop`. It
  never calls into the document, history, selection or tool state.
- It never draws source pixels directly. Its only pixel source is the canvas
  from `renderDocument()`, so Blur, Pixelate and Redact are already applied.
  While a new thumbnail is pending, keep showing the previous thumbnail only
  if the document size is unchanged; otherwise show a neutral placeholder.
  If an edit adds or changes a privacy annotation, the stale thumbnail must
  not remain visible beyond the debounce plus render time; state the bound.
- Thumbnail resolution is bounded (width and height caps, device-pixel-ratio
  aware). No canvas work on pointer move or scroll: those only move the
  indicator with transforms.
- Pure mapping math (thumbnail scale, indicator rect from scroll/zoom/stage
  box, pointer to scroll target, clamping) lives in
  `editor-overview-geometry.js` with unit tests.
- Keyboard: the indicator is one focusable control with an accessible name
  and standard scrollbar-style keys only while it has focus. It must not
  handle or leak editor single-key shortcuts.
