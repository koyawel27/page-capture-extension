# REQUIREMENTS

Status legend: `planned` (accepted, not yet implemented), `implemented` (code exists,
verification level recorded in TEST_MATRIX.md), `partial` (exists with documented gaps),
`deferred` (deliberately postponed).

Requirement ID prefixes: CAP (capture), EXP (export), PRV (preview), EDI (editor), UX,
PRV-P (privacy), NFR (non-functional), PER (performance), COM (compatibility).

## Functional — Capture

| ID | Requirement | Status |
|----|-------------|--------|
| CAP-001 | Capture the currently visible viewport as a PNG | implemented |
| CAP-002 | Capture the full scrolling page as one stitched PNG | implemented |
| CAP-003 | Full-page capture determines page dimensions before scrolling | implemented |
| CAP-004 | Full-page capture preserves page state (scroll position, scroll-behavior) before capture | implemented |
| CAP-005 | Full-page capture scrolls programmatically and captures viewport-sized segments | implemented |
| CAP-006 | Device pixel ratio is accounted for; output resolution matches native rendering | implemented |
| CAP-007 | Segments are stitched without visible gaps or duplicate rows | implemented (automated e2e on fixtures) |
| CAP-008 | The final partial viewport is handled correctly (no missing bottom section) | implemented |
| CAP-009 | Original scroll position is restored after capture (success or failure) | implemented |
| CAP-010 | Temporary page modifications are reverted after capture | implemented |
| CAP-011 | Capture fails safely and restores state if interrupted mid-capture | implemented (error paths tested; mid-capture tab-close covered by error handling design) |
| CAP-012 | Pages that grow while scrolling (lazy load, infinite scroll) are followed up to a segment cap | implemented (cap = 50 segments; result marked truncated) |
| CAP-013 | Concurrent captures are rejected with a clear message | implemented |
| CAP-014 | Restricted browser pages (chrome://, Web Store, PDF viewer, …) are rejected with a friendly error | implemented |
| CAP-015 | Tab switch or navigation during capture aborts safely with restore attempt | implemented |
| CAP-016 | Browser window resize during capture aborts cleanly (WINDOW_RESIZED) instead of producing a corrupt image | implemented (e2e-verified) |
| CAP-017 | Truncated captures are marked with a reason (segment cap vs unscrollable page) and surfaced in the preview | implemented |
| CAP-018 | Full-page stitching excludes a captured root native-scrollbar gutter without losing CSS content or changing page layout | implemented (geometry-derived source crop; automated coverage and owner real-Chrome validation at 80%/100%/125% zoom) |
| CAP-019 | Visible-area capture excludes a captured root native-scrollbar gutter without losing CSS content, changing layout, or changing viewport height | implemented (same geometry-derived source crop; automated coverage and owner real-Chrome validation at 80%/100%/125% zoom) |
| CAP-020 | Capture Area draws then adjusts a rectangle in the current visible webpage viewport; Enter/Capture confirms, Escape cancels, and only the confirmed selected PNG reaches the existing editor | implemented (automated + owner real-Chrome validation, M-34 PASS 2026-08-22: draw → adjust → confirm, move, eight handles, Enter/Capture-button confirmation, Escape, reverse drag, scrolled page) |
| CAP-021 | Capture Area maps viewport CSS edges through actual bitmap/content geometry, excludes left/right native root scrollbars, and cancels on stale tab/token/geometry | implemented (automated geometry/session coverage + owner real-Chrome validation at 80%/100%/125% browser zoom and native-scrollbar edges, M-34 2026-08-22; physical HiDPI remains unverified) |

## Functional — Preview

| ID | Requirement | Status |
|----|-------------|--------|
| PRV-001 | Preview page shows the completed screenshot | implemented |
| PRV-002 | Zoom in / zoom out | implemented |
| PRV-003 | Fit-to-screen | implemented |
| PRV-004 | 100% scale view | implemented |
| PRV-005 | Image information (dimensions, file size, source, time) | implemented |
| PRV-006 | Truncation notice when a page exceeded the capture cap | implemented |

## Functional — Editor (Stage 1–8)

| ID | Requirement | Status |
|----|-------------|--------|
| EDI-001 | Keep a neutral editor document with `cropRect` and annotations expressed in original image pixels, separate from the captured PNG data | implemented |
| EDI-002 | Keep zoom/fit and future active-tool/selection state separate from document state | implemented |
| EDI-003 | Centralize image-pixel ↔ preview-viewport coordinate transforms, including fractional zoom | implemented (unit-tested) |
| EDI-004 | Provide an inert overlay host that does not change screenshot layout or intercept input | implemented (real-preview e2e-checked) |
| EDI-005 | An unchanged editor document exports the exact original PNG without decode, resampling, or canvas allocation | implemented (unit-tested) |
| EDI-006 | Non-destructive crop: create, move, resize, Apply/Cancel, and reset in original screenshot pixels | implemented (automated + owner real-Chrome validation) |
| EDI-007 | Document-only linear Undo/Redo for Apply Crop and Reset Crop; view and draft state excluded | implemented (automated + owner real-Chrome validation) |
| EDI-008 | Cropped PNG download and clipboard copy flatten only the selected source region; pristine export remains direct | implemented (automated + owner real-Chrome validation) |
| EDI-009 | Create a fixed-style Rectangle annotation in original screenshot pixels; the one-shot Rectangle tool returns to Select and selects the new object | implemented (automated + owner real-Chrome validation) |
| EDI-010 | Select, continuously move, resize with eight handles, and delete Rectangle annotations; pointer drafts use a stable overlay/capture and selection/tool remain view state only | implemented (automated + owner real-Chrome validation) |
| EDI-011 | Preserve annotation source geometry across Crop/Reset; clip objects in editor/export to the crop and flatten crop plus annotations through one shared renderer | implemented (automated + owner real-Chrome validation) |
| EDI-012 | Create fixed-style Arrow annotations with immutable source-pixel endpoints; select, move, endpoint-resize, crop-clip, and export them through the shared document/history path | implemented (automated + owner real-Chrome validation) |
| EDI-013 | Create fixed-style translucent rectangular Highlight annotations; select, move, eight-handle resize, crop-clip, and export them through the shared document/history path | implemented (automated + owner real-Chrome validation) |
| EDI-014 | Create fixed-style Numbered Marker annotations at source-pixel centers; preserve labels across edits, assign `max(existing)+1`, crop-clip, and export through the shared document/history path | implemented (automated + owner real-Chrome validation); M-UX1: user-facing name is Numbers, placement is continuous until explicit Move/tool-switch/Escape exit, numbering stays `max(existing)+1` with no renumbering (D050), marker schema unchanged |
| EDI-015 | Create Text annotations with a top-left source-pixel anchor, explicit newlines, native inline editing, one committed history action, Crop clipping, and shared flattened export | implemented (automated + owner real-Chrome validation) |
| EDI-016 | Group Rectangle, Ellipse, Line, and Arrow tools in an accessible Shapes menu and provide a fixed contextual properties bar | implemented (automated + owner real-Chrome validation) |
| EDI-017 | Store canonical annotation styles in document state; retain independent session-only next-object defaults; support discrete Stage 6 Rectangle, Arrow, Highlight, Marker, and Text styling with shared preview/export semantics | implemented (104 UT, 29 E2E; automated + owner real-Chrome validation) |
| EDI-018 | Freehand and additional annotation tools | deferred by owner decision; the selected-area capture portion was delivered as Stage 9 Capture Area (see CAP-020/CAP-021). Phase B closes without freehand (D039); revisit only if a real user need emerges |
| EDI-019 | Compact contextual Options popover and source-pixel width-bounded, auto-height Text boxes with shared wrapping/export semantics | implemented (automated + owner real-Chrome validation) |
| EDI-020 | Create Straight Line annotations with immutable source-pixel endpoints; select, move, edit either endpoint with hit tolerance, apply independent color/thickness defaults, crop-clip, history-track, and export through the shared renderer | implemented (automated + owner real-Chrome validation) |
| EDI-021 | Create Ellipse annotations with normalized source-pixel bounds; support reverse creation, selection, move, eight-handle resize, stroke/fill/thickness styles, independent defaults, Crop clipping, history, and shared export | implemented (automated + owner real-Chrome validation) |
| EDI-022 | Keep Rectangle, Ellipse, Line, and Arrow discoverable as Shapes subtypes with active-subtype indication, compact viewport-aware controls, and dynamic style fields | implemented (automated + owner real-Chrome validation) |
| EDI-023 | Create Blur, Pixelate, and Redact source-pixel privacy rectangles through an accessible Privacy menu; support reverse creation, selection, move, eight-handle resize, Crop clipping, history, and independent session-only defaults | implemented (automated + owner real-Chrome validation) |
| EDI-024 | Render Blur and Pixelate from only each local source region, render Redact as an opaque Black or White replacement, compose privacy before normal annotations, and flatten the same order for Download and Copy | implemented (automated + owner real-Chrome validation) |
| EDI-025 | Keep Blur/Pixelate selection outline and eight handles visible throughout live move/resize without changing flattened privacy render order | implemented (automated + owner real-Chrome validation: live resize follows the cursor continuously with no snap on release) |
| EDI-026 | Create a circular Focus Zoom annotation from a source-pixel lens drag; auto-place a 2× callout inside the visible region, select the object, and return the tool to Select; tiny gestures create a deterministic default lens | implemented (owner-accepted in real Google Chrome, M-37 PASS) |
| EDI-027 | Store Focus Zoom as two independent integer source-pixel circle squares (lens + callout) with derived-only magnification (`calloutDiameter / sourceSize`, 1.25–8); move the lens, move and square-normalize resize the callout, and keep history to one entry per gesture | implemented (owner-accepted in real Google Chrome, M-37 PASS) |
| EDI-028 | Compose Focus Zoom lenses only from privacy-safe pixels: replay the shared privacy renderer per annotation-aligned rect in document order, never sample raw hidden pixels or another callout, magnify Blur/Pixelate obscuration and opaque Redact exactly as presented outside the lens, and render Focus Zoom between privacy and normal annotations without magnifying them | implemented (automated incl. pixel-level Redact/Blur/Pixelate/nesting proofs; owner-accepted M-37 PASS) |
| EDI-029 | Export Focus Zoom flattened with an opaque clipped lens, border rim, and subtle exported source indicator while excluding all editor chrome; treat any document with Focus Zoom as non-pristine so Download/Copy always use the edited renderer | implemented (automated incl. E2E download decode proof at tolerance 0; owner-accepted M-37 PASS) |
| EDI-030 | Keep Focus Zoom interaction responsive: stable per-annotation shell updated in place on pointermove, no resampling during callout move/resize, source-move recomposition coalesced to at most one per animation frame with the latest pointer draft, and one history entry per gesture | implemented (behavior-count regression proofs; owner confirmed all gestures smooth, M-37 PASS) |
| EDI-031 | Pair each Focus Zoom source and callout visually: secondary dashed low-alpha source indicator plus a derived straight circumference-to-circumference connector (hidden on touch/overlap), rendered below rims, included in flattened export, excluded from hit-testing and from all stored document state | implemented (pure geometry + E2E pairing proofs; owner accepted connector/ring behavior, M-37 PASS). The former deferred non-blocking polish item (source-ring visibility on white/light backgrounds) was delivered in the Phase B Closure & Editor Hardening milestone and owner-confirmed in real Google Chrome, M-38 PASS |
| EDI-032 | Show genuinely magnified privacy-safe pixels in the LIVE editor callout at all times: opaque interior immediately after creation, repaint/rescale on diameter change without recomposition, fresh-sample repaint after source moves, and live preview matching flattened export semantics | fixed after owner-reported transparency defect (live-canvas bitmap E2E proofs; owner retested and confirmed the live preview correct, M-37 PASS) |

## Functional — Export

| ID | Requirement | Status |
|----|-------------|--------|
| EXP-001 | Download as PNG with a useful filename | implemented |
| EXP-002 | Copy PNG to clipboard where browser APIs permit | implemented |
| EXP-003 | Download JPEG with user-selectable High (92%), Medium (80%), and Compact (60%) quality presets through the Export menu (no saved quality preference; each menu item exports immediately) | implemented (automated + owner real-Chrome validation, M-EXP1) |
| EXP-004 | Guide/document output via browser/system Print / Save as PDF; no native screenshot-editor PDF generation | implemented for the Guide Creator path via `window.print()` only (D048); native in-editor PDF generation remains out of scope |

## Privacy

| ID | Requirement | Status |
|----|-------------|--------|
| PRVN-001 | No network requests; screenshots never leave the device | implemented |
| PRVN-002 | No screenshot persistence for unsaved captures beyond a bounded handoff buffer: worker memory + `chrome.storage.session` (≤3 captures, 10-min TTL, released when the preview closes, cleared at browser exit). Screenshots the user explicitly saves into Guides persist locally in IndexedDB until deleted (see PRIVACY_SECURITY.md) | implemented |
| PRVN-003 | No analytics, accounts, or identifiers | implemented |
| PRVN-004 | Least-privilege permissions; no broad host permissions | implemented (M-PROD1: browser capture commands reuse activeTab+scripting with no new host/tabs/notification permissions — D053) |
| PRVN-005 | No persistent settings/preferences storage (no settings yet; `storage` permission is used only for the session-area handoff buffer). User-saved Guide records are the only persistent local data (IndexedDB, user-deletable) | implemented |
| PRVN-006 | Blur and Pixelate are visual obscuration only; Redact flattens to opaque replacement pixels in exported PNG/clipboard output while the editor source remains non-destructive until export; JPEG encodes the same privacy-safe flattened pixels (Redact applied opaquely BEFORE lossy JPEG encoding, hidden source pixels never reach the encoder) | implemented (automated + owner real-Chrome validation, incl. M-EXP1 JPEG proofs) |

## UX

| ID | Requirement | Status |
|----|-------------|--------|
| UX-001 | Three clear actions in the popup: Full Page, Visible Area, Capture Area | implemented (M-PROD1: the same three captures are also invokable with the popup closed via browser commands Alt+Shift+V visible / Alt+Shift+F full page; Area declared but unbound — D053) |
| UX-002 | Capture progress is visible (popup status + toolbar badge) | implemented |
| UX-003 | Errors are concise and actionable; technical detail goes to the console | implemented |
| UX-004 | Accidental duplicate captures are prevented | implemented (M-PROD1: browser commands share the same guard — busy-job and live-Area-selection preflight plus the authoritative startCaptureJob reservation; owner-validated, D053) |
| UX-005 | The preview can never remain in a loading state indefinitely (bounded claim retries + watchdog → error card) | implemented (e2e-verified) |
| UX-006 | Handoff diagnostics available in the service-worker console (`[PageCapture:handoff]` logs) | implemented |

## Non-functional

| ID | Requirement | Status |
|----|-------------|--------|
| NFR-001 | Manifest V3, Chrome-first | implemented |
| NFR-002 | No build step; loads as unpacked extension directly from the repo | implemented |
| NFR-003 | No third-party runtime dependencies | implemented |
| NFR-004 | Small focused modules; no framework | implemented |
| NFR-005 | Defensive error handling everywhere a browser API can fail | implemented |

## Performance

| ID | Requirement | Status |
|----|-------------|--------|
| PER-001 | Full-page capture of a 10,000 px page completes in a reasonable time given Chrome's captureVisibleTab quota (2 calls/sec) — expected ≲ 15 s | implemented (pacing is quota-driven; measured in e2e) |
| PER-002 | Stitching releases intermediate bitmaps promptly (memory conscious) | implemented |
| PER-003 | Guard rails for canvas size limits on very tall pages (clear error instead of corrupt output) | implemented |

## Compatibility

| ID | Requirement | Status |
|----|-------------|--------|
| COM-001 | Chrome stable (minimum 114) on desktop | implemented (primary manual target) |
| COM-002 | Works on normal HTTPS/HTTP pages and local file:// pages (file pages require the user's "Allow access to file URLs" setting) | implemented (error message covers the setting) |
| COM-003 | Chromium derivatives (Edge, Brave) work for development testing | verified via automated e2e on Edge headless |
| COM-004 | Firefox | deferred |

## Deferred (explicitly out of V1)

Accounts/auth, backend, cloud storage, sharing links, payments/subscriptions, AI, OCR,
screen recording, collaboration, guide recorder, automatic documentation, screenshot
history database, scheduled capture, batch URL capture, Firefox-specific work, mobile.
See ROADMAP.md.
