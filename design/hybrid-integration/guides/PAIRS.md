# Guides: reference to implementation pairs

References are in `design/finish-directions/renders/`; implementation files are
in this folder. All implementation shots: headless Edge 157, real
`chrome-extension://` pages, DPR 1, 1366x900 viewport-only PNGs unless the file
name says 420. Same sample content as `design/finish-directions/assets/manifest.json`
(titles, instructions, step images, display dates). "Today HH:MM" shows the wall
clock of the run, so the times differ from the references; nothing else should.

| Reference file | Implementation file | State / note |
| --- | --- | --- |
| `a-workspace.png` | `impl-workspace-light.png` | Workspace, Step 1, light. Bar has B's back button and boxed switch, and the visible Delete guide control (the reference had a "Saved" label and a menu there). Grips are visible at low emphasis (the reference hides them until hover). |
| `a-workspace-step2.png` | `impl-workspace-step2.png` | Step 2 (long title). |
| (none) | `impl-workspace-longtitle-wrap.png` | A much longer Step 2 title set by script (not saved): wraps, nothing truncated. SCRIPT-SET value. |
| `a-workspace-dark.png` | `impl-workspace-dark.png` | Dark scheme (`prefers-color-scheme` emulation). |
| `a-workspace-420.png` | `impl-workspace-420.png` | 420x900. Deliberate difference: the Steps toggle and drawer stay (not selected: filmstrip), two-row bar. |
| (none) | `impl-workspace-drawer-420.png` | 420x900, Steps drawer open (real click on the toggle). |
| `a-workspace-focus-title.png` | `impl-workspace-focus-title.png` | Guide title keyboard focus, reached with 10 real Tab key events. |
| `a-workspace-focus-step.png` | `impl-workspace-focus-step.png` | Step title keyboard focus, reached with real Tab key events. |
| (none) | `impl-workspace-pointer-title.png` | Pointer focus on the Guide title (real mouse click): wash only, no ring. |
| `a-workspace-menu.png` | `impl-workspace-menu.png` | Step actions menu open (real click). The menu keeps its existing Edit Screenshot item. |
| (none) | `impl-workspace-delete-step-confirm.png` | Delete step confirmation (menu item clicked by script, so the dialog block is real but the click is script-driven). |
| (none) | `impl-workspace-conflict.png` | Real two-connection conflict: a second tab renamed the guide and saved, the first tab then typed. Notice is the app's real banner. |
| `a-workspace-empty.png` | `impl-workspace-empty.png` | Zero-step guide with the app's existing empty copy and action. |
| `a-preview.png` | `impl-preview-light.png` | Preview, settled. The small "PREVIEW" label above the title is the existing screen-only eyebrow (kept, an E2E asserts it is visible on screen). |
| `a-preview-dark.png` | `impl-preview-dark.png` | Preview, dark. |
| `a-preview-loading.png` | `impl-preview-loading.png` | SCRIPT-SLOWED: `createImageBitmap` delayed by 2.5 s per image so the real loading slots, status line and disabled Print are observable. Entered through the real Edit/Preview switch. |
| (none) | `impl-preview-420.png` | Preview at 420x900. |
| `b-guides.png` | `impl-guides-light.png` | My Guides cover grid, five guides. Meta line keeps the app's text ("Updated Today 14:25 · 5 steps"), per the brief; the reference printed "5 steps · Today 21:03". |
| `a-guides-dark.png` (A's list; B has no dark render) | `impl-guides-dark.png` | My Guides, dark. |
| (none) | `impl-guides-420.png` | My Guides at 420x900. |
| `b-guides-menu.png` | `impl-guides-menu.png` | Tile menu open (real click). |
| (none) | `impl-guides-delete-confirm.png` | Delete armed from the menu for the first tile (menu item clicked by script; real focus lands on the confirm button). |
| `a-guides-empty.png` (A's list; B has no empty render) | `impl-guides-empty.png` | Empty library: the app's existing wording and the in-page New Guide CTA. |
| (none) | `impl-guides-corrupt.png` | One damaged record (with an id) and one unreadable record, injected through the real database. |
| (none) | `impl-guides-new-form.png` | New Guide form open (real click on the bar button). |
