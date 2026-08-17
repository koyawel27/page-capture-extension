# HANDOFF

Read this first. Written so a fresh engineering session (human or AI) can continue
without any prior conversation. Last updated: 2026-08-17, end of Phase A.

**Phase A status: complete, owner-validated core, ready for Phase B.**
All automated tests green: **38/38 unit, 18/18 end-to-end** (headless Edge 151,
Windows 10, DPR 1). Real-Chrome owner validation has PASSED for: extension loading,
popup rendering, visible-area capture, and preview rendering (2026-08-17).

## Current architecture (short version)

Manifest V3, no build step, no dependencies, loads as-is. Four contexts:

- **Popup** (`src/popup/`) — validates the active tab, sends `CAPTURE_START`, closes.
- **Service worker** (`src/background/service-worker.js` = routing only;
  `capture-job.js` = orchestration; `stitcher.js` = pixels via OffscreenCanvas;
  `capture-store.js` = artifact handoff buffer).
- **Content bridge** (`src/content/capture-bridge.js`) — injected per capture only;
  measures, preserves/restores scroll state, forces instant scrolling, reports the
  ACTUAL settled scroll position per segment.
- **Preview page** (`src/preview/`) — claims the artifact, zoom/fit/100 %,
  PNG download (anchor), clipboard copy.

Full detail: ARCHITECTURE.md (flows, diagram) and CAPTURE_ENGINE_SPEC.md (the
capture math: scroll targets, settle handshake, scale derivation, stitch + clip).

Key implementation assumptions (do not "simplify" these — each is load-bearing):

- Scale is derived from the **first segment bitmap height ÷ CSS viewport height**
  (self-corrects for zoom/fractional DPR/scrollbars; D007).
- Stitching draws segments at `round(yCss × scale)` and lets the canvas clip the
  final partial segment (no final-crop math; D006).
