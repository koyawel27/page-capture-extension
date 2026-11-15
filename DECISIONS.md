# DECISIONS

Format: ID — decision — reason — alternatives considered — implications.
Append-only; never edit or delete an entry (supersede with a new entry instead).

- **D001 — Manifest V3 service worker.** Required for new Chrome Web Store listings and
  the current Chrome platform direction. Alternative: MV2 (rejected: deprecated).
  Implication: no persistent background page; capture jobs must survive/complete within
  service-worker lifetime constraints (see D010).

- **D002 — Chrome-first.** The owner's target browser is Chrome. Chromium derivatives
  (Edge/Brave) work for development testing because the APIs used are standard Chromium.
  Firefox is deferred (different capture API behavior and manifest requirements).

- **D003 — No build step, no third-party dependencies, no bundler.** The repo loads
  directly as an unpacked extension; native browser APIs cover every need so far.
  Alternatives: TypeScript + bundler (rejected for V1: adds toolchain friction for
  marginal benefit at this size; revisit if the codebase grows). Implication: content
  script must be self-contained (content scripts injected via `chrome.scripting`
  cannot use ES module imports), so a small set of message-type constants is
  intentionally duplicated there with a sync-comment pointing to `src/shared/messages.js`.

- **D004 — Permissions: `activeTab` + `scripting` + `clipboardWrite` only.**
  `activeTab` grants temporary access to the current tab when the user invokes the
  extension (opening the popup), which is exactly the capture model: no browsing-data
  access at rest. `scripting` is required to inject the content bridge into that tab.
  `clipboardWrite` guarantees the preview page's Copy button works without focus quirks.
  Alternative: broad `<all_urls>`/`host_permissions` (rejected: violates least privilege
  and privacy goals; also unnecessary for a user-initiated flow). Implication:
  no host permissions in the shipping manifest; automated end-to-end tests use a
  test-only manifest variant (D013) because `activeTab` cannot be granted headlessly.

- **D005 — Capture mechanism: `chrome.tabs.captureVisibleTab` segments + programmatic
  scrolling by an injected content bridge.** This is the only Chromium API that captures
  rendered page pixels (including cross-origin iframes, canvas, WebGL) without a DevTools
  debugger attach. The page is scrolled in viewport-height steps; each step captures one
  segment; the service worker stitches. Alternatives: single oversized render via
  `chrome.debugger` + emulation (rejected: scary permission banner, fragile),
  DOM-serialization approaches like "save-page" (different product: not pixels).

- **D006 — Stitching in the service worker with `OffscreenCanvas` + `createImageBitmap`.**
  Keeps all pixel data in one place, no extra page/context hops, works in MV3 service
  workers. Segments are drawn at `round(segmentScrollY × scale)`; the canvas clips the
  final partial segment automatically, which eliminates final-segment crop math and its
  off-by-one class of bugs. Alternative: stitching on the preview page (rejected:
  couples rendering UI to capture pipeline; SW is the natural owner of capture artifacts).

- **D007 — DPR/zoom handling: derive pixel scale from the first captured segment.**
  `scale = firstSegmentBitmapHeight / viewportCssHeight` instead of trusting
  `window.devicePixelRatio` directly. This self-corrects for browser zoom, fractional
  DPR, and scrollbar-width discrepancies (vertical scrollbars change captured width, not
  height, so height is the reliable ratio source). Output canvas width equals the
  segment bitmap width exactly (no horizontal resampling).

- **D008 — Capture pacing ≥ 600 ms between `captureVisibleTab` calls, with quota-retry.**
  Chrome enforces `MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND = 2`. Captures are spaced
  and quota errors trigger an exponential backoff retry. Implication: a 10,000 px page
  takes roughly 8–12 s to capture; acceptable for correctness-first V1.

- **D009 — Scroll handshake: service worker sends `PC_SCROLL_TO`, the content bridge
  scrolls, waits for settle (scrollend/poll + 2×requestAnimationFrame), replies with the
  actual clamped scrollY, and only then does the SW capture.** Using the *actual* scroll
  position (not the requested one) as the stitch coordinate makes clamping at page
  bottom and mid-capture page-height changes safe. A no-forward-progress guard
  (`actualY` not greater than the previous `actualY`) breaks the loop instead of
  capturing duplicates on pathological pages (custom scroll containers, horizontal
  scrollbars shrinking the scrollable height).

- **D010 — Capture artifacts live in service-worker memory only, keyed by capture id;
  the preview page claims them via `GET_CAPTURE`.** No `chrome.storage` writes
  (session storage quota is 10 MB — too small for tall PNGs; local storage persists,
  which the privacy spec forbids for screenshots). MV3 SW idle timeout (30 s) does not
  threaten this window because the SW is continuously active until the preview tab is
  opened, and hand-off happens immediately after. If the SW is killed before the claim,
  the preview shows a clear "capture data unavailable, please retry" message.

- **D011 — Download via `<a download>` anchor; no `downloads` permission.** Native and
  sufficient for user-initiated saves from the preview page. Alternative:
  `chrome.downloads` (rejected: extra permission for no V1 benefit).

- **D012 — State restoration contract in the content bridge.** Before capture:
  save scrollX/Y and inline `scroll-behavior` of html/body; force `scroll-behavior:
  auto` (with `important`) because CSS smooth scrolling breaks segment positioning.
  After capture (in a `finally` path): `scrollTo` back to the saved position, then
  restore the saved inline styles. DOM is not otherwise mutated in V1 (no overlays,
  no element hiding), so the restoration surface stays minimal and auditable.

- **D013 — Automated e2e via headless Chromium (Edge) with a test-only manifest variant.**
  `activeTab` requires a user gesture that cannot be simulated headlessly, so the e2e
  build script copies the shipping tree and patches the manifest to add
  `host_permissions: ["<all_urls>"]`. Empirically (Edge 151 headless), narrow host
  permissions do NOT satisfy `captureVisibleTab` — it accepts only `activeTab` or
  `<all_urls>` ("Either the '<all_urls>' or 'activeTab' permission is required").
  The shipping manifest is untouched and uses `activeTab` (granted by the popup
  click). The runner page drives the same `CAPTURE_START` message the popup uses,
  so the tested path is the real pipeline. The harness navigates to the runner page
  via a CDP WebSocket `Page.navigate` because `/json/new` silently downgrades
  `chrome-extension://` URLs to about:blank.

- **D014 — Known limitation, documented not hidden: fixed/sticky elements repeat in
  every segment.** Solving this reliably is Phase C clean-capture work; pretending
  otherwise or shipping a fragile heuristic in V1 would hurt trust. See KNOWN_ISSUES.md.

- **D015 — Max 50 segments per capture; result marked `truncated`.** Guards
  infinite-scroll pages and memory. The preview shows a truncation banner. Alternative:
  hard error (rejected: partial capture with a clear notice is more useful).

- **D016 — PNG only in V1.** Lossless is required for UI/QA evidence; JPEG/PDF are
  Phase B export concerns.

- **D017 — Restore page state immediately after the last segment, before stitching.**
  The first implementation restored in a `finally` that ran after `JOB_DONE` was
  broadcast, so observers (tests, future UI) could see the page still in capture
  state. Restore now happens on the success path right after the capture loop ends,
  with the `finally` kept as the failure-path fallback (guarded by a `restored` flag
  so it never double-runs; the bridge is also idempotent via `savedState = null`).

- **D018 — Window resize during capture aborts with `WINDOW_RESIZED`.** Segment
  geometry (viewport height/width, derived scale) must stay consistent across the
  capture; resizing mid-capture would produce mismatched bitmaps that cannot be
  stitched without gaps. The bridge reports live viewport dimensions with every
  scroll reply; a change of more than 1px aborts with a clear retry message rather
  than producing a corrupt image. Verified by automated e2e.

