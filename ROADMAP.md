# ROADMAP

No deadlines are assigned; phases are ordered by dependency and risk.

## Phase A — Capture foundation (V1) — current

- [x] Extension shell: manifest, popup, service worker, icons
- [x] Visible-area capture
- [x] Full-page scroll capture with segment stitching (DPR-aware)
- [x] Page-state preservation and restoration
- [x] Preview page (zoom / fit / info), PNG download, clipboard copy
- [x] Error taxonomy and safe cleanup
- [x] Automated unit tests + headless end-to-end tests + manual test matrix
- [ ] Manual validation on real Chrome by the owner (see TEST_MATRIX.md "how to help")

## Phase B — Screenshot editor

Only after Phase A is validated in real Chrome.

- Crop, arrow, rectangle, ellipse, text, highlighter, freehand, blur/pixelation,
  numbered markers
- Undo/redo
- JPEG export (quality setting), PNG export, PDF export
- Architecture note: overlay-based command list rendered onto an export canvas; the
  editor must not mutate the original capture bitmap

## Phase C — Capture reliability improvements

- Selected-area capture
- Filename templates and configurable capture options (settings page; introduces
  `storage` permission only when this lands)
- Sticky/fixed element handling (capture once, hide on subsequent segments)
- Hide floating widgets/chat buttons; user-selectable element hiding
- Lazy-load assistance (scroll pass, image decode waits) beyond the current settle delay
- Pause CSS animations/transitions where safe
- Very-long-page strategies (downscale or tiled output instead of hard failure)
- Clean capture mode bundling the above

## Future — Advanced productivity/documentation (possible, not committed)

Anything from the deferred list (see REQUIREMENTS.md) requires a new explicit decision;
none of it is designed into V1.

## Non-goals

Cloning competitor features wholesale, visual identity copying, telemetry, and any
form of server dependency for the core workflow.
