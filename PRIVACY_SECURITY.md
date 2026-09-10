# PRIVACY_SECURITY

## Summary

PageCapture processes everything locally. It makes **no network requests**
whatsoever, keeps no accounts, analytics, or identifiers, and accesses a page
only after an explicit user action, only for the tab being captured, only for
the duration of the capture. Screenshots the user explicitly saves into Guides
persist locally on their own device (local IndexedDB, deletable at any time);
nothing is ever transmitted anywhere.

## Data accessed

| Data | When | Where it goes |
|---|---|---|
| Rendered pixels of the active tab | during a capture | service-worker memory → preview page → user's download/clipboard |
| Tab URL/title | at capture start | capture metadata shown in the preview (host in the filename) |
| Scroll position + inline scroll-behavior | during full-page capture | content-script memory, restored immediately after |

Nothing else is read. No DOM content is serialized, no form data, no cookies, no
browsing history.

## Page access model

- The content bridge is injected **only** into the specific tab the user invoked
  (via the popup), **only** when a capture starts, via `chrome.scripting`
  (guarded by `activeTab`).
- No `content_scripts` in the manifest — the extension has zero passive presence
  on any page.
- No broad host permissions in the shipping build.

## Permissions

| Permission | Why it exists | Required by | Narrower alternative? |
|---|---|---|---|
| `activeTab` | Temporary access to the invoked tab (URL read, script injection, `captureVisibleTab`) after the user clicks the toolbar | all captures | No — this *is* the least-privilege mechanism; the alternative is permanent host access (worse) |
| `scripting` | Inject the capture bridge into the active tab | full-page capture | No — required to run the scroll bridge; `tabs.executeScript` (MV2) is gone |
| `clipboardWrite` | Copy the PNG from the preview page without document-focus quirks | preview "Copy" | Possible to omit and rely on user gesture; kept for reliability |
| `storage` | `chrome.storage.session` only: a memory-backed buffer so a finished capture survives a service-worker restart until the preview claims it (≤ 3 captures, 10-minute TTL, never written to disk, cleared when the browser exits) | capture→preview handoff (D020) | Memory-only (fragile under MV3 worker termination); persistent storage would violate the no-history rule |

No `tabs`, `downloads`, `host_permissions`, or `notifications`. `chrome.storage.session`
is never synced, never persists to disk, and is the only `chrome.storage` area used.
Guide records use local IndexedDB, which requires no manifest permission.

## Data retained / not retained

- Retained (temporary handoff buffer, D020): the latest ≤ 3 captures' PNG data URLs
  + metadata, in service-worker memory **and** the session storage area (memory-only,
  cleared at browser exit). Each entry is dropped when its preview tab closes, when
  superseded, or after 10 minutes at the latest.
- Retained (user-saved Guides only): guides, steps, step sources, and thumbnails
  persist in local IndexedDB until the user deletes them (per-guide Delete or
  Delete All Local Guides). This is user-created local data only — never
  transmitted, never synced, never leaves the device except through files the
  user explicitly downloads or prints.
- Not retained anywhere else persistent: no `chrome.storage.local`/`sync`, no
  filesystem writes except files the user explicitly downloads; unsaved captures
  live only in the handoff buffer above.

## Network behavior

None. The manifest declares no `host_permissions`; the code makes no `fetch`/XHR
to remote origins. (The preview page `fetch`es `data:` URLs locally to decode its
own image; the e2e harness's loopback server exists only in the test build.)

## Screenshot handling

- Screenshots can contain sensitive information; they are treated as user-local
  data. The extension never transmits them.
- Clipboard: only written when the user clicks Copy, only the image they captured, PNG only.
- Export: only via the user-initiated Export menu (PNG — Lossless, JPEG — High/Medium/Compact), each item an immediate download.
- JPEG downloads encode the same privacy-safe flattened pixels as PNG export: Redact is already opaque replacement before lossy JPEG encoding, so hidden source pixels never reach the JPEG encoder. JPEG is lossy — PNG remains the pixel-exact/lossless option when that matters. No JPEG quality setting is persisted.
- JPEG Blob object URLs are temporary and revoked after the download click; they never leave the machine.
- Stage 8 Blur and Pixelate are visual-obscuration annotations only; the underlying
  source capture remains available to the non-destructive editor until export. Redact
  uses an opaque Black or White replacement in flattened PNG/JPEG/clipboard output, so the
  covered exported pixels do not contain original source pixels. It is still the
  user's responsibility to verify the final export before sharing.
- Stage 11 Focus Zoom cannot bypass privacy effects. A lens never samples raw
  screenshot pixels or another Focus Zoom; it is composed from base pixels plus
  the document's privacy annotations by replaying the same pure renderer used
  for the primary presentation, so Blur/Pixelate obscuration and opaque Redact
  appear inside a lens exactly as they appear outside it. This invariant is
  enforced structurally in `editor-focus-sampler.js` and proven by pixel-level
  regression tests (Redact/Blur/Pixelate through a lens, overlapping regions,
  and lens-over-callout non-nesting), including an end-to-end download decode
  check at color tolerance zero. The interaction refinement preserves this
  under load: the callout is privacy-safe DURING drags as well as after
  release — source moves recompose the same privacy-safe composition (at most
  once per animation frame, latest pointer draft), never sampling raw pixels
  mid-gesture; the composed-region cache is invalidated by any privacy-state
  or lens change and never by callout position/diameter; and connector/ring
  rendering is derived geometry that cannot alter what a lens samples.

## Threat considerations

- **Injected page reading extension messages:** the bridge listens only for
  `PC_*` runtime messages; page JavaScript cannot send extension runtime messages
  (`externally_connectable` is not configured).
- **Preview of stale captures:** only the latest capture is kept; older ids fail
  with `CAPTURE_UNAVAILABLE`.
- **Error detail leakage:** user-facing errors are concise; technical details
  (URLs, sizes) go to the extension's own service-worker console only.
- **Restricted pages:** browser-internal schemes, extension pages, web stores, and
  PDF viewers are rejected up front (`src/shared/pages.js`).

## Local storage

None persistent in V1 (no settings yet, no persisted export preferences). When
Phase C adds settings, `chrome.storage.local`
will be introduced deliberately and documented here.

## Capture Area metadata

Capture Area stores one short-lived `chrome.storage.session` record containing only a
random token, originating tab/window/URL, and viewport geometry. It contains no image
data, is consumed on completion/cancel, and expires after five minutes. Screenshot
pixels follow the existing local capture-to-preview handoff only; Capture Area adds no
network use, host permission, screen-capture permission, or persistent history.
