# Corrections verification: overview privacy hiding and strip ARIA

Base `3fa5ef3`, uncommitted tree. Environment: Windows 11, Microsoft Edge 157.0.4341.46 headless (new), software canvas, DPR 1.
E2E harness runs use the unpacked test build of the working tree; the runner page is hidden there (no requestAnimationFrame, no scroll events, timers throttled after about 2 minutes).

## 1. Overview: outdated pixels hidden at once

Design: `editor-overview-state.js` holds a pure reveal gate (generation + hold). `editor-overview.js` now exposes `documentChanged()` (invalidates first, then debounces a render), `invalidate()`, `beginHold()` (invalidate + block all reveals), `endHold()` (idempotent, schedules a debounced render of the committed document). Invalidation releases the thumbnail canvas (`width = 0`, `hidden`) and shows the neutral placeholder synchronously. There is no dimming, no fade, no stale timer (`staleLimitMs`, `data-stale` and the CSS opacity/transition were deleted). A render reveals only if `gate.canReveal(token)` (same generation, no hold) at every await boundary and right before the swap.
Wiring in `preview.js`: `syncOverviewHold()` derives the hold from live state (privacy creation, move/resize of a privacy annotation, group move containing one, style adjustment on one) and runs at every choke point (overlay pointerdown/move/up/cancel, a document keydown listener registered after the shortcut handler, `updateEditorUi()`, `cancelStyleAdjustment()`, `resetStepEditInteractionState()`), so a missed end path self-heals on the next event. Commits, Undo, Redo, crop, saved-step reload go through `documentChanged()` in `updateEditorUi()`.

### Checks run (all one instance at a time, scenario names confirmed from START lines first)

| Filter | START lines | Result |
| --- | --- | --- |
| `--focus=overview --parts=3` (hidden-page timer throttling makes one session too long) | editor overview; editor overview privacy; editor overview rapid | 3 passed, 0 failed (`e2e-overview.txt`) |
| `--focus=privacy` | stage8 privacy; stage8 tall privacy; guide-step-edit privacy | 3 passed (`e2e-privacy.txt`) |
| `--focus=workbench` | workbench layout; workbench subtypes | 2 passed (`e2e-workbench.txt`) |
| `--focus=menus` | stage6 popovers; context bar a11y; editor dock shell; stage6 menu anchoring | 4 passed (`e2e-menus.txt`) |
| `--focus=multi-select` | editor multi-select | 1 passed (`e2e-multi-select.txt`) |
| unit: `editor-overview-geometry`, `editor-overview-state`, `editor-keyboard` | | 62 tests, 62 pass |

`focus` was not run: nothing Focus-related changed beyond removing aria-expanded/aria-haspopup/aria-controls from `#btn-focus`.

