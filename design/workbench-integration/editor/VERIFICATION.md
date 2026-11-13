# Editor worker: Workbench layout verification

Base `3fa5ef3`, uncommitted tree. Files: `src/preview/preview.html`, `preview.css`, `preview.js`, `tools/e2e/runner.js`.
Environment: Microsoft Edge 157 headless (new), Windows 11, DPR 1, unpacked copies of the baseline (before) and the working tree (after),
real `chrome-extension://` pages. Evidence pages boot the real editor with a stubbed `GET_CAPTURE` reply (a generated mock capture:
1280x2600 tall and 1280x720 short, light and dark), so no real page capture was involved. E2E harness runs use the real capture path.

## Results
| Check | Result |
| --- | --- |
| Unit: `tests/unit/editor-keyboard.test.js`, `editor-flatten-contract.test.js` | 27/27 and 3/3 pass (no editor module touched) |
| E2E `workbench` (2: workbench layout, workbench subtypes) | 2 passed, 0 failed |
| E2E `menus` (4: stage6 popovers, stage6 menu anchoring, editor dock shell, context bar a11y) | 4/4 |
| E2E `responsive` (1) | 1/1 |
| E2E `editor-shortcuts` (4) | 4/4 |
| E2E `text` (5) | 5/5 |
| E2E `multi-select` (1), `style-controls` (1), `export-ui` (2) | all pass |
| Not run (left to the lead): privacy, focus, saved-step-edit, numbers, rect, Guide filters | `numbers` contains an edited assertion (see report) |

Logs: `e2e-<filter>.txt` in this folder.

## Measurements (`measurements-before.txt`, `measurements-after.txt`)
- Stage rect delta across 20 options/selection/Crop steps at 1366x768: before 100 px worst (72 px multi-select), after 0.00 px on every step.
- Fit at 1366x768, tall 1280x2600: 23% (stage 299x607) before, 24% (309x627) after; short 1280x720: 84% -> 87%; 1280x9000: 7% both.
  Viewport box 1366x638.5 -> 1290x658.5 (rail takes 76 px width, strip + no bottom dock gives 20 px height).
- Export anchoring (gap 5.0, right edges aligned, in view) identical before and after at 1366, 560, 420.
- Overflow/overlap scan at 1366, 1024, 760, 759, 560, 420 in ordinary, shape tool, text selected, Crop, guide mode (forced), saved-Step (forced):
  no document overflow and no clipped controls. Two scan hits (560 and 420, text selected: Delete vs a control) are scan artefacts: the control's box
  extends under the pinned Delete but is clipped by the strip's own scroller, so nothing is painted overlapping. The options strip scrolls horizontally inside itself for Rectangle (content 1106 px)
  below about 1110 px window width, and for a selected Text below about 720 px; the bottom dock scrolls as before below 760 px.

## Evidence type
- Real CDP pointer and keyboard input: all clicks, drags, Tab/Escape keys and text typing in the screenshot/measurement scripts.
- Script-forced: guide-mode controls and saved-Step editing chrome (DOM unhidden, text set), keyboard-focus states (a real Tab key press, then `.focus()`
  to the target so `:focus-visible` shows), the mock capture itself.
- E2E scenarios use synthetic DOM events through the existing harness (documented limits unchanged).

## Not verified
Real headed browser, DPR above 1, touch, screen readers, real Guide/saved-Step boots in the screenshots, privacy/focus/saved-step E2E filters.
Export byte-identity was not re-hashed: no export, flatten, document or geometry module was touched.
The hidden harness page does not deliver ResizeObserver callbacks, so Fit can lag a layout change there; new scenarios re-apply Fit explicitly before baselines.

## Screenshots
`before-*` and `after-*` PNGs: states ordinary, shape, privacy, textselected, palette, multi, crop, guide, savedstep, exportmenu, shapesmenu,
focusrail, focusstrip at 1366 light; dark shot + dark UI variants; 1024, 760, 560, 420 subsets. Names carry `lightui/darkui`, `-darkshot`, width.