- **D019 — Truncation carries a reason (`segment-cap` | `scroll-limited`).** "Page
  exceeded the segment cap" and "page could not scroll further" (custom scroll
  containers) are different situations; the preview banner explains which one
  happened instead of hiding the distinction.

- **D020 — Capture artifacts: service-worker memory primary, `chrome.storage.session`
  mirror, bounded TTL/capacity, released on preview-tab close.**
  Supersedes the memory-only part of D010 after the first real-Chrome validation
  found the handoff architecture fragile under MV3 worker termination (globals die
  with the worker). The session storage area is memory-backed, never written to
  disk, and cleared when the browsing session ends — so the handoff survives worker
  restarts without creating any persistent screenshot history. Bounds: at most 3
  captures, 10-minute TTL, entries dropped when the preview tab closes (via
  `tabs.onRemoved`), purged at worker startup and on every store. Payloads larger
  than the session quota (10 MB default) stay memory-only and degrade to a clear
  "capture again" error if the worker died — never to an unbounded wait. This adds
  the `storage` permission (see PRIVACY_SECURITY.md). No cloud, no disk persistence,
  no history feature — this is a handoff buffer, not storage.

- **D021 — Preview claim is bounded and self-diagnosing.**
  Root cause of the first real-Chrome defect ("Loading capture…" forever) was a CSS
  cascade bug: the author rule `.message-view { display: flex }` overrides the UA
  stylesheet's `[hidden] { display: none }`, so the loading overlay could never be
  dismissed even though the entire pipeline had succeeded. Fixes, kept as policy:
  (1) both extension stylesheets start with `[hidden] { display: none !important }`
  so the attribute always wins; (2) code explicitly hides/shows overlays instead of
  trusting the attribute alone; (3) the preview claims with bounded retries
  (600 ms / 2.5 s) plus a 12 s watchdog that converts to an error card — the
  preview can never display "Loading capture…" indefinitely; (4) handoff steps log
  with a `[PageCapture:handoff]` prefix (store/claim/release, memory vs session
  source, quota skips) so future lifecycle failures are diagnosable from the
  service-worker console. The e2e harness's CDP navigation and SW-kill mechanisms
  are documented in D013 and the harness source.

- **D022 — A closed or navigated-away tab mid-capture reports `PAGE_UNLOADED`,
  not `COMMS_TIMEOUT`.** `tabs.sendMessage` failures whose text indicates the
  receiving context is gone ("Receiving end does not exist", "no response (page
  navigated…") are classified by `classifyCommsFailure` (`src/shared/errors.js`,
  unit-tested); everything else stays `COMMS_TIMEOUT`. Accurate codes matter
  because the two user messages describe different situations and different
  user actions.

- **D023 — Root-scrollbar gutter is removed as a geometry-derived source crop in
  full-page stitching.** Owner validation showed that Windows classic scrollbar
  pixels are part of every `captureVisibleTab` bitmap, which made each segment's
  thumb appear in the final stitched output. The bridge records `innerWidth`, the
  root `clientWidth`, and (where applicable) a left gutter inferred from
  `clientLeft` less the root border. The stitcher derives scale from bitmap height
  as before, first verifies that bitmap width maps more closely to `innerWidth`
  than the content width, then maps the CSS content rectangle onto the actual
  bitmap width and crops that source rect from every segment. This is not a
  hard-coded pixel crop and does not trust DPR directly, so fractional DPR and
  browser zoom are safe. If the bitmap already excludes the gutter, or an overlay
  scrollbar has zero layout width (`clientWidth === innerWidth`), no crop occurs.
  `visualViewport.width` is reported for diagnostics but is not the boundary: it
  may differ under visual/pinch zoom, whereas root `clientWidth` defines the CSS
  content viewport. No CSS is injected, no scrollbar is hidden, and the page never
  reflows. Visible-area capture remains unchanged. Automated coverage includes
  classic, overlay, fractional-scale, pre-cropped-API, left-side, and final-partial
  geometry; a real-Chrome classic-scrollbar retest remains required.

- **D024 — Editor Stage 1 is a non-destructive preview-side foundation.** The
  preview owns a small semantic document (`cropRect: null`, empty annotations),
  separate ephemeral view state (fit/custom zoom, future active tool and selection),
  and pure original-image-pixel coordinate transforms. The claimed PNG data URL
  remains outside the document and is never copied into history/state. An unchanged
  document crosses the export boundary by returning that original data URL exactly,
  with no decode, canvas, or resampling. Alternative: introduce a drawing canvas
  and tool UI now (rejected: duplicates large-image memory and widens Phase B
  before the interaction model is proven). The Stage 1 overlay host is inert and
  pointer-transparent; Crop, Rectangle, annotations, selected-area capture, and
  rendering edited documents remain later explicitly scoped work.

- **D025 — Crop is a source-pixel document edit with linear document-only
  history.** A crop is stored as an immutable `{x, y, width, height}` rectangle
  in the original screenshot coordinate domain; the source PNG, decoded image,
  canvases, zoom, selection, and pointer draft are excluded from history. Pointer
  positions are converted once through the editor geometry boundary and rounded to
  nearest source pixels before clamping; display coordinates may remain fractional.
  Apply Crop and Reset Crop each create one snapshot, while drag/move/resize drafts
  create none; Cancel restores the prior committed document. A pristine document
  still exports its original data URL exactly. A cropped document creates only a
  crop-sized flattening canvas for download/copy, then releases it. Alternative:
  history on every pointer move or bitmap snapshots (rejected: noisy undo and
  unnecessary large-image memory). Crop is the sole Stage 2 tool; annotations and
  Capture Area remain out of scope.

- **D026 — Visible-area root-scrollbar cleanup reuses the full-page
  geometry-derived output crop.** A visible capture first injects the existing
  bridge and obtains its read-only `PC_PING` metrics; it does not call
  `PC_PREPARE`, alter scroll behavior, or scroll/reflow the page. The service worker
  derives scale from the captured bitmap height, calls the same
  `planContentBitmapRect` used for full-page stitching, and allocates a temporary
  same-height canvas only if that bitmap maps to `innerWidth` rather than the root
  content viewport. Source and destination dimensions are identical, so this is a
  pixel crop that preserves the legitimate right content edge. Overlay/no-width and
  already-content-width bitmaps return their original PNG byte-for-byte. Alternative:
  hide scrollbars or crop a fixed width (rejected: both can change layout or discard
  content under platform scrollbar, DPR, and zoom variation). The clean PNG is the
  capture artifact handed to the existing preview/editor; no editor mutation or
  special export path is required.

- **D027 — Stage 3 Rectangle annotations are immutable source-pixel document
  objects with view-only interaction state.** A Rectangle has immutable identity,
  `{x, y, width, height}` in the original screenshot coordinate domain, and a
  fixed source-pixel stroke style. The active tool, selected object, and pointer
  draft belong only to view state, so selecting, zooming, or cancelling a draft
  never creates a history entry. Completing a create, move, resize, or delete
  creates exactly one document-history snapshot. Crop never rebases, deletes, or
  mutates annotations: the preview and export renderer clip them to the committed
  crop rectangle. An annotation that is only partly visible through a crop remains
  selectable but is not movable/resizable until it is fully visible, avoiding an
  interaction whose constrained destination would silently change its hidden
  source geometry. The common export boundary returns the original data URL for a
  pristine document; otherwise it uses one temporary flattened canvas for both
  Download and Copy, drawing crop then annotations. Interactive pointer movement
  updates DOM overlay geometry only and never allocates a full-image canvas.
  Alternative: flatten every edit into the screenshot or record pointer movement
  in history (rejected: destructive editing, noisy undo, and unnecessary memory).

