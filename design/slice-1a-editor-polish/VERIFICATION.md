# Slice 1A: editor action hierarchy and color polish: evidence

Date: 2026-11-11. Base: checkpoint `fe72023` (`style: checkpoint accepted warm editor surfaces`).
Change: CSS only, `src/preview/preview.css` (+72/-6). No HTML, JS, token, test, popup or Guide file changed.
Environment: Microsoft Edge 157.0.4341.42, headless, Windows 11, DPR 1, unpacked extension copies of the
checkpoint (BEFORE, `git archive HEAD`) and the working tree (AFTER), real `chrome-extension://` pages, fixtures
seeded through the extension's own capture handoff and Guide store. Results below are agent evidence;
the owner separately accepted Slice 1A on 2026-11-11 with the Export anchoring follow-up, then approved
checkpointing it together with Slice 1B. Codex did not re-run these checks for the checkpoint. The
incomplete E2E run below remains incomplete. Rendered screenshots are not included in the commit.

## What changed
1. **Action hierarchy.** Export stays brass in ordinary capture editing. While Save as Step (guide mode) or Save Step
   (saved-Step editing) is visible, Export becomes secondary and the save action is the brass primary. Driven by the
   existing `hidden` states via `:has()`, so no DOM/JS change. A disabled primary (Save as Step, Save Step, Add Step,
   Apply Crop) now shows a muted, tinted "inactive" look instead of dimmed brass.
2. **Crop.** Boundary and handles use canvas-selection blue with white companion lines (2px border and 12px handles
   unchanged).
3. **Delete.** `.btn` (declared later) no longer overrides `.context-delete`: destructive color for rest, hover,
   pressed and disabled; focus keeps the shared ivory ring.

## Checks that finished
| Check | Result |
| --- | --- |
| Unit suite (`node --test tests/unit/*.test.js`) | 435/435 pass |
| Layout rectangles, every visible element, BEFORE vs AFTER | 0 differences in 47 views (includes 560 and 420 px) |
| Overflow / clipped / overlapping controls, 47 views each build | 0 problems before and after |
| Computed width/height/position of Export, Save, Save Step, Delete, Add Step, crop box, handles | unchanged |
| PNG + JPEG 92/80/60 exports, 5 fixed documents (light/dark, annotated and plain), BEFORE vs AFTER, same browser | 20 of 20 SHA-256 identical (same hashes as Slice 1; full hashes in `export-hashes.txt`) |
| Popup, My Guides, Workspace, Preview, light and dark (8 shots) | 6 byte-identical; My Guides light/dark differ only by the guide's "Updated Today 21:11 / 21:15" timestamp (re-seeded per run). Neither page loads `preview.css` |
| Contrast of colors this slice introduces | `contrast.txt`; text pairs at least 4.5:1 except the disabled-primary label (4.42, disabled controls are exempt) |

Screenshots: 47 matched pairs `before-<view>-<width>.png` / `after-<view>-<width>.png` in this folder. Views: ordinary,
guide mode (rest, hover Save, hover/pressed Export, focus Save, Save disabled forced, export menu), saved-Step clean and
dirty (light 1366/560/420, dark 1366, hover/focus states), Guide chooser (Add Step disabled, and enabled with a target
selected), Crop on light, dark and mixed content (and saved-Step crop), Delete (rest, hover, pressed, focus, forced
disabled, multi-selection) in light and dark interface modes.

## Not finished / not verified
- **Focused E2E is incomplete.** `run-e2e.js --focus=crop` ran the full inventory; 32 scenarios passed, 0 failed, and
  I stopped it at #33 (`editor shortcuts history`) after roughly 7 minutes when the owner asked me to stop launching
  suites. The 13 other focused runs I queued never started. No E2E result is claimed for text, multi-select, saved-step-edit,
  export-ui, responsive, privacy or the Guide chooser; the 32 passes include crop, popover/context-bar, menus, dock and
  shortcut scenarios from the existing suite, run on the patched tree.
- Delete's disabled state and the disabled Save as Step were checked by forcing `disabled` through script; the product
  does not disable them in these flows.
- Hover/pressed were driven by CDP mouse events at 1366 only. DPR above 1, real headed Chrome, touch and screen readers
  not checked. `:has()` needs Chromium 105 or newer (the extension targets current Chrome).
- Focus ring on a focused brass primary is 2.06:1 against the brass fill itself; the ring sits 2px outside the button
  and reads against the charcoal chrome (13.36:1). Crop blue against dimmed light content is 1.45:1; the white
  companion lines carry the boundary (5.34:1 against the blue, 3.69:1 against dimmed white).
- Apply Crop uses the same disabled-primary look, which the brief did not mention: it is disabled until a crop box exists.
