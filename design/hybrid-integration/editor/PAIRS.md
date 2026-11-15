# Implementation vs reference pairs

All `impl-*.png` are 1366x900 viewport captures (or the stated width x 900) of the
real editor page (`chrome-extension://.../src/preview/preview.html`) in headless Edge,
capture stubbed with `design/finish-directions/assets/capture-tall.png` (1280x2600).
References live in `design/finish-directions/renders/` (prototype, drawn by hand) and
`design/finish-directions/current/` (the app before this work).

| Implementation | Reference | What to compare |
| --- | --- | --- |
| impl-matched-light.png, impl-matched-dark.png (interface theme dark) | renders/a-editor.png (A), renders/b-editor.png (top-right actions only) | bar composition, quiet clusters, B's Add to Guide / Copy / Export, quiet strip, labelled rail with brass active tile, overview caption/value |
| impl-export-menu-light.png, impl-export-menu-dark.png | renders/a-editor-export-menu.png | menu surface and rows (anchored under Export, right edges aligned) |
| impl-focus-rail-light.png (real Tab) | renders/a-editor-focus-tool.png | ivory ring on a rail tool; shortcut letters shown while focus is in the rail |
| impl-focus-strip-light.png (real Tab) | none | ivory ring on the colour control |
| impl-shapes-menu-light.png, impl-shapes-menu-dark.png | none (A prototype has no tool menu) | quiet menu rows, checked item neutral |
| impl-palette-light.png | none | palette panel on the quiet surface |
| impl-text-selected-light.png | none | Font / size / colour chips, Delete in danger colour |
| impl-multi-selection-light.png | none | "2 objects selected" + Delete |
| impl-move-hint-light.png | renders/a-editor.png strip hint rows (A shows hint text for Move) | hint state |
| impl-privacy-subtypes-light.png | none | segmented Blur / Pixelate / Redact, hairline, Strength chip |
| impl-crop-light.png | none | Apply Crop brass, Cancel / Reset quiet chips |
| impl-guide-mode-light.png, impl-guide-mode-560-light.png (real active guide) | none | Save as Step primary, Export lined, status text, second bar row |
| impl-saved-step-clean-light.png, impl-saved-step-dirty-light.png (real saved Step) | none | Save Step disabled-inactive vs active, Cancel lined |
| impl-ordinary-with-guides-light.png, impl-chooser-light.png, impl-chooser-420-light.png | renders/b-editor.png (Add to Guide) | chooser under the action row, inside the viewport |
| impl-feedback-copied-light.png, impl-feedback-exported-light.png | none (prototype has no feedback state) | leading icon replaced by the check, label Copied / Exported, nothing moves |
| impl-w1024-light.png, impl-w760-light.png, impl-w759-light.png, impl-w560-light.png, impl-w420-light.png | none | responsive chrome; 759 and below use the bottom dock |
| before (for context) current/editor-1366.png | | the app before this work |

Reference states reproduced: zoom 100%, whole-page overview visible, one red Rectangle and
one Redact drawn with real pointer events at the reference positions, Rectangle tool
active, nothing selected. The reference states a 2,600 px capture with `1280 × 2,600 px`
as the only meta text; the real bar shows the app's own meta line (`218 KB`, annotation
count, capture time), so the name may ellipsize earlier than in the prototype.