- **D028 — Rectangle interaction drafts use a stable overlay reference and only
  finalize to integer source pixels on pointer-up.** The owner found that the
  first Stage 3 implementation visibly snapped during move/resize. Investigation
  showed the interaction correctly kept an immutable initial rectangle and used
  `editorOverlay` for pointer capture, but rendering continued to display the
  committed annotation rather than `annotationInteraction.currentRect`; the
  committed rerender on pointer-up was therefore the first visible movement. The
  correction presents the active draft directly in the stable overlay on every
  pointer move, while the source PNG and document/history remain untouched. Live
  annotation coordinates retain fractions through Fit/fractional zoom; one shared
  geometry helper rounds and validates them once before the single pointer-up
  commit. The overlay holds pointer capture, ignores other pointer IDs, and keeps
  receiving the gesture outside the moved handle/rectangle. Alternative: round or
  commit every pointermove (rejected: visible snapping, noisy history, and no
  benefit to export precision).

- **D029 — Stage 4 extends the shared annotation document without changing the
  capture or export architecture.** Arrow stores immutable source-pixel
  endpoints (`x1`, `y1`, `x2`, `y2`) and a fixed source-pixel stroke; Highlight
  stores a normalized source rectangle with a fixed translucent fill style; and
  Numbered Marker stores its source-pixel center, fixed source-pixel radius and
  immutable label. New marker labels are `max(existing marker number) + 1`, so
  deleting a marker never renumbers existing objects. All three use the existing
  stable overlay/pointer-capture draft path, one pointer-up document-history
  snapshot, crop clipping, and the one temporary flattened export canvas. Crop
  never rebases or mutates their source geometry; partially crop-hidden
  annotations remain selectable but non-editable until fully visible. Alternative:
  give each tool a bitmap layer, independent history, or crop-local coordinates
  (rejected: destructive edits, inconsistent Undo/Redo, and coordinate drift).

- **D030 — Stage 5 Text is a source-anchored semantic annotation with a native
  inline editing draft.** A committed Text object stores an immutable id, a
  top-left source-pixel anchor, explicit newline-delimited content, and one fixed
  local style (system UI stack, 32 source px, 1.25 line height, weight 600,
  `#111827`). The preview uses a real `<textarea>` only while editing: clicking a
  new Text location opens and focuses it immediately; a single existing-Text click
  selects, while a double-click (selected or not) opens and focuses editing.
  Plain Enter inserts a newline, Ctrl+Enter is an optional explicit commit, Escape
  discards the draft, and an outside pointer commits. New whitespace-only text cancels without history;
  committing whitespace-only existing text deletes it. Typing, focus, caret, and
  draft geometry are view-only; one completed create/edit/move/delete produces at
  most one immutable document-history snapshot. Text moves through the existing
  stable overlay draft path, has no resize handles, and Crop never rebases its
  source geometry; partially crop-hidden Text is selectable but non-editable
  until fully visible. DOM presentation and the shared export canvas use the same
  font family, size, weight, line height, colour, and explicit line breaks.
  Alternative: contenteditable/SVG text, per-keystroke history, or a bitmap text
  layer (rejected: inconsistent keyboard semantics, noisy Undo/Redo, or
  destructive output).

- **D031 — Stage 6 separates canonical document styles from session-only
  creation defaults in one fixed toolbar-area properties bar.** Rectangle and
  Arrow live under an accessible Shapes menu; existing selected annotations expose
  their stored style, while an active styleable tool with no selection exposes only
  its independent last-used creation style. Canonical, serializable styles use the
  compact shared palette (Red `#ef4444`, Orange `#f97316`, Yellow `#facc15`, Green
  `#22c55e`, Blue `#2563eb`, Purple `#8b5cf6`, Black `#111827`, White `#ffffff`),
  discrete 2/4/6/8 source-pixel strokes, curated system-safe Text fonts/sizes, and
  deterministic Marker foreground contrast. Changing committed style creates one
  document-history snapshot; changing only a next-object default creates none and
  cannot affect pristine export. The DOM overlay and the existing one-canvas export
  renderer consume the same stored style. Alternatives: floating object controls,
  per-tool bitmap layers, arbitrary color/font/number inputs, or persistent browser
  preferences (rejected: overlap/zoom complexity, duplicated rendering/history,
  needless scope, and editor-session persistence outside this stage).

- **D032 — Stage 7 extends the existing Shapes menu with source-pixel Line and
  Ellipse objects, without changing capture or export architecture.** Shapes now
  contains Rectangle, Ellipse, Line, and Arrow. A Line stores immutable source-pixel
  endpoints (`x1`, `y1`, `x2`, `y2`) with independent color and stroke-width style;
  it reuses the Arrow endpoint/move/history/crop machinery and uses a larger
  transparent SVG hit stroke so a thin line remains selectable. An Ellipse stores
  an immutable normalized source-pixel bounding box with the existing Rectangle
  stroke/fill style fields and reuses the box move/resize/history/crop machinery.
  Both tools use the shared preview overlays and one flattened export canvas, while
  their creation defaults remain independent session-only values. No capture,
  background, content-bridge, permission, or privacy architecture changes are part
  of Stage 7. Automated coverage is complete and owner real-Chrome validation has
  passed; physical HiDPI/devicePixelRatio > 1 remains a separate unverified
  condition. Shift-drag circle constraint is intentionally omitted as a future
  convenience rather than a Stage 7 requirement. Alternative: add another drawing pipeline or persist tool defaults
  (rejected: duplicated rendering/history and scope beyond the existing editor
  seams).

- **D033 — Stage 8 adds non-destructive privacy annotations without a second image
  pipeline.** Blur, Pixelate, and Redact each store an immutable normalized source-
  pixel rectangle plus a small canonical style: discrete blur strength, discrete
  pixel block size, or opaque `#000000` / `#ffffff` redact color. The original
  capture remains immutable and no full-image preview rerasterization occurs while
  dragging; Blur/Pixelate build only their local region raster. A shared render-order
  partition draws privacy annotations in document order before normal annotations in
  both the DOM preview and the one flattened Download/Copy export canvas. Redact
  fills its covered exported pixels opaquely, so no original source pixels remain in
  that area of the flattened image; Blur/Pixelate are explicitly visual obscuration,
  not secure redaction. Styles are session-only defaults until an object exists, then
  selected-object changes make one document-history entry. Alternative: mutate a
  bitmap/layer at edit time or use separate preview/export orders (rejected:
  destructive edits, divergent output, duplicated history, and excessive memory).

- **D034 — Capture Area is a short-lived content-side draw/adjust/confirm interaction plus one direct
  source crop.** A fixed overlay owns Pointer Events and cancels on Escape, scroll,
  resize, navigation, or tiny gestures. A valid initial drag enters adjustment with
  move/eight-handle resize; only Enter/Capture completes. Its completion is token- and originating-tab-
  validated against a small expiring `chrome.storage.session` record, so MV3 worker
  suspension cannot convert an old drag into a capture. The overlay removes itself and
  waits two animation frames before it sends completion; the worker then checks that
  the same tab is still active and geometry has not changed. CSS selection edges map
  through actual bitmap/content geometry using floor left/top and ceil right/bottom,
  clamped after the existing left/right scrollbar-gutter plan. The worker allocates
  only the selected output canvas, never a full cleaned intermediate. Alternative:
  retain a worker promise, hide scrollbars with page CSS, or treat Area as editor Crop
  (rejected: MV3 fragility, reflow risk, and incorrect source semantics).

- **D035 — Stage 10 hardening contracts: per-attempt foreground revalidation, synchronous
  capture reservation, pending-record-backed area status, and tab-lifetime preview ownership.**
  `captureVisibleTab` is only ever called after a fresh `tabs.get` confirms the originating
  tab is still active — pacing or quota-backoff delays never reuse an earlier assertion —
  because the API would otherwise silently return whichever tab became foreground. A PNG
  header size probe per full-page segment is secondary only: on mismatch, one bridge ping
  distinguishes a genuine window resize (WINDOW_RESIZED) from foreign pixels
  (TAB_NOT_ACTIVE); dimensions never prove tab identity. The single job slot is reserved
  synchronously before `startCaptureJob`'s first await (starting → running) so interleaved
  starts cannot double-run, with every failure path releasing the reservation. GET_STATUS
  derives "area-selection busy" from the same expiring storage record that guards
  completion — never from worker memory — so popup guidance survives worker restarts.
  Preview-tab tracking lives exactly as long as each preview tab and releases its capture
  on tab close; the capture store's TTL/capacity bounds remain the sole artifact-lifetime
  authority, so no arbitrary tracking eviction can strip a live preview's F5 recovery.
  Alternatives: dimension-only checks, a boolean busy flag set after validation,
  worker-memory selection state, or release-on-tracking-eviction (all rejected: weaker
  identity guarantees, double-start window, stale status, or premature artifact loss).

