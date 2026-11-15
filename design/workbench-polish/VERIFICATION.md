# Workbench finish polish: verification (agent evidence)

Model: claude-sonnet-5-5. Base `0f204e9` on `brand/m-brand1-tall-identity`, uncommitted working tree.
Environment: Microsoft Edge 157.0.4341.46 headless (new), Windows 11, DPR 1, software canvas. Agent evidence only: not checked in
headed Chrome, with a GPU canvas, DPR above 1, touch or a screen reader. The lead did not re-run these.

## What changed
- `src/shared/tokens.css`: one additive token `--tall-radius-small: 6px`. No existing token changed.
- `src/guide/guide.css`: radii onto the token set (inputs 8, notices 10, switch 10 with nested 8, menu item 6); Guide title and Step
  title restyled (rounded hover wash, any-focus wash and darker underline, keyboard ring 2px/offset 1px following an 8px radius;
  pointer focus stays wash plus underline with no ring); selected Step row loses the inset brass stripe (soft border, paper
  surface, faint lift, 600 title); shared chrome bar grid so the Edit | Preview switch cannot move; view fade
  (`.is-view-enter`, opacity only, 120 ms ease-out) with reduced-motion and print overrides; Preview loading slot (screen only).
- `src/guide/guide.js`: `playViewEnter` / `clearViewEnter` (fade class added after the view is built, unhidden and focused;
  skipped for a hidden tab and for reduced motion; removed on animationend, animationcancel, visibilitychange or a 400 ms timer;
  cleared at the start of every render).
- `src/guide/views/preview.js`: eyebrow and title mounted from the first frame (the router's `focus()` now lands on a mounted
  heading); slots show "Rendering..." and reserve the saved output aspect ratio; `aria-busy` on the document while rendering;
  `writeSettled` and the decode-failure branch no longer touch the shared section after dispose.
- `src/guide/guide-ui.js`: pure `previewShotSize(doc)` (crop, else image size; positive integers only) + unit test.
- `src/preview/preview.css`, `src/popup/popup.css`: literal radii (4/5/7/9) replaced by the same token set (see report).
- `tools/e2e/runner.js`: `guides-ui visual alignment` assertion updated; new scenario `guide-preview polish ...` (joins `guide-preview`).
- Not touched: `editor-overview.css`, export/flatten/document/geometry/history modules, background, content, Guide storage, records.

## Checks run
| Check | Result |
| --- | --- |
| Unit `node --test "tests/unit/guide-*.test.js" tests/unit/popup-guides-entry.test.js tests/unit/editor-keyboard.test.js` | 130 tests, 130 pass (`unit-tests.txt`; includes the new `previewShotSize` test) |
| E2E `guide-preview` (9: the 8 existing + the new polish scenario; names confirmed in START lines) | 9 passed, 0 failed (`e2e-guide-preview.txt`; re-run after the last CSS fix) |
| E2E `guides-ui` (7: five `guides-ui ...` + two `popup ...`) | 7 passed, 0 failed |
| E2E `guide-step-management` (3, incl. rail stability) | 3 passed, 0 failed |
| E2E `workbench` (2) | 2 passed, 0 failed |
| E2E `menus` (4) | 4 passed, 0 failed |
| Rendered before/after pairs | 35 pairs in this folder (`before-*.png` / `after-*.png`) |
| `measurements.txt` | rail, row box, switch rect, fade, reduced motion, contrast, stage delta, print, overflow |

Order matters: `guides-ui`, `guide-step-management`, `workbench` and `menus` ran against the tree before the final one-line
reduced-motion selector fix (`.is-view-enter > :not(.chrome-bar)` inside the media queries; a `> *` selector lost on specificity).
That change touches only the fade rule and the runner regex; `guide-preview` was re-run after it. Not re-run: the other four filters.

New scenario `guide-preview polish: selected row, rapid switching, loading feedback, disposed guard` asserts: reduced-motion
and opacity-only fade rules present in `guide.css`; selected row has no inset shadow, equal border widths, differs from an unselected
row, keeps `aria-current`, and its box is identical before/after selection; 3 Edit/Preview round trips, a same-task click burst
and a history back/forward/back burst each end with exactly one live view that matches the URL and `body[data-guide-view]`, no
`is-view-enter` left, all children at opacity 1; with rendering slowed by script (iframe `createImageBitmap` delayed 450 ms) Preview
shows `previewState=loading`, `aria-busy=true`, a `role=status` line, 3 slots with "Rendering" text and "rendering" accessible
names, aspect ratios `64 / 48` and `32 / 48` (cropped step), Print disabled, the title heading focused; leaving mid-render and waiting
2.8 s leaves the replaced Preview's `previewState`, Print button and `aria-busy` untouched; a fresh Preview settles with
`aria-busy=false`, no slots and Print enabled. Limit: the disposed-view assertion would catch a late `writeSettled`, but the old code
only reached that path on a decode failure, which the scenario cannot force; I did not run the scenario against the old code.

## Lead-review correction: lighter title focus ring
The Guide title and Step title keyboard ring now uses `--muted` (`--tall-wb-text-muted`) instead of `--fg`; width 2px, offset 1px,
radius 8px, pointer focus and `data-focus-mode` unchanged. Ring contrast (light / dark): Guide title vs page 5.67 / 7.78, vs focus
wash 5.07 / 6.83; Step title vs paper 6.83 / 7.06, vs wash 6.08 / 6.06 (all at least 3:1). Re-taken after shots: the crop,
`ws-guide-title-keyboard` light/dark 1366 and light 420, `ws-step-title-keyboard` light/dark 1366. Re-run: `guide-step-management`
3/3 (START lines confirmed) and the Guide unit files, 130/130. The `measurements.txt` section 6 figures were updated.

## Run-order caveat
`guides-ui`, `guide-step-management`, `workbench` and `menus` first ran before the one-line reduced-motion selector fix
(`> :not(.chrome-bar)` inside the media queries); only `guide-preview` was re-run after it. `guide-step-management` was run again
after the ring colour change; `guides-ui`, `workbench` and `menus` were not re-run after either late change (CSS-only, fade rule
and one ring colour).

## Real input versus forced or stubbed
- Real CDP pointer/keyboard: all clicks (row selection, switch, title pointer focus, menus, palette), Tab and letter keys.
- Script-forced: the on-load Guide title focus (programmatic, as the product does it, stamped `keyboard`); the Step title
  keyboard shots press a real Tab from the preceding control (so the stamp is `keyboard`); editor rail/strip keyboard focus shots
  press a real Tab then call `.focus()` on the target; the popup focus shot is one real Tab.
- Stubbed: the editor pages boot the real editor with a stubbed `GET_CAPTURE` reply (a generated 1280x2600 mock), as in the
  earlier Workbench evidence. `pv-loading-SCRIPT-SLOWED-light-1366` delays `createImageBitmap` by 6 s in the page.
- E2E scenarios use synthetic DOM events and a hidden runner page, with the documented limits.

## Not run / not verified
Full E2E inventory, export-hash matrix, `overview` (the overview CSS is untouched), `responsive` (no editor chrome dimension
changed), `saved-step-edit` (no Workspace navigation or dispose code path changed; the router only gained the fade calls), `privacy`,
`focus`. Real headed Chrome, GPU canvas, DPR above 1, screen reader, touch. The fade was observed only in a visible headless page;
in the hidden E2E page it is skipped by design. The Workspace still builds its Step list after unhiding (it already did), so the
fade covers the shell and the Step list appears when the saved steps load.
