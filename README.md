# Tall

Capture more. Explain clearly.

A privacy-first Chrome (Manifest V3) extension for webpage screenshots: capture the
**visible area**, the **entire scrolling page** as one correctly stitched
full-resolution image, or a **selected area**. Edit it in the built-in
screenshot editor, then copy it or export PNG/JPEG. Everything is processed
locally — no account, no uploads, no analytics, no backend.

## Install (unpacked, developer mode)

1. Open `chrome://extensions`
2. Enable **Developer mode** (top right)
3. Click **Load unpacked** and select this folder (`page-capture-extension`)

Requires Chrome 114+ (or a current Chromium browser).

## Use

1. Open the page you want to capture
2. Click the Tall toolbar icon
3. Choose **Capture full page**, **Capture visible area**, or **Capture area**
4. The page scrolls itself briefly (full-page mode), then a preview opens
5. Annotate in the editor as needed, then copy the PNG to the clipboard or
   export from the **Export** menu: PNG Lossless, JPEG High (92%), JPEG
   Medium (80%), or JPEG Compact (60%)

PNG is lossless; JPEG files are smaller/lossy and use the High/Medium/Compact
quality presets. Captures can also feed the Guide Creator (multi-step guides
with browser Print / Save as PDF).

Note: keep the tab in the foreground and the window size fixed while a capture
runs; both interruptions cancel the capture safely with a clear message.

For `file://` pages, enable "Allow access to file URLs" for Tall in
`chrome://extensions`.

## Keyboard shortcuts

Editor (with a screenshot open): **V** Move · **R** Rectangle · **H** Highlight ·
**T** Text · **N** Numbers · **B** Blur · **F** Focus · **C** Crop · **S** Shapes
menu · **P** Privacy menu. Plain Backspace deletes the selected annotation, as
Delete does. Shortcuts never fire while typing, in menus, in Crop, or mid-gesture.

Capture without opening the popup: **Alt+Shift+V** visible area, **Alt+Shift+F**
full page. The selected-area command has no default key; bind it (or change the
others) in `chrome://extensions/shortcuts`.

## Repository layout

```
manifest.json            MV3 manifest (activeTab, scripting, clipboardWrite, storage)
src/
  popup/                 toolbar popup (capture commands)
  background/            service worker: routing, capture orchestration, artifact
                         store, stitching
  content/               capture bridge (injected on demand per capture)
  preview/               screenshot editor: Copy plus the PNG/JPEG Export menu
  (PNG Lossless; JPEG High/Medium/Compact), saved-Step-safe and output-only
  shared/                message protocol, planning math, errors, policies
tests/
  unit/                  node:test unit tests (pure modules + store w/ mock)
  fixtures/              deterministic HTML test pages (also for manual testing)
  e2e/.artifacts/        generated test build + reports (gitignored)
tools/
  generate-icons.js      regenerates icons/ (Node built-ins only)
  e2e/                   headless end-to-end harness (test-only extension build)
*.md                    project documentation (see below)
```

The `storage` permission backs a single use: `chrome.storage.session` (memory-only,
never on disk) as a bounded buffer so a finished capture survives a service-worker
restart until the preview claims it. See PRIVACY_SECURITY.md.

## Development

No build step, no dependencies, no bundler — the repo loads as-is.

```bash
# unit tests (402 tests across 36 files)
node --test "tests/unit/*.test.js"

# end-to-end suite (75-scenario inventory; M-EXP1 closure used partitioned +
# focused evidence because of the documented ordering-dependent Guide harness
# stall — see HANDOFF.md and TEST_MATRIX.md for the exact accounting)
node tools/e2e/run-e2e.js

# regenerate icons after editing tools/generate-icons.js
node tools/generate-icons.js
```

The e2e harness builds a **test-only** copy of the extension with a patched
manifest (adds `<all_urls>` because `activeTab` cannot be granted headlessly —
`captureVisibleTab` rejects narrow host permissions). The shipping manifest is
never modified. See DECISIONS.md D013.

## Documentation

| File | Contents |
|---|---|
| PROJECT_BRIEF.md | purpose, users, scope, philosophy |
| REQUIREMENTS.md | requirement IDs (CAP/EXP/PRV/UX/…) with status |
| DECISIONS.md | D001+ architecture/product decisions (append-only) |
| ARCHITECTURE.md | modules, contexts, data flow, permission model |
| CAPTURE_ENGINE_SPEC.md | the capture subsystem in detail |
| PRIVACY_SECURITY.md | data handling, permission justifications |
| TEST_MATRIX.md | automated results + manual test instructions |
| ROADMAP.md | Phases A/B/C, M-milestones, and future direction |
| KNOWN_ISSUES.md | honest limitations inventory |
| HANDOFF.md | status and continuation guide for future engineers |

## License / brand

Independent design; not affiliated with, nor derived from, GoFullPage, Snappy
Capture, Awesome Screenshot, or FireShot. Licensing to be decided by the owner.