What the new scenarios assert (synchronous DOM state, sampled in the same task as the event, no await between event and check):
- `editor overview privacy` (gestures): Redact, Blur and Pixelate creation: placeholder up right after pointerdown, after first move, during the drag, and synchronously after pointerup, with the thumbnail canvas cleared (`width 0`, hidden); then the thumbnail returns and the Redact interior is solid black. Move, resize and a group move that includes a privacy annotation: placeholder from gesture start (pointerdown) through commit. Escape mid-drag and pointercancel: the thumbnail returns and equals the pre-gesture committed render byte for byte. Undo then Redo of a Redact: placeholder synchronously each time, Undo shows the uncovered committed render (equal to the pre-Redact snapshot), Redo restores the solid covered one (equal to the pre-Undo snapshot).
- `editor overview rapid`: three commits inside the debounce window plus a fourth injected while a render is in flight (a microtask queued by the flatten's own canvas creation): at no 8 ms sample between the first edit and the final reveal are outdated pixels visible, exactly one reveal happens (obsolete renders never reveal, none after the final), the final thumbnail equals a downscale of the real PNG export (max channel difference 3 or less); pointer path (indicator drag plus viewport scroll): zero canvas creations and zero draws, thumbnail stays shown; ARIA (below).
- `editor overview`: stale-dim assertions replaced; everything else as before.

Limits of the E2E proof: the runner page is hidden, so "before the next paint" cannot be sampled there; synchronous DOM state in the same task is the proof (a task cannot paint before it ends). Visible-page frame proof is below.

### Visible-page timeline (non-hidden headless tab, real mouse events, `priv-timeline`)
Times in ms from the first listed event; placeholderUp = canvas hidden and released, placeholder shown, state not ready.

1280x10,500, Redact commit: pointerdown +2.7 -> overlay handler ran, `state:updating` +4.0, placeholderUp true in the same task (document bubble listener, after the editor handler), requestAnimationFrame check +18.5 true. pointerup +462.4, placeholderUp true same task, rAF check +470.3 true. Debounce then render: flatten canvas +724.9 / +779.7, REVEAL +799.5, `state:ready` +805.2 (about 340 ms after pointerup).
1280x10,500, privacy drag (Blur, button held 700 ms later): state `updating`, canvas hidden, width 0 (no reveal during the gesture, far beyond the debounce). pointerdown placeholder up +2.4 (same task), rAF check +19.8 true; pointerup +889.5 placeholderUp true same task; REVEAL +1,222.6 (about 330 ms after pointerup).
1280x30,000: Redact commit pointerdown placeholder up +2.3 (same task), rAF +17.6 true; pointerup +102.9 true; REVEAL +519; drag: up at +815, REVEAL +1,270 (about 450 ms after pointerup).
The first listed "first pointermove ... false" row in each run is the hover move before the button was pressed (before the gesture), not part of the drag.
Pointer path in the editor (200-event real drag, 200 wheel events): drawImage, getImageData, putImageData, toDataURL, fillRect and canvas creations all 0.
Screenshots (harness stub capture, 1366x768): `corr-placeholder-during-privacy-drag.png`, `corr-placeholder-just-after-commit.png` (30,000 px capture so the refresh is still pending), `corr-refreshed-thumbnail.png`.

### Timing changes
Privacy gestures now cost a re-render after they end (cancel included): about 330 to 450 ms after pointerup at 10,500 and 30,000 px. A plain click on a privacy annotation (which is a Move gesture with no net motion) also blanks and refreshes the thumbnail once. Moving the thumbnail to the neutral placeholder on every document change removes the old keep-the-previous-thumbnail behavior.

## 2. Permanent-strip accessibility

Decisions: `#btn-highlight`, `#btn-text`, `#btn-marker`, `#btn-focus`, `#btn-crop` carry no `aria-haspopup`, `aria-expanded` or `aria-controls`. State is `aria-pressed` only (already tracked by `updateToolActiveState`, including Crop). `aria-controls="options-popover"` was removed: a tool button selects a tool, it does not disclose or own the strip, and the relation is not truthful for the always-present strip. Titles, accessible names, `aria-keyshortcuts`, shortcuts and focus recovery unchanged. The strip stays `<section aria-label="Tool options and crop actions">` (a named region) and `#options-context` stays the single polite live region; no live regions added. Genuine popups checked and unchanged: Shapes, Privacy (`aria-haspopup="menu"`, `aria-expanded` owned by menu state), Export, the color palette trigger, the Guide chooser button. Removed JS writes: strip state sync (`syncContextBarVisibility`), `updateToolActiveState` (Focus), crop mode in `updateEditorUi`.

Before (from the file before editing):
```
btn-highlight aria-haspopup="dialog" aria-expanded="false" aria-controls="options-popover"
btn-text      aria-haspopup="dialog" aria-expanded="false" aria-controls="options-popover"
btn-marker    aria-haspopup="dialog" aria-expanded="false" aria-controls="options-popover"
btn-focus     aria-haspopup="dialog" aria-expanded="false" aria-controls="options-popover"
btn-crop      aria-controls="options-popover" aria-expanded="false"
```
After:
```
btn-highlight title="Highlight options (H)" aria-keyshortcuts="H"
btn-text      title="Text options (T)" aria-keyshortcuts="T"
btn-marker    title="Add numbered markers (N)" aria-keyshortcuts="N"
btn-focus     title="Focus Zoom (F)" aria-keyshortcuts="F"
btn-crop      title="Crop (C)" aria-keyshortcuts="C"
btn-shapes / btn-privacy / btn-export: aria-haspopup="menu" aria-expanded="false" aria-controls="<menu id>"  (unchanged)
```
(`aria-pressed` is set at runtime on the tool buttons.)

Runner assertions changed: the Focus aria-expanded checks near the Crop/Escape checks (became aria-pressed plus absence of aria-expanded/aria-haspopup), the static association check in 'context bar a11y' (aria-controls="options-popover" and Crop aria-expanded=false became absence of the three attributes plus aria-pressed and a section/live-region check), and the Crop aria-expanded true/false checks in the Reset-recovery part of the same scenario (became aria-pressed true/false and no aria-expanded). Shapes/Privacy/Export aria-expanded tracking is asserted in `editor overview rapid`, and the existing menu scenarios still pass.

## Not verified
GPU canvas; a screen reader; the visible-page timeline uses the stub capture, not the real service-worker handoff; the full suite, Guide filters, the export-hash matrix and the `focus` filter were not run (no new reason).
