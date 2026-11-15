# Hybrid finish integration: lead spec (D066)

Base: working tree on `0f204e9` plus the accepted, uncommitted finish polish.
Never reset, stash, stage, commit or push. Preserve everything already there.

References (read the source, not only the pictures):
`design/finish-directions/` — `a/a.css`, `a/a.js`, `b/b.css`, `b/b.js`,
`shared/base.css`, `shared/icons.js`, and `renders/*.png`.
Seeded sample content and the method used for matched screenshots:
`design/finish-directions/assets/manifest.json`, `current/notes.txt`.
Earlier seeding and screenshot scripts may still exist under
`C:\Users\I77THG~1\AppData\Local\Temp\claude\cece74da996ab18a\de37764e-168b-4c1f-aa90-8eca4285c5b4\scratchpad\`
(read-only; copy what helps into your own scratch folder).

## Selected combination and the lead's interpretation

| Surface | Reference | Notes |
| --- | --- | --- |
| Guide Workspace content and layout | A (`renders/a-workspace*.png`) | Sheet of paper, serif document titles, quiet fields, screenshot directly on paper, no step card, no mat |
| Edit / Preview control | B | Boxed switch with pencil / eye icons (`b.css` `.views`, `.view`), same position in Workspace and Preview |
| Back to Guides | B | Back-arrow button (`b.css` `.crumb`), keeps the existing accessible name and navigation path |
| My Guides | B (`renders/b-guides*.png`) | Cover grid, no card boxes, per-guide ⋯ menu |
| Editor | A (`renders/a-editor*.png`) | Labelled rail, quiet strip, clustered zoom and history |
| Editor Add to Guide / Copy / Export | B (`renders/b-editor.png`, `b.css` `.btn-bar-line`, `.btn-primary`) | Icon + label, same grouping and hierarchy |

One top bar for all Guide views: 48 px high, charcoal, A's proportions, with
B's back button at the left (Workspace and Preview), B's switch centred, and
the view's existing actions at the right. My Guides uses the same bar; it does
NOT adopt B's rounded inset shell (the Workspace is A, so the shell stays
flat and consistent across Guide views).

## Not selected: keep the accepted application behaviour

- Narrow windows keep the existing Steps toggle mechanism (no horizontal strip).
- Popup: untouched (no redesign, width, shortcut copy).
- Autosave status stays where it is in the DOM and flow; restyle only.
- "Delete guide" stays a visible control in the Workspace bar with its
  existing inline confirmation (quiet danger styling on charcoal).
- Existing visible labels and casing stay ("My Guides", "New Guide",
  "Capture Next Step", "Edit Screenshot", "Delete All Local Guides",
  "Add to Guide", "Copy", "Export", tool names, titles/tooltips).
- Reorder grips stay visible at rest (low emphasis), stronger on hover,
  focus and the selected step.
- No new entry points, shortcuts, menus items (other than My Guides ⋯),
  settings or features.

## Tokens (single writer: Guides worker, additive only)

Add to `src/shared/tokens.css`, never changing an existing value:
`--tall-font-serif-display: "Sitka Heading", "Sitka Display", "Iowan Old Style", "Charter", "Cambria", Georgia, serif;`
`--tall-font-serif: "Sitka Text", "Iowan Old Style", "Charter", "Cambria", Georgia, serif;`
`--tall-wb-text-faint` (#6a6257 light, #9c9285 dark), `--tall-wb-line-soft`
(#e4dccd light, #2f2a25 dark), `--tall-wb-on-ink-faint: #8d8477`.
The Editor worker must not edit tokens.css; if it needs one of these before
they exist, it defines a local fallback in `preview.css`
(`var(--tall-wb-on-ink-faint, #8d8477)`).

## File ownership

| Owner | Files |
| --- | --- |
| Guides worker | `src/guide/guide.css`, `guide.html`, `guide.js`, `guide-chrome.js`, `views/*.js`, `guide-ui.js` (only if unavoidable), `src/shared/tokens.css`, `tests/unit/guide-*.test.js`, `tools/e2e/runner.js` (phase 1), `design/hybrid-integration/guides/` |
| Editor worker | `src/preview/preview.html`, `preview.css`, `preview.js`, `editor-overview.css` (text and border styling of chrome parts only; no transition, animation, opacity or fade, and nothing on the thumbnail canvas or placeholder logic), `design/hybrid-integration/editor/`; `tools/e2e/runner.js` only when the lead hands it over |
| Lead | `HANDOFF.md`, `DECISIONS.md`, `KNOWN_ISSUES.md`, `TEST_MATRIX.md`, this file |

Nobody touches: flatten, export, jpeg, privacy renderer, document, geometry,
history, `editor-overview.js`, `editor-overview-state.js`,
`editor-overview-geometry.js`, Guide storage (`guide-store.js`,
`guide-domain.js`, `autosave.js`), `src/background`, `src/content`,
`src/popup`, manifest, the two owner prompt files, earlier evidence and
prototypes under `design/`.

## Rules

- No dependency, framework, manifest, permission, storage/schema change.
- Captured pixels are never rounded, clipped or tinted: screenshots, step
  images, covers' image content, annotations, crop geometry, overview
  thumbnail, exports, print. A hairline and shadow around an image are fine.
- Print output of Guide Preview must be byte-comparable to before (same page
  count and content). Any new Preview typography is `@media screen` only.
- Reduced motion respected; no new animation beyond what exists.
- Keyboard focus visible on every control in light and dark; text at least
  4.5:1, focus rings at least 3:1 (compute what you introduce).
- E2E harness: `node tools/e2e/run-e2e.js --focus=<name>`. An unknown
  `--focus` silently runs the whole 86-scenario inventory: read the
  `FOCUS ===` chain in `runner.js`, write down expected names and count, stop
  if the START lines differ. One instance at a time. Hidden runner pages
  throttle timers after about two minutes; split long filters with
  `--parts=N` (the `overview` filter needs `--parts=3`).
  **During phase 1 nobody runs the harness.** The lead hands out harness time
  afterwards: Editor worker first, then Guides worker.
- Browsers and servers: unique `--user-data-dir` under your own scratch
  folder, `--remote-debugging-port=0`, close through CDP `Browser.close`,
  verify by exact profile path, stop only PIDs whose command line contains
  your profile path or that you recorded at launch. Never kill by executable
  name; "zero Edge processes" is not a goal. Record profile paths and PIDs.
- No sub-agents. No planning documents.
