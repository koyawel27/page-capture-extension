# HANDOFF

Read this first. It is kept current so that any engineer (human or AI) can continue
without access to earlier conversations. Last updated: 2026-08-17, end of the
initial Phase A session.

## Current status — what works

Everything in Phase A (V1) is implemented and, unless noted, **verified by
automated tests** (29 unit + 15 end-to-end, all passing):

- Manifest V3 extension shell: popup, service worker, on-demand content bridge, icons
- Visible-area capture → preview → PNG download / clipboard copy
- Full-page scrolling capture with correct stitching (pixel-verified against
  deterministic fixtures, including a 10,564 px acceptance page, exact-fit and
  1 px-remainder pages, mid-capture page growth, CSS smooth-scroll override)
- DPR-aware scaling (scale derived from first segment height — D007)
- Page-state preservation/restoration (scroll position + inline styles), verified
  after every e2e capture
- Dynamic page growth followed up to a 50-segment cap; truncation surfaced with a
  reason (`segment-cap` / `scroll-limited`)
- Error taxonomy with concise user messages; restricted pages rejected; concurrent
  captures rejected; window-resize mid-capture aborts cleanly (e2e-verified)
- Preview page: zoom/fit/100 %/keyboard, image info, truncation notice
- Automated test infrastructure: `node --test` unit tests, fixture pages, and a
  headless-Chromium e2e harness that drives the real pipeline

## Partial functionality

- Horizontal-overflow pages: vertical stitching works; only the viewport-width
  slice is captured; may be marked `scroll-limited` (scrollbar shrinks scroll
  range). Tolerated by tests, documented in KNOWN_ISSUES.md.
- Sticky/fixed/floating elements: captures succeed, elements repeat per segment.
  Expected until Phase C clean-capture.

## Broken functionality

None known. E2E suite is fully green as of the last run this session.

## Deferred functionality

Everything in REQUIREMENTS.md "Deferred" and ROADMAP.md Phase B/C+ — editor,
selected-area capture, JPEG/PDF export, sticky-element handling, filename
templates, settings, cancellation UI, cross-browser work. Deferred means
deliberately not built, not attempted-and-abandoned.

## Architecture summary

Four contexts: popup, service worker (orchestration + stitching via
OffscreenCanvas), content bridge (injected per capture; scroll + state), preview
page (render + export). Communication is a small message protocol
(`src/shared/messages.js`). See ARCHITECTURE.md (diagram + flows) and
CAPTURE_ENGINE_SPEC.md (the capture math and lifecycle).

## Important files (read in this order)

1. `HANDOFF.md` (this file), `PROJECT_BRIEF.md`
2. `DECISIONS.md` — D001–D019; do not casually reverse these
3. `CAPTURE_ENGINE_SPEC.md` + `src/background/capture-job.js` (the core loop)
4. `src/content/capture-bridge.js` (scroll/settle/state contract)
5. `src/background/stitcher.js` (scale derivation + draw + clip strategy)
6. `src/shared/` (messages, errors, planning math, page policy)
7. `tools/e2e/runner.js` (what is actually asserted automatically)

## Important decisions (must-not-reverse without strong reason)

- MV3, Chrome-first, no build step, **no dependencies** (D001–D003)
- Shipping permissions: `activeTab` + `scripting` + `clipboardWrite`, **no host
  permissions**, no persistent storage (D004, PRVN-*)
- Scale is derived from the first segment bitmap **height** ratio, not
  `devicePixelRatio` directly (D007) — this is what makes zoom/scrollbar cases work
- Scroll handshake uses the bridge's **actual** settled position, never the
  requested one (D009)
- Restore page state **before** stitching (D017)
- Aborting on window resize rather than stitching mismatched segments (D018)
- Capture artifacts live in SW memory only, single latest capture (D010)
- The e2e test build is a **separate, generated** manifest variant; never ship it
  and never add `<all_urls>` to the shipping manifest (D013)

## Testing performed

- **Automated (real browser behavior):** unit suite (`node --test "tests/unit/*.test.js"`),
  29/29; e2e suite (`node tools/e2e/run-e2e.js`), 15/15 — headless Edge/Chromium 151,
  Windows 10, DPR 1. The e2e drives the actual extension (popup-equivalent message →
  bridge → captureVisibleTab → stitch → claim) and verifies pixels.
- **Static review:** full self-audit pass over all code (fixes recorded as
  D017–D019).
- **NOT yet performed:** real-Chrome manual validation by the owner (M-01…M-17 in
  TEST_MATRIX.md), HiDPI/zoom scenarios, file:// pages, WebGL/video pages. Do not
  claim these work until run.

## Known browser limitations

- `captureVisibleTab` quota: 2 calls/sec → captures are paced (~1 s/segment)
- `captureVisibleTab` requires `activeTab` or `<all_urls>`; narrow host
  permissions are NOT enough (empirically confirmed — see D013)
- Headless quirks: `/json/new` downgrades `chrome-extension://` URLs (use CDP
  WebSocket `Page.navigate`); window bounds must stay on the virtual screen
- MV3 service workers idle-kill after ~30 s (capture activity prevents this in
  practice; no observed case of mid-capture death)
- Chromium canvas limits: 65,535 px side, 2²⁸ px area → PAGE_TOO_LARGE guard

## Recommended next steps (priority order)

1. **Owner manual validation** on real Chrome: TEST_MATRIX.md M-01…M-17 (especially
   M-10/M-11: HiDPI and zoom — the design handles them but no automated coverage
   exists). Fix whatever surfaces.
2. Phase B editor (crop, arrows, rects, text, highlight, blur, numbered markers,
   undo/redo; JPEG/PDF export). Keep the original capture bitmap immutable; render
   annotations as an overlay list onto an export canvas.
3. Phase C reliability: sticky/fixed handling, selected-area capture, filename
   templates, settings page (introduces `storage` deliberately), explicit cancel
   button, downscale-or-tile strategy for PAGE_TOO_LARGE.
4. Cross-browser (Firefox) only after Chrome is rock solid.

## Warnings for future engineers

- **Never** edit `tests/e2e/.artifacts/` — it is generated (gitignored).
- The content bridge mirrors `PC_*` constants from `src/shared/messages.js` because
  classic content scripts cannot import ESM. If you change message names, change
  both and keep the sync comments intact.
- Fixture geometry is a contract: 496 px band + 4 px sentinel = 500 px cycle,
  headers exactly 64 px. `tools/e2e/runner.js` asserts pixels against these
  positions; changing fixtures without the runner (or vice versa) breaks tests
  spuriously.
- `runBandTest`'s `expectSegments` uses the *live* viewport height; don't
  hardcode viewport assumptions — headless window chrome varies by version.
- The pacing constant (`CAPTURE_MIN_INTERVAL_MS = 600`) exists because of a real
  Chrome quota; lowering it will make captures fail intermittently, not
  deterministically (hard to debug later).
- Do not add `tabs` or `downloads` permissions for convenience — PRIVACY_SECURITY.md
  documents why each current permission exists, and reviewers will hold you to it.
- If the e2e suite hangs with no report: the runner page posts to the loopback
  server; check that nothing else occupies the port and that Edge was fully killed
  (`taskkill /IM msedge.exe /F` from an admin shell if needed) — leftover headless
  Edge processes can eat the user-data-dir lock.
