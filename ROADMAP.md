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
- [x] Stage 11: Focus Zoom — circular magnifier annotation with privacy-safe sampling, stable-shell interaction refinement, and live magnified preview fix (owner-accepted in real Google Chrome, M-37 PASS: all gestures smooth, live preview correct, Download/Copy verified; HiDPI remains separate)
- [x] Phase B Closure & Editor Hardening: source-ring contrast treatment (light/dark backgrounds), keyboard focus-ring visibility, menu accessible names, manual-matrix truth-up, and scope closure per D039 (**PASS (owner, real Google Chrome, 2026-08-26, M-38)** — Phase B closed). Next preferred milestone: Guide Creator Planning & Locked Decisions (not started)
- Freehand and additional annotation tools: DEFERRED by owner decision (D039) — not a defect; revisit only on real user need
- JPEG export (quality setting): deferred from Phase B by D039; delivered later
  by M-EXP1 (D054–D056: Export menu with PNG Lossless + JPEG High/Medium/Compact)
- PDF export: moved to the Guide Creator / document-export context (D039)
- Architecture note: overlay-based command list rendered onto an export canvas; the
  editor must not mutate the original capture bitmap

## M-UX1 — PageCapture UI/UX Foundation & Editor Interaction Polish (CLOSED)

Delivered after the Guide Creator milestones (M-G1–M-G5, owner-accepted):
editor bottom dock (Move · Shapes · Highlight · Text · Numbers · Privacy ·
Focus · Crop), centered contextual properties bar, unified top document bar,
Continuous Numbers placement (D050, marker schema unchanged), responsive /
keyboard / focus / reduced-motion hardening, and Guide visual alignment on the
shared `--pc-*` token language. No schema migration, no workflow changes.
Branch: `ux/m-ux1-product-foundation`. Next milestone: OWNER-DIRECTED.

## M-PROD1 — Editor & Capture Productivity Foundation (CLOSED)

Delivered on branch `productivity/m-prod1-foundation` (slices A–D, owner
gates PASS, two-agent reviews PASS):

- Editor-local tool shortcuts: V Move · R Rectangle · H Highlight · T Text ·
  N Numbers · B Blur · F Focus · C Crop · S Shapes menu · P Privacy menu
  (D052; case-insensitive, repeat-suppressed, no custom remapping in v1)
- Safe keyboard context model: shortcuts fire only in a safe non-editable
  editor context — never in text entry, IME, menus, Crop, Guide chooser, or
  active drafts (D051)
- Backspace/Delete parity: plain non-repeat Backspace shares generic
  selected-annotation deletion outside editable/Crop contexts
- Browser capture commands: Alt+Shift+V visible, Alt+Shift+F full page,
  Area declared but unbound; Chromium-scoped user invocation reusing the
  existing capture lifecycle with no new permissions (D053)
- Tooltip/ARIA discoverability (`aria-keyshortcuts`); no Guide shortcuts;
  no custom shortcut settings
- Units 375/375; E2E 70/72 green with 2 Guide saved-step-edit scenarios
  harness-blocked by a pre-existing stall flake (disclosed, no product
  evidence); no schema migration; no permission
  broadening; no Guide workflow change

Next milestone: OWNER-DIRECTED.

## M-EXP1 — Export Expansion Foundation (CLOSED)

Delivered on branch `export/m-exp1-foundation` (Slices A–D, owner gates PASS,
independent reviews PASS):

- Locked decisions D054–D056: `flattenEditorDocument` stays the sole
  format-neutral edited-pixel renderer; PNG keeps its pristine exact-source
  bypass; JPEG has no source-byte bypass and always encodes privacy-safe
  flattened pixels
- JPEG output contract: `image/jpeg`, `.jpg`, High 0.92 / Medium 0.80 /
  Compact 0.60, transparent pixels flattened against opaque white,
  output-only and side-effect-free, no persisted quality selection
- Export menu (immediate actions, no radio/slider/settings): PNG — Lossless,
  JPEG — High (92%), JPEG — Medium (80%), JPEG — Compact (60%); Copy stays
  separate and PNG-only; Guide Print / Save as PDF stays separate
- Saved-Step export is read-only with respect to Guide persistence
- No new permissions, dependencies, storage preferences, or schema changes
- Units 402/402; 75-scenario E2E inventory covered through partitioned +
  focused current-branch runs (61 direct PASS before the known
  ordering-dependent Guide conflict harness stall, remainder via focused
  runs incl. conflict and saved-fallback isolation; zero deterministic
  product failures); owner 15/15 real-browser PASS (2026-09-09)

Branch: `export/m-exp1-foundation`.

Next milestone: OWNER-DIRECTED.

## Phase C — Capture reliability improvements

- Capture Area is already delivered (Stage 9 / CAP-020 / CAP-021) — not future work
- Filename templates and configurable capture options remain future work
  (no settings page yet). Persistent settings would require an explicit
  product/privacy decision and would change the current no-persistent-settings
  contract; the `storage` permission itself already exists, but only for the
  bounded `chrome.storage.session` handoff buffer (D020) — it does not
  authorize persistent preferences as a product decision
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
