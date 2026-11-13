# RUNNER_CHANGES (Guides worker)

`tools/e2e/runner.js` was not edited. Line numbers are from the file at base `3fa5ef3` plus the editor worker's edits at the time of reading (the Guide scenarios were unchanged by them as far as read). These assertions genuinely conflict with the approved direction.

## 1. `testGuidesUiDeletionCorruptStale` (guides-ui: delete flows, Delete All, ...), lines ~5634, 5639, 5645

Delete All Local Guides moved from the top bar to a quiet footer row at the bottom of the library (same classes `.guide-actions` > `.btn.btn-danger`, same label, same confirm label `Delete all N guide(s)?`).

- Old: `iframe.contentDocument.querySelectorAll('#topbar-actions button')` (three places: find the arm button, find the confirm button, and the "must hide when none remain" check).
- New: `iframe.contentDocument.querySelectorAll('#view-my-guides .library-footer button')`.
- The check at ~5349 (`#topbar-actions button` must not contain Delete All when zero guides) still passes but is now vacuous; the equivalent is `#view-my-guides .library-footer` is `hidden` (or has no buttons) with zero guides.

## 2. `testGuidesUiVisualAlignment`, lines ~5806 and ~5810 (palette bridge)

The Guide page now uses the Workbench tokens (D062), so the old Tall Gold / Ink literals no longer apply.

- Old: `const ACCENT_RGB = 'rgb(244, 197, 66)';`
- New: `const ACCENT_RGB = 'rgb(201, 162, 77)';` (`--tall-wb-brass`, `.btn.btn-primary` background in the light scheme).
- Old: `const INK_RGB = 'rgb(32, 39, 53)';` compared with the selected `.step-row.is-selected` `borderColor`.
- New: `const INK_RGB = 'rgb(93, 86, 75)';` (`--tall-wb-text-muted`, the firm selected-row outline in the light scheme). The assertion `boxShadow !== 'none'` (leading marker) still holds: it is now the brass inset bar.
- The `--pc-accent` and `prefers-color-scheme`/`prefers-reduced-motion` source checks on `guide.css` still hold (`--pc-*` bridge kept, reduced-motion block kept). Note the new `guide.css` no longer contains a `prefers-color-scheme: dark` block for the old tokens, only for the Workbench overrides; the runner only asserts `--pc-accent` and `prefers-reduced-motion`.

## 3. `testGuidePreviewRoute`, line ~7556 (action bar)

The Preview "Back to Guide" button is now the "Edit" item of the Edit / Preview switch (same element, same `navigate()` path and returned step). Its visible text is `Edit`; `title="Back to Guide"`, `aria-label="Edit (Back to Guide)"`.

- Old: `if (actionButtons.join(',') !== 'Back to Guide,Print') ...`
- New: `if (actionButtons.join(',') !== 'Edit,Print') ...`
- Other Preview scenarios click `.preview-actions button` (first button) and find Print by text `Print`; both still work unchanged (first button is Edit, Print is last).

## Hooks deliberately kept (no change needed)

- `.workspace-header .btn` first element is still Back to My Guides; the workspace Preview button is still inside `.workspace-header` with `textContent === 'Preview'`, `title`/`aria-label` unchanged, disabled when empty.
- `.step-menu-item` list is still `Edit Screenshot,Move up,Move down,Delete step`; "Edit Screenshot" is additionally a visible button (`.step-edit-shot`, not a `.step-menu-item`).
- `#topbar-actions .btn-primary` (New Guide) still exists in My Guides, including the empty state (visually demoted there).