- Captures are paced ≥ 600 ms (Chrome's hard 2/sec `captureVisibleTab` quota; D008).
- Scroll handshake uses the bridge's **actual** settled position, never the
  requested one (D009).
- Page state is restored **before** stitching (D017); window resize mid-capture
  aborts (D018); a mid-capture closed/navigated tab is `PAGE_UNLOADED` (D022).

## Proven automatically (18 e2e + 38 unit; see TEST_MATRIX.md)

Visible & full-page capture incl. a pixel-verified 10,564 px acceptance page,
exact-fit and 1 px-remainder pages, mid-capture page growth, CSS smooth-scroll
override, lazy-load triggering, sticky/fixed/horizontal partial support, scroll +
inline-style restoration after every capture, restricted-page and concurrent-capture
rejection, window-resize abort, **real preview page rendering + overlay dismissal**,
bounded error card for unknown ids, and **handoff survival across a CDP-killed
service worker** (rehydration from `chrome.storage.session`).

## Manually verified in real Chrome (owner, 2026-08-17)

Extension loads unpacked; popup renders; **visible-area capture → preview shows the
screenshot** (this was the retest of the fixed "Loading capture…" defect — passed).

## Manually UNVERIFIED (highest-priority next tests, in order)

1. **M-03: full-page capture on a real content site** (the acceptance workflow in
   real Chrome — automation covers fixtures only, DPR 1)
2. **M-10 / M-11: HiDPI (DPR > 1) and browser zoom 80 %/125 %** — the scale
   derivation is designed for this but has zero DPR≠1 coverage anywhere
3. M-04/M-05/M-06: preview controls, download filename/content, clipboard paste
4. M-09 (file://), M-12 (SPA), M-13/M-14 (tab switch / navigation mid-capture),
   M-15/M-16 (video, WebGL), M-17 (very tall real page), M-19 (preview F5 reload)

## Known limitations (full list: KNOWN_ISSUES.md)

Sticky/fixed elements repeat per segment (Phase C); horizontal overflow captures
the viewport-width slice only; custom scroll containers → `scroll-limited`
truncation; 50-segment cap; canvas limits → `PAGE_TOO_LARGE`; ~1 s/segment pacing;
animations/videos differ between segments; oversized captures (> 10 MB) are not
session-mirrored (worker restart loses them → clear error); preview reload after
tab-close/TTL shows "no longer available" (no history by design).

## Permissions (why each exists — full table in PRIVACY_SECURITY.md)

`activeTab` (temporary per-invocation tab access; the least-privilege mechanism),
`scripting` (inject the bridge), `clipboardWrite` (preview Copy reliability),
`storage` (ONLY `chrome.storage.session` — the memory-backed handoff buffer).
No host permissions, no `tabs`, no `downloads`, no analytics.

## Temporary capture storage (D020)

Artifacts: service-worker memory + `chrome.storage.session` mirror. Bounds: ≤ 3
captures, 10-minute TTL, released when the preview tab closes, purged at worker
startup and on every store, cleared automatically when the browser exits. Session
mirror is skipped for payloads over the ~10 MB quota (memory-only then). This is a
handoff buffer — never turn it into history/cloud.

## Large-image behavior

Chromium canvas limits are enforced before allocation (side ≤ 65,535 px, area ≤
2²⁸ px → clear `PAGE_TOO_LARGE` error). The dominant memory allocation is the
stitch canvas (bounded by those limits); decoded segment bitmaps are closed
immediately after drawing. Extremely large PNGs may exceed the extension message
size on claim → bounded error card, never partial output.

## Commands

```bash
node --test "tests/unit/*.test.js"   # unit tests (38) — run from repo root
node tools/e2e/run-e2e.js            # e2e suite (18) — needs Edge or Chrome installed
node tools/generate-icons.js         # regenerate icons/ (rarely needed)
```

## Load / reload the unpacked extension

`chrome://extensions` → Developer mode → **Load unpacked** → select the repo folder.
After ANY change to `manifest.json` or files under `src/`, press the extension's
reload (↻) icon on its card. Test artifacts live in `tests/e2e/.artifacts/`
(generated, gitignored) — the shipping build is the repo root itself.

## Recommended Phase B starting point

Editor in `src/preview/` on top of the claimed artifact: an annotation command
list (crop, arrow, rectangle, ellipse, text, highlighter, blur/pixelation,
numbered markers) rendered as an overlay, undo/redo via command stack, export by
re-rendering onto a canvas (PNG first; JPEG quality setting; PDF later). Keep the
original capture bitmap immutable. Add `jpeg`/`pdf` export behind explicit code,
no new permissions needed for canvas encoding. Do not restructure the capture
engine for the editor — it is downstream of the artifact only.

## Files to read first (in order)

1. `HANDOFF.md` (this file) → `PROJECT_BRIEF.md` → `DECISIONS.md` (D001–D022)
2. `CAPTURE_ENGINE_SPEC.md` → `src/background/capture-job.js`
3. `src/content/capture-bridge.js` → `src/background/stitcher.js`
4. `src/background/capture-store.js` → `src/preview/preview.js`
5. `tools/e2e/runner.js` (what automation actually asserts)
6. `TEST_MATRIX.md` (evidence ledger), `KNOWN_ISSUES.md`

## Do NOT casually change

- The shipping manifest's permission set (least privilege is a product guarantee;
  every addition needs a DECISIONS entry and a PRIVACY_SECURITY justification)
- The `activeTab`-only capture model (never add `<all_urls>` to the shipping build;
  it exists only in the generated test build, D013)
- `CAPTURE_MIN_INTERVAL_MS = 600` (real Chrome quota; lowering it causes
  intermittent, hard-to-debug failures)
- Scale-from-first-segment-height and actualY-based stitching (D007/D009)
- The `[hidden] { display: none !important }` resets in both stylesheets and
  explicit overlay show/hide in code (D021 — this exact bug shipped once)
- The `PC_*` constants duplicated in `capture-bridge.js` (content scripts cannot
  import ESM; change both sides together, keep the sync comments)
- Fixture geometry (496 px band + 4 px sentinel = 500 px cycle, 64 px headers) —
  `tools/e2e/runner.js` asserts pixels against it
- The e2e harness's CDP navigation, SW-kill, and edge:// first-run-tab sweep
  mechanisms (workarounds for real headless quirks, documented in D013 and
  run-e2e.js comments)
- Do not run two e2e suites concurrently (headless browser/loopback contention
  produces a spurious failure; sequential runs are reliably green)
