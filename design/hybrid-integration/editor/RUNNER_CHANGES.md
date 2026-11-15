# Editor worker: proposed `tools/e2e/runner.js` changes (phase 1, not applied)

Nothing in `runner.js` was edited and no harness was run in phase 1. This list is
from reading the editor scenarios against the changed `preview.html`,
`preview.css`, `preview.js` and `editor-overview.css`. Line numbers are those of
`runner.js` as read at the start of the task (the Guides worker may have moved
them). I will apply these when the lead hands over `runner.js` and the harness.

## A. Existing assertions the change makes false

1. Editor "context bar / dock" scenario, about line 2965 (the one that reads
   `#btn-shapes .dock-label`).
   Assertion: `labelStyle.fontSize !== '12px'` -> problem "dock label size must be 12px".
   Now false: the rail/dock label is 11px regular (Direction A: small label under
   the icon; semibold only on the active tool).
   Replacement: expect `'11px'` (message "dock label size must be 11px"). The icon
   range check just above (18.5-22.5px) still passes (icons stay 20px).

No other assertion I could find reads a value that changed:
- Export trigger text `trigger.textContent !== 'Export'` (about line 11058) still holds,
  because the label is a `span.btn-label` inside the button and the svg has no text;
  `trigger.textContent === 'Export failed'` (about 11129) holds for the same reason.
- `guide-controls` is still a direct child of `.toolbar-secondary`; Copy/Export are still
  inside `.toolbar-secondary`; nothing is inside `.doc-actions` or `.tool-dock` that was not.
- `.shapes-menu`/`.privacy-menu` `is-active-subtool` is still toggled as a class (about 4182).
- Chooser viewport check (about 10010): the chooser is now anchored to the right edge of
  `.toolbar-secondary`, so `rect.right <= innerWidth` holds at every width.

## B. Assertions that could change outcome and need the harness to confirm

These are not known to be false, but they depend on geometry that moved. Run first
and only adjust if they fail.
- Toolbar height is now a deliberate 48px in ordinary and saved-Step mode from 760px
  up (was 53.5px). Fit zoom differences at 1366x768: tall 24% -> 24% (stage 309x627 ->
  311x632), short 90% -> 90% (1147x627 -> 1156x632). Any scenario with a hard-coded pixel
  position of the stage or viewport (rather than reading rects) would shift by 5.5px.
- DOM/Tab order inside the top bar changed: Add to Guide (inside `#guide-controls`)
  and the saved-Step actions now precede Copy and Export. Any scenario that Tabs from
  Redo expecting Copy first would break (none found in a read; the "document actions"
  scenario at about 1671 and 9935 uses ids and `closest`).
- Guide mode keeps its own second toolbar row (as before); ordinary and saved-Step mode
  are now a single row from 1100px, still wrapped below 1100px.

## C. New assertions to add (editor scenarios)

1. Icon buttons: `#btn-add-to-guide`, `#btn-copy`, `#btn-export` each contain
   `svg.btn-glyph[aria-hidden="true"]` and `span.btn-label`; `textContent` equals the
   visible label; accessible names unchanged (`Export` via aria-label; Copy / Add to
   Guide from text); `#btn-export` keeps `aria-haspopup="menu"`, `aria-expanded`,
   `aria-controls="export-menu"`.
2. Feedback glyph: after a successful Copy (stub clipboard) `#btn-copy .btn-glyph`
   has class `btn-check`, label "Copied"; after 1.7s the glyph has no `btn-check`, label
   "Copy" and the original path count. Same for Export "Exported" (JPEG path). Busy label
   "Exporting…" and failure labels keep the resting glyph.
3. No feedback jump: top-bar rect of zoom group, undo/redo, Copy, Export and Add to
   Guide at 1366px differ by at most 2.3px between rest and the Copied / Exported
   state (measured 0 for Copied and 0 for Exported once Export reserves 96px).
4. Centring at >= 1100px in ordinary mode: centre of (`.zoom` left .. `.doc-actions`
   right) is within 1px of the viewport centre; toolbar height 48 +/- 0.5.
5. Visual order = DOM order: left edges of Add to Guide < Copy < Export when all visible.
6. Rail: with the pointer elsewhere `getComputedStyle(#btn-select, '::after').opacity`
   is `0`; after focusing `#btn-text` (keyboard) it is `1`; `title` and `aria-keyshortcuts`
   unchanged; the active tool's computed background is the brass `rgb(201, 162, 77)` and
   inactive tools are transparent.
7. Subtype segments: the checked `.subtype-option` background is not the brass
   (`rgb(201, 162, 77)`); exactly one is checked; roving tabindex unchanged.
8. Strip: height stays 56px across hint / options / multi / crop; stage rect delta 0
   (the existing assertion already covers this; keep it).
9. Zoom state: `#zoom-fit` has `is-current-zoom` in Fit mode; after `#zoom-full` only
   `#zoom-full` has it; after `#zoom-in` neither.
10. Menu rows: `#btn-export-png` etc. have `border-top-width` 0 and transparent background
    at rest; the checked Shapes item (`is-active-subtool`) is not brass.
11. Focus ring: after Tab to `#btn-copy` and to `#btn-select` the computed
    `outline-style` is `solid` and `outline-color` is `rgb(242, 237, 228)`.
12. Overview: computed `transition-duration` is `0s` and `animation-name` is `none` on
    `.overview-panel` and every descendant (the protected immediate concealment).
