# Slice 1 - warm editor surfaces: verification evidence

Date: 2026-11-11. Source: Slice 1 changes on branch
`brand/m-brand1-tall-identity` (checkpoint `41cc9f8`). CSS only:
`src/preview/preview.css`, `src/shared/tokens.css` (additions under
`--tall-wb-*`). The results below are worker-reported agent evidence, not
independently re-run by Codex. The owner separately accepted Slice 1 on
2026-11-11 and requested a checkpoint; this does not establish release
readiness. The rendered screenshots remain outside the commit.

Environment: Microsoft Edge 157.0.4341.42 (headless=new, `--no-sandbox`,
`--disable-gpu`), Windows 11, device pixel ratio 1, prefers-reduced-motion
emulated `reduce` for deterministic frames, unpacked extension loaded from
a temp copy of each build (BEFORE = `git archive HEAD`; AFTER = working tree),
real `chrome-extension://` pages, fixtures seeded through the extension's own
capture handoff (`chrome.storage.session`) and Guide store. Not verified:
DPR above 1, real (headed) Chrome, Edge/Chrome versions other than 157,
touch, or the owner's machine.

## Screenshots

`before-<view>-<width>.png` / `after-<view>-<width>.png`, 68 matched pairs.
Widths 1366 (800 high), 560 and 420 (900 high). The 560/420 widths cover
ordinary, annotated, text selected/editing, multi-selection, palette, thickness
slider, shapes/export menus, Guide chooser, truncated notice and saved-Step
editing; the remaining states are 1366 only. Light/dark refer to
`prefers-color-scheme`; `lightshot-darkui` and `darkshot-lightui` cross the
capture content with the opposite UI scheme. States forced by script
rather than by product flow: hover and pressed (CDP mouse; pressed released
off-target), keyboard focus (CDP Tab), `savedstep-notice-forced-*` (notice
element un-hidden and filled by script because a real conflict is not easily
reproducible; marked FORCED in its text).

## Layout identity

For all 68 views, `getBoundingClientRect()` of every visible body descendant
was recorded in both builds: 0 differences (no size, padding, gap, position
change). Per view, the script also checked page horizontal overflow, controls
outside the viewport, and pairwise overlap among document-bar, context-bar and
label controls: 0 problems in BEFORE and in AFTER. The tool dock row scrolls
horizontally inside its own scroller at 560/420 in both builds (existing
design).

## Unchanged surfaces (popup and Guide)

Screenshots of the popup (360x560), My Guides, a Guide Workspace and Guide
Preview (1200x800), light and dark, BEFORE vs AFTER: all 8 PNGs are
byte-identical (same SHA-256), from the same seeded Guide. Popup and Guide
stylesheets were not edited; they do not load `preview.css`.

## Export byte identity

Same fixtures and the same scripted annotation sequence (rectangle, ellipse,
arrow, highlight, two Numbers, Text, blur, pixelate, redact, Focus Zoom) in
both builds, exported through the Export menu actions.

| Document | Format | SHA-256 (baseline = restyled) | Bytes | Match |
|---|---|---|---|---|
| Light fixture, 11 annotations, light UI | png | 30df5165f5643346286f84c0989301d6679e995a190573637c3b98e6f6ea43dc | 57225 | identical |
| Light fixture, 11 annotations, light UI | jpeg-high-92 | 1fc3d75936892299aa13b480b05d44ea36df8433599434afaee32a2b239b10a0 | 62757 | identical |
| Light fixture, 11 annotations, light UI | jpeg-medium-80 | 07a125bdf95881d61299e3328ed2db85c4dea4d22745f2fe1a36e523ec07e39f | 46478 | identical |
| Light fixture, 11 annotations, light UI | jpeg-compact-60 | 7e997ea8c8d1ea4767d72b288f1305e80019330f1d708c4587ca094617281c72 | 35993 | identical |
| Light fixture, 11 annotations, dark UI | png | 30df5165f5643346286f84c0989301d6679e995a190573637c3b98e6f6ea43dc | 57225 | identical |
| Light fixture, 11 annotations, dark UI | jpeg-high-92 | 1fc3d75936892299aa13b480b05d44ea36df8433599434afaee32a2b239b10a0 | 62757 | identical |
| Light fixture, 11 annotations, dark UI | jpeg-medium-80 | 07a125bdf95881d61299e3328ed2db85c4dea4d22745f2fe1a36e523ec07e39f | 46478 | identical |
| Light fixture, 11 annotations, dark UI | jpeg-compact-60 | 7e997ea8c8d1ea4767d72b288f1305e80019330f1d708c4587ca094617281c72 | 35993 | identical |
| Dark fixture, 11 annotations, dark UI | png | 6e96ea09b370bb6d6971d928375c35a5fa3327fd2a93c9be5982597f184a6e78 | 56177 | identical |
| Dark fixture, 11 annotations, dark UI | jpeg-high-92 | 918c7932306e91f897559bcf0dce821ed0e56805b830b6c7efd8bee225c5c4a2 | 61973 | identical |
| Dark fixture, 11 annotations, dark UI | jpeg-medium-80 | fae3377f6856a89aa084258c35b0cb1ddd8f660b54d9acf6cbef9e6aedf3b601 | 46579 | identical |
| Dark fixture, 11 annotations, dark UI | jpeg-compact-60 | ab7da95fb101060ac9fda6534618aa7351760e2e519001dbb8490751e623b8ef | 36491 | identical |
| Light fixture, no annotations, light UI | png | f80a597b1db0f6d4d534322fa1dcf85c6e15ad14350550a5528683c194615296 | 9400 | identical |
| Light fixture, no annotations, light UI | jpeg-high-92 | eb1cce8bff0261990c9862fb89ab4a90290b6450a5c90f58c3d67978736457f7 | 38855 | identical |
| Light fixture, no annotations, light UI | jpeg-medium-80 | b91c02c7d390b965da02ec2c99d0914438db1701986122c1e5fb90b5259c13bd | 30288 | identical |
| Light fixture, no annotations, light UI | jpeg-compact-60 | 525feaf90047b1a0c3150ef320b5fbc05321110185a33a0689c16eec8c745455 | 24363 | identical |
| Dark fixture, no annotations, light UI | png | cb538bac52366f338ca7d369c324b5694c45c9bc3a0dbee39e239774df976e43 | 8731 | identical |
| Dark fixture, no annotations, light UI | jpeg-high-92 | 0c47deea0253aa25f719936b7e683485c86359005e121dddbbee43c70e8f3845 | 42162 | identical |
| Dark fixture, no annotations, light UI | jpeg-medium-80 | 7f3b4a0e24559c245b249dea8022e646826ea5ff685664416cd480e87189dd2d | 33703 | identical |
| Dark fixture, no annotations, light UI | jpeg-compact-60 | aadd551330239eaf332548dcb37ad92170080031369a78fbbdeeb6e8bbead664 | 28031 | identical |

