# Guides Workbench restyle: verification (agent evidence)

Model: claude-sonnet-5-5. Base `3fa5ef3`. Environment: Microsoft Edge 157.0.4341.42 headless, Windows 11, DPR 1, unpacked
extension copies (BEFORE = baseline copy, AFTER = working tree snapshot), real `chrome-extension://` pages, fictional
sample data seeded through the Guide store. Scripts live outside the repo (scratchpad `guides\`: `lib.mjs`, `seed.js`, `run.mjs`, `contrast.mjs`).
Not the E2E harness (not run, per CONTRACTS).

## Unit tests
`node --test "tests/unit/guide-*.test.js" tests/unit/popup-guides-entry.test.js`: 102 tests, 102 pass, 0 fail.

## Screenshots (`before-*` / `after-*`, `<scene>-<scheme>-<width>.png`)
Light and dark interface themes (prefers-color-scheme emulation), 1366 and 420 for every scene; 560 and 1024 for library,
workspace and preview (plus the narrow rail opened at 560). Scenes: library populated, card delete armed, Delete All armed,
New Guide form, stale-guide notice, corrupt + unreadable cards (damaged records injected into the real DB, removed after),
empty library (+ form); workspace with light capture, dark capture, tall capture, menu open, step delete confirm, zero-step,
guide delete armed, Guide mode (real Capture Next Step), keyboard focus on a chrome control / a paper control / a field;
preview document, scrolled, keyboard focus, empty.
Forced/induced states: `ws-conflict-REAL-two-connection` is a real revision conflict (second store connection renamed the
guide, then the title was edited). `ws-save-failed-SCRIPT-INDUCED` is script-induced: the step record was deleted in IndexedDB
and then edited; the product reported its step "Conflicting changes" notice rather than "Save failed" (both use the same
notice styling; a true quota/"Save failed" state was not reproduced). Keyboard focus shots: a Tab key event, then `.focus()`.
Before shots exist for every after scene except none missing (116 scenes each).

## Layout checks
Per scene (116 per build): `documentElement.scrollWidth <= clientWidth`, no visible element outside the viewport, no button/
switch item/status/row with clipped text. Result: 0 problems in BEFORE and AFTER (`before-metrics.json`, `after-metrics.json`),
at 1366, 1024, 560, 420 (the 1024/560 scenes are library, workspace, preview).

## Rail stability (KNOWN_ISSUES 20 method: bottom of tall step, switch to short step, light scheme)
| viewport | BEFORE row/rail delta | AFTER row/rail delta | chrome height before -> after |
| --- | --- | --- | --- |
| 1366x768 | 0 / 0 px | 0 / 0 px | 47 -> 56 px |
| 1180x760 | 0 / 0 px | 0 / 0 px | 47 -> 56 px |
| 1024x768 | 0 / 0 px | 0 / 0 px | 47 -> 56 px |
Rail top stays at 12px. The floor math is unchanged (main bottom padding 32/24 retained). Title-focus modality (data-focus-mode)
code and CSS are unchanged; E2E scenario not run.

## Print (preview of a 4-step guide, A4-width page, both interface themes)
| | BEFORE | AFTER |
| --- | --- | --- |
| `Page.printToPDF` light / dark: pages | 6 / 6 | 6 / 6 |
| PDF size light / dark | 114290 / 114290 B | 114290 / 114290 B |
| print-emulated layout of doc, title, description, steps, headings, instructions, 4 images (rect, color, background, shadow) | n/a | JSON byte-identical to BEFORE in light and dark |
| chrome (`.topbar`, `.preview-actions`, `.preview-status`, `.preview-eyebrow`) under print | display none | display none |
| body background / color under print | #fff / #000 | #fff / #000 |
PDF bytes differ only in metadata (same size). Print-emulated full-page PNGs: `*-print-emulated-{light,dark}.png`. All new preview paper/shadow/hairline
rules are screen-only or reset in the print block; the section prints as a plain block with the same page padding as before.

## Contrast (`contrast.txt`)
62 pairs on the surfaces introduced (page, paper, inset, danger-bg, notice, brass, chrome ink levels, mat; text 4.5:1, graphics/rings 3:1).
All pass except `on-ink-muted on ink-600` (4.30), which is not used (muted text sits on ink-900/ink-950/ink-700; the hover/current states use the full ivory).
Lowest used text pair: muted on page, light, 5.67:1.

## Not verified
E2E (lead runs), DPR above 1, real Chrome, screen reader, touch, true "Save failed" notice, drag reorder visuals with the new row colors,
reduced-motion emulation (rules are additive and covered by the existing block), print of Workspace/My Guides (never supported).
