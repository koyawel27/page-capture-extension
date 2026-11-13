# Workbench integration: evidence index

Base `3fa5ef3` on `brand/m-brand1-tall-identity`. Implemented 2026-11-12,
review corrections applied 2026-11-13 (overview privacy concealment, strip
accessibility; DECISIONS.md D064). The owner accepted working functionality
and authorized a local checkpoint on 2026-11-13; finish polish is a follow-up.
This does not confirm that every checklist item below was exercised or
establish release readiness.
Everything outside `corrections/` predates the corrections. Agent evidence only: headless Edge 157,
Windows 11, DPR 1. Summary and limits: `HANDOFF.md` (top section). Decisions:
`DECISIONS.md` D063. Contracts the workers followed: `CONTRACTS.md`.

| Folder / file | Contents |
| --- | --- |
| `guides/` | Before/after renders of library, Workspace, Preview (light/dark, 1366/1024/560/420), print PDFs and print-layout JSON, `VERIFICATION.md`, `RUNNER_CHANGES.md` |
| `editor/` | Before/after renders of the editor layout, `measurements-before.txt`, `measurements-after.txt`, `measurements-overview-wiring.txt`, focused E2E logs, `VERIFICATION.md` |
| `overview/` | `MEASUREMENTS.md` (standalone harness and integrated editor), harness and integrated renders, `e2e-overview.txt` |
| `export-hashes.txt` | 40 PNG/JPEG SHA-256 pairs, checkpoint against working tree |
| `e2e-full-parts8.txt` | The one full E2E run (before the stage `vertical-align` fix) |
| `e2e-post-fix-*.txt` | Geometry-sensitive filters re-run after that fix |
| `corrections/` | 2026-11-13 review corrections: `VERIFICATION.md` (results, visible-page timeline, ARIA before/after), focused E2E logs, `corr-*.png` |

No interaction recording was made: the session had no recording tool for the
headless browser. Screenshots are stills.

## Owner acceptance checklist

Load the unpacked extension from the repo root in real Chrome and reload it.

Editor
1. Capture a tall page. Tools are in a left rail; the strip under the top bar
   names the tool and shows a hint.
2. Pick Shapes, Highlight, Text, Privacy; select and deselect annotations;
   enter and leave Crop. The capture must not move at all.
3. With Shapes active, switch Rectangle / Ellipse / Line / Arrow in the strip;
   with Privacy active, Blur / Pixelate / Redact. Press S and P: the menus
   still open. R, B, V, H, T, N, F, C behave as before.
4. Press Escape while a drawing tool is active: it now returns to Move in one
   press (it used to take two). Confirm this is acceptable.
5. Zoom to 100%: the whole-page overview appears on the right. Drag the brass
   frame and click the thumbnail; the page scrolls, Undo stays as it was.
   Press Fit: the overview hides.
6. Privacy and the overview (required): at 100% on a tall capture, watch the
   overview while you drag out a Redact over text. The thumbnail must turn
   into a blank placeholder the moment you press the mouse button, stay blank
   for the whole drag, and come back within about a second after release
   showing the area covered. At no point may the thumbnail show the text you
   are covering or have just covered, not even dimmed. Repeat with Blur and
   Pixelate; with moving and resizing an existing privacy annotation; with a
   group move that includes one; with Escape in the middle of a drag (the
   thumbnail returns unchanged); with Undo and Redo (blank at once each time,
   then correct); and with several quick privacy edits in a row (blank until
   the last one is shown).
7. Apply a crop, then Reset Crop: the overview follows.
8. Text: create, double-click to edit, resize, long word. Multi-select: marquee,
   Shift-click, group move, Delete. Colour and thickness: one Undo per change.
9. Export PNG and JPEG, Copy. Open the files: no rail, strip, overview frame
   or selection handles in the image.
10. Narrow the window below 760 px: bottom dock, no overview, nothing clipped.
    Check 560 and 420 px.
11. Light and dark capture, light and dark system theme.

Guides
12. My Guides: create, open, delete one guide (confirm), Delete All Local
    Guides from the bottom row (confirm). Empty state.
13. Workspace: edit title and step text (autosave status), reorder by drag and
    by menu, delete a step (confirm), Capture Next Step, Edit Screenshot from
    the visible button, Save Step, return to the same step.
14. Switch Edit / Preview from the top bar in both directions; Back returns to
    the same step. With unsaved text, Preview still flushes first.
15. Preview: Print and Save as PDF in light and dark system theme. The PDF has
    no dark backgrounds, bars or buttons.
16. Keyboard only: Tab through each screen; focus is always visible.
17. Optional, with a screen reader or the accessibility inspector: Highlight,
    Text, Numbers, Focus and Crop are announced as toggle buttons (pressed or
    not), not as buttons that open a dialog. Shapes, Privacy and Export still
    announce a menu and its expanded state.

Known and unchanged: dark Text-editing readability; a 2.3 px toolbar shift
while the Copied / Exported label shows.