## Automated tests

- Unit: `node --test "tests/unit/*.test.js"` = 435 tests, 435 pass, 0 fail
  (two full runs). A first full run showed an assertion trace from
  `autosave.test.js:107` in its tail and its summary line was not captured;
  the two later full runs and 5 isolated runs of that file all passed, so it
  looks like a one-off timing flake, but it was not reproduced or diagnosed.
- E2E (`node tools/e2e/run-e2e.js --focus=<name>`, restyled build, 35 scenarios
  total, 0 failures, no harness stall): text 5, multi-select 1, context-bar 1,
  menus 4, export-ui 2, editor-shortcuts 4, responsive 1, privacy 3, focus 3,
  numbers 2, saved-step-edit 4, style-controls 1, ring 1, rect 2, jpeg 1.
  `numbers` logged "runner keepalive unavailable" (harness nuance) and still
  passed. No test file was edited.

## Contrast (WCAG 2.x, computed)

The worker reported the mapped interface text pairs below at 4.5:1 or higher
and focus/active boundaries at 3:1 or higher, with the qualifications below.
This is not a blanket claim about every rendered text state: the supplied
`before-text-editing-dark-1366.png` and `after-text-editing-dark-1366.png`
both show dark annotation text on a dark inline-editing surface. That
pre-existing readability issue is unchanged and was not resolved by these
interface-token calculations.

- muted-on-ink `#b5ab9c` on ink-600 `#4a433b` = 4.30:1. Not used for any real
  element (muted text sits on ink-900/800 at 7.65/6.88; buttons use full
  on-ink on hover).
- Decorative edges (not required): control edge ink-600 on ink-800 1.60:1;
  mat vs white capture 2.69:1 (mitigated by the 1px 30% black screenshot edge).
- Selection blue `#2f66d0` vs mat 1.99:1 and vs black capture 3.93:1: selection
  sits on screenshot pixels; the white companion line (5.34:1 against the blue)
  carries it on dark content.

Key values: on-ink on ink-900/800/700 14.85/13.36/11.52; muted-on-ink on
ink-900/800/700 7.65/6.88/5.93; on-brass on brass 7.22, on brass-press 5.55;
brass text on ink-700 5.60; danger-on-ink on ink-800 7.58; light reading
text/muted on paper 15.61/6.83, on page 12.96/5.67; dark reading text/muted on
paper 14.54/7.06; notice 8.38 (light) / 9.39 (dark); ivory focus on ink-800
13.36; viewport focus ring ink-900 on mat 6.44; brass fill vs ink-800 6.50;
brass edge vs ink-800 3.88.

## Element-to-role mapping

Charcoal chrome (identical in light and dark UI): document bar (ink-900),
page behind the dock (ink-900), dock row, context bar, shapes/privacy/export
menus, color palette, Guide chooser (ink-800), buttons and selects (ink-700 on
ink-600 edge, hover ink-600, pressed ink-900), text on-ink, labels muted-on-ink,
Delete/error danger-on-ink, ivory focus ring. Mat `#a49d91` for the viewport
in both schemes; screenshot edge 1px 30% black plus `0 10px 28px 26%` shadow
on `.editor-stage`. Brass: `.btn-primary` and `.is-active-tool` (fill, edge
`#9c7a2c`, label `#1d1a17`, hover/pressed `#b38c39`), range accent, swatch
hover, active subtool text. Blue `#2f66d0` with white companion: single and
group selection outlines, annotation grips, text-width grips, marquee, draft
privacy outline, text editor edge. Reading surfaces by scheme: full-page
message card and page, truncated notice, saved-Step notice strip and its
buttons. Unchanged on purpose: crop box and crop handles (pre-slice gold),
annotation/blur/focus/highlight rendering, Focus source halo, text editor fill.