- **D036 — Focus Zoom stores two independent source-pixel circle squares and samples
  only privacy-composed pixels.** The lens (`sourceX/sourceY/sourceSize`) and callout
  (`calloutX/calloutY/calloutDiameter`) are independent semantic geometry in original
  screenshot pixels; magnification is derived as `calloutDiameter / sourceSize`
  (1.25–8, default 2) so no stored zoom can desync from geometry. Callout resize
  normalizes to a square and clamps the diameter — the lens is never mutated to
  satisfy the range. Lenses are composed exclusively through
  `editor-focus-sampler.js`, which replays the shared pure `renderPrivacyPixels`
  transform per privacy annotation over its own canonical covering rect (identical
  inputs to the primary presentation, preserving blur boundaries and pixelate block
  phase) and composites in document order; preview and export share this one path.
  A lens therefore can never reveal raw pixels hidden by Blur/Pixelate/Redact and
  can never magnify another callout (the sampler accepts only privacy types).
  Render order is privacy → Focus Zoom → normal annotations; ordinary annotations
  are never magnified. `annotationBounds` is the union of both squares so Crop
  follows the established select-but-not-editable policy without rebasing.
  Alternatives: storing an explicit zoom value, deriving the destination from the
  source at fixed zoom, or sampling the export canvas per callout (all rejected:
  over-constrained or conflicting geometry, unfittable callouts, and nested-callout
  leakage respectively).

- **D037 — Focus Zoom interaction renders through one stable shell with
  derived-only connector geometry and per-frame source recomposition.** Owner
  real-Chrome testing found heavy interaction lag rooted in per-pointermove
  subtree replacement and per-event privacy recomposition of the lens region.
  The fix keeps presentation DOM stable during gestures: each committed Focus
  Zoom is one `.focus-shell` group (derived connector SVG → source indicator →
  callout canvas/rim/handles) updated in place on pointermove; callout
  move/resize never invokes the privacy-safe sampler because sampled pixels
  cannot change; source moves warm the sample at pointerdown and coalesce
  recomposition to at most one per animation frame holding only the latest
  pointer draft, while geometry still updates immediately and history remains
  one entry per completed gesture. The composed-region cache is bounded and
  keyed exclusively by the shared pure `focusRegionCacheKey` (rounded lens
  geometry + document-order privacy state), so callout position/diameter/style
  changes cannot invalidate it, Undo/Redo-restored state does, and multiple
  lenses do not evict each other within one render pass. A visual connector
  between the two circle circumferences along the center line is DERIVED every
  render from committed or live geometry and is NEVER stored in the document
  model; it hides when circles touch/overlap/share a center, renders below the
  rims, exports flattened, and is excluded from hit-testing. The exported
  source indicator is deliberately secondary (thin dashed ring, reduced alpha).
  Alternatives rejected: longer timeouts or pointerup-only visuals (hides
  live frames), raw-pixel caching during drags (privacy hole), and stored
  connector endpoints (new persistent geometry).

- **D038 — Live callout painting separates SAMPLE CACHE identity from
  PRESENTATION PAINT state.** After the performance refinement, owner real-
  Chrome testing found the live callout effectively transparent while export
  stayed correct. Root causes: source-move repaints were gated behind
  requestAnimationFrame (which never fires for hidden pages, leaving stale or
  empty interiors) and one cache decision controlled both recomposition and
  repaint, so a diameter change could skip the rescale and a fresh sample
  could skip its paint. The contract is now explicit: the sample cache key
  covers only inputs that change sampled pixels (rounded lens geometry +
  document-order privacy state), while `focusPaintState` per canvas tracks
  the staged sample stamp plus bitmap size — diameter changes always rescale
  the cached sample with zero recomposition, a changed sample stamp always
  repaints even when geometry did not move, callout position never repaints,
  and the rAF flush composes at most one latest-draft sample per frame and
  then explicitly paints the stable canvas. The initial post-creation render
  paints immediately without requiring any interaction. Export is untouched.
  Alternatives rejected: repainting on every pointermove event (reintroduces
  per-event sampler work via rounded draft lenses), keeping one combined
  cache key (the proven defect), and CSS background pass-through as a lens
  (never privacy-safe).

