# Slice 2B: popup visual integration: evidence

Date: 2026-11-12. Base: checkpoint `43627da`. Change: `src/popup/popup.css` only (+66/-39). No HTML, JavaScript, token,
editor or Guide file changed. Agent evidence only (headless Edge 157.0.4341.42, Windows 11, popup viewport 248px wide,
DPR 2 for legibility). The owner separately accepted Slice 2B and requested
a checkpoint on 2026-11-12. Browser, viewport, DPR and exact manual checks
were not recorded. The live-popup gap below remains open. Codex reviewed
the source and supplied screenshots; these checks were not re-run for the
checkpoint. Rendered screenshots are not included in the commit.

## What changed
- The popup's local names now map onto the existing additive `--tall-wb-*` tokens (the old mapping read `--tall-*`).
- Warm Charcoal header (full-bleed, same padding): ink-900 in light, ink-950 in dark so it stays distinct from the dark page.
  A 1px keyline is drawn as a shadow, so no height change.
- Ivory reading surface in light; coordinated warm dark surface in dark. Secondary buttons: paper with a hairline in light,
  one step lighter than the page in dark. Distinct rest / hover / pressed (hover fill, deeper pressed fill plus the existing
  0.5px nudge); keyboard focus keeps the 2px offset ring in the scheme's focus color.
- Capture full page: brass fill, brass edge, charcoal label; pressed is deeper with an inset shadow. Disabled primary uses the
  Slice 1A "inactive primary" look.
- Status: informational text on an inset surface with a hairline; error text on the danger tint with a danger hairline
  (hairlines are shadows, no size change). Active guide: inset surface with a brass left edge (inset shadow); Exit guide mode
  is a secondary control with hover, pressed and focus states.
- Icons: kept as they are (16-unit grid, 1.5 stroke, round caps, `currentColor`); no consistency adjustment was needed.

## Checks run
| Check | Result |
| --- | --- |
| 24 matched views (light and dark): normal, hover, pressed, focus on full page / Capture Area / My Guides, active guide with a 94-character title, focus and hover on Exit guide mode, error (restricted page), busy progress, active guide plus error | Every probed element has identical position and size before and after; page height unchanged; body width 248px, no horizontal overflow, long title wraps inside the block |
| Disabled state, status text and status role, keyboard order | Unchanged: capture buttons disabled in error and busy; text identical; `role="status"` kept; order btn-fullpage, btn-visible, btn-area, btn-guides (Exit guide mode first when shown) |
| Popup unit test (`popup-guides-entry`) | 2/2 pass |
| Contrast (`contrast.txt`, computed from tokens) | Listed enabled-interface text pairs at least 4.5:1; disabled-primary label 4.72 or higher; focus ring against the page at least 14:1. This does not establish every rendered text/state pair; disabled secondary buttons retain opacity as noted below. |

## Script-forced states (labelled)
- "normal", hover, pressed and focus states use a stub for `chrome.tabs.query` and `chrome.runtime.sendMessage` (set before the
  page loads) because in a plain extension tab the active tab is the popup itself. The Guide state seeds a real guide and
  active-guide session record.
- "busy-progress-FORCED-DISABLED" stubs a busy status of full-page segment 3/10. A real capture was not run.
- "error-restricted-page-DISABLED" is genuine (the popup reads its own extension URL as a restricted page).

## Gaps and limitations
- No popup E2E filter exists. The wider `guides-ui` filter and the full suite were not run, as instructed, so the popup's
  live click-to-capture path, My Guides opening and Exit guide mode behavior were verified only by the existing unit test and by
  the unchanged markup/JavaScript, not by a new browser run.
- Screenshots are in a plain tab at 248px, not in the real browser popup surface; the toolbar-popup chrome, its own
  max-height scrolling and OS scaling were not checked. DPR 1 rendering was not captured; the owner's DPR was not recorded.
- Spacing was preserved by instruction, so the 4px gap between the charcoal header and the first control stays tight.
- Disabled-state legibility: disabled secondary buttons keep the existing 0.45 opacity; the disabled primary label is 4.72:1 in
  dark and 6.06:1 in light (disabled controls are exempt).
- Not checked: high-contrast mode, screen readers, real error variants other than the restricted-page message.
