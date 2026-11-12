# Slice 2A: consistent editor icons: evidence

Date: 2026-11-11. Base: checkpoint `26871ab`. Presentation-only change to `src/preview/preview.html` (icon markup),
`src/preview/preview.css` (icon styles) and `src/preview/preview.js` (one small label helper). Agent evidence only
(headless Edge 157.0.4341.42, Windows 11, DPR 1). The owner separately
accepted Slice 2A and requested a checkpoint on 2026-11-12, with the
disclosed transient toolbar shift retained as a minor polish follow-up.
Codex reviewed the supplied evidence and source; these checks were not
re-run for the checkpoint. Rendered screenshots are outside the commit.

## What changed
- Zoom out/in and Undo/Redo: text glyphs (`-`, `+`, `↶`, `↷`) replaced with local SVG line icons (16-unit grid, 1.5 stroke,
  round caps, `currentColor`, rendered at the dock's 20px). Same IDs, titles and `aria-label`s; the button box is unchanged
  (a 1.25px margin keeps the old 36.5px height).
- Dock: kept all existing icons. Numbers read as a circled "!"; it is now a circled "1" (flag and base). Text stroke
  1.8 to 1.5 to match the family.
- Shapes menu (Rectangle, Ellipse, Line, Arrow) and Privacy menu (Blur, Pixelate, Redact): a 16px line icon before each
  label, because the icons distinguish the choices. Labels, `role`, `aria-checked` and shortcuts untouched.
- Transient feedback: "Copied ✓" and "Exported ✓" used a text check glyph; they now read "Copied" / "Exported" with an
  SVG check mark appended by `setButtonFeedback()`. "Copy failed", "Export failed", "Exporting…" unchanged.
- Deliberately not added: icons on Copy, Export, Add to Guide, Save Step and other text buttons.

## Checks run
| Check | Result |
| --- | --- |
| Geometry, 24 before/after views (1366 and 420 px; ordinary, Shapes/Privacy/Export menus open, active tool, Undo/Redo enabled, keyboard focus, hover, pressed, Copied, Copy failed, Exporting, Exported, saved-Step editing) | Every pre-existing element has identical size and position in 22 views; in Copied and Exported the zoom/undo group shifts 2.3px left because the label is 4.7px wider than the old glyph label (transient, 1.6s) |
| Overflow / clipping / overlap checks on those views | 0 problems before and after |
| Control sizes at 1366 (Zoom, Undo/Redo, Copy, Export, all dock tools) | unchanged |
| Dynamic labels (`label-states.txt`) | Copied, Copy failed, Exporting… (button disabled), Exported, as intended |
| Unit tests that reference the preview files (`editor-flatten-contract`, `guide-nav`) | 14/14 pass |
| E2E `menus` (4 scenarios), `responsive` (1), `export-ui` (2); each filter's selection confirmed in `runner.js` first | 7 passed, 0 failed |

Screenshots: `before-<view>-<width>.png` / `after-<view>-<width>.png`, plus `-toolbar-x2` and `-dock-x2` close-ups.

## Not run, on purpose
Full unit suite, other E2E filters, export-hash matrix: not rerun, since no export or rendering code changed and no
concrete reason appeared. The only JavaScript change touches two transient button labels.

## Limitations
- Hover, pressed and keyboard-focus were captured at 1366px only; 420px covers menus, active tool and saved-Step editing.
- The check mark appears for 1.6s after Copy/Export; its screenshot is a single frame.
- Export keeps its text-only look (no menu chevron), to avoid changing its width.
- DPR above 1, real headed Chrome, high-contrast mode and screen readers not checked. `aria-hidden` SVGs were added; labels
  and names are unchanged.
- Popup and Guide pages still use their old glyphs, by scope.