- **D039 — Phase B closes with PNG Download + Clipboard Copy; Freehand stays
  deferred, JPEG moves to Export Expansion, PDF moves to the Guide Creator /
  document-export context.** This supersedes the scope assumption in D016 (which
  anticipated JPEG/PDF as "Phase B export concerns"); D016 itself remains valid
  history and is not rewritten. Owner decision at Phase B closure (2026-08-26):
  the capture → edit/protect → PNG/Copy workflow is functionally complete and
  owner-accepted through Stage 11, so closure should not add low-value export
  formats merely to satisfy old roadmap wording. PNG remains lossless and
  correct for UI/QA evidence (D016's original motivation); a JPEG quality
  option can be reconsidered later behind the existing `editor-export.js`
  boundary in an explicit Export Expansion effort; PDF has clearer value as a
  multi-page guide/document format and is deferred until Guide Creator exists.
  Freehand / EDI-018 remains deliberately postponed as it already was. No
  permission, capture, or persistence changes are part of this decision.

- **D040 — Guide Creator v1 is approved as a MANUAL / intentional guide builder;
  all automatic-recording and automatic-documentation features remain deferred.**
  This authorizes the Guide Creator phase without reopening the REQUIREMENTS.md
  deferral list: automatic click recording, automatic screenshot-on-interaction,
  automatic step detection, automatic documentation generation, AI-written
  instructions, and video-to-guide all remain out of scope. Every guide artifact
  originates from a user-invoked capture (the existing activeTab pipeline) or
  user-typed text; the extension gains no passive page presence, no event
  observation, and no content-script beyond the existing per-capture bridge.
  Alternatives: treating the locked product scope as also reopening the recorder
  deferral (rejected: the owner explicitly separated them) or blocking the phase
  until the deferral list is rewritten (rejected: the two are independent).

- **D041 — Guide persistence uses IndexedDB with an explicit-save-only boundary,
  optimistic revision concurrency, strict stored-document validation, and native
  migration versioning.** Database `pagecapture-guides` v1 with four object
  stores — `guides` (keyPath `id`), `steps` (keyPath `id`, index `byGuide` on
  `guideId`), `sources` (keyPath `stepId`, the immutable screenshot Blob), and
  `thumbnails` (keyPath `stepId`, derived output) — so annotation/document/text
  edits and thumbnail regeneration never rewrite the immutable source Blob,
  which is written exactly once per step. Persistence begins only when the user
  explicitly saves/adds a capture to a guide; standalone captures remain fully
  ephemeral under the unchanged D020 handoff bounds. Guide and Step records carry
  monotonically increasing `revision` counters and every mutating transaction is
  a compare-and-swap that patches only its owned fields — a stale expected
  revision aborts with a typed `REVISION_CONFLICT` and never silently overwrites
  newer state (no last-writer-wins, no retained old versions). Stored editor
  documents are revalidated strictly on load: a malformed/corrupt document fails
  loudly with the stored data preserved — no silent clamp, move, resize, removal,
  or privacy-geometry reinterpretation; known schema changes belong in explicit
  IndexedDB migrations, corruption is not a migration, migration failures are
  visible and non-destructive, and no automatic destructive reset exists. No
  `unlimitedStorage`; no source URL, tab title, host, or browsing metadata is
  persisted; Delete Step / Delete Guide / Delete All are confirmed, atomic,
  app-level removals (records, source Blob, thumbnail, document, references —
  no recycle bin, no forensic-erasure claim). IDs use `crypto.randomUUID()`.
  Alternatives: enlarging the capture-store handoff into guide storage (rejected:
  its small capacity, TTL, and session-only nature are intentional privacy
  properties of standalone capture); a single combined step record with the Blob
  inline (rejected: every autosave would rewrite the multi-MB screenshot);
  in-memory generation counters as cross-tab correctness (rejected: they only
  cover one page session).

- **D042 — Guide Creator is a separate extension application surface that reuses
  the existing screenshot editor through narrow integration seams.** One new
  extension page hosts My Guides, the Guide Workspace, and Guide Preview/Print
  as internal views; the existing preview editor gains parameterized boot
  (capture-claim vs guide-step) and guide-context save actions instead of a
  duplicate editor. Exactly two code extractions are authorized:
  `editor-flatten.js` (the single privacy-safe flattened renderer shared by
  editor export, save-time thumbnails, preview, and print, so Redact/Blur/
  Pixelate/Focus-Zoom semantics cannot diverge between surfaces) and
  `editor-document-io.js` (strict serialize/parse at the persistence boundary).
  A broad preview.js refactor is NOT authorized; capture, background, content
  bridge, permissions, and manifest are unchanged. Alternatives: embedding guide
  UI into preview.html or duplicating the editor (rejected: two surfaces to keep
  privacy-correct); a second render path for guide output (rejected: privacy
  divergence risk).

- **D043 — Guide Creator v1 output is print-based: Guide Preview HTML/CSS →
  browser/system Print → optional Save as PDF chosen by the user in that dialog.**
  There is no native PDF engine, no PDF library, no PDF binary generation, no
  page-object model, and no PDF download pipeline in v1; every distributable
  guide image is the flattened privacy-safe render (never the raw editable
  source). This realizes the D039 deferral of PDF export to the Guide Creator
  context without reopening it. Alternatives: shipping a PDF writer now
  (rejected: scope and D039); using the raw source image as output (rejected:
  privacy semantics).

- **D044 — Active Guide is session-only `chrome.storage.session` state, not a
  TTL and not persisted guide data.** The record (`guideId`, `openedAt`) has no
  arbitrary expiry: it survives normal My Guides / Workspace / editor /
  Preview navigation, and ends only on explicit exit or switch to another guide,
  deletion of the active guide, or browser restart clearing the session area.
  Consumers validate stale/missing guide IDs and clear invalid state; no
  screenshot data is stored in it; the capture pipeline remains guide-agnostic
  (the editor discovers guide context itself, so the service worker, capture
  job, and message protocol are unchanged). This mirrors the Stage 9
  area-selection record pattern (D034/D035) and respects the locked decision
  that active-guide mode does not silently survive browser restart.
  Alternatives: a timed TTL (rejected: arbitrary and weaker than the session
  boundary); worker-memory state (rejected: MV3 termination); long-lived guide
  records (rejected: turns a working session into persisted state).

- **D045 — A stale/missing/malformed Active Guide clears ONLY the Active Guide
  session, never the Guide Creator app-tab registry.** The two are separate
  concepts: the session says which guide receives guide-first captures; the
  registry says which Guide Creator browser tab is reused/focused. A stale
  Active Guide does not imply the registered tab is stale, so the popup clears
  the session (hiding its Active Guide block) and leaves the registry for its
  own validation/staleness logic. Alternatives: clearing both together
  (rejected: destroys a valid tab registration and forces duplicate tabs).

- **D046 — One shared Step revision protects Workspace text and screenshot
  edits; concurrent saves collide via typed REVISION_CONFLICT, never merge.**
  Both mutations advance the same optimistic-concurrency revision, so a stale
  screenshot Save cannot silently overwrite a newer title/instruction save (or
  vice versa). The saved-Step editor never retries or rebases silently: the
  conflict banner keeps the unsaved session visible and offers only explicit
  Reload saved version (dirty sessions confirm discard first, then adopt the
  persisted document as a fresh history baseline) or Return to Guide
  (discards unsaved edits, preserves persisted data). Source blobs stay
  immutable throughout; no revision split and no schema migration in M-G4.
  Alternatives: separate text/image revisions (rejected: permits silent
  cross-surface overwrites); auto-merge or silent retry (rejected: hides data
  loss from the owner).

- **D047 — Guide Preview reconstructs full-resolution privacy-safe screenshots
  from immutable source + persisted semantic editor document; thumbnails are
  never authoritative Preview/Print output.** Persisted `stepOrder` defines
  the sequence (missing ordered Steps keep their number as visible gaps;
  unreferenced stored Steps are never inserted). Strict document validation
  fails visibly per Step (`missing-source` / `missing-document` /
  `invalid-document` / `render-failed`) with no raw-source and no thumbnail
  fallback; rendering is sequential with settled/gaps state and bounded
  resource lifetime (bitmaps closed, canvases dropped, object URLs revoked on
  dispose). The existing `flattenEditorDocument` renderer is reused, so
  source → privacy → Focus Zoom → annotation order cannot diverge; source
  blobs stay immutable. Alternatives: rendering from thumbnails (rejected:
  illegible and not privacy-authoritative); a second renderer for Preview
  (rejected: D042 privacy-divergence risk).

- **D048 — v1 Guide output uses browser/system Print and Save as PDF rather
  than native PDF generation.** Preview must settle before Print is enabled
  (settled-with-gaps prints with an honest warning; zero-Step stays
  disabled); `window.print()` is the only print invocation. The browser/OS
  owns destination, orientation, paper size, and final pagination: no PDF
  library, no native export, no persisted print settings in M-G5. Accepted
  Step-page-start policy is intro + Step 1 sharing the first printed page
  with Step 2+ each starting fresh (`.preview-step + .preview-step` →
  `break-before: page` + legacy fallback; no whole-Step avoidance, no JS
  pagination, no image slicing). Alternatives: shipping a PDF writer
  (rejected: scope, D039/D043); a dedicated cover page (rejected by owner:
  unwanted blank-first-page output).

- **D049 — Guide Preview is read-only; Workspace flushes pending edits before
  Preview navigation and refuses navigation when persistence is unresolved.**
  Router `navigate()` goes through Workspace `dispose()`, which flushes
  pending autosaves BEFORE any destructive cleanup; a blocked/conflicted
  flush renders the existing failure UI, returns false, and preserves
  Workspace drafts, screenshot, and sidebar. Preview itself performs zero
  writes (verified by revision/digest comparison across visit + Print); only
  the pre-entry autosave flush may persist pending user edits. Active Guide
  and the app-tab registry remain unchanged by Preview/Print. Alternatives:
  manual text writes in the Preview entry handler (rejected: duplicates
  Workspace ownership); cleanup-before-flush (rejected: a refused flush
  would strand a torn-down Workspace).

- **D050 — Continuous Numbers Placement.** When Numbers is activated, each
  canvas placement creates the next stable numbered marker and Numbers
  remains active until the user explicitly chooses Move, another tool, or
  exits through the editor's Escape hierarchy. Existing marker numbers are
  not renumbered; the next number is derived from current document state.
  User-facing name is Numbers; the internal annotation type remains marker /
  TOOL.MARKER with no schema migration. Alternatives: keeping one-shot
  placement (rejected by owner: annotating sequences needs continuous
  placement); a sticky-mode flag or placement-session state (rejected: the
  active tool already represents the mode, so no new state exists).

- **D051 — Keyboard Context & Text-Entry Safety.** Editor-local single-key
  shortcuts fire only when the editor owns a safe non-editable keyboard
  context. They must NOT fire while INPUT/TEXTAREA/SELECT owns the event,
  while contenteditable (or nested contenteditable) owns it, while a
  PageCapture text editing transaction is active, while IME composition is
  active, while the key is repeating, while any Ctrl/Meta/Alt/Shift modifier
  is active, while the Shapes menu, Privacy menu, Guide chooser, or Crop owns
  the keyboard, or while an active annotation interaction/draft owns the
  keyboard. Properties-popover nuance: merely visible but unfocused does NOT
  block tool shortcuts; keyboard focus inside the popover DOES block them.
  Rationale: productivity shortcuts must accelerate canvas work without
  stealing typing, native control behavior, menu navigation, IME input, or
  in-progress editor transactions. Ordinary non-editable focused buttons may
  coexist with letter shortcuts; Enter/Space remain native activation;
  editable undo/delete/backspace remain native; Meta history parity is
  supported without a separate macOS device claim. Alternatives: hotkeys
  everywhere (rejected: steals typing); global letter capture (rejected:
  breaks menus/IME/transactions); blocking all shortcuts whenever the
  property popover is merely visible (rejected: punishes ordinary canvas
  work for an unfocused panel); separate keyboard-specific editor state
  (rejected: the existing editor state remains the sole authority).

- **D052 — Editor Tool Shortcut Mapping.** The v1 editor-local mapping is: V
  Move, R Rectangle, H Highlight, T Text, N Numbers, B Blur, F Focus, C
  Crop, S Shapes menu, P Privacy menu. Case-insensitive (Caps Lock uppercase
  works); Shift+letter does not trigger; key repeat is suppressed; S/P open
  their menus and never activate a remembered child; R/B direct child
  shortcuts reuse the canonical existing control action; only Numbers remains
  continuous (D050 unchanged) while all other create/privacy/Focus tools stay
  one-shot; tooltip discovery plus aria-keyshortcuts communicate the shipped
  keys; no custom remapping UI in v1; browser-level command shortcuts are a
  separate layer from editor-local keys. Backspace parity is part of the
  same productivity behavior: plain non-repeat Backspace shares the generic
  Delete-selected behavior outside editable/Crop contexts, and Backspace is
  not a tool shortcut. Alternatives: modifier-heavy desktop-app-style mapping
  for every action (rejected: single keys are faster on canvas); a shortcut
  for every submenu child (rejected: S/P menus plus R/B direct children cover
  discovery without key crowding); custom settings/remapping in this
  milestone (rejected: v1 scope); Guide shortcuts in M-PROD1 (rejected: no
  Guide keyboard surface in this milestone).

- **D053 — Browser Capture Commands.** Owner-validated final contract:
  capture-visible → Alt+Shift+V → Capture visible area; capture-fullpage →
  Alt+Shift+F → Capture full page; capture-area → declared but unbound by
  default → Capture selected area. These defaults passed the owner's real
  Chromium/Brave shortcut registration and runtime gate. Architecture:
  chrome.commands → command-to-MODE mapping → service-worker shared capture
  request → existing capture lifecycle. The callback tab id is preferred with
  active/currentWindow fallback only when the callback tab is missing (no
  arbitrary, stale, or Guide tab); command busy preflight plus live pending
  Area selection blocking all commands are UX protection while the existing
  startCaptureJob reservation stays the concurrency authority and the
  existing capture engine stays the validation/Preview/badge authority; no
  popup dependency, no _execute_action, no global=true, no runtime
  auto-rebinding (the user may customize commands through Chromium's
  extension shortcut UI); activeTab+scripting remain sufficient with no new
  host/tabs/notification permissions. Accepted race note: the command
  preflight is UX protection, not a lock — a narrow Area preflight TOCTOU
  can degrade to the pre-existing last-wins Area selection behavior,
  preserving one pending selection and never creating dual capture
  authority; no new locking was introduced. Alternatives: popup simulation
  (rejected: commands must work with the popup closed); a second capture
  engine (rejected: lifecycle duplication); global shortcuts (rejected:
  OS-wide interception); broad host permission (rejected: activeTab
  suffices); auto-rebinding conflicting keys (rejected: user customization
  wins); a default key for Area (rejected: declared but unbound).

- **D054 — Format-Neutral Rendering, Format-Specific Encoding.**
  `flattenEditorDocument()` remains the single authoritative renderer for
  edited screenshot pixels and MUST remain format-neutral. PNG and JPEG are
  output/encoding layers after the authoritative rendered pixels: no second
  annotation renderer, no second privacy renderer, and no JPEG-specific
  recreation of Crop, privacy, Focus, or annotation composition. PNG retains
  its pristine source-byte bypass (an unchanged document returns the exact
  original PNG bytes without decode/re-encode). JPEG has NO source-byte or
  pristine bypass: even a pristine screenshot is decoded/rendered and
  JPEG-encoded. The JPEG encoder receives only privacy-safe flattened canvas
  pixels and must never directly encode the immutable source screenshot.
  Rationale: a single pixel authority keeps privacy composition (D042/D047),
  Guide thumbnails, Preview, print, Download, and Copy pixel-identical across
  formats; format differences live only in the final encode. Alternatives: a
  JPEG-specific renderer (rejected: privacy-divergence risk); service-worker
  side encoding (rejected: the canvas already lives in the preview page);
  byte-reuse for pristine JPEG (rejected: JPEG mandates re-encoding).
  Implementation consequences: Slice A adds pure format/quality/filename
  policy only; Slice B adds a canvas-only JPEG encoder beside `canvasToBlob`.

- **D055 — JPEG Output Contract.** JPEG Download is in M-EXP1 using native
  browser Canvas/Blob APIs only, no dependency. MIME `image/jpeg`,
  extension `.jpg`. Quality presets HIGH 0.92, MEDIUM 0.80, COMPACT 0.60;
  High is the default presentation with no persisted selection. Transparent
  pixels flatten against opaque WHITE before encoding. Filenames reuse the
  PageCapture basename, local timestamp, and sanitized-host contract; only
  the extension differs. JPEG export is output-only and side-effect-free:
  it never mutates the editor document, the immutable source, saved Guide
  Step state, or Guide thumbnail/revision/storage. No persistent preference,
  no chrome.storage preference, no settings page. Rationale: smallest safe
  v1 — white matches preview/print paper expectations; presets avoid numeric
  quality illiteracy; statelessness preserves PRVN-005. Alternatives: quality
  slider (deferred: labeling/a11y cost without demonstrated need); black or
  inferred background (rejected: fringe risk / scope creep); `.jpeg`
  (rejected: longer, no benefit); persistent preference (rejected: settings
  posture). Implementation consequences: pure preset/policy module with
  unknown-preset safe failure; defensive quality normalization only if Slice
  B needs raw values.

- **D056 — Export Menu & Clipboard Separation.** Preview Copy stays PNG-only
  and independent: no JPEG ClipboardItem support, no MIME behavior change.
  Guide Preview / browser Print / Save-as-PDF remain outside M-EXP1. The
  Slice C Export menu uses immediate actions — PNG Lossless, JPEG High
  (92%), JPEG Medium (80%), JPEG Compact (60%) — each directly
  exporting/downloading. These are ACTIONS, not persistent selections, so
  menuitemradio semantics MUST NOT be used for the presets. No quality
  slider, no settings, no extra confirmation/download button. Saved Guide
  Step editor exposes the same actions read-only with respect to Guide
  persistence. Rationale: one menu avoids document-bar clutter and stays
  narrow-safe on existing primitives; action semantics avoid a phantom
  "selected quality" state with nothing persisted. Alternatives: twin
  Download buttons (rejected: permanent clutter); Copy format choice
  (rejected: compatibility risk, no demonstrated need); radio semantics
  (rejected: implies persistence that does not exist). Implementation
  consequences: Slice C wires preview.html/js menu only; Copy and Guide
  code paths remain untouched.

- **D057 — M-REL1 Release Identity & Version.** The release product name stays
  **PageCapture** (consistent across manifest, UI, and docs; no rebrand for
  the 0.2.0 release). The release version is **0.2.0**: minor-level
  user-facing additions since the v0.1.0-phase-a tag (full screenshot editor,
  Guide Creator, capture commands, JPEG/Export menu) with no breaking change
  and no 1.0 completeness claim (HiDPI unverified, known limitations open).
  Manifest bump lands in M-REL1 Slice D with no tag until after merge and
  owner gate. Licensing is unchanged (still undecided — private use only
  until the owner decides). Rationale: traceable, honest versioning without
  premature 1.0 signaling.

- **D058 — Tall User-Facing Identity; D057 Naming Clause Superseded.** Tall is
  now the current user-facing product identity (installed name, toolbar title,
  editor/Guide titles and messages, user-facing errors, export filename brand
  prefix). This supersedes ONLY D057's temporary clause retaining PageCapture
  for the targeted 0.2.0 release; D057's unrelated release-readiness rules
  (target strategy, no premature tag, approval sequencing, undecided license)
  remain valid. Internal PageCapture implementation identifiers (IndexedDB
  name/stores, session/storage keys, command IDs, message types, selectors,
  data attributes, log prefixes, `--pc-*` tokens, fixture/test internals) are
  NOT renamed: no storage/schema migration. Export filenames change ONLY the
  brand prefix (`Tall-<stamp>_<host>.png/.jpg`); all other D055 filename and
  encoding semantics (timestamp, host, sanitization, extensions, presets,
  pristine/edited rendering, privacy flattening) are unchanged — D055 is not
  rewritten. Tallkit is supporting product-family terminology only, never a
  navigation layer or separate app. Logo/icon selection is not decided here.

- **D059 — Text Resize Semantics & Bounded Font-Size Range.** Text corner
  handles scale font size and box together about the anchored opposite corner;
  left/right handles change only the wrapping width; Text has no top/bottom
  handles (its height is content-derived, so a vertical-only drag had no clear
  effect). A resize is applied as a delta from the pointer-down point to the
  exact corner/edge and its live result is already integer source pixels with
  an integer font size, so release commits exactly what the drag showed; one
  completed drag is one history entry, and cancelled (Escape) or no-net-motion
  drags add none. Stored Text `style.fontSize` is any integer from 8 to 256 px
  (`MIN_TEXT_FONT_SIZE`/`MAX_TEXT_FONT_SIZE`), enforced by creation
  normalization and strict saved-document validation alike. The seven
  presets (16–64) remain the Font size control's options and are all inside
  the range, so existing saved Text parses unchanged; a non-preset current
  size is shown as an extra option, never snapped. A present but unsupported
  size (out of range, fractional, non-number) throws instead of silently
  falling back to 32; an absent size still takes the default. Text history
  equality now includes width and height (previously omitted, which discarded
  right/bottom-edge resizes and caused the release snap-back). Export
  rendering is the typography reference: the preview and native inline
  editor align their glyphs to it using measured font metrics (never a
  constant offset or a change to stored coordinates), and Text handles stay
  inside the clipping stage while resize still anchors on exact geometry.

- **D060 — Temporary Multi-Selection; Legacy Text Wrapping Kept.** A Select
  tool sits beside Move. Move keeps single-object behavior; Select adds a
  marquee (fully enclosed annotations; plain replaces, Shift/Ctrl adds),
  Shift/Ctrl/Cmd-click toggling that never drags, group move of every
  selected annotation by one integer delta clamped as a unit to the visible
  region, and Delete/Backspace/Delete-button removal of all selected. One
  completed group move or deletion is one history entry; cancelled (Escape)
  and no-net-motion gestures add none. Selection is view state only
  (`selectionIds`; `selectionId` names an object only when exactly one is
  selected, so handles, properties, and Enter-to-edit stay single-object). No
  group, selection, or schema field is persisted; no migration. Any partly
  cropped member blocks the whole group move rather than moving only some
  members. No group resize or bulk styling. Text layout compatibility: the
  semantic wrap keeps a paragraph's over-wide FIRST token on one overflowing
  line, as saved/exported output always has; the inline editor instead sizes
  itself to what it renders (capped at the clipping stage with internal
  scrolling), so long words stay visible without re-wrapping existing saved
  Text.

- **D061 — Expanded Style Contract: 32-Color Palette, 1-32 px Widths.** The
  shared annotation palette is 32 named lowercase-hex colors: the eight
  original canonical colors first and unchanged (Red, Orange, Yellow, Green,
  Blue, Purple, Black #111827, White), then light and dark shades, extra hues,
  and neutrals. Stroke width is any integer from 1 to 32 source px
  (`MIN_STROKE_WIDTH`/`MAX_STROKE_WIDTH`); the legacy 2/4/6/8 remain valid.
  One contract across creation normalization (unsupported colors/widths keep
  their existing deterministic fallback), strict saved-document validation
  (rejects anything off-contract, never repairs), session tool defaults,
  preview, and export. Existing documents parse unchanged; no migration.
  Type semantics are unchanged: Highlight keeps its fixed opacity, Numbers keep
  fixed size and automatic text contrast (computed for every palette color),
  Redact stays opaque Black/White, Blur/Pixelate keep strength/block size.
  Controls: a compact color trigger opens an anchored palette (selection shown
  by ring + check + aria-pressed); thickness is a native range slider with a
  visible value and a sample stroke. A pointer drag or held key previews live
  and resolves to ONE history entry against the target captured when it began
  (selected annotation by id, or the active tool's next-object default);
  Escape/pointercancel restore and add nothing; no-op gestures add nothing.
  Multi-selection stays count + Delete (no bulk styling).

- **D062 — Workbench Direction; Warm Charcoal / Ivory / Brass Selected.**
  On 2026-11-11 the owner selected the warm Charcoal palette following
  review of Fable's isolated Workbench and palette explorations. Use
  `design/fable-product-exploration/PALETTES.md` and `palettes.css` as the
  visual reference: warm Charcoal chrome, Ivory reading surfaces, Brass
  action accents, a warm neutral screenshot mat, blue canvas selection,
  and surface-appropriate keyboard focus. The owner favors the Workbench
  layout and UX; integration proceeds in slices, starting with editor
  colors and surfaces in CSS while retaining the existing layout and
  behavior. This supersedes earlier palette constraints only where an
  authorized integration slice applies. Prototype-only capabilities,
  shortcut changes, and the remaining product-plan decisions are not
  automatically authorized. Screenshot pixels, annotation colors, data
  contracts, and export behavior stay intact. Proposal selection is not
  implementation acceptance, runtime verification, or release readiness.

- **D063 — Workbench Layout Integrated: Permanent Options Strip, Tool Rail,
  Visible Subtypes, Whole-Page Overview, Guides Shell.** Implemented
  2026-11-12 on `3fa5ef3` (uncommitted; owner acceptance pending). Decisions
  taken by the lead for this milestone, each open to owner reversal:
  (1) The options strip (`#options-popover`, id kept) is a permanent
  fixed-height region under the top bar. It has no open/dismissed state: it
  shows the selection's or active tool's options, the Crop actions, or the
  tool name with a one-line hint. This RETIRES the M-UX1 "a dismissed bar
  stays dismissed" rule and click-outside dismissal. Consequence: Escape is
  one press (leave a drawing tool for Move, or clear a selection) where it
  used to close the bar first.
  (2) Tools are a left rail at window widths of 760 px and above and the
  bottom dock below. Same buttons, ids, labels, order and shortcuts.
  (3) D052 is unchanged: S and P open the Shapes and Privacy menus. Subtypes
  are additionally visible as radiogroup segmented controls in the strip
  while a Shape or Privacy drawing tool is active; a segment activates the
  matching menu item (same code path, no history entry). A selected
  annotation is never offered type conversion. No shortcut was added.
  (4) The whole-page overview (`editor-overview.js`,
  `editor-overview-geometry.js`, `editor-overview.css`) is navigation only:
  its sole writes are `#viewport.scrollLeft/scrollTop` and its own DOM. Its
  only pixel source is `flattenEditorDocument` on the committed document
  (crop removed while Crop mode is active), downsampled once into a bounded
  thumbnail (4,000,000 px cap, DPR ceiling 2) on document change, never on
  pointer move or scroll. It shows when the presented document at the
  current zoom is taller than 2.0 viewport heights (hides below 1.5), so it
  is hidden at Fit, and never below 760 px. Above 50 megapixels it shows a
  neutral "paused" state and does not render, because the synchronous
  flatten blocks the page (measured 0.8 s at 38 MP, 2.5 s at 83 MP). Lifting
  that limit needs a scaled flatten, i.e. a change to the export module,
  which this milestone did not make. The indicator takes Arrow, PageUp,
  PageDown, Home and End only while focused; these are widget keys, not
  editor shortcuts.
  (5) Guides: Charcoal chrome in both themes, Ivory or warm-dark reading
  surfaces, one brass primary per screen (New Guide, Capture Next Step,
  Print). Edit and Preview are a two-item switch in a view-owned bar that
  reuses the existing Preview entry and Back-to-Guide paths and guards; the
  Preview back button's visible text is now "Edit" (`title` "Back to
  Guide"). "Edit Screenshot" is also a visible button (the menu item stays).
  "Delete All Local Guides" moved from the top bar to a quiet footer row in
  the library with the same confirmation. No previous/next step control.
  (6) Not changed: flatten/export/privacy/document/geometry/history modules,
  manifest, permissions, storage, schema, tokens. Exports of identical
  documents are byte-identical to the checkpoint.

- **D064 — Overview Hides Outdated Pixels Immediately; Permanent Strip Is Not
  A Popup.** Owner review corrections, implemented 2026-11-13 on the
  uncommitted D063 work (owner acceptance pending). (1) This supersedes the
  D063-era behaviour in which the overview kept a dimmed old thumbnail until
  refresh or a 1.5 s timeout. Rule: thumbnail pixels are shown only when a
  render of the current committed document completed for the current
  generation with no hold active. Every `documentChanged()` clears the
  canvas and shows a neutral placeholder synchronously; `beginHold()` /
  `endHold()` keep it hidden through privacy-changing gestures (create, move
  or resize of Blur, Pixelate or Redact; a group move containing one; a
  style adjustment targeting one). The editor derives the hold from live
  interaction state at every pointer event, keydown and UI update rather
  than from paired calls, so a missed end path self-heals. Immediate
  invalidation applies to all document changes, not only privacy ones, for
  simplicity. Cost accepted: the thumbnail is blank during each refresh, and
  a cancelled privacy gesture or a plain click on a privacy annotation costs
  one re-render. Rendering stays debounced and bounded; the 50 MP guard, the
  export renderer and the document/history contracts are unchanged.
  (2) The options strip is a permanent named region. Highlight, Text,
  Numbers, Focus and Crop are toggle buttons (`aria-pressed`) and carry no
  `aria-haspopup`, `aria-expanded` or `aria-controls`. Shapes, Privacy,
  Export, the colour palette trigger and the Guide chooser remain genuine
  popups with their existing semantics. Titles, accessible names and
  shortcuts are unchanged.

  Owner status update (2026-11-13): the owner accepted the working D063/D064
  integration and authorized a local checkpoint. Follow-up visual polish
  covers softer UI corners/borders, removal of the selected Step's brass
  left stripe, and smoother Edit / Preview switching. This is functional
  acceptance, not proof that every checklist case or environment was tested,
  and does not establish release readiness. See HANDOFF.md.

- **D065 — Finish Polish: One Radius Set, Quiet Selected Step, Settled
  Edit/Preview.** Implemented 2026-11-13 on `0f204e9` (owner acceptance
  pending). (1) Application chrome uses one radius set by element size:
  6 px small controls and nested items (`--tall-radius-small`, additive),
  8 px buttons, inputs and title fields, 10 px menus, popovers, notices and
  segmented switches, 12 px cards; nested radius is the outer radius minus
  the padding. Captured pixels, annotations, crop geometry, thumbnails,
  step and Preview images and exports are never rounded, clipped or tinted.
  (2) Editable Guide and Step titles: pointer focus is a wash plus
  underline with no ring; keyboard and programmatic focus add a 2 px
  rounded ring in the muted text colour (at least 5:1 in light and dark).
  This softens, and does not remove, the accessibility-safe default from
  KNOWN_ISSUES item 21. (3) The selected Step is marked by surface, soft
  border and title weight; the brass leading stripe is retired for Step
  rows. (4) Guide views enter with an opacity-only 120 ms fade applied after
  the view is built and focused; never a fade-out, a delay or a minimum
  spinner time; none under reduced motion, in hidden tabs or in print. The
  overview stylesheet stays free of any transition or fade (D064).
  (5) Preview shows its title at once, reserves saved image aspect ratios,
  marks the document `aria-busy` until settled, and a disposed Preview
  writes nothing. Navigation guards, autosave flushing, print gating and
  router serialization (first click of a burst wins) are unchanged.

  Owner status update (recorded 2026-11-14): the owner accepted this finish
  polish in chat. It remains uncommitted; no new runtime checks were implied
  by that acceptance.

- **D066 — Owner-Selected Hybrid Finish Direction.** Selected 2026-11-14
  from `design/finish-directions/`; integration is pending. The owner prefers
  B (Bench) overall, with these explicit component choices: (1) A's Guide
  Workspace, using B's boxed Edit / Preview switch with icons and B's
  back-arrow Guides control instead of A's breadcrumb; (2) B's My Guides
  cover grid rather than A's list; (3) A's screenshot editor, including its
  labelled tools and quieter options, with B's icon-and-label Add to Guide,
  Copy and Export controls in the top bar. The supplied cropped screenshots
  clarify the selected controls. Keep Warm Charcoal / Ivory / Brass and the
  accepted functional contracts. Unspecified prototype surfaces and proposed
  interactions are not automatically approved by this selection. This records
  a design choice, not an implemented hybrid, owner runtime acceptance of
  that hybrid, release readiness, or permission to commit or push.

- **D067 — Hybrid Finish Implemented: Lead Interpretation Of D066.**
  Implemented 2026-11-15 (uncommitted; owner acceptance pending). Choices
  made where D066 was silent, each open to owner reversal: (1) One 48 px
  charcoal bar for every Guide view; My Guides does not take B's rounded
  inset shell, so the frame matches the A Workspace. (2) Not selected and
  therefore unchanged: narrow Steps toggle, popup, autosave status position,
  visible Delete guide with inline confirmation, existing labels and casing,
  reorder grips visible at rest. (3) Guide Preview takes A's document
  typography on screen only; print rules are untouched and print output is
  identical. (4) Guide and Step titles become multi-line text areas so long
  titles wrap. (5) Steps rail stability is provided by independently
  scrolling rail and sheet columns, replacing the sticky rail and viewport
  floor. (6) My Guides: cover and title are separate links; Delete lives in
  a per-guide menu and reuses the existing inline confirmation. (7) Editor:
  rail and strip keep their sizes (0 px capture movement and Fit unchanged);
  the top bar is 48 px; Add to Guide precedes Copy and Export in the DOM;
  Copy and Export reserve width so feedback labels move nothing; selected
  subtype segments are neutral, brass stays for the active tool and the
  primary action. (8) The overview's concealment code is untouched; only its
  caption typography changed, with no transition or fade (D064).

  Owner feedback (2026-11-15): keeping the flatter My Guides frame without B's
  rounded inset shell is accepted. Other implementation acceptance and runtime
  coverage remain as recorded in HANDOFF.md.

  Owner acceptance update (2026-11-15): the owner confirmed hands-on testing
  with working results and explicitly authorized a local checkpoint of the
  finish polish and hybrid integration. Browser/device and individual test
  cases were not specified; existing verification gaps remain. No push or
  release is authorized.
