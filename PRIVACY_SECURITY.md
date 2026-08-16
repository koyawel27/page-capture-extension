# PRIVACY_SECURITY

## Summary

PageCapture processes everything locally. In V1 it makes **no network requests**
whatsoever, stores **nothing persistently**, and accesses a page only after an
explicit user action, only for the tab being captured, only for the duration of the
capture.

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

No `tabs`, `downloads`, `storage`, `host_permissions`, or `notifications`.

## Data retained / not retained

- Retained (memory only, until the preview claims it): the latest capture's PNG
  data URL + metadata. Service-worker restart discards it.
- Not retained anywhere: no `chrome.storage.local`, no IndexedDB, no filesystem,
  no screenshots on disk unless the user downloads one.

## Network behavior

None. The manifest declares no `host_permissions`; the code makes no `fetch`/XHR
to remote origins. (The preview page `fetch`es `data:` URLs locally to decode its
own image; the e2e harness's loopback server exists only in the test build.)

## Screenshot handling

- Screenshots can contain sensitive information; they are treated as user-local
  data. The extension never transmits them.
- Clipboard: only written when the user clicks Copy, only the image they captured.
- Export: only via the user-initiated download anchor.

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

None in V1 (no settings yet). When Phase C adds settings, `chrome.storage.local`
will be introduced deliberately and documented here.
