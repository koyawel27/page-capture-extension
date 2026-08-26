# ROADMAP

No deadlines are assigned; phases are ordered by dependency and risk.

## Phase A — Capture foundation (V1)

- [x] Extension shell: manifest, popup, service worker, icons
- [x] Visible-area capture
- [x] Full-page scroll capture with segment stitching (DPR-aware)
- [x] Page-state preservation and restoration
- [x] Preview page (zoom / fit / info), PNG download, clipboard copy
- [x] Error taxonomy and safe cleanup
- [x] Automated unit tests + headless end-to-end tests + manual test matrix
- [x] Manual validation on real Chrome by the owner for the normal capture workflow (see TEST_MATRIX.md; HiDPI remains unverified)

## Phase B — Screenshot editor

Only after Phase A is validated in real Chrome.

- [x] Stage 1 foundation: non-destructive document/view state split, image-pixel geometry, inert overlay host, and pristine PNG export boundary
- [x] Stage 2: non-destructive Crop with Apply/Cancel/Reset and document-only Undo/Redo (owner-validated in real Chrome; HiDPI remains separate)
- [x] Stage 3: Rectangle annotation with selection, move/resize/delete, Crop clipping, document-only history, and shared flattened export (owner-validated in real Chrome; HiDPI remains separate)
- [x] Stage 4: Arrow, rectangular translucent Highlight, and Numbered Marker annotations through the shared source-pixel document, Crop, history, and export paths (owner-validated in real Chrome; HiDPI remains separate)
- [x] Stage 5: Text annotations with source anchors, native inline editing, document-only history, Crop clipping, and shared flattened export (owner-validated in real Chrome; HiDPI remains separate)
- [x] Stage 6: Shapes menu plus fixed contextual style properties; canonical document styles, session-only per-tool defaults, style Undo/Redo, and shared preview/export rendering (owner-validated in real Chrome; HiDPI remains separate)
- [x] Stage 7: Straight Line and Ellipse Shapes subtypes with source-pixel geometry, shared interaction/history/Crop/export, independent styles/defaults, and dynamic menu controls (owner-validated in real Chrome; HiDPI remains separate)
- [x] Stage 8: Blur, Pixelate, and opaque Black/White Redact privacy rectangles with local-raster preview, source-pixel interaction/history/Crop, and shared flattened export (owner-accepted in real Chrome, including the live-resize refinement; HiDPI remains separate)
- [x] Stage 9: Capture Area visible-viewport selection, direct selected-source PNG handoff, MV3-safe session token, and scrollbar-aware geometry (owner-accepted in real Google Chrome, M-34 full checklist 2026-08-22; visible-viewport-only by design; HiDPI remains separate)
- [x] Stage 10: Capture & Editor Hardening — wrong-tab capture guard, synchronous capture reservation, area-session status UX, preview artifact lifetime tracking, and file:// access gating (owner-accepted in real Google Chrome, M-36 2026-08-25; hardening only, no feature redesign; HiDPI remains separate)
- [x] Stage 11: Focus Zoom — circular magnifier annotation with privacy-safe sampling, stable-shell interaction refinement, and live magnified preview fix (owner-accepted in real Google Chrome, M-37 PASS: all gestures smooth, live preview correct, Download/Copy verified; deferred non-blocking polish: source-ring visibility on light backgrounds, to be addressed in the consolidated minor UI/visual pass; HiDPI remains separate)
- Freehand and additional annotation tools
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
